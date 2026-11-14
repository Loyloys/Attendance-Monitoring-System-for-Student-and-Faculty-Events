import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { env } from '../config/env.js';
import { SystemSetting, User } from '../models/index.js';
import { decryptSecret, isSecretStorageConfigured } from '../utils/secretBox.js';
import { emailDeliveryStatus, verifyEmailConnection } from './emailService.js';
import {
  firebaseWebConfigStatus,
  FIREBASE_WEB_CONFIG_SETTING,
  googleClientIdStatus,
  googleOAuthStatus,
  recaptchaStatus,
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
const PROVIDERS = Object.freeze([
  'google_oauth',
  'google_calendar',
  'firebase_messaging',
  'recaptcha',
  'smtp',
  'mongodb',
]);
const cache = new Map();
const pending = new Map();
const lastStarted = new Map();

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

function safeResult(provider, status, configured, message, troubleshooting) {
  return { provider, status, configured, message, troubleshooting };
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

async function validateGoogleOAuth() {
  const { clientId, available } = await googleClientIdStatus();
  if (!available) throw new ValidationFailure('CONNECTION_ERROR', 'Google OAuth settings could not be read.', 'Check the MongoDB connection and retry.');
  if (!clientId) return safeResult('google_oauth', 'NOT_CONFIGURED', false, 'A Google OAuth Client ID is not configured.', 'Set a web Client ID in Administrator Settings or GOOGLE_CLIENT_ID on the backend.');
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    return safeResult('google_oauth', 'INVALID', false, 'The configured Google OAuth Client ID has an invalid format.', 'Use the web application Client ID from the intended Google Cloud project.');
  }
  const setting = await googleOAuthStatus();
  if (!setting.available) throw new ValidationFailure('CONNECTION_ERROR', 'Google OAuth settings could not be read.', 'Check the MongoDB connection and retry.');
  return safeResult(
    'google_oauth',
    'PENDING',
    true,
    `Client ID configuration is ready; administrator sign-in is ${setting.enabled ? 'enabled' : 'disabled'}. OAuth can only be verified when Google submits a real ID token.`,
    'Sign in with Google to exercise the existing signature, audience, issuer, expiration, and nonce checks. A valid-looking Client ID alone does not prove sign-in works.',
  );
}

async function validateGoogleCalendar(context = {}) {
  const { clientId, available } = await googleClientIdStatus();
  if (!available) throw new ValidationFailure('CONNECTION_ERROR', 'Google OAuth settings could not be read.', 'Check the MongoDB connection and retry.');
  const missing = [];
  if (!clientId) missing.push('Google Client ID');
  if (!env.googleClientSecret) missing.push('Google Client Secret');
  if (!env.googleCalendarRedirectUri) missing.push('Calendar redirect URI');
  if (!isSecretStorageConfigured()) missing.push('EVENT_QR_ENCRYPTION_KEY');
  if (missing.length) {
    return safeResult('google_calendar', 'NOT_CONFIGURED', false, `Google Calendar is missing ${missing.join(', ')}.`, 'Configure the listed backend values. The redirect URI must exactly match the Google Cloud OAuth client.');
  }
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    return safeResult('google_calendar', 'INVALID', false, 'The shared Google OAuth Client ID has an invalid format.', 'Use the web application Client ID paired with the server-side client secret.');
  }
  let redirect;
  try {
    redirect = new URL(env.googleCalendarRedirectUri);
  } catch {
    return safeResult('google_calendar', 'INVALID', false, 'The Calendar redirect URI is invalid.', 'Set GOOGLE_CALENDAR_REDIRECT_URI to an absolute registered callback URL.');
  }
  if (!['http:', 'https:'].includes(redirect.protocol) || (env.isProduction && redirect.protocol !== 'https:')) {
    return safeResult('google_calendar', 'INVALID', false, 'The Calendar redirect URI must use HTTP locally or HTTPS in production.', 'Register the exact callback URI in the Google Cloud OAuth client.');
  }
  if (
    redirect.pathname !== '/api/auth/google/calendar/callback/'
    || redirect.username
    || redirect.password
    || redirect.search
    || redirect.hash
  ) {
    return safeResult('google_calendar', 'INVALID', false, 'The Calendar redirect URI does not match this application callback.', 'Set GOOGLE_CALENDAR_REDIRECT_URI to the exact /api/auth/google/calendar/callback/ URL registered in Google Cloud.');
  }

  if (!context.userId) {
    return safeResult('google_calendar', 'PENDING', true, 'Server configuration is ready; connect an administrator Google account to verify access.', 'Connect Calendar from Administrator Settings to test the stored refresh authorization.');
  }
  const user = await User.findById(context.userId).select('+googleCalendarRefreshTokenEncrypted');
  if (!user?.googleCalendarRefreshTokenEncrypted) {
    return safeResult('google_calendar', 'PENDING', true, 'Server configuration is ready, but this administrator has not connected Google Calendar.', 'Use Connect Google Calendar in Administrator Settings.');
  }

  let refreshToken;
  try {
    refreshToken = decryptSecret(user.googleCalendarRefreshTokenEncrypted);
  } catch {
    throw new ValidationFailure('INVALID', 'The stored Calendar authorization cannot be decrypted.', 'Check EVENT_QR_ENCRYPTION_KEY. If it was rotated, reconnect this administrator account.');
  }
  const oauth = oauthClientFactory(clientId, env.googleClientSecret, env.googleCalendarRedirectUri);
  oauth.setCredentials({ refresh_token: refreshToken });
  const accessTokenResult = await timeout(oauth.getAccessToken(), 'Google OAuth did not respond before the validation timeout.');
  const accessToken = typeof accessTokenResult === 'string' ? accessTokenResult : accessTokenResult?.token;
  if (!accessToken) throw new ValidationFailure('EXPIRED', 'Google did not issue an access token for the stored Calendar authorization.', 'Reconnect Google Calendar from Administrator Settings.');

  const url = new URL(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(env.googleCalendarId)}/events`,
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

async function validateFirebaseMessaging() {
  const serviceAccount = parseFirebaseServiceAccount();
  if (serviceAccount.status !== 'VALID') {
    return safeResult('firebase_messaging', serviceAccount.status, false, serviceAccount.message, 'Set valid Firebase service-account JSON on the backend. Do not paste it into frontend or Administrator Settings.');
  }
  if (!env.fcmTokenEncryptionKey || env.fcmTokenEncryptionKey.length < 32) {
    return safeResult('firebase_messaging', 'NOT_CONFIGURED', false, 'FCM token encryption is not configured.', 'Set FCM_TOKEN_ENCRYPTION_KEY to a private value of at least 32 characters on the backend.');
  }
  const webStatus = await firebaseWebConfigStatus();
  if (!webStatus.firebaseWebConfigAvailable) {
    throw new ValidationFailure('CONNECTION_ERROR', 'Firebase browser configuration could not be read.', 'Check the MongoDB connection and retry.');
  }
  const webConfig = webStatus.firebaseWebConfig;
  if (!webStatus.firebaseWebConfigConfigured) {
    const storedConfig = await SystemSetting.findById(FIREBASE_WEB_CONFIG_SETTING).lean();
    if (storedConfig?.value) {
      return safeResult('firebase_messaging', 'INVALID', false, 'The saved Firebase web configuration is invalid.', 'Replace it with a valid Firebase web configuration and VAPID public key from the same project.');
    }
    return safeResult('firebase_messaging', 'NOT_CONFIGURED', false, 'Backend credentials are present, but Firebase web configuration or VAPID key is missing.', 'Save a valid Firebase web configuration with VAPID public key in Administrator Settings or configure the frontend VITE_FIREBASE_* values.');
  }
  if (webConfig.projectId !== serviceAccount.credentials.project_id) {
    return safeResult('firebase_messaging', 'INVALID', false, 'Firebase web configuration and service-account project IDs do not match.', 'Use browser configuration and a service account from the same Firebase project.');
  }

  const auth = firebaseAuthFactory(serviceAccount.credentials);
  const client = await timeout(auth.getClient(), 'Google service-account authentication timed out.');
  const tokenResult = await timeout(client.getAccessToken(), 'Google service-account authentication timed out.');
  const accessToken = typeof tokenResult === 'string' ? tokenResult : tokenResult?.token;
  if (!accessToken) throw new ValidationFailure('INVALID', 'Google did not issue an access token for the Firebase service account.', 'Check that the service-account key is active and belongs to the configured project.');
  const response = await fetchWithTimeout(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.credentials.project_id)}`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  );
  if (response.status === 401) throw new ValidationFailure('EXPIRED', 'Google rejected the Firebase service-account access token.', 'Create or activate a valid service-account key and restart the backend.');
  if (response.status === 403) throw new ValidationFailure('PERMISSION_DENIED', 'The Firebase service account cannot access the FCM project.', 'Enable the Firebase Cloud Messaging API and grant required project permissions.');
  if (response.status === 404) throw new ValidationFailure('INVALID', 'The Firebase project was not found by the FCM API.', 'Check the project ID and enable the Firebase Cloud Messaging API.');
  if (!response.ok) throw new ValidationFailure(response.status >= 500 ? 'CONNECTION_ERROR' : 'INVALID', 'The FCM read-only project access check failed.', 'Check FCM API availability and project configuration.');
  return safeResult('firebase_messaging', 'VALID', true, 'Firebase service-account authentication, project access, and browser configuration were verified. No notification was sent.', 'No action required.');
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

async function validateRecaptcha() {
  const status = await recaptchaStatus();
  if (!status.available) throw new ValidationFailure('CONNECTION_ERROR', 'reCAPTCHA settings could not be read.', 'Check the MongoDB connection and retry.');
  const siteKey = typeof status.siteKey === 'string' && status.siteKey.trim();
  const secretKey = process.env.RECAPTCHA_SECRET_KEY?.trim();
  if (!siteKey || !secretKey) {
    const missing = [!siteKey && 'public site key', !secretKey && 'backend secret key'].filter(Boolean);
    return safeResult('recaptcha', 'NOT_CONFIGURED', false, `reCAPTCHA is missing its ${missing.join(' and ')}.`, 'Configure the public site key in Administrator Settings and RECAPTCHA_SECRET_KEY on the backend.');
  }
  return safeResult(
    'recaptcha',
    'PENDING',
    true,
    'Site and secret keys are configured; Google verification is performed on each real login token.',
    'A health check cannot safely prove the secret with a fake token. Submit a real login CAPTCHA token to verify the integration.',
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
  firebase_messaging: validateFirebaseMessaging,
  recaptcha: validateRecaptcha,
  smtp: validateSmtp,
  mongodb: validateMongoDb,
});
let adapters = { ...defaultAdapters };
let oauthClientFactory = (clientId, clientSecret, redirectUri) => new OAuth2Client(clientId, clientSecret, redirectUri);
let firebaseAuthFactory = (credentials) => new GoogleAuth({
  credentials,
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
});

function cacheKey(provider, context) {
  return `${provider}:${provider === 'google_calendar' ? String(context.userId || '') : ''}`;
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

export async function validateIntegration(provider, context = {}, options = {}) {
  validateProvider(provider);
  const key = cacheKey(provider, context);
  const now = Date.now();
  const cached = cache.get(key);
  if (!options.force && cached && now < cached.expiresAt) return cached.result;
  if (pending.has(key)) return pending.get(key);
  if (options.force && now - (lastStarted.get(key) || 0) < VALIDATION_COOLDOWN_MS && cached) {
    return cached.result;
  }

  lastStarted.set(key, now);
  const run = (async () => {
    let result;
    try {
      result = await adapters[provider](context);
    } catch (error) {
      const failure = validationFailure(error);
      result = safeResult(provider, failure.status, true, failure.message, failure.troubleshooting);
    }
    const timestamped = withTimes(result, new Date());
    cache.set(key, { result: timestamped, expiresAt: Date.now() + CACHE_TTL_MS });
    return timestamped;
  })().finally(() => pending.delete(key));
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

export function recordIntegrationValidation(provider, {
  status,
  configured = true,
  message,
  troubleshooting = 'No action required.',
  userId,
} = {}) {
  validateProvider(provider);
  if (!INTEGRATION_STATUSES.includes(status) || typeof message !== 'string') return;
  const checkedAt = new Date();
  const result = withTimes(
    safeResult(provider, status, configured, message, troubleshooting),
    checkedAt,
  );
  const key = cacheKey(provider, { userId });
  cache.set(key, { result, expiresAt: checkedAt.getTime() + CACHE_TTL_MS });
}

export function __setIntegrationValidationAdaptersForTests(overrides = {}) {
  adapters = { ...defaultAdapters, ...overrides };
}

export function __setIntegrationValidationProviderFactoriesForTests(factories = {}) {
  oauthClientFactory = factories.oauthClientFactory || oauthClientFactory;
  firebaseAuthFactory = factories.firebaseAuthFactory || firebaseAuthFactory;
}

export function __resetIntegrationValidationForTests() {
  adapters = { ...defaultAdapters };
  oauthClientFactory = (clientId, clientSecret, redirectUri) => new OAuth2Client(clientId, clientSecret, redirectUri);
  firebaseAuthFactory = (credentials) => new GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  });
  cache.clear();
  pending.clear();
  lastStarted.clear();
}
