import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { isSecretStorageConfigured } from '../utils/secretBox.js';
import {
  googleClientIdStatus,
  googleClientSecret,
  googleClientSecretStatus,
} from './systemSettingsService.js';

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
    clientSecret: () => googleClientSecret('drive'),
    redirectUri: () => env.googleDriveRedirectUri,
    callbackPath: GOOGLE_DRIVE_OAUTH_CALLBACK_PATH,
    scope: GOOGLE_DRIVE_SCOPE,
    label: 'Google Drive',
    variablePrefix: 'GOOGLE_DRIVE',
  }),
  calendar: Object.freeze({
    clientIdStatus: () => googleClientIdStatus('calendar'),
    environmentClientId: () => env.googleCalendarClientId,
    clientSecret: () => googleClientSecret('calendar'),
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
  const secretStatus = await googleClientSecretStatus(purpose);
  const redirectUri = config.redirectUri();
  const missing = [];
  if (!clientIdStatus.available) missing.push(`Google ${config.label} Client ID setting is unavailable`);
  else if (!clientId) missing.push(`${config.variablePrefix}_CLIENT_ID`);
  else if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    missing.push(`${config.variablePrefix}_CLIENT_ID is invalid`);
  }
  if (!secretStatus.configured) {
    missing.push(secretStatus.storageError
      ? 'EVENT_QR_ENCRYPTION_KEY (saved client secret could not be decrypted)'
      : `${config.variablePrefix}_CLIENT_SECRET`);
  }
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
    ...(secretStatus.storageError ? { credentialStorageError: true } : {}),
    missing,
  };
}

export async function googleOAuthClientSecret(purpose) {
  const config = purposeConfiguration(purpose);
  return (await config.clientSecret()).secret;
}

let oauthClientFactory = (clientId, clientSecret, redirectUri) => new OAuth2Client({
  clientId,
  clientSecret,
  redirectUri,
  transporterOptions: { timeout: OAUTH_REQUEST_TIMEOUT_MS },
});

export async function createGoogleOAuthClient(purpose) {
  const config = purposeConfiguration(purpose);
  const { clientId, redirectUri, missing, credentialStorageError } = await googleOAuthConfiguration(purpose);
  if (missing.length) {
    if (credentialStorageError) {
      throw new AppError(503, 'Stored credential is malformed or could not be decrypted.');
    }
    throw new AppError(503, `${config.label} is not configured on this server yet.`);
  }
  const { secret: clientSecret } = await config.clientSecret();
  return oauthClientFactory(clientId, clientSecret, redirectUri);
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
  'invalid_request',
  'invalid_scope',
]);

const GOOGLE_CREDENTIAL_VERIFICATION_MESSAGES = Object.freeze({
  accepted: 'Google accepted the client ID and secret. Google checks the redirect URI only when reconnecting.',
  rejected: 'Google rejected this client ID and secret: they do not belong to the same OAuth client.',
  unreachable: 'This server could not reach Google to verify the client credentials. Retry later.',
  unverified: 'Google did not confirm whether these client credentials are valid. Check the OAuth configuration and retry.',
  not_configured: 'The integration is not fully configured. Set the missing server settings before verifying.',
});

const NETWORK_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ABORT_ERR',
]);

function isNetworkError(error) {
  return error?.name === 'AbortError'
    || error?.cause?.name === 'AbortError'
    || NETWORK_ERROR_CODES.has(error?.code)
    || NETWORK_ERROR_CODES.has(error?.cause?.code)
    || /timed?\s*out|timeout/i.test(error?.message || '');
}

export function googleOAuthFailureReason(error, providerError) {
  const providerFailure = [providerError, error?.response?.data?.error, error?.code]
    .find((value) => typeof value === 'string' && GOOGLE_OAUTH_FAILURE_CODES.has(value));
  if (providerFailure === 'access_denied') return 'access_denied';
  if (providerFailure === 'redirect_uri_mismatch') return 'redirect_uri_mismatch';
  if (
    providerFailure === 'invalid_client'
    || providerFailure === 'unauthorized_client'
    || providerFailure === 'invalid_request'
  ) return 'client_configuration';
  if (providerFailure === 'invalid_scope') return 'provider_rejected';
  if (providerFailure === 'invalid_grant') return 'authorization_code';

  const message = error?.message || '';
  if (/stored credential is malformed|could not be decrypted|unable to authenticate data|encryption.{0,40}not configured|EVENT_QR_ENCRYPTION_KEY.*(?:not configured|must be configured)/i.test(message)) {
    return 'storage_error';
  }
  if (/is not configured on this server/i.test(message)) return 'server_configuration';
  if (/only an Admin can connect|Admin session has expired/i.test(message)) return 'admin_session';
  if (/authorization session is invalid or expired/i.test(message)) return 'session_expired';
  if (/did not provide a (?:Calendar|Drive) refresh credential/i.test(message)) return 'refresh_token_missing';
  if (/authorization was not completed/i.test(message)) return 'provider_rejected';
  if (isNetworkError(error)) return 'network';
  return 'unknown';
}

export async function verifyGoogleCredentials(provider) {
  purposeConfiguration(provider);
  const { clientId, redirectUri, missing } = await googleOAuthConfiguration(provider);
  if (missing.length) {
    return {
      outcome: 'not_configured',
      message: GOOGLE_CREDENTIAL_VERIFICATION_MESSAGES.not_configured,
      missing,
    };
  }

  const clientSecret = await googleOAuthClientSecret(provider);
  try {
    const oauth = oauthClientFactory(clientId, clientSecret, redirectUri);
    await oauth.getToken('credential-check-not-a-real-code');
    return {
      outcome: 'unverified',
      message: GOOGLE_CREDENTIAL_VERIFICATION_MESSAGES.unverified,
    };
  } catch (error) {
    const providerFailure = [error?.response?.data?.error, error?.code]
      .find((value) => typeof value === 'string');
    const outcome = providerFailure === 'invalid_grant'
      ? 'accepted'
      : providerFailure === 'invalid_client' || providerFailure === 'unauthorized_client'
        ? 'rejected'
        : isNetworkError(error)
          ? 'unreachable'
          : 'unverified';
    return {
      outcome,
      message: GOOGLE_CREDENTIAL_VERIFICATION_MESSAGES[outcome],
    };
  }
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
