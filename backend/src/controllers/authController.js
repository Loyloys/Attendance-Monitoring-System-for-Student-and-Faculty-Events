import { authenticate, updateProfile } from '../services/authService.js';
import { env } from '../config/env.js';
import { serializeAuthUser } from '../services/userSerializer.js';
import {
  authenticateWithGoogle,
  completeGoogleProfile,
  googleOAuthAvailability,
  linkGoogleIdentity,
  startGoogleSession,
} from '../services/googleAuthService.js';
import {
  calendarAuthorizationUrl,
  calendarConnectionErrorUrl,
  calendarConnectionStatus,
  completeCalendarAuthorization,
} from '../services/googleCalendarService.js';
import {
  googleAuthorizationPurpose,
  googleOAuthFailureReason,
} from '../services/googleOAuthService.js';
import {
  completeGoogleDriveAuthorization,
  googleDriveAuthorizationUrl,
  googleDriveConnectionStatus,
} from '../services/googleDriveService.js';
import { User } from '../models/index.js';
import { issueCsrfToken, rotateCsrfToken } from '../middleware/csrf.js';
import { AppError, ValidationError } from '../utils/errors.js';
import { regenerateSession } from '../utils/session.js';
import { recordAudit } from '../services/auditService.js';
import {
  emailSignupStatus,
  requestEmailSignup,
  setApplicationPassword,
  requestPasswordSetup,
  verifySignupEmail,
} from '../services/emailSignupService.js';

export function csrf(request, response) {
  response.json({ csrfToken: issueCsrfToken(request, response) });
}

export async function login(request, response) {
  const user = await authenticate(request, request.body);
  await regenerateSession(request);
  request.session.userId = String(user._id);
  rotateCsrfToken(request, response);
  response.json(serializeAuthUser(user));
}

// Public so the sign-in card can show an unavailable state without a CSRF round trip.
export async function googleConfig(request, response) {
  response.json(await googleOAuthAvailability());
}

export async function googleSession(request, response) {
  response.json(await startGoogleSession(request));
}

export function emailStatus(request, response) {
  response.json(emailSignupStatus());
}

export async function emailSignup(request, response) {
  response.status(202).json(await requestEmailSignup(request.body.email, request.body.department));
}

export async function emailVerify(request, response) {
  response.json(await verifySignupEmail(request.body.token));
}

export async function passwordSetup(request, response) {
  response.json(await setApplicationPassword(request.body.token, request.body.password));
}

export async function passwordSetupRequest(request, response) {
  response.json(await requestPasswordSetup(request.body.email));
}

export async function googleAuthenticate(request, response) {
  const result = await authenticateWithGoogle(request, request.body, response);
  if (result.status === 'signed_in') {
    rotateCsrfToken(request, response);
    await recordAudit({ actor: result.user, action: 'login_succeeded', targetUser: result.user, detail: 'Signed in with Google.' });
    response.json({ status: result.status, user: serializeAuthUser(result.user) });
    return;
  }
  response.json({ status: result.status, prefill: result.prefill });
}

export async function googleCompleteProfile(request, response) {
  const result = await completeGoogleProfile(request, request.body, response);
  if (result.status === 'signed_in') {
    rotateCsrfToken(request, response);
    await recordAudit({ actor: result.user, action: 'login_succeeded', targetUser: result.user, detail: 'Signed in with Google.' });
    response.json({ status: result.status, user: serializeAuthUser(result.user) });
    return;
  }
  // AD003.3: pending signup request stored; no session, no role, no access.
  response.status(202).json({
    status: result.status,
    message: 'Your signup request is pending administrator approval. You will be notified once it is reviewed.',
  });
}

export async function googleLink(request, response) {
  const user = await linkGoogleIdentity(request, request.body);
  await recordAudit({
    actor: request.user,
    action: 'google_account_linked',
    targetUser: request.user,
    detail: 'Linked a Google account.',
  });
  response.json(serializeAuthUser(user));
}

export async function googleCalendarAuthorize(request, response) {
  response.redirect(await calendarAuthorizationUrl(request));
}

export async function googleCalendarStatus(request, response) {
  const setting = await calendarConnectionStatus(null);
  if (request.user?.profile?.role !== 'admin') {
    response.json({
      enabled: setting.enabled,
      settingAvailable: setting.settingAvailable,
      calendarIdConfigured: setting.calendarIdConfigured,
    });
    return;
  }
  const user = await User.findById(request.user._id)
    .select('+googleCalendarRefreshTokenEncrypted +googleCalendarOAuthClientId')
    .lean();
  response.json(await calendarConnectionStatus(user));
}

export async function googleCalendarCallback(request, response) {
  const purpose = googleAuthorizationPurpose(request, request.query.state);
  const driveAttempt = purpose === 'drive'
    || (!purpose && Object.values(request.session?.googleAuthorizationStates || {}).includes('drive'));
  try {
    if (purpose === 'drive') {
      await completeGoogleDriveAuthorization(request, request.query.code, request.query.state);
      await recordAudit({ actor: request.user, action: 'settings_updated', detail: 'Connected Google Drive.' });
      response.redirect(googleDriveConnectionUrl('connected'));
      return;
    }
    await completeCalendarAuthorization(request, request.query.code, request.query.state);
    await recordAudit({ actor: request.user, action: 'settings_updated', detail: 'Connected Google Calendar.' });
    response.redirect(calendarConnectionErrorUrl('connected'));
  } catch (error) {
    // The callback must not expose provider errors, authorization codes, or
    // encrypted credentials in the browser response.
    const failureReason = googleOAuthFailureReason(error, request.query.error);
    console.error(`Google ${driveAttempt ? 'Drive' : 'Calendar'} authorization failed (${failureReason}).`);
    if (failureReason === 'unknown') logGoogleOAuthDiagnostic(error);
    response.redirect(driveAttempt
      ? googleDriveConnectionUrl('error', failureReason)
      : calendarConnectionErrorUrl('error', failureReason));
  }
}

function diagnosticCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(value)
    ? value
    : '';
}

function logGoogleOAuthDiagnostic(error) {
  const status = Number.isInteger(error?.response?.status)
    ? error.response.status
    : Number.isInteger(error?.status) ? error.status : null;
  const appMessage = error instanceof AppError
    ? String(error.message).replace(/[\r\n]/g, ' ').slice(0, 200)
    : '';
  console.error(`[oauth-diagnostic] ${JSON.stringify({
    name: diagnosticCode(error?.name),
    status,
    code: diagnosticCode(error?.code),
    providerCode: diagnosticCode(error?.response?.data?.error),
    appMessage,
  })}`);
}

function googleDriveConnectionUrl(status, reason) {
  const target = new URL('/admin/settings', env.publicAppUrl || 'http://localhost:5173');
  target.searchParams.set('googleDrive', status);
  if (reason) target.searchParams.set('googleDriveReason', reason);
  return target.toString();
}

export async function googleDriveAuthorize(request, response) {
  response.redirect(await googleDriveAuthorizationUrl(request));
}

export async function googleDriveStatus(request, response) {
  const user = await User.findById(request.user._id)
    .select('+googleDriveRefreshTokenEncrypted +googleDriveOAuthClientId')
    .lean();
  response.json(await googleDriveConnectionStatus(user));
}

export async function logout(request, response) {
  if (request.user) {
    await recordAudit({
      actor: request.user,
      action: 'user_signed_out',
      targetUser: request.user,
      detail: 'Signed out.',
    });
  }
  request.session.destroy(() => {
    // Both names come from configuration, so a test instance clears its own
    // cookies and leaves the normal app's session on this browser intact.
    response.clearCookie(env.sessionCookieName, { path: '/' });
    response.clearCookie(env.csrfCookieName, { path: '/' });
    response.status(204).end();
  });
}

export function me(request, response) {
  response.json(serializeAuthUser(request.user));
}

export async function profile(request, response) {
  if (request.method === 'GET') return response.json(serializeAuthUser(request.user));
  const updated = await updateProfile(request.user, request.body);
  if (updated.changedFields?.length) {
    await recordAudit({
      actor: request.user,
      action: 'profile_updated',
      targetUser: request.user,
      detail: `Updated profile fields: ${updated.changedFields.join(', ')}`,
    });
  }
  response.json(serializeAuthUser(updated));
}

export function requireObjectBody(request, response, next) {
  if (!request.is('application/json') || !request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
    return next(new ValidationError({ detail: 'Request body must be a JSON object.' }));
  }
  return next();
}
