import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { env } from '../config/env.js';
import { SystemSetting, User } from '../models/index.js';
import { decryptSecret } from '../utils/secretBox.js';
import {
  createGoogleOAuthClient,
  googleOAuthClientSecret,
  googleOAuthConfiguration,
  GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH,
  GOOGLE_DRIVE_OAUTH_CALLBACK_PATH,
} from './googleOAuthService.js';
import { emailDeliveryStatus, verifyEmailConnection } from './emailService.js';
import {
  firebaseWebConfigStatus,
  FIREBASE_WEB_CONFIG_SETTING,
  googleSignInClientIdStatus,
  googleOAuthStatus,
  recaptchaStatus,
  recaptchaSecret,
  validateFirebaseWebConfig,
} from './systemSettingsService.js';

export const INTEGRATION_STATUSES = Object.freeze([
  'NOT_CONFIGURED',
  'PENDING',
  'VALID',
  'INVALID',
  'EXPIRED',
  'CONNECTION_ERROR',
  'PERMISSION_DENIED',
  'UNKNOWN_ERROR',
]);

const CACHE_TTL_MS = 60_000;
const VALIDATION_COOLDOWN_MS = 5_000;
const REQUEST_TIMEOUT_MS = 8_000;
const DRIVE_HEALTH_QUERY = 'trashed=false';
const REAL_FLOW_PROVIDERS = new Set(['google_oauth', 'recaptcha']);
const FLOW_VERIFICATION_SETTINGS = Object.freeze({
  google_oauth: 'integration_verified_google_oauth',
});
const PROVIDERS = Object.freeze([
  'google_oauth',
  'google_calendar',
  'google_drive',
  'firebase_messaging',
  'recaptcha',
  'smtp',
  'mongodb',
]);
const cache = new Map();
const pending = new Map();
const lastStarted = new Map();
const generations = new Map();

class ValidationFailure extends Error {
  constructor(status, message, troubleshooting) {
    super(message);
    this.status = status;
    this.troubleshooting = troubleshooting;
  }
}

function timeout(promise, message = 'The provider did not respond before the validation timeout.') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ValidationFailure(
        'CONNECTION_ERROR',
        message,
        'Check network access and provider availability, then retry.',
      )), REQUEST_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

function errorCode(error) {
  return String(
    error?.code
    || error?.response?.data?.error
    || error?.response?.data?.error_description
    || '',
  ).toLowerCase();
}

function validationFailure(error) {
  if (error instanceof ValidationFailure) return error;
  const code = errorCode(error);
  const statusCode = Number(error?.response?.status || error?.responseCode || error?.status);
  if (code.includes('invalid_client') || code.includes('unauthorized_client')) {
    return new ValidationFailure(
      'INVALID',
      'The provider rejected the OAuth Client ID and secret pairing.',
      'Ensure this integration’s Client ID is paired with its matching backend-only client secret, then reconnect.',
    );
  }
  if (code.includes('invalid_grant') || code.includes('token_expired') || statusCode === 401) {
    return new ValidationFailure('EXPIRED', 'The provider rejected or expired the stored authorization.', 'Reconnect this integration from Administrator Settings.');
  }
  if (statusCode === 403 || code.includes('permission') || code.includes('insufficient')) {
    return new ValidationFailure('PERMISSION_DENIED', 'The credentials were accepted, but the account lacks the required permission.', 'Grant the required API access or OAuth scope in the provider console, then reconnect.');
  }
  if (code.includes('auth') || code.includes('535') || code.includes('unauthorized')) {
    return new ValidationFailure('INVALID', 'The provider rejected the configured authentication credentials.', 'Check the credential value and account status in the provider console.');
  }
  if (statusCode === 400 || code.includes('invalid') || code.includes('malformed')) {
    return new ValidationFailure('INVALID', 'The provider rejected the integration configuration.', 'Check the provider project, credential values, and enabled API.');
  }
  if (
    code.includes('timeout')
    || code.includes('timedout')
    || code.includes('econn')
    || code.includes('enotfound')
    || code.includes('network')
    || error?.name === 'MongooseError'
    || error?.name === 'MongoServerError'
    || /^Mongo/.test(error?.name || '')
  ) {
    return new ValidationFailure('CONNECTION_ERROR', 'The provider could not be reached.', 'Check outbound network access, DNS, firewall rules, and provider availability.');
  }
  return new ValidationFailure('UNKNOWN_ERROR', 'The integration could not be verified safely.', 'Review the server configuration and provider status, then retry.');
}

function safeResult(provider, status, configured, message, troubleshooting, details = {}) {
  return { provider, status, configured, message, troubleshooting, ...details };
}

async function flowVerificationFingerprint(provider) {
  let configuration;
  if (provider === 'google_oauth') {
    const status = await googleSignInClientIdStatus();
    if (!status.available || !status.clientId) return null;
    configuration = [status.clientId];
  } else if (provider === 'recaptcha') {
    const status = await recaptchaStatus();
    if (!status.available) return null;
    const secretKey = await recaptchaSecret();
    const siteKey = status.siteKey?.trim();
    if (!secretKey || !siteKey) return null;
    configuration = [siteKey, secretKey];
  } else {
    return null;
  }
  return crypto.createHmac('sha256', env.sessionSecret)
    .update(JSON.stringify([provider, ...configuration]))
    .digest('hex');
}

async function readFlowVerification(provider) {
  const settingId = flowVerificationSetting(provider);
  if (!settingId) return null;
  const fingerprint = await flowVerificationFingerprint(provider);
  if (!fingerprint) return null;
  const setting = await SystemSetting.findById(settingId).lean();
  const evidence = setting?.value;
  if (
    !evidence
    || evidence.fingerprint !== fingerprint
    || typeof evidence.verifiedAt !== 'string'
    || Number.isNaN(Date.parse(evidence.verifiedAt))
  ) return null;
  return new Date(evidence.verifiedAt);
}

async function persistFlowVerification(provider, status, checkedAt) {
  const settingId = flowVerificationSetting(provider);
  if (!settingId) return null;
  try {
    if (status === 'VALID') {
      const fingerprint = await flowVerificationFingerprint(provider);
      if (!fingerprint) return null;
      await SystemSetting.findByIdAndUpdate(
        settingId,
        { $set: { value: { fingerprint, verifiedAt: checkedAt.toISOString() }, updatedAt: checkedAt } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
      return fingerprint;
    } else {
      await SystemSetting.deleteOne({ _id: settingId });
      return null;
    }
  } catch (error) {
    console.error('Could not persist real integration verification status:', error?.name || 'unknown error');
    return null;
  }
}

async function fetchWithTimeout(url, options = {}) {
  try {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return response;
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new ValidationFailure('CONNECTION_ERROR', 'The provider did not respond before the validation timeout.', 'Check network access and provider availability, then retry.');
    }
    throw error;
  }
}

async function validateGoogleOAuth(context = {}) {
  const saved = await googleSignInClientIdStatus();
  const clientId = context.draftClientId ?? saved.clientId;
  const available = saved.available;
  if (!available) throw new ValidationFailure('CONNECTION_ERROR', 'Google OAuth settings could not be read.', 'Check the MongoDB connection and retry.');
  if (!clientId) return safeResult('google_oauth', 'NOT_CONFIGURED', false, 'Google Sign-in is not configured.', 'Set CUSTOM_GOOGLE_CLIENT_ID in the backend environment.');
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    return safeResult('google_oauth', 'INVALID', false, 'The Google OAuth Client ID has an invalid format.', 'Use the web application Client ID from the intended Google Cloud project.');
  }
  if (context.draftClientId && context.draftClientId !== saved.clientId) {
    return safeResult(
      'google_oauth',
      'PENDING',
      true,
      'The draft Client ID format is valid, but Google OAuth cannot be confirmed until a real sign-in flow uses it.',
      'Apply the Client ID, then complete a real Google sign-in to verify the audience and token checks.',
    );
  }
  const setting = await googleOAuthStatus();
  if (!setting.available) throw new ValidationFailure('CONNECTION_ERROR', 'Google OAuth settings could not be read.', 'Check the MongoDB connection and retry.');
  const verifiedAt = await readFlowVerification('google_oauth');
  if (verifiedAt) {
    return withTimes(
      safeResult('google_oauth', 'VALID', true, 'A real Google sign-in flow was successfully verified.', 'No action required.'),
      verifiedAt,
    );
  }
  return safeResult(
    'google_oauth',
    'PENDING',
    true,
    `Client ID configuration is ready; administrator sign-in is ${setting.enabled ? 'enabled' : 'disabled'}. OAuth can only be verified when Google submits a real ID token.`,
    'Sign in with Google to exercise the existing signature, audience, issuer, expiration, and nonce checks. A valid-looking Client ID alone does not prove sign-in works.',
  );
}

async function validateGoogleCalendar(context = {}) {
  const {
    clientId,
    clientIdDiffersFromEnvironment,
    redirectUri,
    missing: oauthMissing,
  } = await googleOAuthConfiguration('calendar');
  const candidateClientId = context.draftClientId ?? clientId;
  const calendarId = calendarIdProvider();
  const missing = context.draftClientId
    ? oauthMissing.filter(item => !item.includes('CLIENT_ID') && !item.includes('Client ID'))
    : [...oauthMissing];
  if (!calendarId) missing.push('GOOGLE_CALENDAR_ID for the institution-shared Calendar');
  if (missing.length) {
    const invalidConfiguration = missing.find(item => /invalid|must be an absolute URL matching/i.test(item));
    if (invalidConfiguration) {
      return safeResult('google_calendar', 'INVALID', false, `Google Calendar configuration is invalid: ${invalidConfiguration}.`, 'Correct the backend OAuth Client ID, redirect URI, or encryption configuration and validate again.');
    }
    return safeResult('google_calendar', 'NOT_CONFIGURED', false, `Google Calendar is missing ${missing.join(', ')}.`, 'Configure the listed backend values. The redirect URI must exactly match the Google Cloud OAuth client.');
  }
  if (!candidateClientId) {
    return safeResult('google_calendar', 'NOT_CONFIGURED', false, 'Google Calendar has no Client ID configured.', 'Enter a valid Calendar web Client ID or restore its backend environment default.');
  }
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(candidateClientId)) {
    return safeResult('google_calendar', 'INVALID', false, 'The Google Calendar Client ID has an invalid format.', 'Use the web application Client ID paired with GOOGLE_CALENDAR_CLIENT_SECRET.');
  }
  let redirect;
  try {
    redirect = new URL(redirectUri);
  } catch {
    return safeResult('google_calendar', 'INVALID', false, 'The Calendar redirect URI is invalid.', 'Set GOOGLE_CALENDAR_REDIRECT_URI to an absolute registered callback URL.');
  }
  if (!['http:', 'https:'].includes(redirect.protocol) || (env.isProduction && redirect.protocol !== 'https:')) {
    return safeResult('google_calendar', 'INVALID', false, 'The Calendar redirect URI must use HTTP locally or HTTPS in production.', 'Register the exact callback URI in the Google Cloud OAuth client.');
  }
  if (
    redirect.pathname !== GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH
    || redirect.username
    || redirect.password
    || redirect.search
    || redirect.hash
  ) {
    return safeResult('google_calendar', 'INVALID', false, 'The Calendar redirect URI does not match this application callback.', 'Set GOOGLE_CALENDAR_REDIRECT_URI to the exact /api/auth/google/calendar/callback/ URL registered in Google Cloud.');
  }

  if (context.draftClientId && candidateClientId !== clientId) {
    return safeResult(
      'google_calendar',
      'PENDING',
      true,
      'The draft Calendar Client ID and server configuration are structurally valid, but its secret pairing and OAuth authorization cannot be verified before connecting.',
      'Apply the Client ID, then connect or reconnect Google Calendar to verify the matching secret and permissions.',
    );
  }

  if (!context.userId) {
    return safeResult(
      'google_calendar',
      'PENDING',
      true,
      clientIdDiffersFromEnvironment
        ? 'A saved Calendar Client ID override is active; its pairing with the backend-only secret is not yet verified.'
        : 'Server configuration is ready; connect an administrator Google account to verify access.',
      'Connect Calendar from Administrator Settings. A successful authorization verifies this Client ID and its matching GOOGLE_CALENDAR_CLIENT_SECRET.',
    );
  }
  const user = await User.findById(context.userId).select('+googleCalendarRefreshTokenEncrypted +googleCalendarOAuthClientId');
  if (!user?.googleCalendarRefreshTokenEncrypted) {
    return safeResult(
      'google_calendar',
      'PENDING',
      true,
      clientIdDiffersFromEnvironment
        ? 'A saved Calendar Client ID override is active; its pairing with the backend-only secret is not yet verified.'
        : 'Server configuration is ready, but this administrator has not connected Google Calendar.',
      'Use Connect Google Calendar in Administrator Settings. A successful authorization verifies this Client ID and its matching GOOGLE_CALENDAR_CLIENT_SECRET.',
    );
  }
  if (user.googleCalendarReconnectRequired || user.googleCalendarOAuthClientId !== clientId) {
    return safeResult('google_calendar', 'EXPIRED', true, 'This Admin’s Calendar authorization was issued for a different OAuth client.', 'Reconnect Google Calendar. The existing encrypted authorization is retained until reconnection.');
  }

  let refreshToken;
  try {
    refreshToken = decryptSecret(user.googleCalendarRefreshTokenEncrypted);
  } catch {
    throw new ValidationFailure('INVALID', 'The stored Calendar authorization cannot be decrypted.', 'Check EVENT_QR_ENCRYPTION_KEY. If it was rotated, reconnect this administrator account.');
  }
  const clientSecret = await googleOAuthClientSecret('calendar');
  const oauth = oauthClientFactory(clientId, clientSecret, redirectUri);
  oauth.setCredentials({ refresh_token: refreshToken });
  const accessTokenResult = await timeout(oauth.getAccessToken(), 'Google OAuth did not respond before the validation timeout.');
  const accessToken = typeof accessTokenResult === 'string' ? accessTokenResult : accessTokenResult?.token;
  if (!accessToken) throw new ValidationFailure('EXPIRED', 'Google did not issue an access token for the stored Calendar authorization.', 'Reconnect Google Calendar from Administrator Settings.');

  const url = new URL(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
  );
  url.searchParams.set('maxResults', '1');
  url.searchParams.set('timeMin', new Date().toISOString());
  const response = await fetchWithTimeout(url, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (response.status === 401) throw new ValidationFailure('EXPIRED', 'Google rejected the Calendar access token.', 'Reconnect Google Calendar from Administrator Settings.');
  if (response.status === 403) throw new ValidationFailure('PERMISSION_DENIED', 'The connected account cannot read from the selected Calendar.', 'Grant Calendar event access to the OAuth client and reconnect.');
  if (!response.ok) throw new ValidationFailure(response.status >= 500 ? 'CONNECTION_ERROR' : 'INVALID', 'Google Calendar rejected the read-only access check.', 'Check Calendar API availability, the calendar ID, and the account permissions.');
  return safeResult('google_calendar', 'VALID', true, 'Google Calendar authorization and read-only event access were verified.', 'No action required.');
}

function validGoogleOAuthRedirectUri(value, callbackPath) {
  try {
    const redirect = new URL(value);
    return ['http:', 'https:'].includes(redirect.protocol)
      && (!env.isProduction || redirect.protocol === 'https:')
      && redirect.pathname === callbackPath
      && !redirect.username
      && !redirect.password
      && !redirect.search
      && !redirect.hash;
  } catch {
    return false;
  }
}

async function validateGoogleDrive(context = {}) {
  const {
    clientId,
    clientIdDiffersFromEnvironment,
    redirectUri,
    missing,
  } = await googleOAuthConfiguration('drive');
  const candidateClientId = context.draftClientId ?? clientId;
  if (missing.length) {
    const remainingMissing = context.draftClientId
      ? missing.filter(item => !item.includes('CLIENT_ID') && !item.includes('Client ID'))
      : missing;
    if (remainingMissing.length) {
      const invalidConfiguration = remainingMissing.find(item => /invalid|must be an absolute URL matching/i.test(item));
      if (invalidConfiguration) {
        return safeResult('google_drive', 'INVALID', false, `Google Drive configuration is invalid: ${invalidConfiguration}.`, 'Correct the backend OAuth Client ID, redirect URI, or encryption configuration and validate again.');
      }
      return safeResult(
        'google_drive',
        'NOT_CONFIGURED',
        false,
        `Google Drive is missing required OAuth configuration: ${remainingMissing.join(', ')}.`,
        'Configure the listed backend settings. GOOGLE_DRIVE_REDIRECT_URI must be the exact callback URL registered for the Drive OAuth client.',
      );
    }
  }
  if (!candidateClientId) {
    return safeResult('google_drive', 'NOT_CONFIGURED', false, 'Google Drive has no Client ID configured.', 'Enter a valid Drive web Client ID or restore its backend environment default.');
  }
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(candidateClientId)) {
    return safeResult(
      'google_drive',
      'INVALID',
      false,
      'The Google Drive Client ID has an invalid format.',
      'Use the web application Client ID paired with GOOGLE_DRIVE_CLIENT_SECRET.',
    );
  }
  if (!validGoogleOAuthRedirectUri(redirectUri, GOOGLE_DRIVE_OAUTH_CALLBACK_PATH)) {
    return safeResult(
      'google_drive',
      'INVALID',
      false,
      'The Google Drive redirect URI does not match this application callback.',
      'Set GOOGLE_DRIVE_REDIRECT_URI to the exact /api/auth/google/drive/callback/ URL registered in Google Cloud.',
    );
  }
  if (context.draftClientId && candidateClientId !== clientId) {
    return safeResult(
      'google_drive',
      'PENDING',
      true,
      'The draft Drive Client ID and server configuration are structurally valid, but its secret pairing and OAuth authorization cannot be verified before connecting.',
      'Apply the Client ID, then connect or reconnect Google Drive to verify the matching secret and permissions.',
    );
  }
  if (!context.userId) {
    return safeResult(
      'google_drive',
      'PENDING',
      true,
      clientIdDiffersFromEnvironment
        ? 'A saved Drive Client ID override is active; its pairing with the backend-only secret is not yet verified.'
        : 'Server configuration is ready; an Admin must connect Google Drive before access can be verified.',
      'Connect Google Drive from Administrator Settings. A successful authorization verifies this Client ID and its matching GOOGLE_DRIVE_CLIENT_SECRET.',
    );
  }

  const user = await User.findById(context.userId).select('+googleDriveRefreshTokenEncrypted +googleDriveOAuthClientId');
  if (!user?.googleDriveRefreshTokenEncrypted) {
    return safeResult(
      'google_drive',
      user?.googleDriveReconnectRequired ? 'EXPIRED' : 'PENDING',
      true,
      user?.googleDriveReconnectRequired
        ? 'This Admin’s Google Drive authorization was revoked or expired.'
        : clientIdDiffersFromEnvironment
          ? 'A saved Drive Client ID override is active; its pairing with the backend-only secret is not yet verified.'
          : 'This Admin has not connected Google Drive.',
      'Connect or reconnect Google Drive from Administrator Settings. A successful authorization verifies this Client ID and its matching GOOGLE_DRIVE_CLIENT_SECRET.',
    );
  }
  if (user.googleDriveReconnectRequired || user.googleDriveOAuthClientId !== clientId) {
    return safeResult('google_drive', 'EXPIRED', true, 'This Admin’s Drive authorization was issued for a different OAuth client.', 'Reconnect Google Drive. The existing encrypted authorization is retained until reconnection.');
  }

  let refreshToken;
  try {
    refreshToken = decryptSecret(user.googleDriveRefreshTokenEncrypted);
  } catch {
    throw new ValidationFailure(
      'INVALID',
      'The stored Google Drive authorization cannot be decrypted.',
      'Check EVENT_QR_ENCRYPTION_KEY. If it was rotated, reconnect this Admin account.',
    );
  }

  const oauth = await driveOAuthClientFactory('drive');
  oauth.setCredentials({ refresh_token: refreshToken });
  const accessTokenResult = await timeout(
    oauth.getAccessToken(),
    'Google Drive authorization did not respond before the validation timeout.',
  );
  const accessToken = typeof accessTokenResult === 'string' ? accessTokenResult : accessTokenResult?.token;
  if (!accessToken) {
    throw new ValidationFailure(
      'EXPIRED',
      'Google did not issue an access token for this Admin’s Drive authorization.',
      'Reconnect Google Drive from Administrator Settings.',
    );
  }

  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q', DRIVE_HEALTH_QUERY);
  url.searchParams.set('spaces', 'drive');
  url.searchParams.set('fields', 'files(id)');
  url.searchParams.set('pageSize', '1');
  const response = await fetchWithTimeout(url, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (response.status === 401) {
    throw new ValidationFailure('EXPIRED', 'Google rejected the Drive access token.', 'Reconnect Google Drive from Administrator Settings.');
  }
  if (response.status === 403) {
    throw new ValidationFailure(
      'PERMISSION_DENIED',
      'Google accepted the Drive authorization but denied the safe report-metadata check.',
      'Enable the Google Drive API and reconnect the Admin account with the drive.file scope.',
    );
  }
  if (!response.ok) {
    throw new ValidationFailure(
      response.status >= 500 ? 'CONNECTION_ERROR' : 'INVALID',
      'Google Drive rejected the safe report-metadata check.',
      'Check Google Drive API availability and reconnect the Admin account if needed.',
    );
  }
  return safeResult(
    'google_drive',
    'VALID',
    true,
    'This Admin’s Drive authorization and app-created report access were verified without reading report contents.',
    'No action required.',
  );
}

function parseFirebaseServiceAccount() {
  if (!env.firebaseServiceAccountJson) return { status: 'NOT_CONFIGURED', message: 'Firebase service-account JSON is not configured.' };
  let credentials;
  try {
    credentials = JSON.parse(env.firebaseServiceAccountJson);
  } catch {
    return { status: 'INVALID', message: 'Firebase service-account JSON is not valid JSON.' };
  }
  const required = ['type', 'project_id', 'private_key_id', 'client_email', 'private_key', 'token_uri'];
  const missing = required.filter((field) => typeof credentials[field] !== 'string' || !credentials[field].trim());
  if (missing.length) return { status: 'INVALID', message: `Firebase service-account JSON is missing required fields: ${missing.join(', ')}.` };
  if (credentials.type !== 'service_account') {
    return { status: 'INVALID', message: 'Firebase credentials are not a service-account JSON document.' };
  }
  if (!/^https:\/\/oauth2\.googleapis\.com\/token$/.test(credentials.token_uri)) {
    return { status: 'INVALID', message: 'Firebase service-account token endpoint is not trusted.' };
  }
  if (!credentials.private_key.includes('-----BEGIN PRIVATE KEY-----')) {
    return { status: 'INVALID', message: 'Firebase service-account private key is malformed.' };
  }
  try {
    crypto.createPrivateKey(credentials.private_key);
  } catch {
    return { status: 'INVALID', message: 'Firebase service-account private key is malformed.' };
  }
  return { status: 'VALID', credentials };
}

async function validateFirebaseMessaging(context = {}) {
  const serviceAccount = parseFirebaseServiceAccount();
  if (serviceAccount.status !== 'VALID') {
    return safeResult('firebase_messaging', serviceAccount.status, false, serviceAccount.message, 'Set valid Firebase service-account JSON on the backend. Do not paste it into frontend or Administrator Settings.');
  }
  if (!env.fcmTokenEncryptionKey || env.fcmTokenEncryptionKey.length < 32) {
    return safeResult('firebase_messaging', 'NOT_CONFIGURED', false, 'FCM token encryption is not configured.', 'Set FCM_TOKEN_ENCRYPTION_KEY to a private value of at least 32 characters on the backend.');
  }
  let webStatus;
  if (Object.hasOwn(context, 'firebaseWebConfig')) {
    try {
      webStatus = {
        firebaseWebConfig: validateFirebaseWebConfig(context.firebaseWebConfig),
        firebaseWebConfigConfigured: true,
        firebaseWebConfigAvailable: true,
      };
    } catch (error) {
      return safeResult('firebase_messaging', 'INVALID', false, error.message, 'Correct the Firebase web configuration and validate it again. No configuration was saved.');
    }
  } else {
    webStatus = await firebaseWebConfigStatus();
    if (!webStatus.firebaseWebConfigAvailable) {
      throw new ValidationFailure('CONNECTION_ERROR', 'Firebase browser configuration could not be read.', 'Check the MongoDB connection and retry.');
    }
  }
  const webConfig = webStatus.firebaseWebConfig;
  let browserConfigurationUnavailable = false;
  if (!webStatus.firebaseWebConfigConfigured) {
    const storedConfig = await SystemSetting.findById(FIREBASE_WEB_CONFIG_SETTING).lean();
    if (storedConfig?.value) {
      return safeResult('firebase_messaging', 'INVALID', false, 'The saved Firebase web configuration is invalid.', 'Replace it with a valid Firebase web configuration and VAPID public key from the same project.');
    }
    browserConfigurationUnavailable = true;
  }
  if (!browserConfigurationUnavailable && webConfig.projectId !== serviceAccount.credentials.project_id) {
    return safeResult('firebase_messaging', 'INVALID', false, 'Firebase web configuration and service-account project IDs do not match.', 'Use browser configuration and a service account from the same Firebase project.');
  }

  const auth = firebaseAuthFactory(serviceAccount.credentials);
  const client = await timeout(auth.getClient(), 'Google service-account authentication timed out.');
  const tokenResult = await timeout(client.getAccessToken(), 'Google service-account authentication timed out.');
  const accessToken = typeof tokenResult === 'string' ? tokenResult : tokenResult?.token;
  if (!accessToken) throw new ValidationFailure('INVALID', 'Google did not issue an access token for the Firebase service account.', 'Check that the service-account key is active and belongs to the configured project.');
  const response = await fetchWithTimeout(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.credentials.project_id)}/messages:send`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        validate_only: true,
        message: {
          topic: 'attendance-health-check-no-subscribers',
          data: { healthCheck: 'true' },
        },
      }),
    },
  );
  if (response.status === 401) throw new ValidationFailure('EXPIRED', 'Google rejected the Firebase service-account access token.', 'Create or activate a valid service-account key and restart the backend.');
  if (response.status === 403) throw new ValidationFailure('PERMISSION_DENIED', 'The Firebase service account cannot validate messages for this FCM project.', 'Enable the Firebase Cloud Messaging API in the matching Firebase project and grant the service account FCM send permission.');
  if (response.status === 404) throw new ValidationFailure('INVALID', 'The FCM API could not find the configured Firebase project.', 'Confirm the matching project is an active Firebase project and that the Firebase Cloud Messaging API is enabled in that same Google Cloud project.');
  if (!response.ok) throw new ValidationFailure(response.status >= 500 ? 'CONNECTION_ERROR' : 'INVALID', 'The non-delivering FCM validation request was rejected.', 'Check FCM API availability and project configuration. No notification was sent.');
  if (browserConfigurationUnavailable) {
    return safeResult(
      'firebase_messaging',
      'PENDING',
      false,
      'Firebase service-account authentication and FCM API access were verified, but no Admin-saved browser configuration was available for project comparison.',
      'The browser may be using frontend VITE_FIREBASE_* defaults. Save that public web configuration in Administrator Settings to verify its project matches the backend service account. No notification was sent.',
    );
  }
  return safeResult('firebase_messaging', 'VALID', true, 'Firebase service-account authentication, FCM project access, and browser configuration were verified with a non-delivering request. No notification was sent.', 'No action required.');
}

export async function assertFirebaseMessagingReady() {
  try {
    const result = await validateFirebaseMessaging();
    if (result.status !== 'VALID') {
      throw new ValidationFailure(result.status, result.message, result.troubleshooting);
    }
  } catch (error) {
    const failure = validationFailure(error);
    throw Object.assign(new Error(failure.message), { status: 503 });
  }
}

async function validateRecaptcha(context = {}) {
  const status = await recaptchaStatus();
  if (!status.available) throw new ValidationFailure('CONNECTION_ERROR', 'reCAPTCHA settings could not be read.', 'Check the MongoDB connection and retry.');
  const isDraft = Object.hasOwn(context, 'siteKey');
  const siteKeyValue = isDraft ? context.siteKey : status.siteKey;
  const secretKey = await recaptchaSecret();
  if (isDraft && (typeof siteKeyValue !== 'string' || siteKeyValue.length > 512)) {
    return safeResult('recaptcha', 'INVALID', false, 'The reCAPTCHA site key must be a string no longer than 512 characters.', 'Enter a valid public reCAPTCHA site key. No configuration was saved.');
  }
  const siteKey = typeof siteKeyValue === 'string' && siteKeyValue.trim();
  if (siteKey && /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(siteKey)) {
    return safeResult(
      'recaptcha',
      'INVALID',
      false,
      'A Google OAuth Client ID is not a reCAPTCHA site key.',
      'Enter the site key from Google reCAPTCHA settings; OAuth Client IDs and reCAPTCHA keys are not interchangeable.',
    );
  }
  if (!secretKey) {
    return safeResult(
      'recaptcha',
      'NOT_CONFIGURED',
      false,
      'reCAPTCHA is missing its backend secret.',
      'Save a secret in Admin Settings or configure RECAPTCHA_SECRET_KEY in the backend environment.',
    );
  }
  if (isDraft && !siteKey) {
    return safeResult('recaptcha', 'NOT_CONFIGURED', false, 'The reCAPTCHA site key is empty.', 'Enter the public site key. A real login challenge is required to verify the key pair.');
  }
  if (!siteKey) {
    return safeResult(
      'recaptcha',
      'PENDING',
      false,
      'No Admin-saved reCAPTCHA site key is available for health verification; the frontend environment fallback may still be active.',
      'Use Validate on the active site key or complete a real login challenge. Secret presence alone does not verify the site-key/secret pair.',
    );
  }
  if (isDraft && siteKey.trim() !== status.siteKey.trim()) {
    return safeResult(
      'recaptcha',
      'PENDING',
      true,
      'The draft reCAPTCHA site key is present, but its pairing with the backend secret can only be verified with a real user-submitted CAPTCHA token.',
      'Save the site key and matching Admin secret (or update RECAPTCHA_SECRET_KEY), then complete a real login CAPTCHA challenge.',
    );
  }
  const verifiedAt = await readFlowVerification('recaptcha');
  if (verifiedAt) {
    return withTimes(
      safeResult(
        'recaptcha',
        'VALID',
        true,
        'The reCAPTCHA site-key/secret pair was verified with a real user-submitted token.',
        'No action required.',
      ),
      verifiedAt,
    );
  }
  return safeResult(
    'recaptcha',
    'PENDING',
    true,
    'The reCAPTCHA site key and backend secret are present, but their pairing has not been verified.',
    'Complete a real password login CAPTCHA challenge. Secret presence alone does not prove that the site key and active backend secret match.',
  );
}

async function validateSmtp() {
  const status = emailDeliveryStatus();
  if (!status.configured) {
    const invalidAuthPair = status.missing.includes('both SMTP_USER and SMTP_PASS, or neither');
    return safeResult(
      'smtp',
      invalidAuthPair ? 'INVALID' : 'NOT_CONFIGURED',
      false,
      invalidAuthPair ? 'SMTP authentication configuration is incomplete.' : `SMTP is missing ${status.missing.join(', ')}.`,
      'Set SMTP_HOST, a valid SMTP_PORT, SMTP_FROM, PUBLIC_APP_URL, and either both SMTP_USER/SMTP_PASS or neither.',
    );
  }
  try {
    await timeout(verifyEmailConnection(), 'SMTP verification timed out.');
  } catch (error) {
    throw validationFailure(error);
  }
  return safeResult('smtp', 'VALID', true, 'SMTP connection and authentication were verified without sending an email.', 'No action required.');
}

async function validateMongoDb() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw new ValidationFailure('CONNECTION_ERROR', 'MongoDB is not connected.', 'Start MongoDB and confirm MONGODB_URI, then restart the backend.');
  }
  try {
    await timeout(mongoose.connection.db.admin().ping(), 'MongoDB ping timed out.');
  } catch (error) {
    throw validationFailure(error);
  }
  return safeResult('mongodb', 'VALID', true, 'MongoDB connection and ping are healthy.', 'No action required.');
}

const defaultAdapters = Object.freeze({
  google_oauth: validateGoogleOAuth,
  google_calendar: validateGoogleCalendar,
  google_drive: validateGoogleDrive,
  firebase_messaging: validateFirebaseMessaging,
  recaptcha: validateRecaptcha,
  smtp: validateSmtp,
  mongodb: validateMongoDb,
});
let adapters = { ...defaultAdapters };
let oauthClientFactory = (clientId, clientSecret, redirectUri) => new OAuth2Client({
  clientId,
  clientSecret,
  redirectUri,
  transporterOptions: { timeout: REQUEST_TIMEOUT_MS },
});
let driveOAuthClientFactory = createGoogleOAuthClient;
let calendarIdProvider = () => env.googleCalendarId;
let firebaseAuthFactory = (credentials) => new GoogleAuth({
  credentials,
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  transporterOptions: { timeout: REQUEST_TIMEOUT_MS },
});

function cacheKey(provider, context) {
  return `${provider}:${['google_calendar', 'google_drive'].includes(provider) ? String(context.userId || '') : ''}`;
}

function flowVerificationSetting(provider) {
  return provider === 'recaptcha'
    ? 'integration_verified_recaptcha'
    : FLOW_VERIFICATION_SETTINGS[provider];
}

function advanceGeneration(key) {
  generations.set(key, (generations.get(key) || 0) + 1);
  pending.delete(key);
}

export function invalidateIntegrationStatus(provider, context = {}, { allUsers = false } = {}) {
  validateProvider(provider);
  if (allUsers && ['google_calendar', 'google_drive'].includes(provider)) {
    const prefix = `${provider}:`;
    const keys = new Set([
      ...cache.keys(),
      ...pending.keys(),
      ...generations.keys(),
    ]);
    for (const key of keys) {
      if (key.startsWith(prefix)) {
        advanceGeneration(key);
        cache.delete(key);
      }
    }
    return;
  }
  const key = cacheKey(provider, context);
  advanceGeneration(key);
  cache.delete(key);
}

function withTimes(result, checkedAt) {
  return {
    ...result,
    lastChecked: checkedAt.toISOString(),
    nextCheck: new Date(checkedAt.getTime() + CACHE_TTL_MS).toISOString(),
  };
}

function validateProvider(provider) {
  if (!PROVIDERS.includes(provider)) {
    throw Object.assign(new Error('Unknown integration provider.'), { status: 404 });
  }
}

const DRAFT_PROVIDERS = new Set([
  'google_oauth',
  'google_calendar',
  'google_drive',
  'firebase_messaging',
  'recaptcha',
  'map_tiles',
]);

function draftResult(provider, status, configured, message, troubleshooting) {
  return withTimes(safeResult(provider, status, configured, message, troubleshooting), new Date());
}

function onlyDraftFields(draft, allowedFields) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return false;
  return Object.keys(draft).every(field => allowedFields.includes(field));
}

export async function validateIntegrationDraft(provider, draft, context = {}) {
  if (!DRAFT_PROVIDERS.has(provider)) {
    throw Object.assign(new Error('Unknown editable integration provider.'), { status: 404 });
  }
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    return draftResult(provider, 'INVALID', false, 'A draft configuration object is required.', 'Correct the draft fields and validate again.');
  }

  let result;
  try {
    if (['google_oauth', 'google_calendar', 'google_drive'].includes(provider)) {
      if (!onlyDraftFields(draft, ['clientId', 'useEnvironmentDefault'])) {
        return draftResult(provider, 'INVALID', false, 'Only the Client ID or environment-default option is accepted.', 'Remove unsupported fields and validate again.');
      }
      const useEnvironmentDefault = draft.useEnvironmentDefault === true;
      if (draft.useEnvironmentDefault !== undefined && typeof draft.useEnvironmentDefault !== 'boolean') {
        return draftResult(provider, 'INVALID', false, 'useEnvironmentDefault must be a boolean.', 'Correct the draft fields and validate again.');
      }
      if (useEnvironmentDefault && Object.hasOwn(draft, 'clientId')) {
        return draftResult(provider, 'INVALID', false, 'Choose either a Client ID or the environment default.', 'Correct the draft fields and validate again.');
      }
      const environmentClientId = provider === 'google_oauth'
        ? env.googleSignInClientId
        : provider === 'google_calendar'
          ? env.googleCalendarClientId
          : env.googleDriveClientId;
      const clientId = useEnvironmentDefault ? environmentClientId : draft.clientId;
      if (typeof clientId !== 'string' || clientId.length > 512) {
        return draftResult(provider, 'INVALID', false, 'A Client ID string no longer than 512 characters is required.', 'Enter a valid web application Client ID and validate again.');
      }
      const validationContext = { ...context, draftClientId: clientId.trim() };
      if (provider === 'google_oauth') result = await validateGoogleOAuth(validationContext);
      else if (provider === 'google_calendar') result = await validateGoogleCalendar(validationContext);
      else result = await validateGoogleDrive(validationContext);
    } else if (provider === 'recaptcha') {
      if (!onlyDraftFields(draft, ['siteKey'])) {
        return draftResult(provider, 'INVALID', false, 'Only the reCAPTCHA site key can be validated here.', 'Remove unsupported fields and validate again.');
      }
      result = await validateRecaptcha({ ...context, siteKey: draft.siteKey });
    } else if (provider === 'firebase_messaging') {
      if (!onlyDraftFields(draft, ['firebaseWebConfig'])) {
        return draftResult(provider, 'INVALID', false, 'Only Firebase browser configuration can be validated here.', 'Remove unsupported fields and validate again.');
      }
      result = await validateFirebaseMessaging({ ...context, firebaseWebConfig: draft.firebaseWebConfig });
    } else {
      if (!onlyDraftFields(draft, ['tileProviderApiKey'])) {
        return draftResult(provider, 'INVALID', false, 'Only the tile-provider API key can be validated here.', 'Remove unsupported fields and validate again.');
      }
      if (typeof draft.tileProviderApiKey !== 'string' || draft.tileProviderApiKey.length > 4096) {
        return draftResult(provider, 'INVALID', false, 'The tile-provider API key must be a string no longer than 4096 characters.', 'Correct the draft key and validate again.');
      }
      result = safeResult(
        'map_tiles',
        'PENDING',
        Boolean(draft.tileProviderApiKey.trim()),
        'The draft was received, but the current OpenStreetMap tile layer does not use this key, so no provider validation is available.',
        'The key can be saved, but it will have no effect until a tile provider that accepts it is configured.',
      );
    }
  } catch (error) {
    const failure = validationFailure(error);
    result = safeResult(provider, failure.status, true, failure.message, failure.troubleshooting);
  }

  return withTimes(result, new Date());
}

export async function validateIntegration(provider, context = {}, options = {}) {
  validateProvider(provider);
  const key = cacheKey(provider, context);
  const now = Date.now();
  let cached = cache.get(key);
  if (cached?.verifiedByFlow) {
    const fingerprint = await flowVerificationFingerprint(provider);
    if (!fingerprint || fingerprint !== cached.verificationFingerprint) {
      cache.delete(key);
      cached = null;
    }
  }
  if (!options.force && cached && (cached.verifiedByFlow || now < cached.expiresAt)) return cached.result;
  if (pending.has(key)) return pending.get(key);
  if (options.force && now - (lastStarted.get(key) || 0) < VALIDATION_COOLDOWN_MS && cached) {
    return cached.result;
  }

  const generation = generations.get(key) || 0;
  lastStarted.set(key, now);
  const run = (async () => {
    let result;
    try {
      result = await adapters[provider](context);
    } catch (error) {
      const failure = validationFailure(error);
      result = safeResult(provider, failure.status, true, failure.message, failure.troubleshooting);
    }
    const current = cache.get(key);
    let verifiedByFlow = current?.verifiedByFlow === true;
    let verificationFingerprint = current?.verificationFingerprint || null;
    if (
      result.status === 'VALID'
      && REAL_FLOW_PROVIDERS.has(provider)
      && await readFlowVerification(provider)
    ) {
      verificationFingerprint = await flowVerificationFingerprint(provider);
      verifiedByFlow = Boolean(verificationFingerprint);
    }
    if (result.status === 'PENDING' && current?.verifiedByFlow) {
      const fingerprint = await flowVerificationFingerprint(provider);
      if (fingerprint && fingerprint === current.verificationFingerprint) {
        result = current.result;
      } else {
        verifiedByFlow = false;
        verificationFingerprint = null;
      }
    }
    const timestamped = result.lastChecked ? result : withTimes(result, new Date());
    if (result.status !== 'VALID') verifiedByFlow = false;
    if ((generations.get(key) || 0) === generation) {
      cache.set(key, {
        result: timestamped,
        expiresAt: verifiedByFlow ? Number.POSITIVE_INFINITY : Date.now() + CACHE_TTL_MS,
        verifiedByFlow,
        verificationFingerprint,
      });
    }
    return timestamped;
  })().finally(() => {
    if (pending.get(key) === run) pending.delete(key);
  });
  pending.set(key, run);
  return run;
}

export async function validateAllIntegrations(context = {}, options = {}) {
  return Promise.all(PROVIDERS.map((provider) => validateIntegration(provider, context, options)));
}

export async function getIntegrationStatus(provider, context = {}) {
  return validateIntegration(provider, context);
}

export async function getIntegrationStatuses(context = {}) {
  return validateAllIntegrations(context);
}

export async function recordIntegrationValidation(provider, {
  status,
  configured = true,
  message,
  troubleshooting = 'No action required.',
  userId,
} = {}) {
  validateProvider(provider);
  if (!INTEGRATION_STATUSES.includes(status) || typeof message !== 'string') return;
  const checkedAt = new Date();
  const flowFingerprint = REAL_FLOW_PROVIDERS.has(provider)
    ? await persistFlowVerification(provider, status, checkedAt)
    : null;
  const result = withTimes(
    safeResult(provider, status, configured, message, troubleshooting),
    checkedAt,
  );
  const key = cacheKey(provider, { userId });
  advanceGeneration(key);
  const verifiedByFlow = REAL_FLOW_PROVIDERS.has(provider)
    && status === 'VALID'
    && Boolean(flowFingerprint);
  cache.set(key, {
    result,
    expiresAt: verifiedByFlow ? Number.POSITIVE_INFINITY : checkedAt.getTime() + CACHE_TTL_MS,
    verifiedByFlow,
    verificationFingerprint: flowFingerprint,
  });
}

export function __setIntegrationValidationAdaptersForTests(overrides = {}) {
  adapters = { ...defaultAdapters, ...overrides };
}

export function __setIntegrationValidationProviderFactoriesForTests(factories = {}) {
  oauthClientFactory = factories.oauthClientFactory || oauthClientFactory;
  driveOAuthClientFactory = factories.driveOAuthClientFactory || driveOAuthClientFactory;
  calendarIdProvider = factories.calendarIdProvider || calendarIdProvider;
  firebaseAuthFactory = factories.firebaseAuthFactory || firebaseAuthFactory;
}

export function __resetIntegrationValidationForTests() {
  adapters = { ...defaultAdapters };
  oauthClientFactory = (clientId, clientSecret, redirectUri) => new OAuth2Client({
    clientId,
    clientSecret,
    redirectUri,
    transporterOptions: { timeout: REQUEST_TIMEOUT_MS },
  });
  driveOAuthClientFactory = createGoogleOAuthClient;
  calendarIdProvider = () => env.googleCalendarId;
  firebaseAuthFactory = (credentials) => new GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    transporterOptions: { timeout: REQUEST_TIMEOUT_MS },
  });
  cache.clear();
  pending.clear();
  lastStarted.clear();
  generations.clear();
}
