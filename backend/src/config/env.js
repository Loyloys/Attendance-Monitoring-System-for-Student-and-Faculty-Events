import path from 'node:path';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const sourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dotenvResult = dotenv.config({ path: path.join(sourceDir, '.env') });
const recaptchaSecretSource = process.env.RECAPTCHA_SECRET_KEY?.trim() ? 'env' : 'missing';

const booleanValue = (value, fallback = false) => {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
};

const numberValue = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const positiveIntegerValue = (value, fallback) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

function validProxyAddress(address) {
  const [ip, prefix, ...extra] = address.split('/');
  const version = isIP(ip);
  if (!version || extra.length) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  const bits = version === 4 ? 32 : 128;
  const mask = Number(prefix);
  return mask > 0 && mask <= bits;
}

const nodeEnvironment = process.env.NODE_ENV || 'development';
const sessionSecret = process.env.SESSION_SECRET || 'development-only-change-this-session-secret';

const loginFailureLimit = numberValue(process.env.LOGIN_FAILURE_LIMIT, 5);
// A campus IP is shared by many people, so public request budgets leave room for
// a cohort while identifier and verified-account budgets remain strict.
const googleAuthRateLimit = positiveIntegerValue(process.env.GOOGLE_AUTH_RATE_LIMIT, 300);
const apiRateLimit = positiveIntegerValue(process.env.API_RATE_LIMIT, nodeEnvironment === 'production' ? 1_200 : 2_000);
const loginRateLimit = positiveIntegerValue(
  process.env.LOGIN_RATE_LIMIT,
  nodeEnvironment === 'production' ? 300 : 2_000,
);
const emailActionRateLimit = positiveIntegerValue(
  process.env.EMAIL_ACTION_RATE_LIMIT,
  nodeEnvironment === 'production' ? 5 : 10,
);
const trustedProxyAddresses = (process.env.TRUSTED_PROXY_ADDRESSES || '')
  .split(',')
  .map((address) => address.trim())
  .filter(Boolean);

if (trustedProxyAddresses.some((address) => !validProxyAddress(address))) {
  throw new Error('TRUSTED_PROXY_ADDRESSES must contain only explicit IP addresses or non-wildcard CIDRs.');
}

if (nodeEnvironment === 'production' && sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 characters in production.');
}

// Private development testing of Google sign-in. This exists so a named handful
// of developer-owned accounts can exercise the popup flow before the school
// confirms its Workspace domain. It is deliberately hard to turn on by accident.
const GOOGLE_POLICIES = Object.freeze(['off', 'open', 'institutional', 'development_test']);
export const GOOGLE_POLICY_DEVELOPMENT_TEST = 'development_test';

const requestedPolicy = String(process.env.GOOGLE_ACCESS_POLICY || '').trim().toLowerCase();
if (requestedPolicy && !GOOGLE_POLICIES.includes(requestedPolicy)) {
  throw new Error(
    `GOOGLE_ACCESS_POLICY must be one of: ${GOOGLE_POLICIES.join(', ')}. Received "${requestedPolicy}".`,
  );
}
const googleAccessPolicy = requestedPolicy || 'off';

const devTestEmails = Object.freeze(
  (process.env.GOOGLE_DEV_TEST_EMAILS || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)),
);

if (googleAccessPolicy === GOOGLE_POLICY_DEVELOPMENT_TEST && nodeEnvironment === 'production') {
  throw new Error(
    'GOOGLE_ACCESS_POLICY=development_test is a local development tool and must never be used in '
    + 'production. Set GOOGLE_ACCESS_POLICY to "institutional" or "off" instead.',
  );
}

const institutionalDomains = (process.env.GOOGLE_ALLOWED_HOSTED_DOMAINS || '')
  .split(',')
  .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
  .filter(Boolean);

if (googleAccessPolicy === 'institutional' && !institutionalDomains.length) {
  // Selecting the institutional policy with no domain list would otherwise
  // behave exactly like "open", which is the precise mistake this enum exists
  // to prevent. Fail loudly at boot instead.
  throw new Error(
    'GOOGLE_ACCESS_POLICY=institutional requires GOOGLE_ALLOWED_HOSTED_DOMAINS to list at least one domain.',
  );
}

export const env = Object.freeze({
  nodeEnvironment,
  isProduction: nodeEnvironment === 'production',
  recaptchaSecretSource,
  port: numberValue(process.env.PORT, 8000),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/university_attendance',
  sessionSecret,
  sessionCollection: process.env.SESSION_COLLECTION || 'sessions',
  // Cookie names are configurable so a second instance of this server (for
  // example a private Google test instance on another port and database) cannot
  // overwrite the normal app's cookies in the same browser. Same origin, so the
  // browser would otherwise send one instance's session to the other.
  sessionCookieName: process.env.SESSION_COOKIE_NAME || 'sessionid',
  csrfCookieName: process.env.CSRF_COOKIE_NAME || 'csrftoken',
  // A short banner the frontend shows on every screen, so nobody can mistake a
  // test instance for the real one. Empty on the normal app, which shows nothing.
  deploymentLabel: (process.env.DEPLOYMENT_LABEL || '').trim(),
  trustedOrigins: (process.env.TRUSTED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  trustedProxyAddresses,
  secureCookies: booleanValue(process.env.SECURE_COOKIES, nodeEnvironment === 'production'),
  loginFailureLimit: loginFailureLimit,
  googleAuthRateLimit,
  googleAuthAccountRateLimit: positiveIntegerValue(process.env.GOOGLE_AUTH_ACCOUNT_RATE_LIMIT, 20),
  apiRateLimit,
  studentApiRateLimit: positiveIntegerValue(
    process.env.API_STUDENT_RATE_LIMIT,
    nodeEnvironment === 'production' ? 240 : apiRateLimit,
  ),
  facultyApiRateLimit: positiveIntegerValue(
    process.env.API_FACULTY_RATE_LIMIT,
    nodeEnvironment === 'production' ? 360 : apiRateLimit,
  ),
  adminApiRateLimit: positiveIntegerValue(
    process.env.API_ADMIN_RATE_LIMIT,
    nodeEnvironment === 'production' ? 480 : apiRateLimit,
  ),
  emailActionRateLimit,
  loginRateLimit,
  loginIdentifierRateLimit: positiveIntegerValue(process.env.LOGIN_IDENTIFIER_RATE_LIMIT, 20),
  emailActionIpRateLimit: positiveIntegerValue(process.env.EMAIL_ACTION_IP_RATE_LIMIT, 1_000),
  rateLimitBurstWindowSeconds: positiveIntegerValue(process.env.RATE_LIMIT_BURST_WINDOW_SECONDS, 10),
  rateLimitIpBurstLimit: positiveIntegerValue(process.env.RATE_LIMIT_IP_BURST_LIMIT, 100),
  rateLimitAccountBurstLimit: positiveIntegerValue(process.env.RATE_LIMIT_ACCOUNT_BURST_LIMIT, 10),
  rateLimitTargetBurstLimit: positiveIntegerValue(process.env.RATE_LIMIT_TARGET_BURST_LIMIT, 10),
  attendanceWriteRateLimit: positiveIntegerValue(process.env.ATTENDANCE_WRITE_RATE_LIMIT, 30),
  reportGenerationRateLimit: positiveIntegerValue(process.env.REPORT_GENERATION_RATE_LIMIT, 6),
  driveUploadRateLimit: positiveIntegerValue(process.env.DRIVE_UPLOAD_RATE_LIMIT, 3),
  driveUploadConcurrency: positiveIntegerValue(process.env.DRIVE_UPLOAD_CONCURRENCY, 3),
  adminSettingsPinRateLimit: positiveIntegerValue(
    process.env.ADMIN_SETTINGS_PIN_RATE_LIMIT,
    nodeEnvironment === 'production' ? 10 : 30,
  ),
  integrationValidationRateLimit: positiveIntegerValue(
    process.env.INTEGRATION_VALIDATION_RATE_LIMIT,
    nodeEnvironment === 'production' ? 6 : 20,
  ),
  loginFailureWindowSeconds: positiveIntegerValue(process.env.LOGIN_FAILURE_WINDOW_SECONDS, 60),
  loginLockSeconds: numberValue(process.env.LOGIN_LOCK_SECONDS, 30),
  sqliteSource: path.resolve(sourceDir, process.env.SQLITE_SOURCE || '../legacy/django/db.sqlite3'),
  migrationBackupDir: path.resolve(sourceDir, process.env.MIGRATION_BACKUP_DIR || './backups'),
  // Sign-in verifies Identity Services ID tokens and does not use a client
  // secret. Drive and Calendar have independent OAuth clients and callbacks.
  googleSignInClientId: (process.env.CUSTOM_GOOGLE_CLIENT_ID || '').trim(),
  googleDriveClientId: (process.env.GOOGLE_DRIVE_CLIENT_ID || '').trim(),
  googleDriveClientSecret: (process.env.GOOGLE_DRIVE_CLIENT_SECRET || '').trim(),
  googleDriveRedirectUri: (process.env.GOOGLE_DRIVE_REDIRECT_URI || '').trim(),
  googleCalendarClientId: (process.env.GOOGLE_CALENDAR_CLIENT_ID || '').trim(),
  googleCalendarClientSecret: (process.env.GOOGLE_CALENDAR_CLIENT_SECRET || '').trim(),
  googleCalendarRedirectUri: (process.env.GOOGLE_CALENDAR_REDIRECT_URI || '').trim(),
  googleCalendarId: (process.env.GOOGLE_CALENDAR_ID || '').trim(),
  googleAllowedIssuers: (process.env.GOOGLE_ALLOWED_ISSUERS || 'accounts.google.com,https://accounts.google.com')
    .split(',')
    .map((issuer) => issuer.trim())
    .filter(Boolean),
  googleClockSkewSeconds: numberValue(process.env.GOOGLE_CLOCK_SKEW_SECONDS, 60),
  // The Google access policy is an EXPLICIT, deliberate choice. It is never
  // inferred from whether a domain list happens to be empty.
  //
  //   off              Google sign-in is unavailable. The default.
  //   open             any valid, verified Google account may register. Identity
  //                    is proven by Google; eligibility is still decided by an
  //                    administrator, never by the login itself.
  //   institutional    only accounts whose verified `hd` claim is on the list.
  //   development_test only the explicitly listed private test accounts.
  googleAccessPolicy: googleAccessPolicy,
  // The approved institutional Google Workspace domain(s), exactly as Google's
  // `hd` claim reports them (for example "youruniversity.edu"). This list is
  // enforced server-side against the *verified* `hd` claim, never against an
  // email suffix or anything the browser sends. Used only by the
  // `institutional` policy; it does not restrict anything by itself.
  googleAllowedHostedDomains: institutionalDomains,
  // Private development testing. Only meaningful under the `development_test`
  // policy, and refused outright in production.
  googleDevTestMode: googleAccessPolicy === GOOGLE_POLICY_DEVELOPMENT_TEST,
  // Exact Google account addresses allowed to use the private test mode.
  // Compared case-insensitively after trimming (the application's own
  // normalization), never by suffix or domain, so `alice@example.com` cannot be
  // matched by `notalice@example.com` or by `alice@example.com.evil.test`.
  googleDevTestEmails: devTestEmails,
  // Whether the school has actually authorised this deployment. This is a
  // SEPARATE fact from the technical configuration above, and it is deliberately
  // not derived from the policy or the domain list: a working configuration says
  // nothing about whether the school approved wider deployment. It stays false
  // until someone confirms that approval in writing.
  googleSchoolApproved: booleanValue(process.env.GOOGLE_SCHOOL_APPROVED, false),
  smtpHost: (process.env.SMTP_HOST || '').trim(),
  smtpPort: numberValue(process.env.SMTP_PORT, 0),
  smtpSecure: booleanValue(process.env.SMTP_SECURE, false),
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  smtpFrom: (process.env.SMTP_FROM || '').trim(),
  publicAppUrl: (process.env.PUBLIC_APP_URL || '').trim(),
  superuserPin: (process.env.SU_PIN || '').trim(),
  superuserEmail: (process.env.SU_EMAIL || '').trim(),
  firebaseServiceAccountJson: (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim(),
  fcmTokenEncryptionKey: (process.env.FCM_TOKEN_ENCRYPTION_KEY || '').trim(),
  demoPasswords: Object.freeze({
    student: process.env.DEMO_STUDENT_PASSWORD || 'student123',
    faculty: process.env.DEMO_FACULTY_PASSWORD || 'faculty123',
    admin: process.env.DEMO_ADMIN_PASSWORD || 'admin123',
  }),
});
