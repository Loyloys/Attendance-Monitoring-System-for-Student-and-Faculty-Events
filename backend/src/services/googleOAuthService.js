import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { isSecretStorageConfigured } from '../utils/secretBox.js';
import { googleClientIdStatus } from './systemSettingsService.js';

export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
// These paths are frozen because deployed Google OAuth clients have them registered as redirect URIs.
export const GOOGLE_DRIVE_OAUTH_CALLBACK_PATH = '/api/auth/google/drive/callback/';
export const GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH = '/api/auth/google/calendar/callback/';
const OAUTH_REQUEST_TIMEOUT_MS = 8_000;

function validRedirectUri(value, callbackPath) {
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

const PURPOSE_CONFIG = Object.freeze({
  drive: Object.freeze({
    clientIdStatus: () => googleClientIdStatus('drive'),
    environmentClientId: () => env.googleDriveClientId,
    clientSecret: () => env.googleDriveClientSecret,
    redirectUri: () => env.googleDriveRedirectUri,
    callbackPath: GOOGLE_DRIVE_OAUTH_CALLBACK_PATH,
    scope: GOOGLE_DRIVE_SCOPE,
    label: 'Google Drive',
    variablePrefix: 'GOOGLE_DRIVE',
  }),
  calendar: Object.freeze({
    clientIdStatus: () => googleClientIdStatus('calendar'),
    environmentClientId: () => env.googleCalendarClientId,
    clientSecret: () => env.googleCalendarClientSecret,
    redirectUri: () => env.googleCalendarRedirectUri,
    callbackPath: GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH,
    scope: GOOGLE_CALENDAR_SCOPE,
    label: 'Google Calendar',
    variablePrefix: 'GOOGLE_CALENDAR',
  }),
});

function purposeConfiguration(purpose) {
  if (!Object.hasOwn(PURPOSE_CONFIG, purpose)) {
    throw new AppError(400, 'A valid Google OAuth integration is required.');
  }
  const config = PURPOSE_CONFIG[purpose];
  return config;
}

export async function googleOAuthConfiguration(purpose) {
  const config = purposeConfiguration(purpose);
  const clientIdStatus = await config.clientIdStatus();
  const clientId = clientIdStatus.clientId;
  const clientSecret = config.clientSecret();
  const redirectUri = config.redirectUri();
  const missing = [];
  if (!clientIdStatus.available) missing.push(`Google ${config.label} Client ID setting is unavailable`);
  else if (!clientId) missing.push(`${config.variablePrefix}_CLIENT_ID`);
  else if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    missing.push(`${config.variablePrefix}_CLIENT_ID is invalid`);
  }
  if (!clientSecret) missing.push(`${config.variablePrefix}_CLIENT_SECRET`);
  if (!redirectUri) missing.push(`${config.variablePrefix}_REDIRECT_URI`);
  else if (!validRedirectUri(redirectUri, config.callbackPath)) {
    missing.push(`${config.variablePrefix}_REDIRECT_URI must be an absolute URL matching ${config.callbackPath}${env.isProduction ? ' and use HTTPS' : ''}`);
  }
  if (!isSecretStorageConfigured()) missing.push('EVENT_QR_ENCRYPTION_KEY');
  return {
    clientId,
    clientIdOverridden: clientIdStatus.overridden,
    clientIdDiffersFromEnvironment: clientId !== config.environmentClientId(),
    redirectUri,
    callbackPath: config.callbackPath,
    missing,
  };
}

let oauthClientFactory = (clientId, clientSecret, redirectUri) => new OAuth2Client({
  clientId,
  clientSecret,
  redirectUri,
  transporterOptions: { timeout: OAUTH_REQUEST_TIMEOUT_MS },
});

export async function createGoogleOAuthClient(purpose) {
  const config = purposeConfiguration(purpose);
  const { clientId, redirectUri, missing } = await googleOAuthConfiguration(purpose);
  if (missing.length) {
    throw new AppError(503, `${config.label} is not configured on this server yet.`);
  }
  return oauthClientFactory(clientId, config.clientSecret(), redirectUri);
}

export async function beginGoogleAuthorization(request, purpose) {
  const config = purposeConfiguration(purpose);
  const oauth = await createGoogleOAuthClient(purpose);
  const state = crypto.randomBytes(32).toString('base64url');
  request.session.googleAuthorizationStates ||= {};
  request.session.googleAuthorizationStates[state] = purpose;
  return oauth.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [config.scope],
    state,
  });
}

export function googleAuthorizationPurpose(request, state) {
  if (typeof state !== 'string') return null;
  return request.session?.googleAuthorizationStates?.[state]
    || (request.session?.googleCalendarState === state ? 'calendar' : null);
}

export async function completeGoogleAuthorization(request, code, state, expectedPurpose) {
  const purpose = googleAuthorizationPurpose(request, state);
  if (!purpose || purpose !== expectedPurpose) {
    const name = expectedPurpose === 'drive' ? 'Google Drive' : 'Google Calendar';
    throw new AppError(400, `The ${name} authorization session is invalid or expired.`);
  }
  if (request.session.googleAuthorizationStates) delete request.session.googleAuthorizationStates[state];
  if (expectedPurpose === 'calendar' && request.session.googleCalendarState === state) {
    delete request.session.googleCalendarState;
  }
  if (!code) {
    const name = expectedPurpose === 'drive' ? 'Google Drive' : 'Google Calendar';
    throw new AppError(400, `${name} authorization was not completed.`);
  }
  const oauth = await createGoogleOAuthClient(expectedPurpose);
  const { tokens } = await oauth.getToken(code);
  const { clientId } = await googleOAuthConfiguration(expectedPurpose);
  return { oauth, tokens, clientId };
}

const GOOGLE_OAUTH_FAILURE_CODES = new Set([
  'access_denied',
  'redirect_uri_mismatch',
  'invalid_client',
  'unauthorized_client',
  'invalid_grant',
]);

export function googleOAuthFailureReason(error, providerError) {
  const providerFailure = [providerError, error?.response?.data?.error, error?.code]
    .find((value) => typeof value === 'string' && GOOGLE_OAUTH_FAILURE_CODES.has(value));
  if (providerFailure === 'access_denied') return 'access_denied';
  if (providerFailure === 'redirect_uri_mismatch') return 'redirect_uri_mismatch';
  if (providerFailure === 'invalid_client' || providerFailure === 'unauthorized_client') return 'client_configuration';
  if (providerFailure === 'invalid_grant') return 'authorization_code';

  if (/authorization session is invalid or expired/i.test(error?.message || '')) return 'session_expired';
  if (/did not provide a Calendar refresh credential/i.test(error?.message || '')) return 'refresh_token_missing';
  if (/Admin session has expired/i.test(error?.message || '')) return 'admin_session';
  if (/authorization was not completed/i.test(error?.message || '')) return 'provider_rejected';
  return 'unknown';
}

export function __setGoogleOAuthClientFactoryForTest(factory) {
  oauthClientFactory = factory;
}

export function __resetGoogleOAuthClientFactoryForTest() {
  oauthClientFactory = (clientId, clientSecret, redirectUri) => new OAuth2Client({
    clientId,
    clientSecret,
    redirectUri,
    transporterOptions: { timeout: OAUTH_REQUEST_TIMEOUT_MS },
  });
}
