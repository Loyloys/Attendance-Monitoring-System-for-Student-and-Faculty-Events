import crypto from 'node:crypto';
import { User, UserProfile } from '../models/index.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { decryptSecret, encryptSecret } from '../utils/secretBox.js';
import { createGoogleOAuthClient, beginGoogleAuthorization, completeGoogleAuthorization, googleOAuthConfiguration } from './googleOAuthService.js';
import { googleDriveSettingStatus, setGoogleDriveSettingStatus } from './systemSettingsService.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const MAX_REPORT_BYTES = 10 * 1024 * 1024;
const inFlightUploads = new Map();
let activeUploads = 0;

let dependencies = {
  User,
  UserProfile,
  createOAuthClient: createGoogleOAuthClient,
  completeAuthorization: completeGoogleAuthorization,
  fetch: (...args) => fetch(...args),
};

function reconnectError() {
  return new AppError(409, 'Google Drive authorization is missing or expired. Reconnect Google Drive in Admin Settings.', undefined, 'google_drive_reconnect_required');
}

function invalidGrant(error) {
  return /invalid_grant|invalid_client|unauthorized_client|invalid credentials|invalid_token/i.test(
    `${error?.message || ''} ${error?.response?.data?.error || ''}`,
  );
}

export async function googleDriveConnectionStatus(user) {
  const [setting, configuration] = await Promise.all([googleDriveSettingStatus(), googleOAuthConfiguration('drive')]);
  const { missing, clientId } = configuration;
  const credentialsChanged = Boolean(
    user?.googleDriveRefreshTokenEncrypted
    && user.googleDriveOAuthClientId !== clientId
  );
  return {
    enabled: setting.enabled,
    settingAvailable: setting.available,
    configured: missing.length === 0,
    connected: Boolean(user?.googleDriveRefreshTokenEncrypted),
    reconnectRequired: Boolean(user?.googleDriveReconnectRequired || credentialsChanged),
    missing,
  };
}

export async function googleDriveAuthorizationUrl(request) {
  return beginGoogleAuthorization(request, 'drive');
}

export async function completeGoogleDriveAuthorization(request, code, state) {
  const { tokens, clientId } = await dependencies.completeAuthorization(request, code, state, 'drive');
  const user = await dependencies.User.findById(request.session.userId)
    .select('+googleDriveRefreshTokenEncrypted +googleDriveOAuthClientId');
  if (!user || !user.isActive || user.archivedAt) {
    throw new AppError(401, 'Your Admin session has expired. Sign in again.');
  }
  const profile = await dependencies.UserProfile.findOne({ userId: user._id }).lean();
  if (profile?.role !== 'admin') throw new AppError(403, 'Only an Admin can connect Google Drive.');
  if (!tokens.refresh_token) {
    throw new AppError(400, 'Google did not provide a Drive refresh credential. Reconnect Google Drive and approve access.');
  }
  user.googleDriveRefreshTokenEncrypted = encryptSecret(tokens.refresh_token);
  user.googleDriveOAuthClientId = clientId;
  user.googleDriveConnectedAt = new Date();
  user.googleDriveReconnectRequired = false;
  await user.save();
}

export async function setGoogleDriveEnabled(enabled, actor) {
  if (enabled) {
    const { missing } = await googleOAuthConfiguration('drive');
    if (missing.length) {
      throw new AppError(400, 'Google Drive cannot be enabled until its OAuth credentials and encrypted token storage are configured.');
    }
  }
  return setGoogleDriveSettingStatus(enabled, actor);
}

export async function disconnectGoogleDrive(userId) {
  const user = await dependencies.User.findById(userId)
    .select('+googleDriveRefreshTokenEncrypted +googleDriveOAuthClientId');
  if (!user) throw new AppError(401, 'Your Admin session has expired. Sign in again.');
  user.googleDriveRefreshTokenEncrypted = null;
  user.googleDriveConnectedAt = null;
  user.googleDriveOAuthClientId = '';
  user.googleDriveReconnectRequired = false;
  await user.save();
  return googleDriveConnectionStatus(user);
}

export async function resetGoogleDriveIntegration(userId, actor) {
  await setGoogleDriveSettingStatus(false, actor);
  return disconnectGoogleDrive(userId);
}

function safeFilename(filename, reportType) {
  if (typeof filename !== 'string' || filename.length > 200 || !/\.pdf$/i.test(filename)) {
    throw new AppError(400, 'A valid PDF filename is required.');
  }
  const normalized = filename.replace(/[^A-Za-z0-9_.-]/g, '_');
  return normalized || `COT_${reportType}_attendance_report.pdf`;
}

async function tokenFor(user) {
  if (!user?.googleDriveRefreshTokenEncrypted) throw reconnectError();
  const { clientId } = await googleOAuthConfiguration('drive');
  if (user.googleDriveOAuthClientId !== clientId) {
    user.googleDriveReconnectRequired = true;
    await user.save();
    throw reconnectError();
  }
  try {
    const oauth = await dependencies.createOAuthClient('drive');
    oauth.setCredentials({ refresh_token: decryptSecret(user.googleDriveRefreshTokenEncrypted) });
    const token = await oauth.getAccessToken();
    if (!token?.token) throw reconnectError();
    return token.token;
  } catch (error) {
    if (error instanceof AppError && error.code === 'google_drive_reconnect_required') throw error;
    if (invalidGrant(error)) {
      user.googleDriveReconnectRequired = true;
      await user.save();
      throw reconnectError();
    }
    throw new AppError(502, 'Google Drive could not refresh its authorization. Try reconnecting from Admin Settings.');
  }
}

async function driveRequest(url, options, user) {
  let response;
  try {
    response = await dependencies.fetch(url, {
      ...options,
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new AppError(502, 'Google Drive did not respond before the request timed out.');
    }
    throw error;
  }
  if (response.ok) {
    try {
      return await response.json();
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new AppError(502, 'Google Drive did not respond before the request timed out.');
      }
      throw error;
    }
  }
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  const reasons = payload?.error?.errors?.map((item) => item.reason) || [];
  if (response.status === 401 || reasons.some((reason) => ['authError', 'invalidCredentials', 'insufficientPermissions'].includes(reason))) {
    user.googleDriveReconnectRequired = true;
    await user.save();
    throw reconnectError();
  }
  if (response.status === 403 && reasons.includes('accessNotConfigured')) {
    throw new AppError(502, 'Google Drive API is not enabled for this Google Cloud project.');
  }
  throw new AppError(502, 'Google Drive could not save the attendance report. Check the Drive API setup and try again.');
}

async function uploadOnce({ userId, reportType, filename, pdf }) {
  if (!['student', 'faculty'].includes(reportType)) throw new AppError(400, 'Only Student and Faculty attendance reports can be saved to Drive.');
  const setting = await googleDriveSettingStatus();
  if (!setting.available) throw new AppError(503, 'The Google Drive setting is unavailable.');
  if (!setting.enabled) throw new AppError(409, 'Google Drive uploads are disabled by an Admin.', undefined, 'google_drive_disabled');
  if (!Buffer.isBuffer(pdf) || pdf.length < 5 || pdf.length > MAX_REPORT_BYTES || pdf.subarray(0, 4).toString('ascii') !== '%PDF') {
    throw new AppError(400, 'Upload a valid PDF attendance report up to 10 MB.');
  }
  const name = safeFilename(filename, reportType);
  const user = await dependencies.User.findById(userId)
    .select('+googleDriveRefreshTokenEncrypted +googleDriveOAuthClientId');
  const token = await tokenFor(user);
  const fingerprint = crypto.createHash('sha256').update(String(userId)).update(reportType).update(pdf).digest('hex');
  const query = new URLSearchParams({
    q: `appProperties has { key='attendanceReportSha256' and value='${fingerprint}' } and trashed=false`,
    spaces: 'drive',
    fields: 'files(id,name,webViewLink)',
    pageSize: '1',
  });
  const existing = await driveRequest(`${DRIVE_API}?${query}`, {
    headers: { authorization: `Bearer ${token}` },
  }, user);
  if (existing.files?.[0]) return { ...existing.files[0], duplicate: true };

  const boundary = `attendance-${crypto.randomBytes(18).toString('hex')}`;
  const metadata = JSON.stringify({
    name,
    mimeType: 'application/pdf',
    appProperties: { attendanceReportSha256: fingerprint },
  });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`),
    pdf,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const uploadQuery = new URLSearchParams({ uploadType: 'multipart', fields: 'id,name,webViewLink' });
  const file = await driveRequest(`${DRIVE_UPLOAD_API}?${uploadQuery}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': `multipart/related; boundary=${boundary}`,
    },
    body,
  }, user);
  if (!file.id) throw new AppError(502, 'Google Drive did not confirm that the report was saved.');
  return { ...file, duplicate: false };
}

export async function saveAttendanceReportToDrive(options) {
  if (!Buffer.isBuffer(options?.pdf)) return uploadOnce(options);
  const key = `${options.userId}:${options.reportType}:${crypto.createHash('sha256').update(options.pdf).digest('hex')}`;
  const existing = inFlightUploads.get(key);
  if (existing) return existing;
  if (activeUploads >= env.driveUploadConcurrency) {
    const error = new AppError(503, 'Google Drive uploads are temporarily busy. Please try again shortly.');
    error.retryAfterSeconds = 5;
    throw error;
  }
  activeUploads += 1;
  const upload = uploadOnce(options).finally(() => {
    activeUploads -= 1;
    inFlightUploads.delete(key);
  });
  inFlightUploads.set(key, upload);
  return upload;
}

export function __setGoogleDriveDependenciesForTest(overrides = {}) {
  dependencies = { ...dependencies, ...overrides };
}

export function __resetGoogleDriveDependenciesForTest() {
  dependencies = {
    User,
    UserProfile,
    createOAuthClient: createGoogleOAuthClient,
    completeAuthorization: completeGoogleAuthorization,
    fetch: (...args) => fetch(...args),
  };
  inFlightUploads.clear();
  activeUploads = 0;
}

export const __googleDriveMaxReportBytesForTest = MAX_REPORT_BYTES;
