import { env } from '../config/env.js';
import { Event, User } from '../models/index.js';
import { AppError } from '../utils/errors.js';
import { decryptSecret, encryptSecret } from '../utils/secretBox.js';
import { googleCalendarSettingStatus } from './systemSettingsService.js';
import { recordIntegrationValidation } from './integrationValidationService.js';
import {
  beginGoogleAuthorization,
  completeGoogleAuthorization,
  createGoogleOAuthClient,
  googleOAuthConfiguration,
} from './googleOAuthService.js';

const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3/calendars';
const TIME_ZONE = 'Asia/Manila';

async function assertConfigured() {
  const { missing } = await calendarOAuthConfiguration();
  if (missing.length) {
    throw new AppError(503, 'Google Calendar is not configured on this server yet.');
  }
}

async function calendarOAuthConfiguration() {
  const configuration = await googleOAuthConfiguration('calendar');
  return configuration;
}

let dependencies = {
  Event,
  User,
  createOAuthClient: async () => {
    await assertConfigured();
    return createGoogleOAuthClient('calendar');
  },
  getCalendarId: () => env.googleCalendarId,
};

function publicRedirectTarget(status) {
  const base = env.publicAppUrl || 'http://localhost:5173';
  const target = new URL('/admin/settings', base);
  target.searchParams.set('googleCalendar', status);
  return target.toString();
}

export async function calendarConnectionStatus(user) {
  const [setting, configuration] = await Promise.all([
    googleCalendarSettingStatus(),
    calendarOAuthConfiguration(),
  ]);
  const { missing, clientId } = configuration;
  return {
    configured: missing.length === 0,
    calendarIdConfigured: Boolean(env.googleCalendarId),
    connected: Boolean(user?.googleCalendarRefreshTokenEncrypted),
    reconnectRequired: Boolean(
      user?.googleCalendarReconnectRequired
      || (
        user?.googleCalendarRefreshTokenEncrypted
        && user.googleCalendarOAuthClientId !== clientId
      ),
    ),
    enabled: setting.enabled,
    settingAvailable: setting.available,
    missing,
  };
}

export async function calendarAuthorizationUrl(request) {
  await assertConfigured();
  const authorizationUrl = await beginGoogleAuthorization(request, 'calendar');
  const state = new URL(authorizationUrl).searchParams.get('state');
  request.session.googleCalendarState = state;
  return authorizationUrl;
}

export async function completeCalendarAuthorization(request, code, state) {
  const { tokens, clientId } = await completeGoogleAuthorization(request, code, state, 'calendar');
  const user = await dependencies.User.findById(request.session.userId)
    .select('+googleCalendarRefreshTokenEncrypted +googleCalendarOAuthClientId');
  if (!user || !user.isActive || user.archivedAt) throw new AppError(401, 'Your Admin session has expired. Sign in again.');
  if (!tokens.refresh_token) throw new AppError(400, 'Google did not provide a Calendar refresh credential. Please authorize Calendar again.');
  user.googleCalendarRefreshTokenEncrypted = encryptSecret(tokens.refresh_token);
  user.googleCalendarOAuthClientId = clientId;
  user.googleCalendarConnectedAt = new Date();
  user.googleCalendarReconnectRequired = false;
  await user.save();
}

function calendarReconnectError() {
  return new AppError(
    409,
    'Google Calendar authorization is missing or expired. Reconnect Google Calendar in Admin Settings.',
    undefined,
    'google_calendar_reconnect_required',
  );
}

function invalidGrant(error) {
  return /invalid_grant|invalid_client|unauthorized_client|invalid credentials|invalid_token/i.test(
    `${error?.message || ''} ${error?.response?.data?.error || ''}`,
  );
}

async function markCalendarReconnectRequired(user) {
  user.googleCalendarReconnectRequired = true;
  await user.save();
}

async function accessTokenFor(user) {
  const stored = user.googleCalendarRefreshTokenEncrypted;
  if (!stored) return null;
  const { clientId } = await calendarOAuthConfiguration();
  if (user.googleCalendarOAuthClientId !== clientId) {
    await markCalendarReconnectRequired(user);
    throw calendarReconnectError();
  }
  try {
    const oauth = await dependencies.createOAuthClient();
    oauth.setCredentials({ refresh_token: decryptSecret(stored) });
    const token = await oauth.getAccessToken();
    if (!token?.token) {
      await markCalendarReconnectRequired(user);
      throw calendarReconnectError();
    }
    return token.token;
  } catch (error) {
    if (error instanceof AppError && error.code === 'google_calendar_reconnect_required') throw error;
    if (invalidGrant(error)) {
      await markCalendarReconnectRequired(user);
      throw calendarReconnectError();
    }
    throw error;
  }
}

function payloadFor(event) {
  return {
    summary: event.name,
    description: event.description || '',
    location: event.venue || '',
    start: { dateTime: new Date(event.startsAt).toISOString(), timeZone: TIME_ZONE },
    end: { dateTime: new Date(event.endsAt).toISOString(), timeZone: TIME_ZONE },
  };
}

async function calendarRequest(method, url, token, body) {
  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    const error = new Error(`Google Calendar returned HTTP ${response.status}.`);
    error.status = response.status;
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    const reasons = payload?.error?.errors?.map((item) => item.reason) || [];
    error.reconnectRequired = response.status === 401
      || reasons.some((reason) => ['authError', 'invalidCredentials', 'insufficientPermissions'].includes(reason));
    throw error;
  }
  return response.json();
}

async function assertCalendarAccess(token, calendarId) {
  const url = new URL(`${CALENDAR_API_BASE}/${encodeURIComponent(calendarId)}/events`);
  url.searchParams.set('maxResults', '1');
  url.searchParams.set('timeMin', new Date().toISOString());
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 401) throw new AppError(503, 'Google Calendar authorization expired. Reconnect Calendar in Administrator Settings.');
  if (response.status === 403) throw new AppError(503, 'The connected Google account does not have permission to access this Calendar.');
  if (!response.ok) throw new AppError(503, 'Google Calendar could not verify access before synchronization.');
}

export async function syncEventToCalendar(event, organizer, request) {
  try {
    const setting = await googleCalendarSettingStatus();
    if (!setting.available) return { ok: false, reason: 'Google Calendar setting is unavailable. Event was saved without synchronization.' };
    if (!setting.enabled) return { ok: false, reason: 'Google Calendar synchronization is disabled by an Admin.' };
    const calendarId = dependencies.getCalendarId();
    if (!calendarId) {
      return {
        ok: false,
        reason: 'Set GOOGLE_CALENDAR_ID to the institution’s shared Calendar ID. The event was saved in the app but not synchronized.',
      };
    }
    const user = await dependencies.User.findById(organizer._id)
      .select('+googleCalendarRefreshTokenEncrypted +googleCalendarOAuthClientId');
    const token = user && await accessTokenFor(user);
    if (!token) {
      let authorizationUrl;
      try {
        authorizationUrl = await calendarAuthorizationUrl(request);
      } catch {
        return { ok: false, reason: 'Google Calendar is not configured on this server yet.' };
      }
      return {
        ok: false,
        reason: 'Connect Google Calendar before saving events.',
        authorizationUrl,
      };
    }
    await assertCalendarAccess(token, calendarId);
    const body = payloadFor(event);
    const calendarApi = `${CALENDAR_API_BASE}/${encodeURIComponent(calendarId)}/events`;
    let calendarEvent;
    try {
      calendarEvent = event.googleCalendarEventId
        ? await calendarRequest('PATCH', `${calendarApi}/${encodeURIComponent(event.googleCalendarEventId)}`, token, body)
        : await calendarRequest('POST', calendarApi, token, body);
    } catch (error) {
      if (error?.reconnectRequired || error?.status === 401 || invalidGrant(error)) {
        await markCalendarReconnectRequired(user);
        throw calendarReconnectError();
      }
      throw error;
    }
    if (!calendarEvent.id) throw new Error('Google Calendar did not return an event ID.');
    await dependencies.Event.updateOne(
      { _id: event._id },
      {
        $set: { googleCalendarEventId: calendarEvent.id, googleCalendarHtmlLink: calendarEvent.htmlLink || null },
        $inc: { revision: 1 },
      },
    );
    event.googleCalendarEventId = calendarEvent.id;
    event.googleCalendarHtmlLink = calendarEvent.htmlLink || null;
    event.revision = (event.revision || 0) + 1;
    await recordIntegrationValidation('google_calendar', {
      status: 'VALID',
      configured: true,
      message: 'Google Calendar authorization and event synchronization were verified.',
      troubleshooting: 'No action required.',
      userId: user._id,
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof AppError && error.code === 'google_calendar_reconnect_required') {
      return { ok: false, reason: error.message, reconnectRequired: true };
    }
    if (error instanceof AppError && error.status === 503) {
      return { ok: false, reason: error.message };
    }
    return { ok: false, reason: 'The event was saved, but Google Calendar synchronization failed. Please try again.' };
  }
}

export function calendarConnectionErrorUrl(status, failureReason) {
  const target = new URL(publicRedirectTarget(status));
  if (failureReason) target.searchParams.set('googleCalendarReason', failureReason);
  return target.toString();
}

export function __calendarPayloadForTest(event) {
  return payloadFor(event);
}

export async function __calendarAccessTokenForTest(user) {
  return accessTokenFor(user);
}

export function __setGoogleCalendarDependenciesForTest(overrides = {}) {
  dependencies = { ...dependencies, ...overrides };
}

export function __resetGoogleCalendarDependenciesForTest() {
  dependencies = {
    Event,
    User,
    createOAuthClient: () => createGoogleOAuthClient('calendar'),
    getCalendarId: () => env.googleCalendarId,
  };
}
