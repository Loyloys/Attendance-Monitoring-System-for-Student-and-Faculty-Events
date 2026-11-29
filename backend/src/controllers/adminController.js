import {
  addAttendance,
  adminState,
  archiveAdminUser,
  approveSignupRequest,
  correctAttendance,
  createAdminUser,
  deleteAdminUser,
  deleteAttendance,
  deleteForm,
  listAuditLog,
  listSignupRequests,
  rejectSignupRequest,
  resendUserPasswordSetup as resendUserPasswordSetupService,
  restoreArchivedAdminUser,
  saveForm,
  updateAdminUser,
} from '../services/adminService.js';

import {
  listUserEventRegistrations,
} from '../services/adminService.js';

import { archiveLegacyBrowserState } from '../services/legacyBrowserImportService.js';
import { googleOAuthStatus, googleSignInClientIdStatus, googleClientIdStatus, setGoogleClientSettings, resetGoogleClientId, setGoogleOAuthStatus, recaptchaStatus, setRecaptchaStatus, mapPickerStatus, setMapPickerStatus, googleCalendarSettingStatus, setGoogleCalendarSettingStatus, pushNotificationsSettingStatus, setPushNotificationsSettingStatus, firebaseWebConfigStatus, setFirebaseWebConfig, resetFirebaseWebConfig } from '../services/systemSettingsService.js';
import { googleDriveConnectionStatus, resetGoogleDriveIntegration, saveAttendanceReportToDrive, setGoogleDriveEnabled } from '../services/googleDriveService.js';
import { pushNotificationConfiguration } from '../services/pushNotificationService.js';
import { createAnnouncement, listAnnouncements } from '../services/announcementService.js';
import { resendPasswordSetup } from '../services/emailSignupService.js';
import { User } from '../models/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { SignupRequest } from '../models/index.js';
import { recordAudit } from '../services/auditService.js';
import { verifyGoogleCredentials } from '../services/googleOAuthService.js';
import {
  sendAdminSettingsEmailCode,
  verifyAdminSettingsEmailCode,
  verifyAdminSettingsPin,
} from '../services/adminSettingsAccessService.js';
import {
  getIntegrationStatus,
  getIntegrationStatuses,
  invalidateIntegrationStatus,
  validateAllIntegrations,
  validateIntegrationDraft,
  validateIntegration,
} from '../services/integrationValidationService.js';

async function recordSettingsChange(actor, detail) {
  await recordAudit({ actor, action: 'settings_updated', detail });
}

export async function state(request, response) {
  response.json(await adminState());
}

export async function importLegacyBrowserState(request, response) {
  const result = await archiveLegacyBrowserState(request.user, request.body.payload);
  await recordAudit({ actor: request.user, action: 'legacy_data_imported', detail: 'Imported legacy browser data.' });
  response.status(201).json(result);
}

// AD003: who changed whose role, and when.
export async function auditLog(request, response) {
  response.json(await listAuditLog(request.query));
}

export async function integrationStatuses(request, response) {
  response.json(await getIntegrationStatuses({ userId: request.user?._id }));
}

export async function integrationStatus(request, response) {
  response.json(await getIntegrationStatus(request.params.provider, { userId: request.user?._id }));
}

export async function validateIntegrationController(request, response) {
  response.json(await validateIntegration(request.params.provider, { userId: request.user?._id }, { force: true }));
}

export async function validateIntegrationDraftController(request, response) {
  response.json(await validateIntegrationDraft(
    request.params.provider,
    request.body,
    { userId: request.user?._id },
  ));
}

export async function validateAllIntegrationsController(request, response) {
  response.json(await validateAllIntegrations({ userId: request.user?._id }, { force: true }));
}

export async function createUser(request, response) {
  response.status(201).json(await createAdminUser(request.body, request.user));
}

export async function verifyAdminSettingsPinController(request, response) {
  await verifyAdminSettingsPin(request, request.body?.pin);
  response.json({ verified: true });
}

export async function sendAdminSettingsEmailCodeController(request, response) {
  await sendAdminSettingsEmailCode(request, request.body?.purpose);
  response.json({ sent: true });
}

export async function verifyAdminSettingsEmailCodeController(request, response) {
  const purpose = request.body?.purpose;
  verifyAdminSettingsEmailCode(request, purpose, request.body?.emailCode);
  response.json({
    verified: true,
    ...(purpose === 'pin_reset'
      ? { detail: 'Email verified. Set the new SU_PIN in the backend .env file and restart the backend.' }
      : {}),
  });
}

// AD003.3: pending signup requests (no User exists yet).
export async function signupRequests(request, response) {
  response.json(await listSignupRequests(request.query.status));
}

export async function approveSignup(request, response) {
  response.status(201).json(await approveSignupRequest(request.params.requestId, request.body, request.user));
}

export async function rejectSignup(request, response) {
  response.json(await rejectSignupRequest(request.params.requestId, request.body?.revision, request.user));
}

export async function googleOAuthSettings(request, response) {
  const [status, clientId] = await Promise.all([googleOAuthStatus(), googleSignInClientIdStatus()]);
  if (!status.available || !clientId.available) {
    response.status(503).json({ detail: 'The persistent Google OAuth setting is unavailable; Google sign-in remains disabled.' });
    return;
  }
  response.json({ ...status, configured: Boolean(clientId.clientId) });
}

export async function updateGoogleOAuthSettings(request, response) {
  const body = request.body || {};
  if (Object.hasOwn(body, 'clientId')) {
    throw new AppError(400, 'Google credentials are backend-only configuration and cannot be changed in Admin Settings.');
  }
  const status = await setGoogleOAuthStatus(body.enabled, request.user);
  invalidateIntegrationStatus('google_oauth');
  await recordSettingsChange(request.user, 'Updated Google sign-in setting.');
  response.json(status);
}

export async function googleClientIdSettings(request, response) {
  const status = await googleClientIdStatus(request.params.provider);
  if (!status.available) {
    response.status(503).json({ detail: 'The Google Client ID setting could not be read. Please try again.' });
    return;
  }
  response.json(status);
}

export async function verifyGoogleCredentialsController(request, response) {
  response.json(await verifyGoogleCredentials(request.params.provider));
}

export async function updateGoogleClientIdSettings(request, response) {
  const provider = request.params.provider;
  const body = request.body || {};
  if (Object.keys(body).some(key => key !== 'secretKey' && /secret/i.test(key))) {
    throw new AppError(400, 'Only the secretKey field is accepted for Google client secret configuration.');
  }
  if (body.secretKey !== undefined && typeof body.secretKey !== 'string') {
    throw new AppError(400, 'A valid Google OAuth client secret string is required.');
  }
  const secretKey = typeof body.secretKey === 'string' ? body.secretKey.trim() : undefined;
  if (secretKey !== undefined && secretKey.length > 512) {
    throw new AppError(400, 'A valid Google OAuth client secret string is required.');
  }
  const status = await setGoogleClientSettings(
    provider,
    { clientId: body.clientId, secretKey },
    request.user,
  );
  const integration = { signin: 'google_oauth', drive: 'google_drive', calendar: 'google_calendar' }[provider];
  invalidateIntegrationStatus(integration, {}, { allUsers: true });
  await recordSettingsChange(request.user, `Updated Google ${provider} client settings.`);
  response.json(status);
}

export async function resetGoogleClientIdSettings(request, response) {
  const provider = request.params.provider;
  const status = await resetGoogleClientId(provider);
  const integration = { signin: 'google_oauth', drive: 'google_drive', calendar: 'google_calendar' }[provider];
  invalidateIntegrationStatus(integration, {}, { allUsers: true });
  await recordSettingsChange(request.user, `Reset Google ${provider} Client ID to its backend environment default.`);
  response.json(status);
}

export async function recaptchaSettings(request, response) {
  const status = await recaptchaStatus();
  if (!status.available) {
    response.status(503).json({ detail: 'The persistent reCAPTCHA setting could not be read. Please try again.' });
    return;
  }
  response.json(status);
}

export async function updateRecaptchaSettings(request, response) {
  const body = request.body || {};
  if (Object.keys(body).some((key) => key !== 'secretKey' && /secret/i.test(key))) {
    throw new AppError(400, 'Only the secretKey field is accepted for reCAPTCHA secret configuration.');
  }
  if (body.secretKey !== undefined && typeof body.secretKey !== 'string') {
    throw new AppError(400, 'A valid reCAPTCHA secret key string is required.');
  }
  const secretKey = typeof body.secretKey === 'string' ? body.secretKey.trim() : undefined;
  if (secretKey !== undefined && secretKey.length > 512) {
    throw new AppError(400, 'A valid reCAPTCHA secret key string is required.');
  }
  const status = await setRecaptchaStatus(
    body.enabled,
    request.user,
    body.siteKey,
    secretKey,
  );
  invalidateIntegrationStatus('recaptcha');
  await recordSettingsChange(request.user, 'Updated reCAPTCHA settings.');
  response.json(status);
}

export async function mapPickerSettings(request, response) {
  const status = await mapPickerStatus();
  if (!status.available) {
    response.status(503).json({ detail: 'The persistent map picker setting is unavailable; map picker remains disabled.' });
    return;
  }
  response.json(status);
}

export async function updateMapPickerSettings(request, response) {
  const status = await setMapPickerStatus(request.body.enabled, request.user, request.body.tileProviderApiKey);
  await recordSettingsChange(request.user, 'Updated map picker settings.');
  response.json(status);
}

export async function googleCalendarSettings(request, response) {
  const status = await googleCalendarSettingStatus();
  if (!status.available) {
    response.status(503).json({ detail: 'The persistent Google Calendar setting is unavailable; Calendar remains disabled.' });
    return;
  }
  response.json(status);
}

export async function updateGoogleCalendarSettings(request, response) {
  const status = await setGoogleCalendarSettingStatus(request.body.enabled, request.user);
  invalidateIntegrationStatus('google_calendar', { userId: request.user?._id });
  await recordSettingsChange(request.user, 'Updated Google Calendar settings.');
  response.json(status);
}

export async function googleDriveSettings(request, response) {
  const user = await User.findById(request.user._id)
    .select('+googleDriveRefreshTokenEncrypted +googleDriveOAuthClientId')
    .lean();
  const status = await googleDriveConnectionStatus(user);
  if (!status.settingAvailable) {
    response.status(503).json({ detail: 'The persistent Google Drive setting is unavailable.' });
    return;
  }
  response.json(status);
}

export async function updateGoogleDriveSettings(request, response) {
  await setGoogleDriveEnabled(request.body.enabled, request.user);
  invalidateIntegrationStatus('google_drive', { userId: request.user?._id });
  const status = await googleDriveSettingsResult(request.user._id);
  await recordSettingsChange(request.user, 'Updated Google Drive settings.');
  response.json(status);
}

async function googleDriveSettingsResult(userId) {
  const user = await User.findById(userId)
    .select('+googleDriveRefreshTokenEncrypted +googleDriveOAuthClientId')
    .lean();
  return googleDriveConnectionStatus(user);
}

export async function resetGoogleDriveSettings(request, response) {
  const status = await resetGoogleDriveIntegration(request.user._id, request.user);
  invalidateIntegrationStatus('google_drive', { userId: request.user?._id });
  await recordSettingsChange(request.user, 'Reset Google Drive integration.');
  response.json(status);
}

export async function saveAdminReportToGoogleDrive(request, response) {
  const file = await saveAttendanceReportToDrive({
    userId: request.user._id,
    reportType: request.params.reportType,
    filename: request.get('x-report-filename'),
    pdf: request.body,
  });
  await recordAudit({
    actor: request.user,
    action: 'report_exported',
    detail: `Exported the ${request.params.reportType} attendance report to Google Drive.`,
  });
  response.status(file.duplicate ? 200 : 201).json(file);
}

export async function logAdminReportExport(request, response) {
  const reportType = request.body?.reportType;
  if (!['student', 'faculty'].includes(reportType)) {
    throw new ValidationError({ reportType: 'Choose a valid attendance report type.' });
  }
  await recordAudit({
    actor: request.user,
    action: 'report_exported',
    detail: `Downloaded the ${reportType} attendance report.`,
  });
  response.status(204).end();
}

export async function pushNotificationsSettings(request, response) {
  const [status, webConfig] = await Promise.all([
    pushNotificationsSettingStatus(),
    firebaseWebConfigStatus(),
  ]);
  if (!status.available) {
    response.status(503).json({ detail: 'The persistent push notifications setting is unavailable.' });
    return;
  }
  if (!webConfig.firebaseWebConfigAvailable) {
    response.status(503).json({ detail: 'The Firebase web configuration is temporarily unavailable.' });
    return;
  }
  response.json({ ...status, ...webConfig, configured: pushNotificationConfiguration().configured });
}

export async function updatePushNotificationsSettings(request, response) {
  const body = request.body || {};
  if (Object.hasOwn(body, 'firebaseWebConfig')) {
    const [webConfig, status] = await Promise.all([
      setFirebaseWebConfig(body.firebaseWebConfig, request.user),
      pushNotificationsSettingStatus(),
    ]);
    invalidateIntegrationStatus('firebase_messaging');
    await recordSettingsChange(request.user, 'Updated push notification web configuration.');
    response.json({ ...status, ...webConfig, configured: pushNotificationConfiguration().configured });
    return;
  }
  if (body.resetFirebaseWebConfig === true) {
    const [webConfig, status] = await Promise.all([
      resetFirebaseWebConfig(),
      pushNotificationsSettingStatus(),
    ]);
    invalidateIntegrationStatus('firebase_messaging');
    await recordSettingsChange(request.user, 'Reset push notification web configuration.');
    response.json({ ...status, ...webConfig, configured: pushNotificationConfiguration().configured });
    return;
  }
  if (body.enabled === true && !pushNotificationConfiguration().configured) {
    throw new AppError(400, 'Configure Firebase credentials and the token encryption key before enabling push notifications.');
  }
  const webConfig = await firebaseWebConfigStatus();
  if (!webConfig.firebaseWebConfigAvailable) {
    response.status(503).json({ detail: 'The Firebase web configuration is temporarily unavailable.' });
    return;
  }
  const status = await setPushNotificationsSettingStatus(body.enabled, request.user);
  invalidateIntegrationStatus('firebase_messaging');
  await recordSettingsChange(request.user, 'Updated push notification setting.');
  response.json({ ...status, ...webConfig, configured: pushNotificationConfiguration().configured });
}

export async function adminAnnouncements(request, response) {
  response.json(await listAnnouncements('admin'));
}

export async function createAdminAnnouncement(request, response) {
  response.status(201).json(await createAnnouncement(request.body, request.user));
}

export async function userAnnouncements(request, response) {
  response.json(await listAnnouncements(request.user.profile?.role));
}

export async function resendSignupPasswordSetup(request, response) {
  const signup = await SignupRequest.findById(request.params.requestId).lean();
  if (!signup || signup.status !== 'approved') throw new NotFoundError('Approved signup request not found.');
  const user = await User.findOne({ emailNormalized: signup.googleEmailNormalized }).select('+passwordHash');
  if (!user) throw new NotFoundError('Approved signup account not found.');
  response.json(await resendPasswordSetup(user, signup._id));
}

// Authorized Admin resend for any approved account that never completed setup
// (for example it missed the approval email). Reuses the same eligibility rule.
export async function resendUserPasswordSetupLink(request, response) {
  response.json(await resendUserPasswordSetupService(request.params.accountId, request.user));
}

// Per-user event registrations. Kept separate from the user list so an
// administrator can inspect one person's registrations, and their attendance for
// those events, as two independent facts. Administrator-only, via adminRoutes.
export async function userRegistrations(request, response) {
  response.json(await listUserEventRegistrations(request.params.accountId));
}

export async function updateUser(request, response) {
  response.json(await updateAdminUser(request.params.accountId, request.body, request.user));
}

export async function deleteUser(request, response) {
  await deleteAdminUser(request.params.accountId, request.body?.revision, request.user);
  response.status(204).end();
}

export async function archiveUser(request, response) {
  response.json(await archiveAdminUser(request.params.accountId, request.body?.revision, request.user));
}

export async function restoreUser(request, response) {
  response.json(await restoreArchivedAdminUser(request.params.accountId, request.body?.revision, request.user));
}

export async function createAttendance(request, response) {
  response.status(201).json(await addAttendance(request.body, request.user));
}

export async function updateAttendance(request, response) {
  response.json(await correctAttendance(request.params.recordId, request.body, request.user));
}

export async function removeAttendance(request, response) {
  await deleteAttendance(request.params.recordId, request.body?.revision, request.user);
  response.status(204).end();
}

export async function createOrUpdateForm(request, response) {
  const result = await saveForm(request.body, request.user);
  response.status(request.body.id ? 200 : 201).json(result);
}

export async function removeForm(request, response) {
  await deleteForm(request.params.formId, request.body?.revision, request.user);
  response.status(204).end();
}
