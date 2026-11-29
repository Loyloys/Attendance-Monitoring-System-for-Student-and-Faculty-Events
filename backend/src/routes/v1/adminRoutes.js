import { Router } from 'express';
import express from 'express';
import * as controller from '../../controllers/adminController.js';
import { requireAuthentication } from '../../middleware/authentication.js';
import { requireAdmin } from '../../middleware/admin.js';
import { requireAdminSettingsAccess, requireAdminSettingsChange } from '../../middleware/adminSettingsAccess.js';
import {
  adminSettingsPinLimiter,
  attendanceWriteLimiter,
  driveUploadLimiter,
  emailActionLimiter,
  integrationValidationLimiter,
} from '../../middleware/rateLimits.js';
import { asyncRoute } from '../../utils/errors.js';

const router = Router();
// The login page must read the persisted enforcement state before a session
// exists. The response contains only public capability metadata; updates remain
// protected by the admin middleware below.
router.get('/admin/settings/recaptcha/', asyncRoute(controller.recaptchaSettings));
router.use('/admin', requireAdmin);
router.post('/admin/settings/access/verify-pin/', adminSettingsPinLimiter, asyncRoute(controller.verifyAdminSettingsPinController));
router.post('/admin/settings/access/send-code/', emailActionLimiter, asyncRoute(controller.sendAdminSettingsEmailCodeController));
router.post('/admin/settings/access/verify-code/', asyncRoute(controller.verifyAdminSettingsEmailCodeController));
router.use('/admin/settings', requireAdminSettingsAccess);
router.get('/admin/settings/integrations/', asyncRoute(controller.integrationStatuses));
router.get('/admin/settings/integrations/:provider/', asyncRoute(controller.integrationStatus));
router.post('/admin/settings/integrations/:provider/validate/', integrationValidationLimiter, asyncRoute(controller.validateIntegrationController));
router.post('/admin/settings/integrations/:provider/validate-draft/', integrationValidationLimiter, asyncRoute(controller.validateIntegrationDraftController));
router.post('/admin/settings/integrations/validate-all/', integrationValidationLimiter, asyncRoute(controller.validateAllIntegrationsController));
router.get('/admin/state/', asyncRoute(controller.state));
router.get('/admin/audit-log/', asyncRoute(controller.auditLog));
router.get('/admin/settings/google-oauth/', asyncRoute(controller.googleOAuthSettings));
router.put('/admin/settings/google-oauth/', requireAdminSettingsChange, asyncRoute(controller.updateGoogleOAuthSettings));
router.get('/admin/settings/google-client-id/:provider/', asyncRoute(controller.googleClientIdSettings));
router.put('/admin/settings/google-client-id/:provider/', requireAdminSettingsChange, asyncRoute(controller.updateGoogleClientIdSettings));
router.delete('/admin/settings/google-client-id/:provider/', requireAdminSettingsChange, asyncRoute(controller.resetGoogleClientIdSettings));
router.post('/admin/settings/google-credentials/:provider/verify/', integrationValidationLimiter, asyncRoute(controller.verifyGoogleCredentialsController));
router.put('/admin/settings/recaptcha/', requireAdminSettingsChange, asyncRoute(controller.updateRecaptchaSettings));
router.get('/admin/settings/map-picker/', asyncRoute(controller.mapPickerSettings));
router.put('/admin/settings/map-picker/', requireAdminSettingsChange, asyncRoute(controller.updateMapPickerSettings));
router.get('/admin/settings/google-calendar/', asyncRoute(controller.googleCalendarSettings));
router.put('/admin/settings/google-calendar/', requireAdminSettingsChange, asyncRoute(controller.updateGoogleCalendarSettings));
router.get('/admin/settings/google-drive/', asyncRoute(controller.googleDriveSettings));
router.put('/admin/settings/google-drive/', requireAdminSettingsChange, asyncRoute(controller.updateGoogleDriveSettings));
router.post('/admin/settings/google-drive/reset/', requireAdminSettingsChange, asyncRoute(controller.resetGoogleDriveSettings));
router.get('/admin/settings/push-notifications/', asyncRoute(controller.pushNotificationsSettings));
router.put('/admin/settings/push-notifications/', requireAdminSettingsChange, asyncRoute(controller.updatePushNotificationsSettings));
router.get('/admin/announcements/', asyncRoute(controller.adminAnnouncements));
router.post('/admin/announcements/', asyncRoute(controller.createAdminAnnouncement));
router.get('/announcements/', requireAuthentication, asyncRoute(controller.userAnnouncements));
router.post('/admin/import-legacy-browser/', asyncRoute(controller.importLegacyBrowserState));
router.post('/admin/users/', asyncRoute(controller.createUser));
// AD003.3: pending signup requests. Listed for review; approval
// creates the User, rejection only marks the request. No User exists before approval.
router.get('/admin/signup-requests/', asyncRoute(controller.signupRequests));
router.post('/admin/signup-requests/:requestId/approve/', asyncRoute(controller.approveSignup));
router.post('/admin/signup-requests/:requestId/reject/', asyncRoute(controller.rejectSignup));
router.post('/admin/signup-requests/:requestId/password-setup/', asyncRoute(controller.resendSignupPasswordSetup));
// Smallest addition: resend for any approved account (covers emailed links that
// were never delivered/completed); eligibility is enforced in the service.
router.post('/admin/users/:accountId/password-setup/', asyncRoute(controller.resendUserPasswordSetupLink));
// Declared before the `/admin/users/:accountId/` route so "registrations" is not
// swallowed as an account id. The shared `requireAdmin` middleware above
// already restricts this to administrators.
router.get('/admin/users/:accountId/registrations/', asyncRoute(controller.userRegistrations));
router.post('/admin/users/:accountId/archive/', asyncRoute(controller.archiveUser));
router.post('/admin/users/:accountId/restore/', asyncRoute(controller.restoreUser));
router.route('/admin/users/:accountId/').patch(asyncRoute(controller.updateUser)).delete(asyncRoute(controller.deleteUser));
router.post('/admin/attendance/', attendanceWriteLimiter, asyncRoute(controller.createAttendance));
router.route('/admin/attendance/:recordId/')
  .patch(attendanceWriteLimiter, asyncRoute(controller.updateAttendance))
  .delete(attendanceWriteLimiter, asyncRoute(controller.removeAttendance));
router.post('/admin/forms/', asyncRoute(controller.createOrUpdateForm));
router.delete('/admin/forms/:formId/', asyncRoute(controller.removeForm));
router.post('/admin/reports/export-log/', asyncRoute(controller.logAdminReportExport));
router.post(
  '/admin/reports/google-drive/:reportType/',
  driveUploadLimiter,
  express.raw({ type: 'application/pdf', limit: '10mb' }),
  asyncRoute(controller.saveAdminReportToGoogleDrive),
);

export default router;
