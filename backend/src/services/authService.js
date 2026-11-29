import { AuditLog, RevokedIdentifier, User, UserProfile } from '../models/index.js';
import { verifyDjangoPassword } from '../utils/passwords.js';
import { stableCaseInsensitive } from '../utils/identifiers.js';
import { AppError, ValidationError } from '../utils/errors.js';
import { clearLoginFailures, loginLockRemainingSeconds, recordLoginFailure } from './loginThrottle.js';
import { serializeAuthUser } from './userSerializer.js';
import { isApproved } from '../middleware/authentication.js';
import { recaptchaSecret, recaptchaStatus } from './systemSettingsService.js';
import { recordAudit } from './auditService.js';
import { recordIntegrationValidation } from './integrationValidationService.js';
import { assertRevision, saveWithRevision, withOptionalTransaction } from '../utils/optimisticConcurrency.js';

export async function authenticate(request, body) {
  const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : body.identifier;
  const password = body.password;
  const recaptchaToken = typeof body.recaptchaToken === 'string' ? body.recaptchaToken : '';
  if (typeof identifier !== 'string' || typeof password !== 'string') {
    throw new ValidationError({
      ...(typeof identifier !== 'string' ? { identifier: 'A string value is required.' } : {}),
      ...(typeof password !== 'string' ? { password: 'A string value is required.' } : {}),
    });
  }
  if (identifier.length < 3 || identifier.length > 150) throw new ValidationError({ identifier: 'Enter a valid ID or username.' });
  if (password.length > 1024) throw new ValidationError({ password: 'Password is too long.' });

  // reCAPTCHA is enforced only when an Administrator has enabled it in Settings.
  const captchaSetting = await recaptchaStatus();
  if (!captchaSetting.available) {
    console.warn('[reCAPTCHA] Password login blocked: settings_unavailable.');
    throw new AppError(503, 'Could not confirm the reCAPTCHA setting. Please try again.');
  }
  if (captchaSetting.enabled) {
    if (!captchaSetting.secretConfigured) {
      console.warn('[reCAPTCHA] Password login blocked: secret_missing.');
      throw new AppError(503, 'reCAPTCHA is not configured on the server. Contact an administrator.');
    }
    if (!recaptchaToken) {
      throw new ValidationError({ detail: 'Please complete the reCAPTCHA before signing in.' });
    }
    await verifyRecaptchaToken(recaptchaToken);
  }

  const retryAfterSeconds = await loginLockRemainingSeconds(request, identifier);
  if (retryAfterSeconds > 0) {
    const error = new Error(`Too many failed attempts. Try again in ${retryAfterSeconds} seconds.`);
    error.status = 429;
    error.retryAfterSeconds = retryAfterSeconds;
    throw error;
  }

  const normalized = stableCaseInsensitive(identifier);
  const revoked = await RevokedIdentifier.exists({ _id: { $regex: `^${normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:` } });
  const matches = await User.find({
    $or: [
      { usernameNormalized: normalized },
      { accountIdNormalized: normalized },
      { emailNormalized: normalized },
      // The address verified by Google may differ from the contact email on
      // older or linked accounts. It still identifies the same approved User.
      { googleEmailNormalized: normalized },
    ],
  }).select('+passwordHash').limit(2);
  const user = matches[0];
  // Google-only accounts have no password hash at all. Treat the missing hash as a
  // failed attempt rather than crashing, and report the same generic error so the
  // response never reveals which accounts exist.
  const hasPassword = typeof user?.passwordHash === 'string' && user.passwordHash.length > 0;
  const eligible = Boolean(user) && user.isActive && !user.archivedAt && isApproved(user);
  if (
    revoked
    || matches.length > 1
    || !user
    || !user.isActive
    || user.archivedAt
    || !isApproved(user)
    || !hasPassword
    || !verifyDjangoPassword(password, user.passwordHash)
  ) {
    await recordLoginFailure(request, identifier);
    // Approved, active accounts that simply never completed the application
    // password-setup flow get actionable guidance instead of the generic
    // mismatch error. Blocked (pending/rejected/inactive/archived), revoked,
    // ambiguous, or unknown identifiers keep the generic response so the
    // endpoint never discloses which accounts exist.
    // Never accept a Google password or an SMTP App Password here: only the
    // stored Django application-password hash is ever verified above.
    if (eligible && !hasPassword && !revoked && matches.length <= 1) {
      const setupRequired = new ValidationError({
        detail: 'No application password is set for this account. Use Google sign-in, or ask an administrator to send your application password setup link.',
      });
      setupRequired.code = 'password_setup_required';
      throw setupRequired;
    }
    throw new ValidationError({ detail: 'The account identifier or password is incorrect.' });
  }
  const profile = await UserProfile.findOne({ userId: user._id });
  if (!profile) {
    await recordLoginFailure(request, identifier);
    throw new ValidationError({ detail: 'The account identifier or password is incorrect.' });
  }
  await clearLoginFailures(request, identifier);
  user.lastLogin = new Date();
  await User.updateOne({ _id: user._id }, { $set: { lastLogin: user.lastLogin } });
  await recordAudit({ actor: user, action: 'login_succeeded', targetUser: user, detail: 'Signed in with application credentials.' });
  return { ...user.toObject(), profile: profile.toObject() };
}

export async function updateProfile(user, data) {
  const [account, profile] = await Promise.all([
    User.findById(user._id),
    UserProfile.findOne({ userId: user._id }),
  ]);
  if (!account || !profile) throw new AppError(404, 'Account profile not found.');
  assertRevision(account, data.revision);
  assertRevision(profile, data.profileRevision);
  // GST001.3/GST012: users must not change their own role, approval status,
  // active status, or other protected fields. Reject explicitly (do not silently
  // ignore) so a caller knows the change was refused.
  const protectedFields = [
    'role', 'username', 'id', 'accountId', 'department', 'card_identifier',
    'cardIdentifier', 'approvalStatus', 'isActive', 'isStaff', 'isSuperuser',
    'googleSub', 'authProviders',
  ];
  const supplied = protectedFields.filter((field) => Object.hasOwn(data, field));
  if (supplied.length) {
    throw new ValidationError({ detail: 'Role, ID, department, card, approval and account-status assignments are administrator-managed.' });
  }

  const updates = {};
  if (Object.hasOwn(data, 'name')) {
    if (typeof data.name !== 'string' || !data.name.trim()) throw new ValidationError({ name: 'Name is required.' });
    if (data.name.trim().length > 150) throw new ValidationError({ name: 'Name must not exceed 150 characters.' });
    updates.profile = { displayName: data.name.trim() };
  }
  if (Object.hasOwn(data, 'phone')) {
    if (typeof data.phone !== 'string' || data.phone.trim().length > 40) throw new ValidationError({ phone: 'Phone must not exceed 40 characters.' });
    const phone = data.phone.trim();
    if (phone && !/^\d+$/.test(phone)) throw new ValidationError({ phone: 'Phone number must contain numbers only.' });
    updates.profile = { ...updates.profile, phone };
  }
  if (Object.hasOwn(data, 'email')) {
    if (typeof data.email !== 'string' || data.email.trim().length > 254) throw new ValidationError({ email: 'Enter a valid email address.' });
    const email = data.email.trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError({ email: 'Enter a valid email address.' });
    const duplicate = await User.exists({ emailNormalized: email, _id: { $ne: user._id } });
    if (duplicate) throw new ValidationError({ email: 'This email address is already in use.' });
    updates.email = email;
  }
  const changedFields = [];
  if (Object.hasOwn(updates, 'email')) changedFields.push('email');
  if (updates.profile?.displayName) changedFields.push('name');
  if (Object.hasOwn(updates.profile || {}, 'phone')) changedFields.push('phone');

  const originalProfile = profile.toObject();
  if (Object.hasOwn(updates, 'email')) {
    account.email = updates.email;
    account.emailNormalized = updates.email;
  }
  if (updates.profile) Object.assign(profile, updates.profile);
  if (Object.keys(updates).length) {
    const accountRevision = data.revision;
    const profileRevision = data.profileRevision;
    await withOptionalTransaction(
      async (session) => {
        await saveWithRevision(account, accountRevision, { session });
        await saveWithRevision(profile, profileRevision, { session });
      },
      async () => {
        await saveWithRevision(profile, profileRevision);
        try {
          await saveWithRevision(account, accountRevision);
        } catch (error) {
          try {
            const currentRevision = profile.revision;
            profile.set(originalProfile);
            profile.revision = currentRevision;
            await profile.save();
          } catch {
            throw new AppError(503, 'The profile update could not be completed safely. Reload the page and verify the current details.');
          }
          throw error;
        }
      },
    );
  }
  if (changedFields.length) {
    await AuditLog.create({
      actorId: user._id,
      actorName: user.name || user.username || '',
      action: 'account_updated',
      targetUserId: user._id,
      targetAccountId: user.accountId || user.username || '',
      detail: `Updated profile information (${changedFields.join(', ')})`,
    });
  }
  const updatedUser = await User.findById(user._id).lean();
  const updatedProfile = await UserProfile.findOne({ userId: user._id }).lean();
  return { ...updatedUser, profile: updatedProfile, changedFields };
}

function sanitizeProviderErrorCode(code) {
  return code.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'empty_code';
}

export async function verifyRecaptchaToken(
  token,
  { fetchProvider = globalThis.fetch, recordValidation = recordIntegrationValidation } = {},
) {
  const secretKey = await recaptchaSecret();
  if (!secretKey) {
    console.warn('[reCAPTCHA] Verification failed: secret_missing.');
    throw new AppError(503, 'reCAPTCHA is not configured on the server. Please contact an administrator.');
  }
  const recordConnectionFailure = () => recordValidation('recaptcha', {
    status: 'CONNECTION_ERROR',
    configured: true,
    message: 'Google reCAPTCHA could not be reached to verify the login token.',
    troubleshooting: 'Check outbound network access, DNS, firewall rules, and Google service availability.',
  });
  let response;
  try {
    response = await fetchProvider('https://www.google.com/recaptcha/api/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `secret=${encodeURIComponent(secretKey)}&response=${encodeURIComponent(token)}`,
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    const category = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? 'provider_timeout'
      : 'provider_network_error';
    console.warn(`[reCAPTCHA] Verification failed: ${category}.`);
    await recordConnectionFailure();
    throw new AppError(503, 'Google reCAPTCHA verification is temporarily unavailable. Please try again.');
  }
  if (!response.ok) {
    const status = Number(response.status) || 0;
    if (status === 0 || status === 429 || status >= 500) {
      console.warn(`[reCAPTCHA] Verification failed: provider_http_unavailable (status ${status}).`);
      await recordConnectionFailure();
      throw new AppError(503, 'Google reCAPTCHA verification is temporarily unavailable. Please try again.');
    }
    console.warn(`[reCAPTCHA] Verification failed: provider_http_rejected_request (status ${status}).`);
    await recordValidation('recaptcha', {
      status: 'INVALID',
      configured: true,
      message: 'Google rejected the reCAPTCHA verification request.',
      troubleshooting: 'Check the reCAPTCHA key configuration and backend verification request.',
    });
    throw new AppError(503, 'Google rejected the reCAPTCHA verification request. Please contact an administrator.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    console.warn('[reCAPTCHA] Verification failed: invalid_provider_response.');
    await recordConnectionFailure();
    throw new AppError(503, 'Google reCAPTCHA verification is temporarily unavailable. Please try again.');
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    console.warn('[reCAPTCHA] Verification failed: invalid_provider_response.');
    await recordConnectionFailure();
    throw new AppError(503, 'Google reCAPTCHA verification is temporarily unavailable. Please try again.');
  }

  if (!result.success) {
    const errorCodes = Array.isArray(result['error-codes'])
      ? result['error-codes'].filter(code => typeof code === 'string')
      : [];
    if (errorCodes.includes('invalid-keys')) {
      console.warn('[reCAPTCHA] Verification failed: provider_rejected_keys (invalid-keys).');
      await recordValidation('recaptcha', {
        status: 'INVALID',
        configured: true,
        message: 'Google rejected the configured reCAPTCHA keys.',
        troubleshooting: 'Confirm the site key is a reCAPTCHA v2 Checkbox key authorized for the login domain and the saved Admin secret or RECAPTCHA_SECRET_KEY fallback is its matching backend secret.',
      });
      throw new AppError(503, 'Google rejected the configured reCAPTCHA keys (invalid-keys). Check the site key and its matching backend secret, then retry.');
    }
    if (errorCodes.includes('missing-input-secret')) {
      console.warn('[reCAPTCHA] Verification failed: provider_reports_missing_secret (missing-input-secret).');
      await recordValidation('recaptcha', {
        status: 'NOT_CONFIGURED',
        configured: false,
        message: 'Google reports that the backend reCAPTCHA secret key is missing.',
        troubleshooting: 'Save a secret in Admin Settings or configure RECAPTCHA_SECRET_KEY on the backend.',
      });
      throw new AppError(503, 'reCAPTCHA is not configured correctly. Please contact an administrator.');
    }
    if (errorCodes.includes('invalid-input-secret')) {
      console.warn('[reCAPTCHA] Verification failed: provider_rejected_secret (invalid-input-secret).');
      await recordValidation('recaptcha', {
        status: 'INVALID',
        configured: true,
        message: 'Google rejected the configured reCAPTCHA secret key.',
        troubleshooting: 'Confirm RECAPTCHA_SECRET_KEY belongs to the active site key.',
      });
      throw new AppError(503, 'reCAPTCHA configuration is invalid. Please contact an administrator.');
    }
    if (errorCodes.includes('bad-request')) {
      console.warn('[reCAPTCHA] Verification failed: provider_rejected_request (bad-request).');
      await recordValidation('recaptcha', {
        status: 'INVALID',
        configured: true,
        message: 'Google rejected the reCAPTCHA verification request as malformed.',
        troubleshooting: 'Check the backend reCAPTCHA verification request format.',
      });
      throw new AppError(503, 'Google rejected the reCAPTCHA verification request as malformed. Please contact an administrator.');
    }
    if (errorCodes.includes('timeout-or-duplicate')) {
      console.warn('[reCAPTCHA] Verification failed: token_expired_or_reused (timeout-or-duplicate).');
      throw new ValidationError({ detail: 'Your reCAPTCHA expired or was already used. Please complete it again.' });
    }
    if (errorCodes.includes('missing-input-response')) {
      console.warn('[reCAPTCHA] Verification failed: token_missing_at_provider (missing-input-response).');
      throw new ValidationError({ detail: 'Google did not receive the reCAPTCHA response. Please complete it again.' });
    }
    if (errorCodes.includes('invalid-input-response')) {
      console.warn('[reCAPTCHA] Verification failed: token_rejected (invalid-input-response).');
      throw new ValidationError({
        detail: 'Google rejected this reCAPTCHA response. Please complete a fresh checkbox and try again.',
      });
    }
    const providerErrorCode = errorCodes.length
      ? sanitizeProviderErrorCode(errorCodes[0])
      : '';
    if (providerErrorCode) {
      console.warn(`[reCAPTCHA] Verification failed: provider_rejected_token (unclassified_provider_error_code: ${providerErrorCode}).`);
    } else {
      console.warn('[reCAPTCHA] Verification failed: provider_rejected_token (no_provider_error_code).');
    }
    throw new ValidationError({
      detail: providerErrorCode
        ? `Google rejected reCAPTCHA verification with an unrecognized provider code (${providerErrorCode}). Complete a fresh checkbox. If it persists, contact an administrator and provide this code.`
        : 'Google rejected reCAPTCHA verification without a provider error code. Complete a fresh checkbox and try again. If it persists, contact an administrator.',
    });
  }

  await recordValidation('recaptcha', {
    status: 'VALID',
    configured: true,
    message: 'Google verified a real user-submitted reCAPTCHA token.',
    troubleshooting: 'No action required.',
  });
}
