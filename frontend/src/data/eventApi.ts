import type {
  AttendanceConfirmation,
  AttendanceMethod,
  AttendanceQrPreview,
  AttendanceSession,
  AuthUser,
  EventRecord,
  MonitoredEventAttendance,
  MonitoredSession,
  PersonalAttendanceData,
  UserRole,
} from '../types/eventAttendance';
import type { AdminEvent, AdminEventRegistrant, AdminState, AdminUserAccount, AdminUserRegistrationDetail, AdminAttendanceRecord, AttendanceStatus, EvaluationForm } from './adminStore';
import type { LocationFix } from '../utils/eventQr';

export type AdminAuditEntry = {
  id: string;
  action: string;
  detail: string;
  actor: string;
  actorRole: string;
  targetAccountId: string;
  targetName: string;
  eventId: string;
  eventName: string;
  at: string;
};

export type IntegrationProvider =
  | 'google_oauth'
  | 'google_calendar'
  | 'google_drive'
  | 'firebase_messaging'
  | 'recaptcha'
  | 'smtp'
  | 'mongodb';

export type GoogleClientIdProvider = 'signin' | 'drive' | 'calendar';
export type GoogleCredentialVerificationOutcome =
  | 'accepted'
  | 'rejected'
  | 'unreachable'
  | 'unverified'
  | 'not_configured';

export interface GoogleCredentialVerificationResult {
  outcome: GoogleCredentialVerificationOutcome;
  message: string;
  missing?: string[];
}
export type IntegrationDraftProvider =
  | 'google_oauth'
  | 'google_calendar'
  | 'google_drive'
  | 'firebase_messaging'
  | 'recaptcha'
  | 'map_tiles';

export type IntegrationDraftConfiguration = {
  clientId?: string;
  useEnvironmentDefault?: boolean;
  firebaseWebConfig?: FirebaseWebConfig;
  siteKey?: string;
  tileProviderApiKey?: string;
};

export type IntegrationValidationStatus =
  | 'NOT_CONFIGURED'
  | 'PENDING'
  | 'VALID'
  | 'INVALID'
  | 'EXPIRED'
  | 'CONNECTION_ERROR'
  | 'PERMISSION_DENIED'
  | 'UNKNOWN_ERROR';

export interface IntegrationStatus {
  provider: IntegrationProvider;
  status: IntegrationValidationStatus;
  configured: boolean;
  message: string;
  lastChecked: string;
  nextCheck: string;
  troubleshooting: string;
}

export type IntegrationValidationResult = IntegrationStatus;
export type IntegrationDraftValidationResult = Omit<IntegrationValidationResult, 'provider'> & {
  provider: IntegrationDraftProvider;
};

/**
 * GST006: how usable the current code actually is right now.
 *
 * `not_issued`  nothing has been generated for this event yet
 * `not_yet_open` issued, but the check-in window has not opened (valid: the code
 *               is minted ahead of time and simply is not scannable yet)
 * `usable_now`  scannable at this moment
 * `window_closed` the window has closed
 * `expired` / `revoked` / `not_published` the code can no longer be scanned
 */
export type EventQrUsability =
  | 'not_issued'
  | 'not_yet_open'
  | 'usable_now'
  | 'window_closed'
  | 'expired'
  | 'revoked'
  | 'not_published';

/** Plain wording for each state, so the panel never invents its own verdict. */
export const QR_USABILITY_TEXT: Record<EventQrUsability, string> = {
  not_issued: 'No code has been generated yet.',
  not_yet_open: 'Ready. Scans are accepted once check-in opens.',
  usable_now: 'Scannable now.',
  window_closed: 'Check-in has closed. Scans are refused.',
  expired: 'This code has expired. Generate a new one.',
  revoked: 'This code was replaced. Generate a new one.',
  not_published: 'This event is not published, so scans are refused.',
};

export interface EventQr {
  /** The full scannable payload. Only ever returned to an authorized caller. */
  token: string;
  eventId: string;
  issuedAt: string;
  expiresAt: string;
  checkInOpensAt: string;
  checkInClosesAt: string;
  usability: EventQrUsability;
  /** True only when this response actually minted the code. */
  created?: boolean;
  /** True only for an explicit rotation. */
  rotated?: boolean;
}

/** Status without the token, safe for monitoring views. */
export interface EventQrStatus {
  issued: boolean;
  eventId: string;
  usability: EventQrUsability;
  issuedAt?: string;
  expiresAt?: string;
  checkInOpensAt?: string;
  checkInClosesAt?: string;
}

export type GoogleDriveStatus = {
  enabled: boolean;
  settingAvailable: boolean;
  configured: boolean;
  connected: boolean;
  reconnectRequired: boolean;
  missing: string[];
};

export type GoogleDriveFile = {
  id: string;
  name: string;
  webViewLink?: string;
  duplicate: boolean;
};

/**
 * Outcome of the automatic code issuance that follows creating a QR event.
 *
 * It is reported separately from the event itself so a failure cannot lose the
 * event: the administrator is told the event was created and can simply retry the
 * code from its own panel.
 */
export type EventQrIssuance =
  | { ok: true; qr: EventQr }
  | { ok: false; reason: string };

export interface AdminEventCertificateIssuance {
  /** Number of certificates that were present in the database after this request. */
  issued: number;
  /** The certificates matched or created by this issuance request. */
  certificates: Array<{
    eventId: string;
    studentId: string;
    reference: string;
    issuedAt: string;
  }>;
}

/** The admin event-create response: the event fields, plus the issuance outcome. */
export type CalendarSync =
  | { ok: true }
  | { ok: false; reason: string; authorizationUrl?: string };
export type AdminEventCreated = AdminEvent & { qr?: EventQrIssuance; calendar?: CalendarSync };
export type AdminEventUpdated = AdminEvent & { calendar?: CalendarSync };

export type AdminEventRequest = {
  id?: string;
  revision?: number;
  name: string;
  description: string;
  date: string;
  start: string;
  end: string;
  venue: string;
  audience: 'all' | 'student' | 'faculty' | 'it' | 'bsemc' | 'bsft' | 'bsat' | 'bset';
  method: 'qr' | 'barcode' | 'rfid';
  cutoff: string;
  status: 'published' | 'cancelled';
  /**
   * Whether eligible students and faculty must REGISTER before checking in. Sent and received under
   * its own name; it used to be conflated with `requiredForAttendance` below,
   * which made a "counts toward a percentage" checkbox decide registration.
   */
  registrationRequired: boolean;
  /** Optional registration deadline. `null`/absent means no deadline is set. */
  registrationDeadline?: string | null;
  /** Whether this event counts toward a person's attendance percentage. */
  requiredForAttendance: boolean;
  /** GST006: required in-zone minutes. Null means "not configured yet". */
  requiredAttendanceMinutes?: number | null;
  /** GST004: optional venue geofence. All three or none. */
  venueLatitude?: number;
  venueLongitude?: number;
  venueRadiusMeters?: number;
  geofenceType?: 'circle' | 'polygon';
  geofencePolygon?: { latitude: number; longitude: number }[];
};

/**
 * A saved venue: a reusable name for event creation. Its stored coordinates
 * and attendance-duration suggestion are not copied into new events.
 *
 * The snake_case payload matches the rest of this file's admin surfaces, and
 * `default_required_attendance_minutes` is named "default" throughout so no
 * caller can mistake it for a value the server enforces on an existing event.
 */
export type SavedVenue = {
  id: string;
  revision: number;
  name: string;
  /** Free text, shown next to the venue so approximate coordinates stay labelled as such. */
  note: string;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number | null;
  default_required_attendance_minutes: number | null;
  isolated_test_record: boolean;
  created_at: string;
};

export type SavedVenueRequest = {
  name: string;
  note?: string;
  latitude?: number | null;
  longitude?: number | null;
  radiusMeters?: number | null;
  defaultRequiredAttendanceMinutes?: number | null;
  isolatedTestRecord?: boolean;
};

const API_ROOT = (import.meta.env.VITE_API_ROOT || '/api/v1').replace(/\/+$/, '');
let csrfToken: string | null = null;

export class ApiError extends Error {
  readonly status: number;
  readonly payload?: unknown;

  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

export class RateLimitError extends ApiError {
  readonly retryAfterSeconds: number;

  constructor(message: string, status: number, retryAfterSeconds: number, payload?: unknown) {
    super(message, status, payload);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export type GooglePrefill = { name: string; email: string; picture: string };

/** A pending/approved/rejected signup request, as the admin review screen sees it. */
export type AdminSignupRequest = {
  id: string;
  revision: number;
  provider: 'google' | 'email';
  emailVerified: boolean;
  googleEmail: string;
  accountId: string;
  name: string;
  department: string;
  phone: string;
  // Role inferred from the verified email domain ('' when none matched).
  pendingRole: 'student' | 'faculty' | '';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string | null;
  reviewedAt: string | null;
};
export type EnvironmentInfo = {
  environment: string;
  /** Text the server asks us to show on every screen. Empty on the normal app. */
  deploymentLabel: string;
  /** The CSRF cookie name THIS instance issues, which a parallel instance may rename. */
  csrfCookieName: string;
};

/** Used before (or instead of) a successful fetch, so behaviour stays predictable. */
const UNKNOWN: EnvironmentInfo = {
  environment: 'unknown',
  // A missing backend must never look like the normal app. Say so out loud.
  deploymentLabel: 'Environment unknown - the backend could not be reached.',
  csrfCookieName: 'csrftoken',
};

let current: EnvironmentInfo | null = null;
let pending: Promise<EnvironmentInfo> | null = null;

/**
 * The environment banner and the CSRF cookie name both come from the server,
 * because both are properties of the backend instance the proxy happens to be
 * pointing at. Successful results are cached; failures remain retryable because
 * the backend may only be restarting.
 */
export function loadEnvironment(): Promise<EnvironmentInfo> {
  if (current) return Promise.resolve(current);
  if (pending) return pending;
  const request = fetch(`${API_ROOT}/health/`, { credentials: 'include' })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error('unreachable'))))
    .then((payload: Partial<EnvironmentInfo>) => {
      current = {
        environment: payload.environment || 'unknown',
        deploymentLabel: typeof payload.deploymentLabel === 'string' ? payload.deploymentLabel : '',
        csrfCookieName: payload.csrfCookieName || 'csrftoken',
      };
      return current;
    })
    .catch(() => {
      return current ?? UNKNOWN;
    });
  const trackedRequest = request.finally(() => {
    if (pending === trackedRequest) pending = null;
  });
  pending = trackedRequest;
  return trackedRequest;
}

/** Synchronous view, for code paths that cannot await (cookie reads, render). */
export function environmentSnapshot(): EnvironmentInfo {
  return current ?? UNKNOWN;
}

export type GoogleAuthResult =
  | { status: 'signed_in'; user: AuthUser }
  | { status: 'profile_incomplete'; prefill: GooglePrefill }
  | { status: 'signup_pending'; message: string };
/**
 * What the server actually enforces, so the card never claims more than is true.
 * `institutional` is the only mode that is school-approved; `development_test`
 * is a local, explicitly-named testing policy and must be labelled as such.
 */
export type GoogleSignInMode = 'unavailable' | 'open' | 'institutional' | 'development_test';
export type GoogleSession = {
  enabled: boolean;
  clientId: string | null;
  nonce: string | null;
  configurationAvailable: boolean;
  clientIdPresent: boolean;
  settingAvailable: boolean;
  settingEnabled: boolean;
  mode?: GoogleSignInMode;
  policy?: string;
  domainRestricted?: boolean;
  developmentTesting?: boolean;
  openRegistration?: boolean;
  schoolApproved?: boolean;
};

export type FirebaseWebConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  vapidKey: string;
};

export type PushNotificationSettings = {
  enabled: boolean;
  available: boolean;
  configured: boolean;
  firebaseWebConfig: FirebaseWebConfig | null;
  firebaseWebConfigConfigured: boolean;
  firebaseWebConfigAvailable?: boolean;
};
export type GoogleConfig = Omit<GoogleSession, 'nonce'>;

function readCookie(name: string) {
  return document.cookie.split(';').map(part => part.trim())
    .find(part => part.startsWith(`${name}=`))?.split('=').slice(1).join('=') || null;
}

function syncCsrfCookie() {
  // Mirror the cookie exactly instead of only ever overwriting it. On logout the
  // server destroys the session and clears the CSRF cookie, so a token held in
  // this module has to be discarded too. Keeping it made the next sign-in
  // replay a token that no longer matched the new server session, which failed
  // with "CSRF Failed: CSRF token missing or invalid." until the page reloaded.
  // The NAME is read from the server too, because a parallel test instance may
  // issue a differently named cookie on this same origin.
  csrfToken = readCookie(environmentSnapshot().csrfCookieName);
}

function isCsrfFailure(payload: unknown) {
  const detail = payload && typeof payload === 'object'
    ? (payload as { detail?: unknown }).detail
    : undefined;
  return typeof detail === 'string' && detail.startsWith('CSRF Failed');
}

function errorMessage(payload: unknown, fallback: string) {
  if (typeof payload === 'string' && payload.trim()) return payload;
  if (payload && typeof payload === 'object') {
    const messages = Object.values(payload as Record<string, unknown>)
      .flatMap(value => Array.isArray(value) ? value : [value])
      .filter(value => typeof value === 'string' && value.trim());
    if (messages.length) return messages.join(' ');
  }
  return fallback;
}

/**
 * A 502/503/504 with no JSON body almost always means the dev proxy could not
 * reach the backend, so the message names that instead of surfacing a JSON parse
 * error. A 200 that simply lacked a token is a different, server-side fault.
 */
function unreachableBackend(status: number) {
  if (status >= 500) {
    return 'Cannot reach the server. The backend may be stopped or on a different port than the frontend expects. Start it, then try again.';
  }
  return 'Unable to initialize a secure session. Refresh the page and try again.';
}

async function ensureCsrfToken() {
  // Learn the CSRF cookie NAME this backend uses before reading the jar, so a
  // renamed test-instance cookie is picked up instead of the default.
  await loadEnvironment();
  syncCsrfCookie();
  if (csrfToken) return csrfToken;
  const response = await fetch(`${API_ROOT}/auth/csrf/`, { credentials: 'include' });
  // The body is parsed defensively. A proxy error, a dropped connection or a
  // backend that is not running yet all answer with an empty or non-JSON body,
  // and `response.json()` throws "Unexpected end of JSON input" on those. That
  // raw parser message is meaningless to the person signing in, so it is caught
  // here and replaced with something that names the real problem.
  const payload = await response.json().catch(() => undefined) as { csrfToken?: string } | undefined;
  if (!response.ok || !payload?.csrfToken) {
    throw new ApiError(
      unreachableBackend(response.status),
      response.status || 503,
      payload,
    );
  }
  csrfToken = payload.csrfToken;
  return csrfToken;
}

const SAFE_REQUEST_RETRY_DELAYS = [250, 750];

async function fetchWithTransientRetry(url: string, init: RequestInit, retryable: boolean) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, init);
      if (!retryable || response.status < 500 || response.headers.has('Retry-After')
        || attempt >= SAFE_REQUEST_RETRY_DELAYS.length) {
        return response;
      }
    } catch (error) {
      if (!retryable || attempt >= SAFE_REQUEST_RETRY_DELAYS.length) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, SAFE_REQUEST_RETRY_DELAYS[attempt]));
  }
}

function retryAfterSeconds(response: Response, payload: unknown) {
  const headerValue = Number(response.headers.get('Retry-After'));
  if (Number.isSafeInteger(headerValue) && headerValue > 0) return headerValue;
  if (payload && typeof payload === 'object' && 'retryAfterSeconds' in payload) {
    const bodyValue = Number(payload.retryAfterSeconds);
    if (Number.isSafeInteger(bodyValue) && bodyValue > 0) return bodyValue;
  }
  return 1;
}

function hasRetryAfter(response: Response, payload: unknown) {
  return response.headers.has('Retry-After')
    || Boolean(payload && typeof payload === 'object' && 'retryAfterSeconds' in payload);
}

function requestErrorMessage(path: string, status: number) {
  if (status !== 403) return 'The request could not be completed.';
  if (path === '/auth/login/') {
    return 'Secure sign-in was blocked. Refresh the frontend page shown by the launcher and try again.';
  }
  return 'You are not allowed to perform this action.';
}

async function requestJson<T>(path: string, init: RequestInit = {}, allowCsrfRetry = true): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (unsafe) {
    headers.set('X-CSRFToken', await ensureCsrfToken());
  }
  const response = await fetchWithTransientRetry(
    `${API_ROOT}${path}`,
    { ...init, headers, credentials: 'include' },
    ['GET', 'HEAD', 'OPTIONS'].includes(method),
  );
  syncCsrfCookie();
  const payload = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    if (response.status === 429 || (response.status === 503 && hasRetryAfter(response, payload))) {
      const retryAfter = retryAfterSeconds(response, payload);
      const duration = `${retryAfter} second${retryAfter === 1 ? '' : 's'}`;
      const message = response.status === 429
        ? `Too many requests. Try again in ${duration}.`
        : `Service temporarily unavailable. Try again in ${duration}.`;
      throw new RateLimitError(message, response.status, retryAfter, payload);
    }
    if (unsafe && allowCsrfRetry && response.status === 403 && isCsrfFailure(payload)) {
      // The cached token and the server session drifted apart (sign-out, an
      // expired session, or a restarted backend). Drop the token, collect a
      // fresh one, and replay this request exactly once.
      csrfToken = null;
      await fetch(`${API_ROOT}/auth/csrf/`, { credentials: 'include' }).catch(() => undefined);
      syncCsrfCookie();
      if (csrfToken) return requestJson<T>(path, init, false);
    }
    throw new ApiError(
      errorMessage(
        payload,
        response.status === 503
          ? 'Service temporarily unavailable. Please try again shortly.'
          : requestErrorMessage(path, response.status),
      ),
      response.status,
      payload,
    );
  }
  return payload as T;
}

async function download(path: string, filename: string) {
  const response = await fetch(`${API_ROOT}${path}`, { credentials: 'include' });
  if (!response.ok) {
    const payload = await response.json().catch(() => undefined);
    throw new ApiError(errorMessage(payload, 'The PDF could not be generated.'), response.status, payload);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export const eventApi = {
  async login(identifier: string, password: string, recaptchaToken?: string) {
    return requestJson<AuthUser>('/auth/login/', {
      method: 'POST',
      body: JSON.stringify({ identifier, password, recaptchaToken }),
    });
  },
  session() {
    return requestJson<AuthUser>('/auth/me/');
  },
  async logout() {
    try {
      await requestJson<void>('/auth/logout/', { method: 'POST' });
    } finally {
      // The server destroys the session and clears the csrftoken cookie, so the
      // cached copy of that token is dead. Forget it so the next sign-in asks
      // the server for a new one.
      csrfToken = null;
    }
  },
  googleConfig() {
    return requestJson<GoogleConfig>('/auth/google/config/');
  },
  async googleSession() {
    return requestJson<GoogleSession>('/auth/google/session/', { method: 'POST', body: '{}' });
  },
  emailDeliveryStatus() {
    return requestJson<{ configured: boolean; missing: string[] }>('/auth/email/status/');
  },
  async requestEmailSignup(email: string, department: string) {
    return requestJson<{ message: string }>('/auth/email/signup/', { method: 'POST', body: JSON.stringify({ email, department }) });
  },
  async verifyEmailSignup(token: string) {
    return requestJson<{ status: string; message: string }>('/auth/email/verify/', { method: 'POST', body: JSON.stringify({ token }) });
  },
  async setApplicationPassword(token: string, password: string) {
    return requestJson<{ status: string; message: string }>('/auth/password/setup/', { method: 'POST', body: JSON.stringify({ token, password }) });
  },
  async requestPasswordSetup(email: string) {
    return requestJson<{ message: string }>('/auth/password/request-setup/', { method: 'POST', body: JSON.stringify({ email }) });
  },
  async googleAuthenticate(credential: string, selectedRole?: string) {
    return requestJson<GoogleAuthResult>('/auth/google/', {
      method: 'POST',
      body: JSON.stringify({ credential, selectedRole }),
    });
  },
  async completeGoogleProfile(department: string) {
    // The Google identity stays server-verified; the applicant only submits a
    // requested department, which is validated and reviewed before approval.
    return requestJson<{ status: 'signed_in' | 'signup_pending'; user?: AuthUser; message?: string }>('/auth/google/complete-profile/', {
      method: 'POST',
      body: JSON.stringify({ department }),
    });
  },
  /**
   * AD003.3 admin review of signup requests. Approval creates the
   * User with an administrator-confirmed department, account ID, and role;
   * rejection never creates one.
   */
  adminSignupRequests(status: 'pending' | 'approved' | 'rejected' = 'pending') {
    return requestJson<AdminSignupRequest[]>(`/admin/signup-requests/?status=${status}`);
  },
  async approveSignupRequest(id: string, values: { accountId: string; department: string; role?: string; revision: number }) {
    return requestJson<{ id: string; passwordSetup?: 'sent' | 'failed' | 'pending' }>(`/admin/signup-requests/${encodeURIComponent(id)}/approve/`, {
      method: 'POST',
      body: JSON.stringify(values),
    });
  },
  async rejectSignupRequest(id: string, revision: number) {
    return requestJson<{ id: string; status: string }>(`/admin/signup-requests/${encodeURIComponent(id)}/reject/`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
  },
  async resendSignupPasswordSetup(id: string) {
    return requestJson<{ status: string }>(`/admin/signup-requests/${encodeURIComponent(id)}/password-setup/`, {
      method: 'POST',
      body: '{}',
    });
  },
  // Resend for any approved account (not only a signup request row).
  async resendUserPasswordSetup(accountId: string) {
    return requestJson<{ status: string }>(`/admin/users/${encodeURIComponent(accountId)}/password-setup/`, {
      method: 'POST',
      body: '{}',
    });
  },
  async verifyAdminSettingsPin(pin: string) {
    return requestJson<{ verified: boolean }>('/admin/settings/access/verify-pin/', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
  },
  async sendAdminSettingsEmailCode(purpose: 'settings_change' | 'pin_reset') {
    return requestJson<{ sent: boolean }>('/admin/settings/access/send-code/', {
      method: 'POST',
      body: JSON.stringify({ purpose }),
    });
  },
  async verifyAdminSettingsEmailCode(purpose: 'settings_change' | 'pin_reset', emailCode: string) {
    return requestJson<{ verified: boolean; detail?: string }>('/admin/settings/access/verify-code/', {
      method: 'POST',
      body: JSON.stringify({ purpose, emailCode }),
    });
  },
  integrationStatuses() {
    return requestJson<IntegrationStatus[]>('/admin/settings/integrations/');
  },
  validateIntegration(provider: IntegrationProvider) {
    return requestJson<IntegrationValidationResult>(`/admin/settings/integrations/${encodeURIComponent(provider)}/validate/`, {
      method: 'POST',
      body: '{}',
    });
  },
  validateIntegrationDraft(provider: IntegrationDraftProvider, draft: IntegrationDraftConfiguration) {
    return requestJson<IntegrationDraftValidationResult>(
      `/admin/settings/integrations/${encodeURIComponent(provider)}/validate-draft/`,
      { method: 'POST', body: JSON.stringify(draft) },
    );
  },
  validateAllIntegrations() {
    return requestJson<IntegrationValidationResult[]>('/admin/settings/integrations/validate-all/', {
      method: 'POST',
      body: '{}',
    });
  },
  googleOAuthSettings() {
    return requestJson<{ enabled: boolean; available: boolean; configured: boolean }>('/admin/settings/google-oauth/');
  },
  async updateGoogleOAuthSettings(enabled: boolean) {
    return requestJson<{ enabled: boolean; available: boolean }>('/admin/settings/google-oauth/', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
  },
  googleClientIdSettings(provider: GoogleClientIdProvider) {
    return requestJson<{
      provider: GoogleClientIdProvider;
      clientId: string;
      available: boolean;
      source: 'environment' | 'admin';
      overridden: boolean;
      secretConfigured?: boolean;
      secretSource?: 'admin' | 'env' | 'missing';
      secretStorageError?: boolean;
    }>(
      `/admin/settings/google-client-id/${provider}/`,
    );
  },
  updateGoogleClientId(provider: GoogleClientIdProvider, clientId?: string, secretKey?: string) {
    return requestJson<{
      provider: GoogleClientIdProvider;
      clientId: string;
      available: boolean;
      source: 'environment' | 'admin';
      overridden: boolean;
      secretConfigured?: boolean;
      secretSource?: 'admin' | 'env' | 'missing';
      secretStorageError?: boolean;
    }>(
      `/admin/settings/google-client-id/${provider}/`,
      {
        method: 'PUT',
        body: JSON.stringify({
          ...(clientId === undefined ? {} : { clientId }),
          ...(secretKey === undefined ? {} : { secretKey }),
        }),
      },
    );
  },
  resetGoogleClientId(provider: GoogleClientIdProvider) {
    return requestJson<{
      provider: GoogleClientIdProvider;
      clientId: string;
      available: boolean;
      source: 'environment' | 'admin';
      overridden: boolean;
      secretConfigured?: boolean;
      secretSource?: 'admin' | 'env' | 'missing';
      secretStorageError?: boolean;
    }>(
      `/admin/settings/google-client-id/${provider}/`,
      { method: 'DELETE' },
    );
  },
  verifyGoogleCredentials(provider: 'drive' | 'calendar') {
    return requestJson<GoogleCredentialVerificationResult>(
      `/admin/settings/google-credentials/${provider}/verify/`,
      { method: 'POST', body: '{}' },
    );
  },
  async recaptchaSettings() {
    return requestJson<{
      enabled: boolean;
      available: boolean;
      configured: boolean;
      overridden: boolean;
      secretConfigured: boolean;
      secretSource: 'admin' | 'env' | 'missing';
      siteKey?: string;
    }>('/admin/settings/recaptcha/');
  },
  async updateRecaptchaSettings(enabled: boolean, siteKey?: string, secretKey?: string) {
    return requestJson<{ enabled: boolean; available: boolean }>('/admin/settings/recaptcha/', {
      method: 'PUT',
      body: JSON.stringify({
        enabled,
        ...(siteKey === undefined ? {} : { siteKey }),
        ...(secretKey === undefined ? {} : { secretKey }),
      }),
    });
  },
  async mapPickerSettings() {
    return requestJson<{ enabled: boolean; available: boolean; tileProviderKeyConfigured: boolean }>('/admin/settings/map-picker/');
  },
  async googleCalendarStatus() {
    return requestJson<{
      enabled: boolean;
      settingAvailable: boolean;
      calendarIdConfigured: boolean;
      configured?: boolean;
      connected?: boolean;
      reconnectRequired?: boolean;
      missing?: string[];
    }>('/auth/google/calendar/status/');
  },
  async googleCalendarSettings() {
    return requestJson<{ enabled: boolean; available: boolean }>('/admin/settings/google-calendar/');
  },
  async updateGoogleCalendarSettings(enabled: boolean) {
    return requestJson<{ enabled: boolean; available: boolean }>('/admin/settings/google-calendar/', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
  },
  googleCalendarAuthorizeUrl() {
    return `${API_ROOT}/auth/google/calendar/authorize/`;
  },
  async googleDriveStatus() {
    return requestJson<GoogleDriveStatus>('/auth/google/drive/status/');
  },
  async googleDriveSettings() {
    return requestJson<GoogleDriveStatus>('/admin/settings/google-drive/');
  },
  async updateGoogleDriveSettings(enabled: boolean) {
    return requestJson<GoogleDriveStatus>('/admin/settings/google-drive/', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
  },
  async resetGoogleDriveSettings() {
    return requestJson<GoogleDriveStatus>('/admin/settings/google-drive/reset/', {
      method: 'POST',
      body: '{}',
    });
  },
  googleDriveAuthorizeUrl() {
    return `${API_ROOT}/auth/google/drive/authorize/`;
  },
  async saveAttendanceReportToDrive(reportType: 'student' | 'faculty', filename: string, pdf: Blob) {
    return requestJson<GoogleDriveFile>(`/admin/reports/google-drive/${reportType}/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/pdf',
        'X-Report-Filename': filename,
      },
      body: pdf,
    });
  },
  async updateMapPickerSettings(enabled: boolean, tileProviderApiKey?: string) {
    return requestJson<{ enabled: boolean; available: boolean; tileProviderKeyConfigured: boolean }>('/admin/settings/map-picker/', {
      method: 'PUT',
      body: JSON.stringify({ enabled, ...(tileProviderApiKey === undefined ? {} : { tileProviderApiKey }) }),
    });
  },
  pushNotificationSettings() {
    return requestJson<PushNotificationSettings>('/admin/settings/push-notifications/');
  },
  async updatePushNotificationSettings(enabled: boolean) {
    return requestJson<PushNotificationSettings>('/admin/settings/push-notifications/', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
  },
  async saveFirebaseWebConfig(firebaseWebConfig: FirebaseWebConfig) {
    return requestJson<PushNotificationSettings>('/admin/settings/push-notifications/', {
      method: 'PUT',
      body: JSON.stringify({ firebaseWebConfig }),
    });
  },
  async resetFirebaseWebConfig() {
    return requestJson<PushNotificationSettings>('/admin/settings/push-notifications/', {
      method: 'PUT',
      body: JSON.stringify({ resetFirebaseWebConfig: true }),
    });
  },
  pushNotificationStatus() {
    return requestJson<PushNotificationSettings>('/notifications/status/');
  },
  async registerPushDevice(token: string) {
    return requestJson<{ registered: boolean }>('/notifications/devices/', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  },
  async unregisterPushDevice(token: string) {
    return requestJson<{ registered: boolean }>('/notifications/devices/', {
      method: 'DELETE',
      body: JSON.stringify({ token }),
    });
  },
  adminAnnouncements() {
    return requestJson<Announcement[]>('/admin/announcements/');
  },
  async createAdminAnnouncement(values: Pick<Announcement, 'title' | 'message' | 'audience'>) {
    return requestJson<Announcement>('/admin/announcements/', { method: 'POST', body: JSON.stringify(values) });
  },
  announcements() {
    return requestJson<Announcement[]>('/announcements/');
  },
  async linkGoogle(credential: string) {
    return requestJson<AuthUser>('/auth/google/link/', {
      method: 'POST',
      body: JSON.stringify({ credential }),
    });
  },
  async updateProfile(values: { name: string; email: string; phone: string; revision: number; profileRevision: number }) {
    return requestJson<AuthUser>('/profile/', {
      method: 'PATCH',
      body: JSON.stringify(values),
    });
  },
  events() {
    return requestJson<EventRecord[]>('/events/');
  },
  adminEvents() {
    return requestJson<AdminEvent[]>('/admin/events/');
  },
  async createAdminEvent(values: AdminEventRequest) {
    return requestJson<AdminEventCreated>('/admin/events/', {
      method: 'POST',
      body: JSON.stringify(values),
    });
  },
  async updateAdminEvent(id: string, values: Partial<AdminEventRequest>) {
    return requestJson<AdminEventUpdated>(`/admin/events/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(values),
    });
  },
  async cancelAdminEvent(id: string) {
    return requestJson<AdminEvent>(`/admin/events/${id}/cancel/`, {
      method: 'POST',
    });
  },
  async archiveAdminEvent(id: string, revision: number) {
    return requestJson<AdminEvent>(`/admin/events/${encodeURIComponent(id)}/archive/`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
  },
  async restoreAdminEvent(id: string, revision: number) {
    return requestJson<AdminEvent>(`/admin/events/${encodeURIComponent(id)}/restore/`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
  },
  async adminArchivedEvents() {
    return requestJson<AdminEvent[]>(`/admin/archive/`);
  },
  /** Saved venues are administrator-only name templates for event creation. */
  savedVenues() {
    return requestJson<SavedVenue[]>('/admin/venues/');
  },
  createSavedVenue(values: SavedVenueRequest) {
    return requestJson<SavedVenue>('/admin/venues/', {
      method: 'POST',
      body: JSON.stringify(values),
    });
  },
  deleteSavedVenue(id: string, revision: number) {
    return requestJson<SavedVenue>(`/admin/venues/${encodeURIComponent(id)}/`, {
      method: 'DELETE',
      body: JSON.stringify({ revision }),
    });
  },
  /**
   * The server's published freshness and geofence policy. Reported device
   * accuracy is informational; acceptance is decided by the event geofence.
   */
  health() {
    return requestJson<{
      status: string;
      apiVersion: string;
      deploymentLabel?: string;
      locationPolicy?: { maxAccuracyMeters: number; maxAgeSeconds: number; slackMeters: number };
    }>('/health/');
  },
  async importLegacyBrowserState(payload: AdminState) {
    return requestJson<{ archived: boolean; duplicate: boolean; credentialsRemoved: boolean; archivedAt: string }>('/admin/import-legacy-browser/', {
      method: 'POST',
      body: JSON.stringify({ payload }),
    });
  },
  adminState() {
    return requestJson<AdminState>('/admin/state/');
  },
  async createAdminUser(values: Omit<AdminUserAccount, 'createdAt' | 'status' | 'approvalStatus' | 'signedUpViaGoogle' | 'revision' | 'profileRevision'>) {
    return requestJson<AdminUserAccount>('/admin/users/', {
      method: 'POST',
      body: JSON.stringify({ ...values, password: values.passwordHash }),
    });
  },
  async updateAdminUser(id: string, values: Partial<Omit<AdminUserAccount, 'status' | 'approvalStatus'>> & { password?: string; revision: number; profileRevision: number }) {
    return requestJson<AdminUserAccount>(`/admin/users/${encodeURIComponent(id)}/`, {
      method: 'PATCH',
      body: JSON.stringify(values),
    });
  },
  async deleteAdminUser(id: string, revision: number) {
    await requestJson<void>(`/admin/users/${encodeURIComponent(id)}/`, {
      method: 'DELETE',
      body: JSON.stringify({ revision }),
    });
  },
  archiveAdminUser(id: string, revision: number) {
    return requestJson<AdminUserAccount>(`/admin/users/${encodeURIComponent(id)}/archive/`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
  },
  restoreAdminUser(id: string, revision: number) {
    return requestJson<AdminUserAccount>(`/admin/users/${encodeURIComponent(id)}/restore/`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
  },
  /** Per-user event registrations. Administrator-only on the server. */
  adminUserRegistrations(id: string) {
    return requestJson<AdminUserRegistrationDetail>(`/admin/users/${encodeURIComponent(id)}/registrations/`);
  },

  // ---- GST006 attendance tracking -------------------------------------------
  // The session is server-owned: the browser sends observations and renders what
  // comes back. It never accumulates time locally.

  /** Starts (or resumes) tracking after a verified scan. */
  startAttendanceSession(values: { attendanceId?: number; token?: string; eventId?: string; method?: string; location?: LocationFix }) {
    return requestJson<AttendanceSession>('/attendance/session/', { method: 'POST', body: JSON.stringify(values) });
  },
  /** Sends one location observation; the server decides what to credit. */
  updateAttendanceSession(id: string, location: LocationFix) {
    return requestJson<AttendanceSession>(`/attendance/session/${encodeURIComponent(id)}/`, { method: 'PATCH', body: JSON.stringify({ location }) });
  },
  /** Explicit, final checkout. The session cannot be restarted. */
  checkoutAttendanceSession(id: string) {
    return requestJson<AttendanceSession>(`/attendance/session/${encodeURIComponent(id)}/checkout/`, { method: 'POST' });
  },
  /** Restores the session after a refresh or reconnect. Null when none exists. */
  myAttendanceSession(eventId: string) {
    return requestJson<{ session: AttendanceSession | null }>(`/attendance/session/event/${encodeURIComponent(eventId)}/`);
  },
  /** Administrator / assigned-Faculty monitoring. */
  monitoredAttendanceSessions(eventId: string) {
    return requestJson<{ sessions: MonitoredSession[] }>(`/attendance/sessions/event/${encodeURIComponent(eventId)}/`);
  },
  async createAdminAttendance(values: Pick<AdminAttendanceRecord, 'eventId' | 'personId' | 'status'> & { note?: string }) {
    return requestJson<AdminAttendanceRecord>('/admin/attendance/', {
      method: 'POST',
      body: JSON.stringify(values),
    });
  },
  async updateAdminAttendance(id: string, values: { status: AttendanceStatus; note?: string; revision: number }) {
    return requestJson<AdminAttendanceRecord>(`/admin/attendance/${encodeURIComponent(id)}/`, {
      method: 'PATCH',
      body: JSON.stringify(values),
    });
  },
  async deleteAdminAttendance(id: string, revision: number) {
    await requestJson<void>(`/admin/attendance/${encodeURIComponent(id)}/`, {
      method: 'DELETE',
      body: JSON.stringify({ revision }),
    });
  },
  async saveAdminForm(values: Omit<EvaluationForm, 'id' | 'createdAt' | 'updatedAt' | 'revision'> & { id?: string; revision?: number }) {
    return requestJson<EvaluationForm>('/admin/forms/', {
      method: 'POST',
      body: JSON.stringify(values),
    });
  },
  async deleteAdminForm(id: string, revision: number) {
    await requestJson<void>(`/admin/forms/${encodeURIComponent(id)}/`, {
      method: 'DELETE',
      body: JSON.stringify({ revision }),
    });
  },
  managedEvents() {
    return requestJson<EventRecord[]>('/events/managed/');
  },
  /** GST016: archived events the signed-in student/faculty member registered for or attended. Read-only. */
  async myArchivedEvents() {
    return requestJson<EventRecord[]>('/events/archived/');
  },

  async register(eventId: string) {
    return requestJson<{ registered: boolean; created: boolean; message: string }>(
      `/events/${eventId}/registrations/`,
      { method: 'POST' },
    );
  },
  async cancelRegistration(eventId: string) {
    return requestJson<{ registered: boolean; cancelled: boolean; message: string }>(
      `/events/${eventId}/registrations/`,
      { method: 'DELETE' },
    );
  },
  /**
   * GST006 event QR credential.
   *
   * `usability` is the server's own verdict, so the panel never has to re-derive
   * "is this scannable yet?" from two timestamps and risk disagreeing with the
   * rule that actually refuses a scan.
   */
  adminEventQr(eventId: string) {
    return requestJson<EventQr>(`/admin/events/${encodeURIComponent(eventId)}/qr/`);
  },
  /**
   * Explicit rotation. The previous code stops working immediately, so this is
   * deliberately NOT what viewing or exporting a PNG/PDF does.
   */
  regenerateAdminEventQr(eventId: string) {
    return requestJson<EventQr>(`/admin/events/${encodeURIComponent(eventId)}/qr/`, { method: 'POST' });
  },
  adminEventQrStatus(eventId: string) {
    return requestJson<EventQrStatus>(`/admin/events/${encodeURIComponent(eventId)}/qr/status/`);
  },
  async createCheckInCode(eventId: string) {
    return requestJson<{ token: string; expiresAt: string }>(
      `/events/${eventId}/check-in-code/`,
      { method: 'POST' },
    );
  },
  /**
   * GST006: reads the CURRENT code for an assigned event without rotating it.
   */
  eventCheckInCode(eventId: string) {
    return requestJson<EventQr>(`/events/${encodeURIComponent(eventId)}/check-in-code/`);
  },
  scan(input: {
    token?: string;
    eventId?: string;
    identifier?: string;
    method: AttendanceMethod;
    /** GST004: a fresh fix taken at scan time. The server re-validates it. */
    location?: LocationFix;
  }) {
    return requestJson<AttendanceConfirmation>('/attendance/scan/', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  previewAttendance(token: string) {
    return requestJson<AttendanceQrPreview>('/attendance/scan/preview/', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  },
  myAttendance() {
    return requestJson<PersonalAttendanceData>('/attendance/me/');
  },
  eventAttendance(eventId: string) {
    return requestJson<MonitoredEventAttendance>(`/events/${eventId}/attendance/`);
  },
  async feedback(eventId: string, rating: number, comments: string) {
    return requestJson<{ id: number; message: string }>(`/events/${eventId}/feedback/`, {
      method: 'POST',
      body: JSON.stringify({ rating, comments }),
    });
  },
  downloadMyAttendance() {
    return download('/reports/me.pdf', 'personal-event-attendance.pdf');
  },
  downloadEventAttendance(eventId: string) {
    return download(`/reports/events/${eventId}.pdf`, 'event-attendance-report.pdf');
  },
  async issueEventCertificates(eventId: string) {
    return requestJson<AdminEventCertificateIssuance>(
      `/admin/events/${encodeURIComponent(eventId)}/certificates/`,
      { method: 'POST' },
    );
  },
  /**
   * AD024: Registrants for an event, with registration and confirmation status.
   * Administrator-only on the server.
   */
  adminAuditLog(options: { limit?: number; search?: string; action?: string; actorRole?: string } = {}) {
    const params = new URLSearchParams();
    params.set('limit', String(options.limit ?? 100));
    if (options.search) params.set('search', options.search);
    if (options.action) params.set('action', options.action);
    if (options.actorRole) params.set('actorRole', options.actorRole);
    return requestJson<AdminAuditEntry[]>(`/admin/audit-log/?${params.toString()}`);
  },
  logAttendanceReportExport(reportType: 'student' | 'faculty') {
    return requestJson<void>('/admin/reports/export-log/', {
      method: 'POST',
      body: JSON.stringify({ reportType }),
    });
  },
  adminEventRegistrants(eventId: string) {
    return requestJson<AdminEventRegistrant[]>(`/admin/events/${encodeURIComponent(eventId)}/registrants/`);
  },

  downloadCertificate(certificateId: string) {
    return download(`/certificates/${certificateId}/download/`, 'event-participation-certificate.pdf');
  },

};

export type Announcement = {
  id: string;
  title: string;
  message: string;
  audience: 'all' | 'student' | 'faculty';
  createdByName: string;
  createdAt: string;
  notificationDelivery?: {
    status: 'not_configured' | 'disabled' | 'no_recipients' | 'no_subscribers' | 'sent' | 'partial' | 'failed';
    sent: number;
    failed: number;
  };
};

export const roleLabel: Record<UserRole, string> = {
  student: 'Student',
  faculty: 'Faculty',
  admin: 'Administrator',
};
