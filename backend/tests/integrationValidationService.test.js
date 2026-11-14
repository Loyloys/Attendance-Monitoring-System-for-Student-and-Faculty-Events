import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { generateKeyPairSync } from 'node:crypto';

const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs8',
  format: 'pem',
}).toString();
const googleClientId = '1234567890-test.apps.googleusercontent.com';
const firebaseWebConfig = {
  apiKey: 'AIzaSyTestFirebaseWebApiKey000000000',
  authDomain: 'attendance-test.firebaseapp.com',
  projectId: 'attendance-test',
  storageBucket: 'attendance-test.firebasestorage.app',
  messagingSenderId: '696332399690',
  appId: '1:696332399690:web:ccd6602a07a1978b4422b3',
  vapidKey: 'BFDmIchOfLp8j3oZ6drOef3so9oilBl8N8gMlHTdtizj9GTT9e8BMHuBy_mMpg8b2NtwisdIsFJZ6nNZW-aaNVQ',
};

process.env.NODE_ENV = 'test';
process.env.GOOGLE_CLIENT_ID = googleClientId;
process.env.GOOGLE_CLIENT_SECRET = 'test-calendar-client-secret';
process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:8000/api/auth/google/calendar/callback/';
process.env.EVENT_QR_ENCRYPTION_KEY = 'test-only-event-qr-encryption-key-0123456789abcdef';
process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
  type: 'service_account',
  project_id: firebaseWebConfig.projectId,
  private_key_id: 'test-key-id',
  private_key: privateKey,
  client_email: 'test-service-account@attendance-test.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token',
});
process.env.FCM_TOKEN_ENCRYPTION_KEY = 'test-only-fcm-token-encryption-key-0123456789';

const {
  __resetIntegrationValidationForTests,
  __setIntegrationValidationAdaptersForTests,
  __setIntegrationValidationProviderFactoriesForTests,
  getIntegrationStatus,
  validateAllIntegrations,
  validateIntegration,
} = await import('../src/services/integrationValidationService.js');
const { SystemSetting, User } = await import('../src/models/index.js');
const { encryptSecret } = await import('../src/utils/secretBox.js');
const {
  FIREBASE_WEB_CONFIG_SETTING,
  GOOGLE_CLIENT_ID_SETTING,
  GOOGLE_OAUTH_SETTING,
} = await import('../src/services/systemSettingsService.js');
const {
  __resetEmailTransportFactory,
  __setEmailConfigForTests,
  __setEmailTransportFactory,
} = await import('../src/services/emailService.js');

const originalFindById = SystemSetting.findById;
const originalUserFindById = User.findById;
const originalFetch = globalThis.fetch;

afterEach(() => {
  __resetIntegrationValidationForTests();
  SystemSetting.findById = originalFindById;
  User.findById = originalUserFindById;
  globalThis.fetch = originalFetch;
  __resetEmailTransportFactory();
});

function result(provider, status = 'VALID', configured = true) {
  return {
    provider,
    status,
    configured,
    message: `${provider} probe result`,
    troubleshooting: 'Check the provider configuration.',
  };
}

test('validation returns safe timestamps and distinguishes provider result classes', async () => {
  __setIntegrationValidationAdaptersForTests({
    google_oauth: async () => result('google_oauth', 'PENDING'),
    google_calendar: async () => { throw Object.assign(new Error('revoked refresh token'), { code: 'invalid_grant' }); },
    firebase_messaging: async () => { throw Object.assign(new Error('private credential must not leak'), { code: 'EAUTH' }); },
    recaptcha: async () => result('recaptcha', 'NOT_CONFIGURED', false),
    smtp: async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); },
    mongodb: async () => { throw Object.assign(new Error('forbidden'), { status: 403 }); },
  });

  const statuses = await validateAllIntegrations();
  const byProvider = Object.fromEntries(statuses.map(status => [status.provider, status]));

  assert.equal(byProvider.google_oauth.status, 'PENDING');
  assert.equal(byProvider.google_calendar.status, 'EXPIRED');
  assert.equal(byProvider.firebase_messaging.status, 'INVALID');
  assert.equal(byProvider.recaptcha.status, 'NOT_CONFIGURED');
  assert.equal(byProvider.smtp.status, 'CONNECTION_ERROR');
  assert.equal(byProvider.mongodb.status, 'PERMISSION_DENIED');
  for (const status of statuses) {
    assert.ok(status.lastChecked);
    assert.ok(status.nextCheck);
    assert.ok(status.message);
    assert.ok(status.troubleshooting);
    assert.doesNotMatch(JSON.stringify(status), /private credential must not leak|revoked refresh token|forbidden/);
  }
});

test('SMTP credential rejection is reported as invalid without exposing provider details', async () => {
  __setIntegrationValidationAdaptersForTests({
    smtp: async () => { throw Object.assign(new Error('535 5.7.8 authentication failed'), { code: 'EAUTH' }); },
  });
  const status = await validateIntegration('smtp');
  assert.equal(status.status, 'INVALID');
  assert.equal(status.configured, true);
  assert.doesNotMatch(JSON.stringify(status), /5\.7\.8|EAUTH/);
});

test('validation caches provider results until the next check and coalesces concurrent requests', async () => {
  let calls = 0;
  __setIntegrationValidationAdaptersForTests({
    google_oauth: async () => {
      calls += 1;
      await new Promise(resolve => setTimeout(resolve, 10));
      return result('google_oauth');
    },
  });

  const [first, concurrent] = await Promise.all([
    validateIntegration('google_oauth'),
    validateIntegration('google_oauth'),
  ]);
  const cached = await getIntegrationStatus('google_oauth');
  assert.equal(calls, 1);
  assert.deepEqual(concurrent, first);
  assert.deepEqual(cached, first);
});

test('validation cooldown prevents repeated provider calls and validate-all reports each provider', async () => {
  let calls = 0;
  const adapters = {};
  for (const provider of ['google_oauth', 'google_calendar', 'firebase_messaging', 'recaptcha', 'smtp', 'mongodb']) {
    adapters[provider] = async () => {
      calls += 1;
      return result(provider);
    };
  }
  __setIntegrationValidationAdaptersForTests(adapters);

  await validateIntegration('smtp');
  await validateIntegration('smtp', {}, { force: true });
  assert.equal(calls, 1);
  const all = await validateAllIntegrations();
  assert.equal(all.length, 6);
  assert.equal(calls, 6);
});

test('real Calendar and FCM validators verify mocked provider access without exposing tokens', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === GOOGLE_CLIENT_ID_SETTING) return { value: googleClientId };
      if (id === GOOGLE_OAUTH_SETTING) return { value: true };
      if (id === FIREBASE_WEB_CONFIG_SETTING) return { value: firebaseWebConfig };
      return null;
    },
  });
  User.findById = () => ({
    select: async () => ({ googleCalendarRefreshTokenEncrypted: encryptSecret('test-refresh-token') }),
  });
  __setIntegrationValidationProviderFactoriesForTests({
    oauthClientFactory: () => ({
      setCredentials() {},
      getAccessToken: async () => ({ token: 'calendar-access-token' }),
    }),
    firebaseAuthFactory: () => ({
      getClient: async () => ({ getAccessToken: async () => 'firebase-access-token' }),
    }),
  });
  globalThis.fetch = async (url) => {
    assert.match(String(url), /googleapis\.com\/(calendar\/v3\/calendars|v1\/projects)\//);
    return { ok: true, status: 200 };
  };

  const calendar = await validateIntegration('google_calendar', { userId: 'admin-1' });
  const firebase = await validateIntegration('firebase_messaging');
  assert.equal(calendar.status, 'VALID');
  assert.equal(firebase.status, 'VALID');
  assert.doesNotMatch(JSON.stringify([calendar, firebase]), /access-token|test-refresh-token|private_key/);
});

test('Google OAuth reports configured keys as pending until an actual ID token is verified', async () => {
  let configuredClientId = googleClientId;
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === GOOGLE_CLIENT_ID_SETTING) return { value: configuredClientId };
      if (id === GOOGLE_OAUTH_SETTING) return { value: true };
      return null;
    },
  });
  const pendingStatus = await validateIntegration('google_oauth');
  assert.equal(pendingStatus.status, 'PENDING');
  assert.equal(pendingStatus.configured, true);
  assert.match(pendingStatus.message, /real ID token/);

  __resetIntegrationValidationForTests();
  configuredClientId = 'not-a-google-client-id';
  const invalidStatus = await validateIntegration('google_oauth');
  assert.equal(invalidStatus.status, 'INVALID');
  assert.equal(invalidStatus.configured, false);
});

test('Calendar expiry, Firebase authentication failure, provider timeout, network failure, and missing SMTP configuration are classified', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === GOOGLE_CLIENT_ID_SETTING) return { value: googleClientId };
      if (id === FIREBASE_WEB_CONFIG_SETTING) return { value: firebaseWebConfig };
      return null;
    },
  });
  User.findById = () => ({
    select: async () => ({ googleCalendarRefreshTokenEncrypted: encryptSecret('test-refresh-token') }),
  });
  __setIntegrationValidationProviderFactoriesForTests({
    oauthClientFactory: () => ({
      setCredentials() {},
      getAccessToken: async () => { throw Object.assign(new Error('revoked token'), { code: 'invalid_grant' }); },
    }),
    firebaseAuthFactory: () => ({
      getClient: async () => { throw Object.assign(new Error('authentication failed'), { code: 'EAUTH' }); },
    }),
  });
  const expired = await validateIntegration('google_calendar', { userId: 'admin-1' });
  const firebaseRejected = await validateIntegration('firebase_messaging');
  assert.equal(expired.status, 'EXPIRED');
  assert.equal(firebaseRejected.status, 'INVALID');

  __setIntegrationValidationAdaptersForTests({
    google_oauth: async () => { throw Object.assign(new Error('provider timeout'), { code: 'ETIMEDOUT' }); },
    recaptcha: async () => { throw Object.assign(new Error('network unavailable'), { code: 'ECONNRESET' }); },
  });
  const timeout = await validateIntegration('google_oauth');
  const network = await validateIntegration('recaptcha');
  assert.equal(timeout.status, 'CONNECTION_ERROR');
  assert.equal(network.status, 'CONNECTION_ERROR');

  __setEmailConfigForTests({
    smtpHost: '',
    smtpPort: 0,
    smtpFrom: '',
    publicAppUrl: '',
    smtpUser: '',
    smtpPass: '',
  });
  const missingSmtp = await validateIntegration('smtp');
  assert.equal(missingSmtp.status, 'NOT_CONFIGURED');
  assert.equal(missingSmtp.configured, false);
});

test('SMTP validation calls transporter.verify and classifies authentication and permission failures', async () => {
  __setEmailConfigForTests({
    smtpHost: 'smtp.test.invalid',
    smtpPort: 2525,
    smtpSecure: false,
    smtpUser: 'test-user',
    smtpPass: 'test-password',
    smtpFrom: 'Attendance <attendance@example.test>',
    publicAppUrl: 'http://localhost:5173',
    isProduction: false,
  });
  let verifyCalls = 0;
  __setEmailTransportFactory(() => ({
    verify: async () => { verifyCalls += 1; return true; },
  }));
  const valid = await validateIntegration('smtp');
  assert.equal(valid.status, 'VALID');
  assert.equal(verifyCalls, 1);

  __resetIntegrationValidationForTests();
  __setEmailTransportFactory(() => ({
    verify: async () => { throw Object.assign(new Error('authentication rejected'), { code: 'EAUTH' }); },
  }));
  const invalid = await validateIntegration('smtp');
  assert.equal(invalid.status, 'INVALID');

  __resetIntegrationValidationForTests();
  __setEmailTransportFactory(() => ({
    verify: async () => { throw Object.assign(new Error('denied'), { responseCode: 403 }); },
  }));
  const denied = await validateIntegration('smtp');
  assert.equal(denied.status, 'PERMISSION_DENIED');
});
