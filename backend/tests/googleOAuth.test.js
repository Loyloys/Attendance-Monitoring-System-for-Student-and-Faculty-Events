import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { OAuth2Client } from 'google-auth-library';
import { AppError } from '../src/utils/errors.js';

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
const {
  googleSignInClientIdStatus,
  googleClientSecret,
  GOOGLE_DRIVE_CLIENT_SECRET_SETTING,
  GOOGLE_CALENDAR_CLIENT_SECRET_SETTING,
} = await import('../src/services/systemSettingsService.js');
const { encryptSecret } = await import('../src/utils/secretBox.js');
const {
  __resetGoogleOAuthClientFactoryForTest,
  __setGoogleOAuthClientFactoryForTest,
  beginGoogleAuthorization,
  completeGoogleAuthorization,
  googleAuthorizationPurpose,
  googleOAuthFailureReason,
  verifyGoogleCredentials,
  createGoogleOAuthClient,
  googleOAuthConfiguration,
} = await import('../src/services/googleOAuthService.js');

test('Google OAuth callback failures are reduced to safe diagnostic categories', () => {
  assert.equal(googleOAuthFailureReason({ response: { data: { error: 'invalid_client' } } }), 'client_configuration');
  assert.equal(googleOAuthFailureReason({ response: { data: { error: 'invalid_request' } } }), 'client_configuration');
  assert.equal(googleOAuthFailureReason(null, 'redirect_uri_mismatch'), 'redirect_uri_mismatch');
  assert.equal(googleOAuthFailureReason({ response: { data: { error: 'invalid_scope' } } }), 'provider_rejected');
  assert.equal(googleOAuthFailureReason(new Error('The Google Calendar authorization session is invalid or expired.')), 'session_expired');
  assert.equal(googleOAuthFailureReason(new Error('Google did not provide a Drive refresh credential.')), 'refresh_token_missing');
  assert.equal(googleOAuthFailureReason(new Error('Google Drive is not configured on this server yet.')), 'server_configuration');
  assert.equal(googleOAuthFailureReason(new Error('Stored credential is malformed.')), 'storage_error');
  assert.equal(googleOAuthFailureReason(new Error('Unsupported state or unable to authenticate data')), 'storage_error');
  assert.equal(googleOAuthFailureReason(new Error('EVENT_QR_ENCRYPTION_KEY is not configured.')), 'storage_error');
  assert.equal(googleOAuthFailureReason(new Error('Only an Admin can connect Google Drive.')), 'admin_session');
  assert.equal(googleOAuthFailureReason(Object.assign(new Error('request failed'), { code: 'ECONNRESET' })), 'network');
  assert.equal(googleOAuthFailureReason(Object.assign(new Error('request aborted'), { name: 'AbortError' })), 'network');
  assert.equal(googleOAuthFailureReason(new Error('provider response includes sensitive details')), 'unknown');
});

test('Google credential verification returns fixed outcomes and skips Google when configuration is incomplete', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  __setGoogleOAuthClientFactoryForTest(() => ({
    getToken: async () => { throw { response: { data: { error: 'invalid_grant' } } }; },
  }));
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const accepted = await verifyGoogleCredentials('drive');
  assert.equal(accepted.outcome, 'accepted');
  assert.match(accepted.message, /checks the redirect URI only when reconnecting/i);
  assert.equal(JSON.stringify(accepted).includes(DRIVE_CLIENT_SECRET), false);

  __setGoogleOAuthClientFactoryForTest(() => ({
    getToken: async () => { throw { response: { data: { error: 'unauthorized_client' } } }; },
  }));
  assert.equal((await verifyGoogleCredentials('calendar')).outcome, 'rejected');

  __setGoogleOAuthClientFactoryForTest(() => ({
    getToken: async () => { throw Object.assign(new Error('network failed'), { code: 'EAI_AGAIN' }); },
  }));
  assert.equal((await verifyGoogleCredentials('drive')).outcome, 'unreachable');

  __setGoogleOAuthClientFactoryForTest(() => ({ getToken: async () => ({ tokens: {} }) }));
  assert.equal((await verifyGoogleCredentials('drive')).outcome, 'unverified');

  const previousKey = process.env.EVENT_QR_ENCRYPTION_KEY;
  delete process.env.EVENT_QR_ENCRYPTION_KEY;
  let contactedGoogle = false;
  __setGoogleOAuthClientFactoryForTest(() => {
    contactedGoogle = true;
    return { getToken: async () => ({ tokens: {} }) };
  });
  try {
    const notConfigured = await verifyGoogleCredentials('drive');
    assert.equal(notConfigured.outcome, 'not_configured');
    assert.ok(notConfigured.missing.includes('EVENT_QR_ENCRYPTION_KEY'));
    assert.equal(contactedGoogle, false);
  } finally {
    if (previousKey === undefined) delete process.env.EVENT_QR_ENCRYPTION_KEY;
    else process.env.EVENT_QR_ENCRYPTION_KEY = previousKey;
  }
});

test('Admin Google credential verification route is wired to its handler', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  __setGoogleOAuthClientFactoryForTest(() => ({
    getToken: async () => { throw { response: { data: { error: 'invalid_grant' } } }; },
  }));
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const { default: adminRoutes } = await import('../src/routes/v1/adminRoutes.js');
  const route = adminRoutes.stack.find(
    layer => layer.route?.path === '/admin/settings/google-credentials/:provider/verify/',
  );
  assert.ok(route, 'the credential verification route should be registered');

  let result;
  await new Promise((resolve, reject) => {
    route.route.stack.at(-1).handle(
      { params: { provider: 'drive' } },
      { json: (body) => { result = body; resolve(); } },
      reject,
    );
  });

  assert.equal(result.outcome, 'accepted');
});

test('Google credential verification sends the placeholder code through the real OAuth library', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  let tokenRequestBody = '';
  const server = createServer((request, response) => {
    request.setEncoding('utf8');
    request.on('data', chunk => { tokenRequestBody += chunk; });
    request.on('end', () => {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'invalid_grant' }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  __setGoogleOAuthClientFactoryForTest((clientId, clientSecret, redirectUri) => {
    const client = new OAuth2Client({ clientId, clientSecret, redirectUri });
    client.endpoints.oauth2TokenUrl = `http://127.0.0.1:${server.address().port}/token`;
    return client;
  });
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const result = await verifyGoogleCredentials('drive');
  assert.equal(result.outcome, 'accepted');
  const body = new URLSearchParams(tokenRequestBody);
  assert.equal(body.get('code'), 'credential-check-not-a-real-code');
  assert.equal(body.get('client_id'), DRIVE_CLIENT_ID);
  assert.equal(body.has('grant_type'), true);
});

test('Google Drive callback redirects with only a safe failure category', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  __setGoogleOAuthClientFactoryForTest(() => ({
    getToken: async () => {
      throw {
        response: {
          data: {
            error: 'invalid_client',
            error_description: 'sensitive provider detail',
          },
        },
      };
    },
  }));
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const { googleCalendarCallback } = await import('../src/controllers/authController.js');
  const loggedMessages = [];
  t.mock.method(console, 'error', (message) => loggedMessages.push(message));
  let redirectUrl;
  await googleCalendarCallback({
    query: {
      state: 'drive-state',
      code: 'private-authorization-code',
      error: 'provider error text with client_secret=private',
    },
    session: { googleAuthorizationStates: { 'drive-state': 'drive' } },
  }, {
    redirect: (url) => { redirectUrl = url; },
  });

  const redirect = new URL(redirectUrl);
  const allowedReasons = new Set([
    'access_denied',
    'redirect_uri_mismatch',
    'client_configuration',
    'authorization_code',
    'session_expired',
    'refresh_token_missing',
    'admin_session',
    'provider_rejected',
    'unknown',
  ]);
  assert.equal(redirect.searchParams.get('googleDrive'), 'error');
  assert.equal(redirect.searchParams.get('googleDriveReason'), 'client_configuration');
  assert.ok(allowedReasons.has(redirect.searchParams.get('googleDriveReason')));
  assert.doesNotMatch(redirect.toString(), /provider error text|sensitive provider detail|private-authorization-code|private/);
  assert.deepEqual(loggedMessages, ['Google Drive authorization failed (client_configuration).']);
});

test('unknown Drive callback diagnostics never include hostile provider text or authorization codes', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const hostileText = 'provider secret=must-not-log authorization_code=must-not-log';
  __setGoogleOAuthClientFactoryForTest(() => ({
    getToken: async () => {
      throw {
        name: 'GaxiosError',
        code: 'ERR_BAD_REQUEST',
        response: { status: 400, data: { error: hostileText, error_description: hostileText } },
      };
    },
  }));
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const { googleCalendarCallback } = await import('../src/controllers/authController.js');
  const logs = [];
  t.mock.method(console, 'error', (message) => logs.push(message));
  let redirectUrl;
  await googleCalendarCallback({
    query: { state: 'hostile-drive-state', code: 'private-auth-code', error: hostileText },
    session: { googleAuthorizationStates: { 'hostile-drive-state': 'drive' } },
  }, {
    redirect: (url) => { redirectUrl = url; },
  });

  const redirect = new URL(redirectUrl);
  assert.equal(redirect.searchParams.get('googleDrive'), 'error');
  assert.equal(redirect.searchParams.get('googleDriveReason'), 'unknown');
  const diagnostic = logs.find(message => message.startsWith('[oauth-diagnostic]'));
  assert.ok(diagnostic);
  assert.match(diagnostic, /"name":"GaxiosError"/);
  assert.match(diagnostic, /"status":400/);
  assert.match(diagnostic, /"code":"ERR_BAD_REQUEST"/);
  assert.doesNotMatch(`${redirect.toString()}\n${logs.join('\n')}`, /provider secret|authorization_code=|private-auth-code|must-not-log/);
});

test('unknown callback diagnostics include only the application-owned AppError message', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  __setGoogleOAuthClientFactoryForTest(() => ({
    getToken: async () => { throw new AppError(500, 'Application credential exchange failed safely.'); },
  }));
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const { googleCalendarCallback } = await import('../src/controllers/authController.js');
  const logs = [];
  t.mock.method(console, 'error', (message) => logs.push(message));
  await googleCalendarCallback({
    query: { state: 'app-error-drive-state', code: 'private-auth-code' },
    session: { googleAuthorizationStates: { 'app-error-drive-state': 'drive' } },
  }, {
    redirect: () => {},
  });

  const diagnostic = logs.find(message => message.startsWith('[oauth-diagnostic]'));
  assert.ok(diagnostic);
  assert.match(diagnostic, /"status":500/);
  assert.match(diagnostic, /Application credential exchange failed safely\./);
  assert.doesNotMatch(diagnostic, /private-auth-code/);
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

test('Google OAuth prioritizes the encrypted Admin client secret for each provider', async (t) => {
  const saved = new Map([
    [GOOGLE_DRIVE_CLIENT_SECRET_SETTING, encryptSecret('admin-drive-secret')],
    [GOOGLE_CALENDAR_CLIENT_SECRET_SETTING, encryptSecret('admin-calendar-secret')],
  ]);
  t.mock.method(SystemSetting, 'findById', id => ({
    lean: async () => saved.has(id) ? { value: saved.get(id) } : null,
  }));
  const clients = [];
  __setGoogleOAuthClientFactoryForTest((clientId, clientSecret, redirectUri) => {
    clients.push({ clientId, clientSecret, redirectUri });
    return {};
  });
  t.after(__resetGoogleOAuthClientFactoryForTest);

  const drive = await googleOAuthConfiguration('drive');
  const calendar = await googleOAuthConfiguration('calendar');
  await createGoogleOAuthClient('drive');
  await createGoogleOAuthClient('calendar');

  assert.deepEqual(clients.map(client => client.clientSecret), ['admin-drive-secret', 'admin-calendar-secret']);
  assert.doesNotMatch(JSON.stringify(drive), /admin-drive-secret|admin-calendar-secret/);
  assert.doesNotMatch(JSON.stringify(calendar), /admin-drive-secret|admin-calendar-secret/);
});

test('Google OAuth falls back to env secrets and exposes only safe source metadata', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const drive = await googleClientSecret('drive');
  const calendar = await googleClientSecret('calendar');
  assert.deepEqual(drive, { secret: DRIVE_CLIENT_SECRET, source: 'env' });
  assert.deepEqual(calendar, { secret: CALENDAR_CLIENT_SECRET, source: 'env' });

  const driveStatus = await googleOAuthConfiguration('drive');
  const calendarStatus = await googleOAuthConfiguration('calendar');
  assert.doesNotMatch(JSON.stringify(driveStatus), /test-drive-only-oauth-client-secret/);
  assert.doesNotMatch(JSON.stringify(calendarStatus), /test-calendar-only-oauth-client-secret/);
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
