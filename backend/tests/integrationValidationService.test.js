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
process.env.CUSTOM_GOOGLE_CLIENT_ID = googleClientId;
process.env.GOOGLE_DRIVE_CLIENT_ID = '1234567890-drive.apps.googleusercontent.com';
process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test-drive-client-secret';
process.env.GOOGLE_DRIVE_REDIRECT_URI = 'http://localhost:8000/api/auth/google/drive/callback/';
process.env.GOOGLE_CALENDAR_CLIENT_ID = '1234567890-calendar.apps.googleusercontent.com';
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-calendar-client-secret';
process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:8000/api/auth/google/calendar/callback/';
process.env.GOOGLE_CALENDAR_ID = 'shared-calendar@attendance-test.iam.gserviceaccount.com';
process.env.EVENT_QR_ENCRYPTION_KEY = 'test-only-event-qr-encryption-key-0123456789abcdef';
process.env.RECAPTCHA_SECRET_KEY = 'test-only-recaptcha-secret';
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
  invalidateIntegrationStatus,
  recordIntegrationValidation,
  validateAllIntegrations,
  validateIntegrationDraft,
  validateIntegration,
} = await import('../src/services/integrationValidationService.js');
const { SystemSetting, User } = await import('../src/models/index.js');
const { encryptSecret } = await import('../src/utils/secretBox.js');
const {
  FIREBASE_WEB_CONFIG_SETTING,
  GOOGLE_OAUTH_SETTING,
  RECAPTCHA_SETTING,
  RECAPTCHA_SITE_KEY_SETTING,
} = await import('../src/services/systemSettingsService.js');
const {
  __resetEmailTransportFactory,
  __setEmailConfigForTests,
  __setEmailTransportFactory,
} = await import('../src/services/emailService.js');

const originalFindById = SystemSetting.findById;
const originalFindByIdAndUpdate = SystemSetting.findByIdAndUpdate;
const originalDeleteOne = SystemSetting.deleteOne;
const originalUserFindById = User.findById;
const originalFetch = globalThis.fetch;

afterEach(() => {
  __resetIntegrationValidationForTests();
  SystemSetting.findById = originalFindById;
  SystemSetting.findByIdAndUpdate = originalFindByIdAndUpdate;
  SystemSetting.deleteOne = originalDeleteOne;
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
    google_drive: async () => result('google_drive', 'PENDING'),
    firebase_messaging: async () => { throw Object.assign(new Error('private credential must not leak'), { code: 'EAUTH' }); },
    recaptcha: async () => result('recaptcha', 'NOT_CONFIGURED', false),
    smtp: async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); },
    mongodb: async () => { throw Object.assign(new Error('forbidden'), { status: 403 }); },
  });

  const statuses = await validateAllIntegrations();
  const byProvider = Object.fromEntries(statuses.map(status => [status.provider, status]));

  assert.equal(byProvider.google_oauth.status, 'PENDING');
  assert.equal(byProvider.google_calendar.status, 'EXPIRED');
  assert.equal(byProvider.google_drive.status, 'PENDING');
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
  for (const provider of ['google_oauth', 'google_calendar', 'google_drive', 'firebase_messaging', 'recaptcha', 'smtp', 'mongodb']) {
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
  assert.equal(all.length, 7);
  assert.equal(calls, 7);
});

test('a saved setting invalidates cached provider results so the next forced check uses the new value', async () => {
  let calls = 0;
  __setIntegrationValidationAdaptersForTests({
    google_oauth: async () => {
      calls += 1;
      return result('google_oauth', calls === 1 ? 'PENDING' : 'INVALID');
    },
  });

  assert.equal((await validateIntegration('google_oauth', {}, { force: true })).status, 'PENDING');
  invalidateIntegrationStatus('google_oauth');
  assert.equal((await validateIntegration('google_oauth', {}, { force: true })).status, 'INVALID');
  assert.equal(calls, 2);
});

test('provider health caches can be invalidated for all Admins', async () => {
  let calls = 0;
  __setIntegrationValidationAdaptersForTests({
    google_calendar: async () => {
      calls += 1;
      return result('google_calendar', calls === 1 ? 'VALID' : 'PENDING');
    },
  });

  assert.equal((await validateIntegration('google_calendar', { userId: 'admin-one' }, { force: true })).status, 'VALID');
  assert.equal((await validateIntegration('google_calendar', { userId: 'admin-two' }, { force: true })).status, 'PENDING');
  invalidateIntegrationStatus('google_calendar', {}, { allUsers: true });
  assert.equal((await validateIntegration('google_calendar', { userId: 'admin-one' }, { force: true })).status, 'PENDING');
  assert.equal((await validateIntegration('google_calendar', { userId: 'admin-two' }, { force: true })).status, 'PENDING');
  assert.equal(calls, 4);
});

test('real Calendar and FCM validators verify mocked provider access without exposing tokens', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === GOOGLE_OAUTH_SETTING) return { value: true };
      if (id === FIREBASE_WEB_CONFIG_SETTING) return { value: firebaseWebConfig };
      return null;
    },
  });
  User.findById = () => ({
    select: async () => ({
      googleCalendarRefreshTokenEncrypted: encryptSecret('test-refresh-token'),
      googleCalendarOAuthClientId: process.env.GOOGLE_CALENDAR_CLIENT_ID,
    }),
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
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /googleapis\.com\/(calendar\/v3\/calendars|v1\/projects)\//);
    if (String(url).includes('fcm.googleapis.com')) {
      assert.match(String(url), /\/messages:send$/);
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).validate_only, true);
    }
    return { ok: true, status: 200 };
  };

  const calendar = await validateIntegration('google_calendar', { userId: 'admin-1' });
  const firebase = await validateIntegration('firebase_messaging');
  assert.equal(calendar.status, 'VALID');
  assert.equal(firebase.status, 'VALID');
  assert.doesNotMatch(JSON.stringify([calendar, firebase]), /access-token|test-refresh-token|private_key/);
});

test('Google OAuth reports configured keys as pending until an actual ID token is verified', async () => {
  let legacyOverride = googleClientId;
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === 'google_client_id') return { value: legacyOverride };
      if (id === GOOGLE_OAUTH_SETTING) return { value: true };
      return null;
    },
  });
  const pendingStatus = await validateIntegration('google_oauth');
  assert.equal(pendingStatus.status, 'PENDING');
  assert.equal(pendingStatus.configured, true);
  assert.match(pendingStatus.message, /real ID token/);

  __resetIntegrationValidationForTests();
  legacyOverride = 'not-a-google-client-id';
  const unchangedStatus = await validateIntegration('google_oauth');
  assert.equal(unchangedStatus.status, 'PENDING');
  assert.equal(unchangedStatus.configured, true);
});

test('draft validation rejects malformed values and reports untestable provider flows as pending without saving', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => id === GOOGLE_OAUTH_SETTING ? { value: true } : null,
  });
  SystemSetting.findByIdAndUpdate = () => {
    throw new Error('Draft validation must not persist settings.');
  };
  const invalidGoogle = await validateIntegrationDraft('google_oauth', {
    clientId: 'not-a-google-client-id',
  });
  assert.equal(invalidGoogle.status, 'INVALID');

  const pendingGoogle = await validateIntegrationDraft('google_oauth', {
    clientId: '1111111111-draft.apps.googleusercontent.com',
  });
  assert.equal(pendingGoogle.status, 'PENDING');
  assert.match(pendingGoogle.message, /real sign-in flow/);

  const pendingTiles = await validateIntegrationDraft('map_tiles', {
    tileProviderApiKey: 'must-not-be-returned',
  });
  assert.equal(pendingTiles.status, 'PENDING');
  assert.doesNotMatch(JSON.stringify([invalidGoogle, pendingGoogle, pendingTiles]), /must-not-be-returned/);
});

test('Firebase draft validation checks project pairing and can verify the draft without persisting it', async () => {
  const mismatch = await validateIntegrationDraft('firebase_messaging', {
    firebaseWebConfig: { ...firebaseWebConfig, projectId: 'different-project' },
  });
  assert.equal(mismatch.status, 'INVALID');
  assert.match(mismatch.message, /project IDs do not match/);

  __setIntegrationValidationProviderFactoriesForTests({
    firebaseAuthFactory: () => ({
      getClient: async () => ({ getAccessToken: async () => 'firebase-access-token' }),
    }),
  });
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /fcm\.googleapis\.com/);
    assert.equal(JSON.parse(options.body).validate_only, true);
    return { ok: true, status: 200 };
  };
  const valid = await validateIntegrationDraft('firebase_messaging', {
    firebaseWebConfig,
  });
  assert.equal(valid.status, 'VALID');
  assert.doesNotMatch(JSON.stringify(valid), /firebase-access-token|private_key|AIzaSyTest/);
});

test('reCAPTCHA draft validation reports pending until a real challenge verifies the new key', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === RECAPTCHA_SETTING) return { value: false };
      if (id === RECAPTCHA_SITE_KEY_SETTING) return { value: 'saved-site-key' };
      return null;
    },
  });
  SystemSetting.findByIdAndUpdate = () => {
    throw new Error('Draft validation must not persist settings.');
  };
  const result = await validateIntegrationDraft('recaptcha', { siteKey: 'draft-site-key' });
  assert.equal(result.status, 'PENDING');
  assert.match(result.message, /real user-submitted CAPTCHA token/);
});

test('reCAPTCHA draft validation rejects a Google OAuth Client ID as the site key', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === RECAPTCHA_SETTING) return { value: false };
      return null;
    },
  });
  const result = await validateIntegrationDraft('recaptcha', {
    siteKey: '123456789-test.apps.googleusercontent.com',
  });
  assert.equal(result.status, 'INVALID');
  assert.match(result.message, /OAuth Client ID is not a reCAPTCHA site key/);
});

test('real Google OAuth and reCAPTCHA verification remain VALID after health rechecks', async () => {
  let legacyOverride = googleClientId;
  let configuredSiteKey = 'test-recaptcha-site-key';
  const persistedEvidence = new Map();
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === 'google_client_id') return { value: legacyOverride };
      if (id === GOOGLE_OAUTH_SETTING) return { value: true };
      if (id === RECAPTCHA_SITE_KEY_SETTING) return { value: configuredSiteKey };
      const evidence = persistedEvidence.get(id);
      return evidence ? { value: evidence } : null;
    },
  });
  SystemSetting.findByIdAndUpdate = async (id, update) => {
    persistedEvidence.set(id, update.$set.value);
  };
  SystemSetting.deleteOne = async ({ _id }) => {
    persistedEvidence.delete(_id);
  };

  for (const provider of ['google_oauth', 'recaptcha']) {
    const beforeFlow = await validateIntegration(provider);
    assert.equal(beforeFlow.status, 'PENDING');

    await recordIntegrationValidation(provider, {
      status: 'VALID',
      message: `A real ${provider} flow was verified.`,
    });
    const afterFlow = await getIntegrationStatus(provider);
    assert.equal(afterFlow.status, 'VALID');
    assert.doesNotMatch(JSON.stringify(afterFlow), /test-only-recaptcha-secret|fingerprint|test-recaptcha-site-key/);

    const originalDateNow = Date.now;
    __setIntegrationValidationAdaptersForTests({
      [provider]: async () => result(provider, 'PENDING'),
    });
    Date.now = () => originalDateNow() + 6_000;
    let afterForcedRecheck;
    try {
      afterForcedRecheck = await validateIntegration(provider, {}, { force: true });
    } finally {
      Date.now = originalDateNow;
    }
    assert.equal(afterForcedRecheck.status, 'VALID', `${provider}: ${afterForcedRecheck.message}`);

    __resetIntegrationValidationForTests();
    assert.equal((await validateIntegration(provider)).status, 'VALID');

    if (provider === 'google_oauth') {
      legacyOverride = '9876543210-old-shared.apps.googleusercontent.com';
      __resetIntegrationValidationForTests();
      assert.equal((await validateIntegration(provider)).status, 'VALID');
    } else {
      configuredSiteKey = 'changed-recaptcha-site-key';
      __resetIntegrationValidationForTests();
      assert.equal((await validateIntegration(provider)).status, 'PENDING');
    }

    if (provider === 'google_oauth') {
      legacyOverride = googleClientId;
    } else {
      configuredSiteKey = 'test-recaptcha-site-key';
    }
    __resetIntegrationValidationForTests();
    assert.equal((await validateIntegration(provider)).status, 'VALID');

    await recordIntegrationValidation(provider, {
      status: 'INVALID',
      message: `A real ${provider} flow reported an invalid configuration.`,
    });
    assert.equal((await getIntegrationStatus(provider)).status, 'INVALID');
    __resetIntegrationValidationForTests();
    assert.equal((await validateIntegration(provider)).status, 'PENDING');
  }
});

test('Drive and Calendar Client ID overrides remain pending until their own authorization succeeds', async () => {
  const overrides = new Map([
    ['google_drive_client_id', '2222222222-admin-drive.apps.googleusercontent.com'],
    ['google_calendar_client_id', '3333333333-admin-calendar.apps.googleusercontent.com'],
  ]);
  SystemSetting.findById = (id) => ({
    lean: async () => overrides.has(id) ? { value: overrides.get(id) } : null,
  });

  const drive = await validateIntegration('google_drive');
  const calendar = await validateIntegration('google_calendar');

  assert.equal(drive.status, 'PENDING');
  assert.equal(calendar.status, 'PENDING');
  assert.equal(drive.configured, true);
  assert.equal(calendar.configured, true);
  assert.match(drive.message, /pairing with the backend-only secret is not yet verified/);
  assert.match(calendar.message, /pairing with the backend-only secret is not yet verified/);
  assert.match(drive.troubleshooting, /GOOGLE_DRIVE_CLIENT_SECRET/);
  assert.match(calendar.troubleshooting, /GOOGLE_CALENDAR_CLIENT_SECRET/);
});

test('Drive and Calendar health report a rejected provider-specific ID/secret pairing', async () => {
  const driveId = '2222222222-admin-drive.apps.googleusercontent.com';
  const calendarId = '3333333333-admin-calendar.apps.googleusercontent.com';
  const overrides = new Map([
    ['google_drive_client_id', driveId],
    ['google_calendar_client_id', calendarId],
  ]);
  SystemSetting.findById = (id) => ({
    lean: async () => overrides.has(id) ? { value: overrides.get(id) } : null,
  });
  User.findById = (id) => ({
    select: async () => id === 'drive-admin'
      ? {
        googleDriveRefreshTokenEncrypted: encryptSecret('drive-refresh-test-token'),
        googleDriveOAuthClientId: driveId,
      }
      : {
        googleCalendarRefreshTokenEncrypted: encryptSecret('calendar-refresh-test-token'),
        googleCalendarOAuthClientId: calendarId,
      },
  });
  const rejectedClient = () => ({
    setCredentials() {},
    getAccessToken: async () => {
      const error = new Error('test-only OAuth client mismatch');
      error.code = 'invalid_client';
      throw error;
    },
  });
  __setIntegrationValidationProviderFactoriesForTests({
    driveOAuthClientFactory: rejectedClient,
    oauthClientFactory: rejectedClient,
  });

  const drive = await validateIntegration('google_drive', { userId: 'drive-admin' });
  const calendar = await validateIntegration('google_calendar', { userId: 'calendar-admin' });

  for (const status of [drive, calendar]) {
    assert.equal(status.status, 'INVALID', JSON.stringify(status));
    assert.equal(status.configured, true);
    assert.match(status.message, /Client ID and secret pairing/);
    assert.match(status.troubleshooting, /matching backend-only client secret/);
  }
});

test('Calendar health remains not configured without the institution-shared Calendar ID', async () => {
  SystemSetting.findById = () => ({ lean: async () => null });
  __setIntegrationValidationProviderFactoriesForTests({ calendarIdProvider: () => '' });

  const status = await validateIntegration('google_calendar');

  assert.equal(status.status, 'NOT_CONFIGURED');
  assert.equal(status.configured, false);
  assert.match(status.message, /GOOGLE_CALENDAR_ID.*institution-shared Calendar/);
});

test('Drive health is per Admin and distinguishes missing, revoked, and verified authorization', async () => {
  SystemSetting.findById = () => ({ lean: async () => null });
  const users = {
    'admin-connected': {
      googleDriveRefreshTokenEncrypted: encryptSecret('drive-refresh-token'),
      googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
    },
    'admin-missing': { googleDriveRefreshTokenEncrypted: null, googleDriveReconnectRequired: false },
    'admin-revoked': { googleDriveRefreshTokenEncrypted: null, googleDriveReconnectRequired: true },
  };
  User.findById = (id) => ({ select: async () => users[id] });
  __setIntegrationValidationProviderFactoriesForTests({
    driveOAuthClientFactory: async (purpose) => {
      assert.equal(purpose, 'drive');
      return {
        setCredentials() {},
        getAccessToken: async () => ({ token: 'drive-access-token' }),
      };
    },
  });
  globalThis.fetch = async (url) => {
    const requestUrl = new URL(String(url));
    assert.equal(requestUrl.origin, 'https://www.googleapis.com');
    assert.equal(requestUrl.pathname, '/drive/v3/files');
    assert.equal(requestUrl.searchParams.get('q'), 'trashed=false');
    assert.equal(requestUrl.searchParams.get('fields'), 'files(id)');
    return { ok: true, status: 200 };
  };

  const verified = await validateIntegration('google_drive', { userId: 'admin-connected' });
  const missing = await validateIntegration('google_drive', { userId: 'admin-missing' });
  const revoked = await validateIntegration('google_drive', { userId: 'admin-revoked' });

  assert.equal(verified.status, 'VALID');
  assert.equal(missing.status, 'PENDING');
  assert.equal(revoked.status, 'EXPIRED');
  assert.doesNotMatch(JSON.stringify([verified, missing, revoked]), /drive-refresh-token|drive-access-token|attendance report/i);
});

test('Firebase project mismatch is reported safely before calling FCM', async () => {
  let fetchCalls = 0;
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === FIREBASE_WEB_CONFIG_SETTING) return { value: { ...firebaseWebConfig, projectId: 'another-test-project' } };
      return null;
    },
  });
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200 };
  };

  const status = await validateIntegration('firebase_messaging');

  assert.equal(status.status, 'INVALID');
  assert.equal(status.configured, false);
  assert.match(status.message, /project IDs do not match/);
  assert.doesNotMatch(JSON.stringify(status), /attendance-test|another-test-project|private_key/);
  assert.equal(fetchCalls, 0);
});

test('FCM verifies non-delivering provider access but stays pending without a saved web config to compare', async () => {
  let fetchCalls = 0;
  SystemSetting.findById = () => ({ lean: async () => null });
  __setIntegrationValidationProviderFactoriesForTests({
    firebaseAuthFactory: () => ({
      getClient: async () => ({ getAccessToken: async () => 'firebase-access-token' }),
    }),
  });
  globalThis.fetch = async (url, options) => {
    fetchCalls += 1;
    assert.equal(String(url), 'https://fcm.googleapis.com/v1/projects/attendance-test/messages:send');
    assert.equal(JSON.parse(options.body).validate_only, true);
    return { ok: true, status: 200 };
  };

  const status = await validateIntegration('firebase_messaging');

  assert.equal(fetchCalls, 1);
  assert.equal(status.status, 'PENDING');
  assert.equal(status.configured, false);
  assert.match(status.message, /no Admin-saved browser configuration/);
  assert.match(status.troubleshooting, /frontend VITE_FIREBASE_\*/);
  assert.doesNotMatch(JSON.stringify(status), /firebase-access-token|private_key|attendance-test/);
});

test('FCM project not-found errors are safe and the health request cannot deliver a notification', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => id === FIREBASE_WEB_CONFIG_SETTING ? { value: firebaseWebConfig } : null,
  });
  __setIntegrationValidationProviderFactoriesForTests({
    firebaseAuthFactory: () => ({
      getClient: async () => ({ getAccessToken: async () => 'firebase-access-token' }),
    }),
  });
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://fcm.googleapis.com/v1/projects/attendance-test/messages:send');
    assert.equal(options.method, 'POST');
    const request = JSON.parse(options.body);
    assert.equal(request.validate_only, true);
    assert.equal(request.message.topic, 'attendance-health-check-no-subscribers');
    assert.equal(Object.hasOwn(request.message, 'token'), false);
    return {
      ok: false,
      status: 404,
      json: async () => ({
        error: {
          status: 'NOT_FOUND',
          message: 'provider-private-error-detail',
        },
      }),
    };
  };

  const status = await validateIntegration('firebase_messaging');

  assert.equal(status.status, 'INVALID');
  assert.equal(status.configured, true);
  assert.match(status.message, /could not find the configured Firebase project/);
  assert.match(status.troubleshooting, /same Google Cloud project/);
  assert.doesNotMatch(JSON.stringify(status), /provider-private-error-detail|firebase-access-token|attendance-test|private_key/);
});

test('reCAPTCHA remains pending when only its backend secret is known', async () => {
  SystemSetting.findById = () => ({ lean: async () => null });
  const status = await validateIntegration('recaptcha');

  assert.equal(status.status, 'PENDING');
  assert.equal(status.configured, false);
  assert.match(status.message, /No Admin-saved reCAPTCHA site key/);
  assert.match(status.troubleshooting, /real login challenge/);
  assert.doesNotMatch(JSON.stringify(status), /test-only-recaptcha-secret/);
});

test('Calendar expiry, Firebase authentication failure, provider timeout, network failure, and missing SMTP configuration are classified', async () => {
  SystemSetting.findById = (id) => ({
    lean: async () => {
      if (id === FIREBASE_WEB_CONFIG_SETTING) return { value: firebaseWebConfig };
      return null;
    },
  });
  User.findById = () => ({
    select: async () => ({
      googleCalendarRefreshTokenEncrypted: encryptSecret('test-refresh-token'),
      googleCalendarOAuthClientId: process.env.GOOGLE_CALENDAR_CLIENT_ID,
    }),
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
