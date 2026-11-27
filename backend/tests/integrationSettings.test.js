import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

const configuredClientId = '1234567890-environment-default.apps.googleusercontent.com';
const configuredDriveClientId = '9876543210-drive-default.apps.googleusercontent.com';
const configuredCalendarClientId = '2468013579-calendar-default.apps.googleusercontent.com';
process.env.NODE_ENV = 'test';
process.env.CUSTOM_GOOGLE_CLIENT_ID = configuredClientId;
process.env.GOOGLE_DRIVE_CLIENT_ID = configuredDriveClientId;
process.env.GOOGLE_CALENDAR_CLIENT_ID = configuredCalendarClientId;
process.env.RECAPTCHA_SECRET_KEY = 'test-single-recaptcha-secret';
process.env.EVENT_QR_ENCRYPTION_KEY = 'test-only-encryption-key-with-at-least-32-characters';

const { SystemSetting } = await import('../src/models/index.js');
const {
  updateGoogleOAuthSettings,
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
  RECAPTCHA_SETTING,
  RECAPTCHA_SITE_KEY_SETTING,
  firebaseWebConfigStatus,
  googleSignInClientIdStatus,
  googleClientIdStatus,
  mapPickerStatus,
  recaptchaStatus,
  resetFirebaseWebConfig,
  setMapPickerStatus,
  setGoogleClientId,
  resetGoogleClientId,
  setRecaptchaStatus,
  setFirebaseWebConfig,
} = await import('../src/services/systemSettingsService.js');

const originalFindById = SystemSetting.findById;
const originalFindByIdAndUpdate = SystemSetting.findByIdAndUpdate;
const originalDeleteOne = SystemSetting.deleteOne;
const originalConsoleError = console.error;
let stored;

function installSettingsMocks() {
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
  assert.equal(stored.get(GOOGLE_SIGN_IN_CLIENT_ID_SETTING), overrides.signin);
  assert.equal(stored.get(GOOGLE_CALENDAR_CLIENT_ID_SETTING), overrides.calendar);

  const signinReset = await resetGoogleClientId('signin');
  assert.equal(signinReset.clientId, configuredClientId);
  assert.equal(stored.get(GOOGLE_CALENDAR_CLIENT_ID_SETTING), overrides.calendar);
  const calendarReset = await resetGoogleClientId('calendar');
  assert.equal(calendarReset.clientId, configuredCalendarClientId);
  assert.deepEqual(
    await Promise.all(['signin', 'drive', 'calendar'].map(googleClientIdStatus)),
    [
      { provider: 'signin', clientId: configuredClientId, available: true, source: 'environment', overridden: false },
      { provider: 'drive', clientId: configuredDriveClientId, available: true, source: 'environment', overridden: false },
      { provider: 'calendar', clientId: configuredCalendarClientId, available: true, source: 'environment', overridden: false },
    ],
  );
  assert.equal(stored.has('google_client_id'), true);
});

test('Admin Settings rejects client IDs instead of accepting credential overrides', async () => {
  await assert.rejects(
    updateGoogleOAuthSettings({
      body: { enabled: true, clientId: '9876543210-admin-override.apps.googleusercontent.com' },
    }, {}),
    (error) => error.status === 400,
  );
});

test('reCAPTCHA reset removes only its Admin key override and disables the setting', async () => {
  stored = new Map([
    [RECAPTCHA_SITE_KEY_SETTING, 'test-public-site-key'],
    [RECAPTCHA_SETTING, true],
    [GOOGLE_OAUTH_SETTING, true],
  ]);
  installSettingsMocks();

  const reset = await setRecaptchaStatus(false, { _id: 'admin-test' }, '');

  assert.equal(reset.enabled, false);
  assert.equal(reset.siteKey, '');
  assert.equal(stored.has(RECAPTCHA_SITE_KEY_SETTING), false);
  assert.equal(stored.get(GOOGLE_OAUTH_SETTING), true);
});

test('Admin reCAPTCHA site key remains editable and takes precedence over the environment fallback', async () => {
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

test('Admin Settings rejects reCAPTCHA secret fields', async () => {
  const submittedSecret = 'not-accepted';
  await assert.rejects(
    updateRecaptchaSettings({
      body: { enabled: false, secretKey: submittedSecret },
      user: {},
    }, {}),
    (error) => error.status === 400 && !error.message.includes(submittedSecret),
  );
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
