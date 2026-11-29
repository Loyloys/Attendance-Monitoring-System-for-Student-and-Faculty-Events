import { SystemSetting } from '../models/index.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { decryptSecret, encryptSecret, isSecretStorageConfigured } from '../utils/secretBox.js';
import { withOptionalTransaction } from '../utils/optimisticConcurrency.js';

export const GOOGLE_OAUTH_SETTING = 'google_oauth_enabled';
export const GOOGLE_SIGN_IN_CLIENT_ID_SETTING = 'google_signin_client_id';
export const GOOGLE_DRIVE_CLIENT_ID_SETTING = 'google_drive_client_id';
export const GOOGLE_CALENDAR_CLIENT_ID_SETTING = 'google_calendar_client_id';
export const GOOGLE_DRIVE_CLIENT_SECRET_SETTING = 'google_drive_client_secret';
export const GOOGLE_CALENDAR_CLIENT_SECRET_SETTING = 'google_calendar_client_secret';
export const RECAPTCHA_SETTING = 'recaptcha_enabled';
export const RECAPTCHA_SITE_KEY_SETTING = 'recaptcha_site_key';
export const RECAPTCHA_SECRET_KEY_SETTING = 'recaptcha_secret_key';
export const MAP_PICKER_SETTING = 'map_picker_enabled';
export const MAP_TILE_PROVIDER_KEY_SETTING = 'map_tile_provider_api_key';
export const GOOGLE_CALENDAR_SETTING = 'google_calendar_enabled';
export const GOOGLE_DRIVE_SETTING = 'google_drive_enabled';
export const PUSH_NOTIFICATIONS_SETTING = 'push_notifications_enabled';
export const FIREBASE_WEB_CONFIG_SETTING = 'firebase_web_config';

const FIREBASE_WEB_CONFIG_FIELDS = Object.freeze([
  'apiKey',
  'authDomain',
  'projectId',
  'storageBucket',
  'messagingSenderId',
  'appId',
  'vapidKey',
]);

const GOOGLE_CLIENT_ID_SETTINGS = Object.freeze({
  signin: Object.freeze({ settingId: GOOGLE_SIGN_IN_CLIENT_ID_SETTING, environmentClientId: () => env.googleSignInClientId }),
  drive: Object.freeze({ settingId: GOOGLE_DRIVE_CLIENT_ID_SETTING, environmentClientId: () => env.googleDriveClientId }),
  calendar: Object.freeze({ settingId: GOOGLE_CALENDAR_CLIENT_ID_SETTING, environmentClientId: () => env.googleCalendarClientId }),
});

const GOOGLE_CLIENT_SECRET_SETTINGS = Object.freeze({
  drive: Object.freeze({ settingId: GOOGLE_DRIVE_CLIENT_SECRET_SETTING, environmentSecret: () => env.googleDriveClientSecret }),
  calendar: Object.freeze({ settingId: GOOGLE_CALENDAR_CLIENT_SECRET_SETTING, environmentSecret: () => env.googleCalendarClientSecret }),
});

function googleClientIdSetting(provider) {
  if (!Object.hasOwn(GOOGLE_CLIENT_ID_SETTINGS, provider)) {
    throw new AppError(400, 'A valid Google integration is required.');
  }
  const config = GOOGLE_CLIENT_ID_SETTINGS[provider];
  return config;
}

export async function googleOAuthStatus() {
  try {
    const setting = await SystemSetting.findById(GOOGLE_OAUTH_SETTING).lean();
    return { enabled: setting?.value === true, available: true };
  } catch (error) {
    console.error('Could not read the persisted Google OAuth setting:', error?.name || 'unknown error');
    return { enabled: false, available: false };
  }
}

export async function googleSignInClientIdStatus() {
  return googleClientIdStatus('signin');
}

export async function googleClientIdStatus(provider) {
  const config = googleClientIdSetting(provider);
  try {
    const setting = await SystemSetting.findById(config.settingId).lean();
    const overridden = setting != null;
    const status = {
      provider,
      clientId: overridden
        ? (typeof setting.value === 'string' ? setting.value.trim() : '')
        : config.environmentClientId(),
      available: true,
      source: overridden ? 'admin' : 'environment',
      overridden,
    };
    if (Object.hasOwn(GOOGLE_CLIENT_SECRET_SETTINGS, provider)) {
      const secretStatus = await googleClientSecretStatus(provider);
      status.secretConfigured = secretStatus.configured;
      status.secretSource = secretStatus.source;
      if (secretStatus.storageError) status.secretStorageError = true;
    }
    return status;
  } catch (error) {
    console.error(`Could not read the persisted Google ${provider} Client ID setting:`, error?.name || 'unknown error');
    return { provider, clientId: '', available: false, source: null, overridden: false };
  }
}

function googleClientSecretSetting(provider) {
  if (!Object.hasOwn(GOOGLE_CLIENT_SECRET_SETTINGS, provider)) {
    throw new AppError(400, 'A valid Google Drive or Calendar integration is required.');
  }
  return GOOGLE_CLIENT_SECRET_SETTINGS[provider];
}

export async function googleClientSecret(provider) {
  const { secret, source } = await resolveGoogleClientSecret(provider);
  return { secret, source };
}

async function resolveGoogleClientSecret(provider) {
  const config = googleClientSecretSetting(provider);
  let decryptionFailed = false;
  try {
    const setting = await SystemSetting.findById(config.settingId).lean();
    if (typeof setting?.value === 'string' && setting.value) {
      try {
        const secret = decryptSecret(setting.value).trim();
        if (secret) return { secret, source: 'admin', storageError: false };
      } catch {
        decryptionFailed = true;
        console.warn(`[Google ${provider}] Saved client secret could not be decrypted; using the backend environment fallback.`);
      }
    }
  } catch {
    console.warn(`[Google ${provider}] Saved client secret could not be read; using the backend environment fallback.`);
  }
  const secret = config.environmentSecret();
  return {
    secret,
    source: secret ? 'env' : 'missing',
    storageError: decryptionFailed,
  };
}

export async function googleClientSecretStatus(provider) {
  const { secret, source, storageError } = await resolveGoogleClientSecret(provider);
  return { configured: Boolean(secret), source, storageError };
}

async function saveGoogleClientSecret(provider, secretKey, actor, session) {
  const config = googleClientSecretSetting(provider);
  if (typeof secretKey !== 'string' || secretKey.trim().length > 512) {
    throw new AppError(400, 'A valid Google OAuth client secret string is required.');
  }
  const value = secretKey.trim();
  if (value && !isSecretStorageConfigured()) {
    throw new AppError(503, 'EVENT_QR_ENCRYPTION_KEY must be configured before a Google OAuth client secret can be saved.');
  }
  if (value) {
    await SystemSetting.findByIdAndUpdate(
      config.settingId,
      { $set: { value: encryptSecret(value), updatedAt: new Date(), updatedBy: actor?._id || null } },
      {
        upsert: true,
        new: true,
        runValidators: true,
        setDefaultsOnInsert: true,
        ...(session ? { session } : {}),
      },
    );
  } else {
    await SystemSetting.deleteOne(
      { _id: config.settingId },
      session ? { session } : {},
    );
  }
}

async function applyGoogleClientSettings(provider, { clientId, secretKey }, actor, session) {
  if (secretKey !== undefined) await saveGoogleClientSecret(provider, secretKey, actor, session);
  if (clientId !== undefined) {
    const config = googleClientIdSetting(provider);
    await SystemSetting.findByIdAndUpdate(
      config.settingId,
      { $set: { value: clientId.trim(), updatedAt: new Date(), updatedBy: actor?._id || null } },
      {
        upsert: true,
        new: true,
        runValidators: true,
        setDefaultsOnInsert: true,
        ...(session ? { session } : {}),
      },
    );
  }
}

async function applyGoogleClientSettingsWithCompensation(provider, changes, actor) {
  const settingIds = [
    ...(changes.secretKey === undefined ? [] : [googleClientSecretSetting(provider).settingId]),
    ...(changes.clientId === undefined ? [] : [googleClientIdSetting(provider).settingId]),
  ];
  const snapshots = await Promise.all(settingIds.map(async id => ({
    id,
    setting: await SystemSetting.findById(id).lean(),
  })));
  try {
    await applyGoogleClientSettings(provider, changes, actor);
  } catch (error) {
    try {
      for (const { id, setting } of snapshots) {
        if (setting) {
          await SystemSetting.findByIdAndUpdate(
            id,
            { $set: { value: setting.value, updatedAt: setting.updatedAt, updatedBy: setting.updatedBy } },
            { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
          );
        } else {
          await SystemSetting.deleteOne({ _id: id });
        }
      }
    } catch (rollbackError) {
      console.error('Could not fully restore Google OAuth client settings after a failed save:', rollbackError?.name || 'unknown error');
      throw new AppError(503, 'Google OAuth settings could not be fully restored after a failed save. Check the current settings before retrying.');
    }
    throw error;
  }
}

export async function setGoogleClientId(provider, clientId, actor) {
  const config = googleClientIdSetting(provider);
  if (
    typeof clientId !== 'string'
    || clientId.trim().length > 512
    || !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId.trim())
  ) {
    throw new AppError(400, 'A valid Google OAuth web Client ID is required.');
  }
  try {
    await SystemSetting.findByIdAndUpdate(
      config.settingId,
      { $set: { value: clientId.trim(), updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return googleClientIdStatus(provider);
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error(`Could not persist the Google ${provider} Client ID setting:`, error?.name || 'unknown error');
    throw new AppError(503, 'The Google Client ID could not be saved. No setting change was made.');
  }
}

export async function setGoogleClientSettings(provider, { clientId, secretKey }, actor) {
  googleClientIdSetting(provider);
  if (clientId === undefined && secretKey === undefined) {
    throw new AppError(400, 'A Google Client ID or client secret setting is required.');
  }
  if (clientId !== undefined && (
    typeof clientId !== 'string'
    || clientId.trim().length > 512
    || !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId.trim())
  )) {
    throw new AppError(400, 'A valid Google OAuth web Client ID is required.');
  }
  if (secretKey !== undefined) {
    googleClientSecretSetting(provider);
    if (typeof secretKey !== 'string' || secretKey.trim().length > 512) {
      throw new AppError(400, 'A valid Google OAuth client secret string is required.');
    }
    if (secretKey.trim() && !isSecretStorageConfigured()) {
      throw new AppError(503, 'EVENT_QR_ENCRYPTION_KEY must be configured before a Google OAuth client secret can be saved.');
    }
  }
  try {
    if (clientId !== undefined && secretKey !== undefined) {
      await withOptionalTransaction(
        session => applyGoogleClientSettings(provider, { clientId, secretKey }, actor, session),
        () => applyGoogleClientSettingsWithCompensation(provider, { clientId, secretKey }, actor),
      );
    } else {
      await applyGoogleClientSettings(provider, { clientId, secretKey }, actor);
    }
    return googleClientIdStatus(provider);
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist Google OAuth client settings:', error?.name || 'unknown error');
    throw new AppError(503, 'The Google OAuth client settings could not be saved. No setting change was confirmed.');
  }
}

export async function resetGoogleClientId(provider) {
  const config = googleClientIdSetting(provider);
  try {
    await SystemSetting.deleteOne({ _id: config.settingId });
    return googleClientIdStatus(provider);
  } catch (error) {
    console.error(`Could not reset the Google ${provider} Client ID setting:`, error?.name || 'unknown error');
    throw new AppError(503, 'The Google Client ID could not be reset. No setting change was made.');
  }
}

export async function setGoogleOAuthStatus(enabled, actor) {
  if (typeof enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
  try {
    await SystemSetting.findByIdAndUpdate(
      GOOGLE_OAUTH_SETTING,
      { $set: { value: enabled, updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return googleOAuthStatus();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist the Google OAuth setting:', error?.name || 'unknown error');
    throw new AppError(503, 'The Google OAuth setting could not be saved. No setting change was made.');
  }
}

function environmentRecaptchaSecret() {
  return process.env.RECAPTCHA_SECRET_KEY?.trim() || '';
}

async function resolveRecaptchaSecret() {
  try {
    const setting = await SystemSetting.findById(RECAPTCHA_SECRET_KEY_SETTING).lean();
    if (typeof setting?.value === 'string' && setting.value) {
      try {
        const secret = decryptSecret(setting.value).trim();
        if (secret) return { secret, source: 'admin' };
      } catch {
        console.warn('[reCAPTCHA] Saved secret could not be decrypted; using the backend environment fallback.');
      }
    }
  } catch {
    console.warn('[reCAPTCHA] Saved secret could not be read; using the backend environment fallback.');
  }
  const secret = environmentRecaptchaSecret();
  return { secret, source: secret ? 'env' : 'missing' };
}

export async function recaptchaSecret() {
  return (await resolveRecaptchaSecret()).secret;
}

export async function recaptchaStatus() {
  try {
    const [setting, siteKeySetting, resolvedSecret] = await Promise.all([
      SystemSetting.findById(RECAPTCHA_SETTING).lean(),
      SystemSetting.findById(RECAPTCHA_SITE_KEY_SETTING).lean(),
      resolveRecaptchaSecret(),
    ]);
    const siteKey = typeof siteKeySetting?.value === 'string' ? siteKeySetting.value.trim() : '';
    const secretConfigured = Boolean(resolvedSecret.secret);
    return {
      enabled: setting?.value === true,
      siteKey,
      overridden: Boolean(siteKeySetting && siteKey),
      secretConfigured,
      secretSource: resolvedSecret.source,
      configured: Boolean(siteKey) && secretConfigured,
      available: true,
    };
  } catch (error) {
    console.error('Could not read the persisted reCAPTCHA setting:', error?.name || 'unknown error');
    const resolvedSecret = await resolveRecaptchaSecret();
    return {
      enabled: false,
      siteKey: '',
      overridden: false,
      secretConfigured: Boolean(resolvedSecret.secret),
      secretSource: resolvedSecret.source,
      configured: false,
      available: false,
    };
  }
}

export async function setRecaptchaStatus(enabled, actor, siteKey, secretKey) {
  if (typeof enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
  if (siteKey !== undefined && (typeof siteKey !== 'string' || siteKey.length > 512)) {
    throw new AppError(400, 'A valid reCAPTCHA site key string is required.');
  }
  if (secretKey !== undefined && (typeof secretKey !== 'string' || secretKey.trim().length > 512)) {
    throw new AppError(400, 'A valid reCAPTCHA secret key string is required.');
  }
  if (typeof siteKey === 'string'
    && /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(siteKey.trim())) {
    throw new AppError(400, 'A Google OAuth Client ID cannot be used as a reCAPTCHA site key. Enter the site key from Google reCAPTCHA settings.');
  }
  const normalizedSecret = typeof secretKey === 'string' ? secretKey.trim() : undefined;
  if (normalizedSecret) {
    if (!isSecretStorageConfigured()) {
      throw new AppError(503, 'EVENT_QR_ENCRYPTION_KEY must be configured before an Admin reCAPTCHA secret can be saved.');
    }
  }
  const effectiveSecret = normalizedSecret !== undefined
    ? normalizedSecret || environmentRecaptchaSecret()
    : await recaptchaSecret();
  if (enabled && siteKey !== '' && !effectiveSecret && normalizedSecret === undefined) {
    throw new AppError(400, 'reCAPTCHA is missing its backend secret. Save an Admin secret or configure RECAPTCHA_SECRET_KEY in the backend environment.');
  }
  try {
    if (normalizedSecret !== undefined) {
      if (normalizedSecret) {
        await SystemSetting.findByIdAndUpdate(
          RECAPTCHA_SECRET_KEY_SETTING,
          { $set: { value: encryptSecret(normalizedSecret), updatedAt: new Date(), updatedBy: actor?._id || null } },
          { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
        );
      } else {
        await SystemSetting.deleteOne({ _id: RECAPTCHA_SECRET_KEY_SETTING });
      }
    }
    if (siteKey !== undefined) {
      if (siteKey.trim()) {
        await SystemSetting.findByIdAndUpdate(
          RECAPTCHA_SITE_KEY_SETTING,
          { $set: { value: siteKey.trim(), updatedAt: new Date(), updatedBy: actor?._id || null } },
          { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
        );
      } else {
        await SystemSetting.deleteOne({ _id: RECAPTCHA_SITE_KEY_SETTING });
      }
    }

    await SystemSetting.findByIdAndUpdate(
      RECAPTCHA_SETTING,
      { $set: { value: enabled, updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return recaptchaStatus();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist the reCAPTCHA settings:', error?.name || 'unknown error');
    throw new AppError(503, 'The reCAPTCHA settings could not be saved. Reload settings to confirm the current configuration.');
  }
}

export async function mapPickerStatus() {
  try {
    const [setting, keySetting] = await Promise.all([
      SystemSetting.findById(MAP_PICKER_SETTING).lean(),
      SystemSetting.findById(MAP_TILE_PROVIDER_KEY_SETTING).lean(),
    ]);
    return {
      enabled: setting?.value === true,
      tileProviderKeyConfigured: typeof keySetting?.value === 'string' && Boolean(keySetting.value),
      available: true,
    };
  } catch (error) {
    console.error('Could not read the persisted map picker setting:', error?.name || 'unknown error');
    return { enabled: false, tileProviderKeyConfigured: false, available: false };
  }
}

export async function setMapPickerStatus(enabled, actor, tileProviderApiKey) {
  if (typeof enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
  if (tileProviderApiKey !== undefined && (typeof tileProviderApiKey !== 'string' || tileProviderApiKey.length > 4096)) {
    throw new AppError(400, 'A valid tile provider API key string is required.');
  }
  try {
    if (tileProviderApiKey !== undefined) {
      const value = tileProviderApiKey.trim();
      if (value) {
        if (!isSecretStorageConfigured()) {
          throw new AppError(503, 'Secure key storage is unavailable. The tile provider API key was not saved.');
        }
        await SystemSetting.findByIdAndUpdate(
          MAP_TILE_PROVIDER_KEY_SETTING,
          { $set: { value: encryptSecret(value), updatedAt: new Date(), updatedBy: actor?._id || null } },
          { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
        );
      } else {
        await SystemSetting.deleteOne({ _id: MAP_TILE_PROVIDER_KEY_SETTING });
      }
    }
    await SystemSetting.findByIdAndUpdate(
      MAP_PICKER_SETTING,
      { $set: { value: enabled, updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return mapPickerStatus();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist the map picker setting:', error?.name || 'unknown error');
    throw new AppError(503, 'The map picker setting could not be saved. No setting change was made.');
  }
}

export async function googleCalendarSettingStatus() {
  try {
    const setting = await SystemSetting.findById(GOOGLE_CALENDAR_SETTING).lean();
    return { enabled: setting?.value !== false, available: true };
  } catch (error) {
    console.error('Could not read the persisted Google Calendar setting:', error?.name || 'unknown error');
    return { enabled: false, available: false };
  }
}

export async function setGoogleCalendarSettingStatus(enabled, actor) {
  if (typeof enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
  try {
    await SystemSetting.findByIdAndUpdate(
      GOOGLE_CALENDAR_SETTING,
      { $set: { value: enabled, updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return googleCalendarSettingStatus();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist the Google Calendar setting:', error?.name || 'unknown error');
    throw new AppError(503, 'The Google Calendar setting could not be saved. No setting change was made.');
  }
}

export async function googleDriveSettingStatus() {
  try {
    const setting = await SystemSetting.findById(GOOGLE_DRIVE_SETTING).lean();
    return { enabled: setting?.value === true, available: true };
  } catch (error) {
    console.error('Could not read the persisted Google Drive setting:', error?.name || 'unknown error');
    return { enabled: false, available: false };
  }
}

export async function setGoogleDriveSettingStatus(enabled, actor) {
  if (typeof enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
  try {
    await SystemSetting.findByIdAndUpdate(
      GOOGLE_DRIVE_SETTING,
      { $set: { value: enabled, updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return googleDriveSettingStatus();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist the Google Drive setting:', error?.name || 'unknown error');
    throw new AppError(503, 'The Google Drive setting could not be saved.');
  }
}

export async function pushNotificationsSettingStatus() {
  try {
    const setting = await SystemSetting.findById(PUSH_NOTIFICATIONS_SETTING).lean();
    return { enabled: setting?.value === true, available: true };
  } catch (error) {
    console.error('Could not read the push notifications setting:', error?.name || 'unknown error');
    return { enabled: false, available: false };
  }
}

export async function setPushNotificationsSettingStatus(enabled, actor) {
  if (typeof enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
  try {
    await SystemSetting.findByIdAndUpdate(
      PUSH_NOTIFICATIONS_SETTING,
      { $set: { value: enabled, updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return pushNotificationsSettingStatus();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist the push notifications setting:', error?.name || 'unknown error');
    throw new AppError(503, 'The push notifications setting could not be saved. No setting change was made.');
  }
}

export function validateFirebaseWebConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new AppError(400, 'A Firebase web configuration object is required.');
  }
  const unexpectedFields = Object.keys(config).filter(field => !FIREBASE_WEB_CONFIG_FIELDS.includes(field));
  if (unexpectedFields.length) {
    throw new AppError(400, 'Only Firebase web configuration fields are accepted. Server credentials must remain in backend environment variables.');
  }

  const normalized = {};
  for (const field of FIREBASE_WEB_CONFIG_FIELDS) {
    const value = config[field];
    const optional = field === 'authDomain' || field === 'storageBucket';
    if (optional && value === undefined) {
      normalized[field] = '';
      continue;
    }
    if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > 512) {
      throw new AppError(400, `A valid Firebase ${field} value is required.`);
    }
    normalized[field] = value.trim();
  }
  if (!/^AIza[A-Za-z0-9_-]{20,}$/.test(normalized.apiKey)) {
    throw new AppError(400, 'Enter a valid Firebase Web API key.');
  }
  if (!/^[A-Za-z0-9_-]{20,}$/.test(normalized.vapidKey)) {
    throw new AppError(400, 'Enter a valid Firebase VAPID public key.');
  }
  if (!/^[a-z0-9][a-z0-9-]{5,29}$/.test(normalized.projectId)) {
    throw new AppError(400, 'Enter a valid Firebase project ID.');
  }
  if (!/^\d+$/.test(normalized.messagingSenderId)) {
    throw new AppError(400, 'The Firebase messaging sender ID must contain only digits.');
  }
  if ((normalized.authDomain && !/^[A-Za-z0-9.-]+$/.test(normalized.authDomain))
    || (normalized.storageBucket && !/^[A-Za-z0-9.-]+$/.test(normalized.storageBucket))) {
    throw new AppError(400, 'Enter valid Firebase auth domain and storage bucket host names.');
  }
  if (!new RegExp(`^\\d+:${normalized.messagingSenderId}:web:[A-Za-z0-9]+$`).test(normalized.appId)) {
    throw new AppError(400, 'The Firebase app ID must be a web app ID that matches the messaging sender ID.');
  }
  return normalized;
}

export async function firebaseWebConfigStatus() {
  try {
    const setting = await SystemSetting.findById(FIREBASE_WEB_CONFIG_SETTING).lean();
    let firebaseWebConfig = null;
    if (setting?.value && typeof setting.value === 'object' && !Array.isArray(setting.value)) {
      try {
        firebaseWebConfig = validateFirebaseWebConfig(setting.value);
      } catch (error) {
        console.error('Stored Firebase web configuration is invalid:', error?.message || 'unknown error');
        firebaseWebConfig = null;
      }
    }
    return {
      firebaseWebConfig,
      firebaseWebConfigConfigured: Boolean(firebaseWebConfig),
      firebaseWebConfigAvailable: true,
    };
  } catch (error) {
    console.error('Could not read the Firebase web configuration:', error?.name || 'unknown error');
    return {
      firebaseWebConfig: null,
      firebaseWebConfigConfigured: false,
      firebaseWebConfigAvailable: false,
    };
  }
}

export async function setFirebaseWebConfig(config, actor) {
  const firebaseWebConfig = validateFirebaseWebConfig(config);
  try {
    await SystemSetting.findByIdAndUpdate(
      FIREBASE_WEB_CONFIG_SETTING,
      { $set: { value: firebaseWebConfig, updatedAt: new Date(), updatedBy: actor?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return firebaseWebConfigStatus();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error('Could not persist the Firebase web configuration:', error?.name || 'unknown error');
    throw new AppError(503, 'The Firebase web configuration could not be saved.');
  }
}

export async function resetFirebaseWebConfig() {
  try {
    await SystemSetting.deleteOne({ _id: FIREBASE_WEB_CONFIG_SETTING });
    return firebaseWebConfigStatus();
  } catch (error) {
    console.error('Could not reset the Firebase web configuration:', error?.name || 'unknown error');
    throw new AppError(503, 'The Firebase web configuration could not be reset.');
  }
}
