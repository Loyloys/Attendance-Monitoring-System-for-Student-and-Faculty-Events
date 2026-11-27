import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const CALLBACK_URL_DRIVE = 'http://localhost:8000/api/auth/google/drive/callback/';
const CALLBACK_URL_CALENDAR = 'http://localhost:8000/api/auth/google/calendar/callback/';
const SIGN_IN_CLIENT_ID = '1234567890-signin.apps.googleusercontent.com';
const DRIVE_CLIENT_ID = '9876543210-drive.apps.googleusercontent.com';
const CALENDAR_CLIENT_ID = '2468013579-calendar.apps.googleusercontent.com';
const DRIVE_CLIENT_SECRET = 'test-drive-only-oauth-client-secret';
const CALENDAR_CLIENT_SECRET = 'test-calendar-only-oauth-client-secret';

process.env.NODE_ENV = 'test';
process.env.GOOGLE_ACCESS_POLICY = 'open';
process.env.CUSTOM_GOOGLE_CLIENT_ID = SIGN_IN_CLIENT_ID;
process.env.GOOGLE_CLIENT_ID = '5555555555-legacy-shared.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'test-legacy-shared-secret';
process.env.GOOGLE_DRIVE_CLIENT_ID = DRIVE_CLIENT_ID;
process.env.GOOGLE_DRIVE_CLIENT_SECRET = DRIVE_CLIENT_SECRET;
process.env.GOOGLE_DRIVE_REDIRECT_URI = CALLBACK_URL_DRIVE;
process.env.GOOGLE_CALENDAR_CLIENT_ID = CALENDAR_CLIENT_ID;
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = CALENDAR_CLIENT_SECRET;
process.env.GOOGLE_CALENDAR_REDIRECT_URI = CALLBACK_URL_CALENDAR;
process.env.EVENT_QR_ENCRYPTION_KEY = 'test-only-event-qr-encryption-key-0123456789abcdef';

const { SystemSetting } = await import('../src/models/index.js');
const {
  __resetGoogleTokenVerifier,
  __setGoogleTokenVerifier,
  verifyGoogleCredential,
} = await import('../src/services/googleAuthService.js');
const { googleSignInClientIdStatus } = await import('../src/services/systemSettingsService.js');
const {
  __resetGoogleOAuthClientFactoryForTest,
  __setGoogleOAuthClientFactoryForTest,
  beginGoogleAuthorization,
  completeGoogleAuthorization,
  googleAuthorizationPurpose,
  googleOAuthFailureReason,
  googleOAuthConfiguration,
} = await import('../src/services/googleOAuthService.js');

test('Google OAuth callback failures are reduced to safe diagnostic categories', () => {
  assert.equal(googleOAuthFailureReason({ response: { data: { error: 'invalid_client' } } }), 'client_configuration');
  assert.equal(googleOAuthFailureReason(null, 'redirect_uri_mismatch'), 'redirect_uri_mismatch');
  assert.equal(googleOAuthFailureReason(new Error('The Google Calendar authorization session is invalid or expired.')), 'session_expired');
  assert.equal(googleOAuthFailureReason(new Error('provider response includes sensitive details')), 'unknown');
});

test('Google Sign-in verifies ID tokens against CUSTOM_GOOGLE_CLIENT_ID only', async (t) => {
  t.mock.method(SystemSetting, 'findByIdAndUpdate', async () => ({}));
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const audiences = [];
  const nowSeconds = Math.floor(Date.now() / 1000);
  __setGoogleTokenVerifier(async (_credential, audience) => {
    audiences.push(audience);
    return {
      aud: SIGN_IN_CLIENT_ID,
      iss: 'https://accounts.google.com',
      sub: 'google-sub-signin-client',
      email: 'admin@example.test',
      email_verified: true,
      nonce: 'single-use-nonce',
      exp: nowSeconds + 300,
      iat: nowSeconds,
    };
  });
  t.after(__resetGoogleTokenVerifier);

  const identity = await verifyGoogleCredential('test-id-token', { nonce: 'single-use-nonce' });
  assert.deepEqual(audiences, [SIGN_IN_CLIENT_ID]);
  assert.equal(identity.sub, 'google-sub-signin-client');
});

test('a saved Sign-in ID override controls only the Sign-in token audience', async (t) => {
  const signInOverride = '1111111111-admin-signin.apps.googleusercontent.com';
  const settings = new Map([
    ['google_signin_client_id', signInOverride],
    ['google_drive_client_id', '2222222222-admin-drive.apps.googleusercontent.com'],
    ['google_calendar_client_id', '3333333333-admin-calendar.apps.googleusercontent.com'],
  ]);
  t.mock.method(SystemSetting, 'findById', (id) => ({
    lean: async () => settings.has(id) ? { value: settings.get(id) } : null,
  }));
  t.mock.method(SystemSetting, 'findByIdAndUpdate', async () => ({}));
  const audiences = [];
  const nowSeconds = Math.floor(Date.now() / 1000);
  __setGoogleTokenVerifier(async (_credential, audience) => {
    audiences.push(audience);
    return {
      aud: signInOverride,
      iss: 'https://accounts.google.com',
      sub: 'google-sub-signin-override',
      email: 'admin@example.test',
      email_verified: true,
      nonce: 'single-use-nonce',
      exp: nowSeconds + 300,
      iat: nowSeconds,
    };
  });
  t.after(__resetGoogleTokenVerifier);

  const status = await googleSignInClientIdStatus();
  const identity = await verifyGoogleCredential('test-id-token', { nonce: 'single-use-nonce' });
  assert.equal(status.clientId, signInOverride);
  assert.deepEqual(audiences, [signInOverride]);
  assert.equal(identity.sub, 'google-sub-signin-override');
});

test('Drive and Calendar configurations keep their own IDs, secrets, and redirects', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const drive = await googleOAuthConfiguration('drive');
  const calendar = await googleOAuthConfiguration('calendar');

  assert.deepEqual(drive, {
    clientId: DRIVE_CLIENT_ID,
    clientIdOverridden: false,
    clientIdDiffersFromEnvironment: false,
    redirectUri: CALLBACK_URL_DRIVE,
    callbackPath: '/api/auth/google/drive/callback/',
    missing: [],
  });
  assert.deepEqual(calendar, {
    clientId: CALENDAR_CLIENT_ID,
    clientIdOverridden: false,
    clientIdDiffersFromEnvironment: false,
    redirectUri: CALLBACK_URL_CALENDAR,
    callbackPath: '/api/auth/google/calendar/callback/',
    missing: [],
  });
  assert.notEqual(drive.clientId, calendar.clientId);
  assert.equal(JSON.stringify(drive).includes(DRIVE_CLIENT_SECRET), false);
  assert.equal(JSON.stringify(calendar).includes(CALENDAR_CLIENT_SECRET), false);
});

test('Admin client ID overrides stay provider-scoped and retain each provider secret', async (t) => {
  const overrides = new Map([
    ['google_signin_client_id', '1111111111-admin-signin.apps.googleusercontent.com'],
    ['google_drive_client_id', '2222222222-admin-drive.apps.googleusercontent.com'],
    ['google_calendar_client_id', '3333333333-admin-calendar.apps.googleusercontent.com'],
  ]);
  t.mock.method(SystemSetting, 'findById', (id) => ({
    lean: async () => overrides.has(id) ? { value: overrides.get(id) } : null,
  }));
  const factoryCalls = [];
  __setGoogleOAuthClientFactoryForTest((clientId, clientSecret, redirectUri) => {
    factoryCalls.push({ clientId, clientSecret, redirectUri });
    return { generateAuthUrl: (options) => `https://accounts.google.test/oauth?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: options.scope[0] })}` };
  });
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const drive = new URL(await beginGoogleAuthorization({ session: {} }, 'drive'));
  const calendar = new URL(await beginGoogleAuthorization({ session: {} }, 'calendar'));
  assert.equal(drive.searchParams.get('client_id'), overrides.get('google_drive_client_id'));
  assert.equal(calendar.searchParams.get('client_id'), overrides.get('google_calendar_client_id'));
  assert.deepEqual(factoryCalls, [
    { clientId: overrides.get('google_drive_client_id'), clientSecret: DRIVE_CLIENT_SECRET, redirectUri: CALLBACK_URL_DRIVE },
    { clientId: overrides.get('google_calendar_client_id'), clientSecret: CALENDAR_CLIENT_SECRET, redirectUri: CALLBACK_URL_CALENDAR },
  ]);
  assert.equal(JSON.stringify(factoryCalls).includes('legacy-shared-secret'), false);
});

test('changing Drive configuration leaves Sign-in and Calendar configuration unchanged', () => {
  const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const script = [
    "import { env } from './src/config/env.js';",
    "process.stdout.write(JSON.stringify({ signIn: env.googleSignInClientId, drive: env.googleDriveClientId, calendar: env.googleCalendarClientId, calendarRedirect: env.googleCalendarRedirectUri }));",
  ].join('\n');
  const probe = (driveClientId) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: backendRoot,
    env: {
      NODE_ENV: 'test',
      CUSTOM_GOOGLE_CLIENT_ID: SIGN_IN_CLIENT_ID,
      GOOGLE_CLIENT_ID: '5555555555-legacy-shared.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-legacy-shared-secret',
      GOOGLE_DRIVE_CLIENT_ID: driveClientId,
      GOOGLE_DRIVE_CLIENT_SECRET: DRIVE_CLIENT_SECRET,
      GOOGLE_DRIVE_REDIRECT_URI: CALLBACK_URL_DRIVE,
      GOOGLE_CALENDAR_CLIENT_ID: CALENDAR_CLIENT_ID,
      GOOGLE_CALENDAR_CLIENT_SECRET: CALENDAR_CLIENT_SECRET,
      GOOGLE_CALENDAR_REDIRECT_URI: CALLBACK_URL_CALENDAR,
      EVENT_QR_ENCRYPTION_KEY: 'test-only-event-qr-encryption-key-0123456789abcdef',
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
    },
    encoding: 'utf8',
  }));
  const first = probe(DRIVE_CLIENT_ID);
  const changedDriveId = '1122334455-new-drive.apps.googleusercontent.com';
  const second = probe(changedDriveId);

  assert.equal(first.signIn, second.signIn);
  assert.notEqual(first.drive, second.drive);
  assert.equal(second.drive, changedDriveId);
  assert.equal(first.calendar, second.calendar);
  assert.equal(first.calendarRedirect, second.calendarRedirect);
});

test('authorization requests use provider-specific clients, redirects, and scopes', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const driveRequest = { session: {} };
  const calendarRequest = { session: {} };
  const drive = new URL(await beginGoogleAuthorization(driveRequest, 'drive'));
  const calendar = new URL(await beginGoogleAuthorization(calendarRequest, 'calendar'));

  assert.deepEqual(
    [drive.searchParams.get('client_id'), drive.searchParams.get('redirect_uri'), drive.searchParams.get('scope')],
    [DRIVE_CLIENT_ID, CALLBACK_URL_DRIVE, 'https://www.googleapis.com/auth/drive.file'],
  );
  assert.deepEqual(
    [calendar.searchParams.get('client_id'), calendar.searchParams.get('redirect_uri'), calendar.searchParams.get('scope')],
    [CALENDAR_CLIENT_ID, CALLBACK_URL_CALENDAR, 'https://www.googleapis.com/auth/calendar.events'],
  );
  for (const url of [drive, calendar]) {
    assert.equal(url.searchParams.has('client_secret'), false);
    assert.equal(url.toString().includes(DRIVE_CLIENT_SECRET), false);
    assert.equal(url.toString().includes(CALENDAR_CLIENT_SECRET), false);
  }
  assert.equal(Object.values(driveRequest.session.googleAuthorizationStates)[0], 'drive');
  assert.equal(Object.values(calendarRequest.session.googleAuthorizationStates)[0], 'calendar');
});

test('callback state selects the matching OAuth client for code exchange', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const factoryCalls = [];
  __setGoogleOAuthClientFactoryForTest((clientId, clientSecret, redirectUri) => {
    factoryCalls.push({ clientId, clientSecret, redirectUri });
    return { getToken: async (code) => ({ tokens: { refresh_token: `${code}-refresh` } }) };
  });
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const driveRequest = { session: { googleAuthorizationStates: { 'drive-state': 'drive' } } };
  const calendarRequest = { session: { googleAuthorizationStates: { 'calendar-state': 'calendar' } } };
  assert.equal(googleAuthorizationPurpose(driveRequest, 'drive-state'), 'drive');
  assert.equal(googleAuthorizationPurpose(calendarRequest, 'calendar-state'), 'calendar');

  const drive = await completeGoogleAuthorization(driveRequest, 'drive-code', 'drive-state', 'drive');
  const calendar = await completeGoogleAuthorization(calendarRequest, 'calendar-code', 'calendar-state', 'calendar');

  assert.deepEqual(factoryCalls, [
    { clientId: DRIVE_CLIENT_ID, clientSecret: DRIVE_CLIENT_SECRET, redirectUri: CALLBACK_URL_DRIVE },
    { clientId: CALENDAR_CLIENT_ID, clientSecret: CALENDAR_CLIENT_SECRET, redirectUri: CALLBACK_URL_CALENDAR },
  ]);
  assert.equal(drive.clientId, DRIVE_CLIENT_ID);
  assert.equal(calendar.clientId, CALENDAR_CLIENT_ID);
  await assert.rejects(
    completeGoogleAuthorization(driveRequest, 'wrong-code', 'drive-state', 'calendar'),
    (error) => error.status === 400,
  );
});

test('legacy shared credentials do not satisfy missing Drive or Calendar configuration', () => {
  const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const script = [
    "import { SystemSetting } from './src/models/index.js';",
    "SystemSetting.findById = () => ({ lean: async () => null });",
    "import { googleOAuthConfiguration } from './src/services/googleOAuthService.js';",
    "const drive = await googleOAuthConfiguration('drive');",
    "const calendar = await googleOAuthConfiguration('calendar');",
    "process.stdout.write(JSON.stringify({ drive: drive.missing, calendar: calendar.missing }));",
  ].join('\n');
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: backendRoot,
    env: {
      NODE_ENV: 'test',
      SESSION_SECRET: 'test-session-secret-with-at-least-thirty-two-characters',
      GOOGLE_CLIENT_ID: SIGN_IN_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: DRIVE_CLIENT_SECRET,
      GOOGLE_DRIVE_CLIENT_ID: '',
      GOOGLE_DRIVE_CLIENT_SECRET: '',
      GOOGLE_DRIVE_REDIRECT_URI: '',
      GOOGLE_CALENDAR_CLIENT_ID: '',
      GOOGLE_CALENDAR_CLIENT_SECRET: '',
      GOOGLE_CALENDAR_REDIRECT_URI: '',
      EVENT_QR_ENCRYPTION_KEY: 'test-only-event-qr-encryption-key-0123456789abcdef',
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
    },
    encoding: 'utf8',
  }));

  assert.deepEqual(result.drive, [
    'GOOGLE_DRIVE_CLIENT_ID',
    'GOOGLE_DRIVE_CLIENT_SECRET',
    'GOOGLE_DRIVE_REDIRECT_URI',
  ]);
  assert.deepEqual(result.calendar, [
    'GOOGLE_CALENDAR_CLIENT_ID',
    'GOOGLE_CALENDAR_CLIENT_SECRET',
    'GOOGLE_CALENDAR_REDIRECT_URI',
  ]);
});

test('unknown or omitted OAuth purposes fail explicitly', async () => {
  await assert.rejects(googleOAuthConfiguration(), (error) => error.status === 400);
  await assert.rejects(googleOAuthConfiguration('signin'), (error) => error.status === 400);
});
