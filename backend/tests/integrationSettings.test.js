import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

const configuredClientId = '1234567890-environment-default.apps.googleusercontent.com';
const configuredDriveClientId = '9876543210-drive-default.apps.googleusercontent.com';
const configuredCalendarClientId = '2468013579-calendar-default.apps.googleusercontent.com';
process.env.NODE_ENV = 'test';
process.env.CUSTOM_GOOGLE_CLIENT_ID = configuredClientId;
process.env.GOOGLE_DRIVE_CLIENT_ID = configuredDriveClientId;
process.env.GOOGLE_CALENDAR_CLIENT_ID = configuredCalendarClientId;
process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test-drive-client-secret';
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-calendar-client-secret';
process.env.RECAPTCHA_SECRET_KEY = 'test-single-recaptcha-secret';
process.env.EVENT_QR_ENCRYPTION_KEY = 'test-only-encryption-key-with-at-least-32-characters';

const { AuditLog, SystemSetting } = await import('../src/models/index.js');
const {
  updateGoogleOAuthSettings,
  updateGoogleClientIdSettings,
  updateRecaptchaSettings,
} = await import('../src/controllers/adminController.js');
const {
  FIREBASE_WEB_CONFIG_SETTING,
  GOOGLE_CALENDAR_CLIENT_ID_SETTING,
  GOOGLE_DRIVE_CLIENT_ID_SETTING,
  GOOGLE_OAUTH_SETTING,
  GOOGLE_SIGN_IN_CLIENT_ID_SETTING,
  MAP_PICKER_SETTING,
  MAP_TILE_PROVIDER_KEY_SETTING,
  GOOGLE_DRIVE_CLIENT_SECRET_SETTING,
  GOOGLE_CALENDAR_CLIENT_SECRET_SETTING,
  RECAPTCHA_SETTING,
  RECAPTCHA_SECRET_KEY_SETTING,
  RECAPTCHA_SITE_KEY_SETTING,
  firebaseWebConfigStatus,
  googleSignInClientIdStatus,
  googleClientIdStatus,
  mapPickerStatus,
  recaptchaStatus,
  recaptchaSecret,
  googleClientSecret,
  setGoogleClientSettings,
  resetFirebaseWebConfig,
  setMapPickerStatus,
  setGoogleClientId,
  resetGoogleClientId,
  setRecaptchaStatus,
  setFirebaseWebConfig,
} = await import('../src/services/systemSettingsService.js');
const { decryptSecret } = await import('../src/utils/secretBox.js');
const {
  __resetTransactionAdaptersForTests,
  __setTransactionAdaptersForTests,
} = await import('../src/utils/optimisticConcurrency.js');

const originalFindById = SystemSetting.findById;
const originalFindByIdAndUpdate = SystemSetting.findByIdAndUpdate;
const originalDeleteOne = SystemSetting.deleteOne;
const originalConsoleError = console.error;
let stored;

function installSettingsMocks() {
  __setTransactionAdaptersForTests({
    hello: async () => ({ setName: 'test-replica-set' }),
    startSession: async () => {
      let inTransaction = false;
      return {
        startTransaction: () => { inTransaction = true; },
        inTransaction: () => inTransaction,
        commitTransaction: async () => { inTransaction = false; },
        abortTransaction: async () => { inTransaction = false; },
        endSession: async () => {},
      };
    },
  });
  SystemSetting.findById = (id) => ({
    lean: async () => stored.has(id) ? { value: stored.get(id) } : null,
  });
  SystemSetting.findByIdAndUpdate = async (id, update) => {
    stored.set(id, update.$set.value);
    return { value: update.$set.value };
  };
  SystemSetting.deleteOne = async ({ _id }) => ({ deletedCount: Number(stored.delete(_id)) });
}

afterEach(() => {
  SystemSetting.findById = originalFindById;
  SystemSetting.findByIdAndUpdate = originalFindByIdAndUpdate;
  SystemSetting.deleteOne = originalDeleteOne;
  console.error = originalConsoleError;
  __resetTransactionAdaptersForTests();
});

test('legacy Admin client-ID overrides cannot replace backend Google Sign-in configuration', async () => {
  const legacyOverride = '9876543210-old-shared.apps.googleusercontent.com';
  stored = new Map([['google_client_id', legacyOverride]]);
  installSettingsMocks();

  const status = await googleSignInClientIdStatus();
  assert.equal(status.clientId, configuredClientId);
  assert.equal(status.available, true);
  assert.equal(stored.get('google_client_id'), legacyOverride);
});

test('Google client IDs save and reset independently with environment-only defaults', async () => {
  const overrides = {
    signin: '1111111111-admin-signin.apps.googleusercontent.com',
    drive: '2222222222-admin-drive.apps.googleusercontent.com',
    calendar: '3333333333-admin-calendar.apps.googleusercontent.com',
  };
  stored = new Map([['google_client_id', '5555555555-legacy-shared.apps.googleusercontent.com']]);
  installSettingsMocks();

  for (const provider of ['signin', 'drive', 'calendar']) {
    const saved = await setGoogleClientId(provider, overrides[provider], { _id: 'admin-test' });
    assert.equal(saved.clientId, overrides[provider]);
    assert.equal(saved.source, 'admin');
    assert.equal(saved.overridden, true);
  }
  assert.equal(stored.get(GOOGLE_SIGN_IN_CLIENT_ID_SETTING), overrides.signin);
  assert.equal(stored.get(GOOGLE_DRIVE_CLIENT_ID_SETTING), overrides.drive);
  assert.equal(stored.get(GOOGLE_CALENDAR_CLIENT_ID_SETTING), overrides.calendar);

  const driveReset = await resetGoogleClientId('drive');
  assert.equal(driveReset.clientId, configuredDriveClientId);
  assert.equal(driveReset.source, 'environment');
  assert.equal(driveReset.secretSource, 'env');
  assert.equal(stored.get(GOOGLE_SIGN_IN_CLIENT_ID_SETTING), overrides.signin);
  assert.equal(stored.get(GOOGLE_CALENDAR_CLIENT_ID_SETTING), overrides.calendar);

  const signinReset = await resetGoogleClientId('signin');
  assert.equal(signinReset.clientId, configuredClientId);
  assert.equal(stored.get(GOOGLE_CALENDAR_CLIENT_ID_SETTING), overrides.calendar);
  const calendarReset = await resetGoogleClientId('calendar');
  assert.equal(calendarReset.clientId, configuredCalendarClientId);
  assert.equal(calendarReset.secretSource, 'env');
  assert.deepEqual(
    await Promise.all(['signin', 'drive', 'calendar'].map(googleClientIdStatus)),
    [
      { provider: 'signin', clientId: configuredClientId, available: true, source: 'environment', overridden: false },
      { provider: 'drive', clientId: configuredDriveClientId, available: true, source: 'environment', overridden: false, secretConfigured: true, secretSource: 'env' },
      { provider: 'calendar', clientId: configuredCalendarClientId, available: true, source: 'environment', overridden: false, secretConfigured: true, secretSource: 'env' },
    ],
  );
  assert.equal(stored.has('google_client_id'), true);
});

test('Drive and Calendar secrets save encrypted independently, report safe sources, and clear to env', async () => {
  stored = new Map();
  installSettingsMocks();
  const driveSecret = 'admin-drive-secret-never-returned';
  const calendarSecret = 'admin-calendar-secret-never-returned';

  const drive = await setGoogleClientSettings('drive', { secretKey: driveSecret }, { _id: 'admin-test' });
  const calendar = await setGoogleClientSettings('calendar', { secretKey: calendarSecret }, { _id: 'admin-test' });
  assert.equal(stored.has(GOOGLE_DRIVE_CLIENT_SECRET_SETTING), true);
  assert.equal(stored.has(GOOGLE_CALENDAR_CLIENT_SECRET_SETTING), true);
  assert.notEqual(stored.get(GOOGLE_DRIVE_CLIENT_SECRET_SETTING), driveSecret);
  assert.notEqual(stored.get(GOOGLE_CALENDAR_CLIENT_SECRET_SETTING), calendarSecret);
  assert.equal(decryptSecret(stored.get(GOOGLE_DRIVE_CLIENT_SECRET_SETTING)), driveSecret);
  assert.equal(decryptSecret(stored.get(GOOGLE_CALENDAR_CLIENT_SECRET_SETTING)), calendarSecret);
  assert.equal(drive.secretSource, 'admin');
  assert.equal(calendar.secretSource, 'admin');
  assert.doesNotMatch(JSON.stringify({ drive, calendar }), new RegExp(`${driveSecret}|${calendarSecret}`));
  assert.deepEqual(await googleClientSecret('drive'), { secret: driveSecret, source: 'admin' });
  assert.deepEqual(await googleClientSecret('calendar'), { secret: calendarSecret, source: 'admin' });

  await setGoogleClientSettings('drive', { secretKey: '' }, { _id: 'admin-test' });
  await setGoogleClientSettings('calendar', { secretKey: '' }, { _id: 'admin-test' });
  assert.equal(stored.has(GOOGLE_DRIVE_CLIENT_SECRET_SETTING), false);
  assert.equal(stored.has(GOOGLE_CALENDAR_CLIENT_SECRET_SETTING), false);
  assert.deepEqual(await googleClientSecret('drive'), { secret: 'test-drive-client-secret', source: 'env' });
  assert.deepEqual(await googleClientSecret('calendar'), { secret: 'test-calendar-client-secret', source: 'env' });
});

test('saving a Google client ID and secret together encrypts both fields in one transaction', async () => {
  stored = new Map();
  installSettingsMocks();
  const saved = await setGoogleClientSettings('drive', {
    clientId: '2222222222-atomic-drive.apps.googleusercontent.com',
    secretKey: 'atomic-drive-secret',
  }, { _id: 'admin-test' });
  assert.equal(saved.clientId, '2222222222-atomic-drive.apps.googleusercontent.com');
  assert.equal(saved.secretSource, 'admin');
  assert.equal(decryptSecret(stored.get(GOOGLE_DRIVE_CLIENT_SECRET_SETTING)), 'atomic-drive-secret');
  assert.equal(stored.get(GOOGLE_DRIVE_CLIENT_ID_SETTING), '2222222222-atomic-drive.apps.googleusercontent.com');
});

test('saving a Google client secret requires a valid EVENT_QR_ENCRYPTION_KEY', async () => {
  const previousKey = process.env.EVENT_QR_ENCRYPTION_KEY;
  stored = new Map();
  installSettingsMocks();
  try {
    for (const invalidKey of [undefined, 'too-short']) {
      if (invalidKey === undefined) delete process.env.EVENT_QR_ENCRYPTION_KEY;
      else process.env.EVENT_QR_ENCRYPTION_KEY = invalidKey;
      await assert.rejects(
        setGoogleClientSettings('calendar', { secretKey: 'must-not-save' }, { _id: 'admin-test' }),
        error => error.status === 503 && /EVENT_QR_ENCRYPTION_KEY/.test(error.message),
      );
      assert.equal(stored.has(GOOGLE_CALENDAR_CLIENT_SECRET_SETTING), false);
    }
  } finally {
    if (previousKey === undefined) delete process.env.EVENT_QR_ENCRYPTION_KEY;
    else process.env.EVENT_QR_ENCRYPTION_KEY = previousKey;
  }
});

test('a damaged Google secret reports the effective .env fallback and only a safe storage warning', async () => {
  const damagedCiphertext = 'damaged-ciphertext-must-not-be-returned-or-logged';
  const originalWarn = console.warn;
  const capturedWarnings = [];
  stored = new Map([[GOOGLE_DRIVE_CLIENT_SECRET_SETTING, damagedCiphertext]]);
  installSettingsMocks();
  console.warn = (...parts) => capturedWarnings.push(parts.join(' '));
  try {
    const status = await googleClientIdStatus('drive');
    assert.equal(status.secretSource, 'env');
    assert.equal(status.secretConfigured, true);
    assert.equal(status.secretStorageError, true);
    assert.doesNotMatch(JSON.stringify(status), new RegExp(damagedCiphertext));
    assert.doesNotMatch(capturedWarnings.join('\n'), new RegExp(damagedCiphertext));
  } finally {
    console.warn = originalWarn;
  }
});

test('Google client-secret settings response and audit/log paths never contain secret material', async () => {
  stored = new Map();
  installSettingsMocks();
  const secret = 'never-log-or-return-this-secret';
  const capturedLogs = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  const originalAuditCreate = AuditLog.create;
  const auditEntries = [];
  AuditLog.create = async entry => { auditEntries.push(entry); return entry; };
  console.log = (...parts) => capturedLogs.push(parts.join(' '));
  console.warn = (...parts) => capturedLogs.push(parts.join(' '));
  console.error = (...parts) => capturedLogs.push(parts.join(' '));
  let responseBody;
  try {
    await updateGoogleClientIdSettings({
      params: { provider: 'drive' },
      body: { clientId: configuredDriveClientId, secretKey: secret },
      user: { _id: 'admin-test' },
    }, {
      json: body => { responseBody = body; },
    });
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
    AuditLog.create = originalAuditCreate;
  }
  assert.equal(responseBody.secretSource, 'admin');
  assert.doesNotMatch(JSON.stringify(responseBody), new RegExp(secret));
  assert.doesNotMatch(capturedLogs.join('\n'), new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(stored.get(GOOGLE_DRIVE_CLIENT_SECRET_SETTING)), new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(auditEntries), new RegExp(secret));
});

test('Admin Settings rejects client IDs instead of accepting credential overrides', async () => {
  await assert.rejects(
    updateGoogleOAuthSettings({
      body: { enabled: true, clientId: '9876543210-admin-override.apps.googleusercontent.com' },
    }, {}),
    (error) => error.status === 400,
  );
});

test('reCAPTCHA reset removes the Admin key override and preserves the enabled state', async () => {
  stored = new Map([
    [RECAPTCHA_SITE_KEY_SETTING, 'test-public-site-key'],
    [RECAPTCHA_SETTING, true],
    [GOOGLE_OAUTH_SETTING, true],
  ]);
  installSettingsMocks();

  const reset = await setRecaptchaStatus(true, { _id: 'admin-test' }, '');

  assert.equal(reset.enabled, true);
  assert.equal(reset.siteKey, '');
  assert.equal(reset.overridden, false);
  assert.equal(stored.has(RECAPTCHA_SITE_KEY_SETTING), false);
  assert.equal(stored.get(GOOGLE_OAUTH_SETTING), true);
});

test('reCAPTCHA can reset its site-key override while the backend secret is missing', async () => {
  const previousSecret = process.env.RECAPTCHA_SECRET_KEY;
  delete process.env.RECAPTCHA_SECRET_KEY;
  stored = new Map([
    [RECAPTCHA_SITE_KEY_SETTING, 'test-public-site-key'],
    [RECAPTCHA_SETTING, true],
  ]);
  installSettingsMocks();

  try {
    const reset = await setRecaptchaStatus(true, { _id: 'admin-test' }, '');
    assert.equal(reset.enabled, true);
    assert.equal(reset.siteKey, '');
    assert.equal(reset.secretConfigured, false);
    assert.equal(stored.has(RECAPTCHA_SITE_KEY_SETTING), false);
  } finally {
    if (previousSecret === undefined) delete process.env.RECAPTCHA_SECRET_KEY;
    else process.env.RECAPTCHA_SECRET_KEY = previousSecret;
  }
});

test('Admin reCAPTCHA site key remains editable and is reported as the active override', async () => {
  stored = new Map([
    [RECAPTCHA_SITE_KEY_SETTING, 'stale-admin-site-key'],
    [RECAPTCHA_SETTING, true],
  ]);
  installSettingsMocks();

  const saved = await setRecaptchaStatus(true, { _id: 'admin-test' }, 'updated-admin-site-key');
  const status = await recaptchaStatus();

  assert.equal(saved.siteKey, 'updated-admin-site-key');
  assert.equal(status.siteKey, 'updated-admin-site-key');
});

test('the single site-key status reports configuration without returning the secret', async () => {
  stored = new Map([[RECAPTCHA_SITE_KEY_SETTING, 'test-site-key']]);
  installSettingsMocks();

  const status = await recaptchaStatus();
  assert.equal(status.siteKey, 'test-site-key');
  assert.equal(status.overridden, true);
  assert.equal(status.secretConfigured, true);
  assert.equal(status.configured, true);
  assert.doesNotMatch(JSON.stringify(status), /test-single-recaptcha-secret/);
});

test('Admin Settings rejects a Google OAuth Client ID as a reCAPTCHA site key', async () => {
  stored = new Map();
  installSettingsMocks();
  await assert.rejects(
    setRecaptchaStatus(false, { _id: 'admin-test' }, '123456789-test.apps.googleusercontent.com'),
    (error) => error.status === 400 && /cannot be used as a reCAPTCHA site key/.test(error.message),
  );
  assert.equal(stored.has(RECAPTCHA_SITE_KEY_SETTING), false);
});

test('Admin Settings stores a write-only encrypted reCAPTCHA secret', async () => {
  const submittedSecret = 'admin-recaptcha-secret';
  stored = new Map();
  installSettingsMocks();
  let responseBody;
  await updateRecaptchaSettings({
    body: { enabled: false, secretKey: ` ${submittedSecret} ` },
    user: {},
  }, {
    json: (body) => { responseBody = body; },
  });

  assert.notEqual(stored.get(RECAPTCHA_SECRET_KEY_SETTING), submittedSecret);
  assert.equal(decryptSecret(stored.get(RECAPTCHA_SECRET_KEY_SETTING)), submittedSecret);
  assert.equal(await recaptchaSecret(), submittedSecret);
  assert.equal(responseBody.secretSource, 'admin');
  assert.doesNotMatch(JSON.stringify(responseBody), new RegExp(submittedSecret));
});

test('Admin Settings rejects secret fields other than secretKey', async () => {
  await assert.rejects(
    updateRecaptchaSettings({
      body: { enabled: false, recaptchaSecret: 'not-accepted' },
      user: {},
    }, {}),
    (error) => error.status === 400 && !error.message.includes('not-accepted'),
  );
});

test('reCAPTCHA secret uses environment fallback after no saved value or a clear', async () => {
  stored = new Map();
  installSettingsMocks();
  assert.equal(await recaptchaSecret(), 'test-single-recaptcha-secret');
  assert.equal((await recaptchaStatus()).secretSource, 'env');

  await setRecaptchaStatus(false, { _id: 'admin-test' }, undefined, 'temporary-admin-secret');
  await setRecaptchaStatus(false, { _id: 'admin-test' }, undefined, '');
  assert.equal(stored.has(RECAPTCHA_SECRET_KEY_SETTING), false);
  assert.equal(await recaptchaSecret(), 'test-single-recaptcha-secret');
  assert.equal((await recaptchaStatus()).secretSource, 'env');
});

test('saving an Admin reCAPTCHA secret requires EVENT_QR_ENCRYPTION_KEY', async () => {
  const previousKey = process.env.EVENT_QR_ENCRYPTION_KEY;
  delete process.env.EVENT_QR_ENCRYPTION_KEY;
  stored = new Map();
  installSettingsMocks();
  try {
    await assert.rejects(
      setRecaptchaStatus(false, { _id: 'admin-test' }, undefined, 'secret-not-saved'),
      error => error.status === 503 && /EVENT_QR_ENCRYPTION_KEY/.test(error.message),
    );
    assert.equal(stored.has(RECAPTCHA_SECRET_KEY_SETTING), false);
  } finally {
    if (previousKey === undefined) delete process.env.EVENT_QR_ENCRYPTION_KEY;
    else process.env.EVENT_QR_ENCRYPTION_KEY = previousKey;
  }
});

test('corrupt saved reCAPTCHA ciphertext falls back to env without logging ciphertext', async () => {
  const ciphertext = 'not-a-valid-ciphertext';
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...parts) => warnings.push(parts.join(' '));
  stored = new Map([[RECAPTCHA_SECRET_KEY_SETTING, ciphertext]]);
  installSettingsMocks();
  try {
    const status = await recaptchaStatus();
    assert.equal(await recaptchaSecret(), 'test-single-recaptcha-secret');
    assert.equal(status.secretConfigured, true);
    assert.equal(status.secretSource, 'env');
    assert.doesNotMatch(warnings.join('\n'), new RegExp(ciphertext));
    assert.doesNotMatch(JSON.stringify(status), new RegExp(ciphertext));
  } finally {
    console.warn = originalWarn;
  }
});

test('map-picker reset clears the encrypted key and restores the hidden default', async () => {
  stored = new Map([[GOOGLE_OAUTH_SETTING, true]]);
  installSettingsMocks();
  const privateTileKey = 'test-only-private-tile-key';

  await setMapPickerStatus(true, { _id: 'admin-test' }, privateTileKey);
  assert.equal(stored.has(MAP_TILE_PROVIDER_KEY_SETTING), true);

  const reset = await setMapPickerStatus(false, { _id: 'admin-test' }, '');
  assert.equal(reset.enabled, false);
  assert.equal(reset.tileProviderKeyConfigured, false);
  assert.equal(stored.has(MAP_TILE_PROVIDER_KEY_SETTING), false);
  assert.equal(stored.get(GOOGLE_OAUTH_SETTING), true);
  assert.doesNotMatch(JSON.stringify(reset), new RegExp(privateTileKey));
});

test('Firebase web-config reset clears only the Admin override for frontend environment fallback', async () => {
  stored = new Map();
  installSettingsMocks();
  const config = {
    apiKey: 'AIzaSyTestFirebaseWebApiKey000000000',
    authDomain: 'attendance-test.firebaseapp.com',
    projectId: 'attendance-test',
    storageBucket: 'attendance-test.firebasestorage.app',
    messagingSenderId: '696332399690',
    appId: '1:696332399690:web:ccd6602a07a1978b4422b3',
    vapidKey: 'BFDmIchOfLp8j3oZ6drOef3so9oilBl8N8gMlHTdtizj9GTT9e8BMHuBy_mMpg8b2NtwisdIsFJZ6nNZW-aaNVQ',
  };
  await setFirebaseWebConfig(config, { _id: 'admin-test' });
  assert.equal((await firebaseWebConfigStatus()).firebaseWebConfigConfigured, true);

  const reset = await resetFirebaseWebConfig();
  assert.equal(reset.firebaseWebConfig, null);
  assert.equal(reset.firebaseWebConfigConfigured, false);
  assert.equal(stored.has(FIREBASE_WEB_CONFIG_SETTING), false);
});

test('failed secret persistence logs no key material and returns a generic error', async () => {
  stored = new Map();
  installSettingsMocks();
  const privateTileKey = 'test-only-private-tile-key';
  const logs = [];
  console.error = (...parts) => logs.push(parts.join(' '));
  SystemSetting.findByIdAndUpdate = async () => {
    throw new Error(`database failure for ${privateTileKey}`);
  };

  await assert.rejects(setMapPickerStatus(true, { _id: 'admin-test' }, privateTileKey), /setting could not be saved/i);
  assert.doesNotMatch(logs.join('\n'), new RegExp(privateTileKey));
});
