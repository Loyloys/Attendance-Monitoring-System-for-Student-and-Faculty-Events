import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.CUSTOM_GOOGLE_CLIENT_ID = '1234567890-signin.apps.googleusercontent.com';
process.env.GOOGLE_DRIVE_CLIENT_ID = '1234567890-drive.apps.googleusercontent.com';
process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test-drive-client-secret';
process.env.GOOGLE_DRIVE_REDIRECT_URI = 'http://localhost:8000/api/auth/google/drive/callback/';
process.env.GOOGLE_CALENDAR_CLIENT_ID = '1234567890-calendar.apps.googleusercontent.com';
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-calendar-client-secret';
process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:8000/api/auth/google/calendar/callback/';
process.env.GOOGLE_CALENDAR_ID = '';
process.env.EVENT_QR_ENCRYPTION_KEY = 'test-only-event-qr-encryption-key-0123456789abcdef';

const {
  __calendarAccessTokenForTest,
  __calendarPayloadForTest,
  __resetGoogleCalendarDependenciesForTest,
  __setGoogleCalendarDependenciesForTest,
  calendarAuthorizationUrl,
  calendarConnectionStatus,
  completeCalendarAuthorization,
  syncEventToCalendar,
} = await import('../src/services/googleCalendarService.js');
const { SystemSetting } = await import('../src/models/index.js');
const { decryptSecret, encryptSecret } = await import('../src/utils/secretBox.js');
const {
  __resetGoogleOAuthClientFactoryForTest,
  __setGoogleOAuthClientFactoryForTest,
} = await import('../src/services/googleOAuthService.js');
const { calendarLinkReasonForEvent, calendarUrlForEvent, serializeAdminEvent, serializeEventContext } = await import('../src/services/eventSerializer.js');

test('Calendar payload preserves event fields and Manila timezone', () => {
  const payload = __calendarPayloadForTest({
    name: 'Orientation',
    description: 'Bring your ID.',
    venue: 'Test Hall',
    startsAt: '2026-11-02T01:00:00.000Z',
    endsAt: '2026-11-02T03:00:00.000Z',
  });

  assert.deepEqual(payload, {
    summary: 'Orientation',
    description: 'Bring your ID.',
    location: 'Test Hall',
    start: { dateTime: '2026-11-02T01:00:00.000Z', timeZone: 'Asia/Manila' },
    end: { dateTime: '2026-11-02T03:00:00.000Z', timeZone: 'Asia/Manila' },
  });
});

test('Calendar authorization uses its own client, callback, and only calendar.events', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const request = { session: {} };
  const url = new URL(await calendarAuthorizationUrl(request));

  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:8000/api/auth/google/calendar/callback/');
  assert.equal(url.searchParams.get('client_id'), process.env.GOOGLE_CALENDAR_CLIENT_ID);
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events');
  assert.equal(url.searchParams.has('client_secret'), false);
  assert.match(Object.keys(request.session.googleAuthorizationStates)[0], /^[A-Za-z0-9_-]+$/);
  assert.equal(Object.values(request.session.googleAuthorizationStates)[0], 'calendar');
  assert.equal(request.session.googleCalendarState, url.searchParams.get('state'));
});

test('Calendar status reports configuration gaps without exposing secrets', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const status = await calendarConnectionStatus(null);
  assert.equal(status.configured, true);
  assert.equal(status.connected, false);
  assert.equal(status.calendarIdConfigured, false);
  assert.equal(status.reconnectRequired, false);
  assert.deepEqual(status.missing, []);
  assert.equal(JSON.stringify(status).includes(process.env.GOOGLE_CALENDAR_CLIENT_SECRET), false);
  assert.equal(JSON.stringify(status).includes(process.env.GOOGLE_DRIVE_CLIENT_SECRET), false);
});

test('Calendar callback stores only its own encrypted Admin refresh token', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({
    lean: async () => null,
  }));
  const user = {
    _id: 'calendar-admin',
    isActive: true,
    archivedAt: null,
    googleDriveRefreshTokenEncrypted: 'drive-token-stays-untouched',
    save: async () => {},
  };
  const calls = [];
  __setGoogleOAuthClientFactoryForTest((clientId, clientSecret, redirectUri) => {
    calls.push({ clientId, clientSecret, redirectUri });
    return { getToken: async () => ({ tokens: { refresh_token: 'calendar-refresh-token' } }) };
  });
  __setGoogleCalendarDependenciesForTest({
    User: { findById: () => ({ select: async () => user }) },
  });
  t.after(() => {
    __resetGoogleOAuthClientFactoryForTest();
    __resetGoogleCalendarDependenciesForTest();
  });

  await completeCalendarAuthorization({
    session: { userId: 'calendar-admin', googleAuthorizationStates: { 'calendar-state': 'calendar' } },
  }, 'calendar-code', 'calendar-state');

  assert.deepEqual(calls, [{
    clientId: process.env.GOOGLE_CALENDAR_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
    redirectUri: process.env.GOOGLE_CALENDAR_REDIRECT_URI,
  }]);
  assert.notEqual(user.googleCalendarRefreshTokenEncrypted, 'calendar-refresh-token');
  assert.equal(decryptSecret(user.googleCalendarRefreshTokenEncrypted), 'calendar-refresh-token');
  assert.equal(user.googleCalendarOAuthClientId, process.env.GOOGLE_CALENDAR_CLIENT_ID);
  assert.equal(user.googleDriveRefreshTokenEncrypted, 'drive-token-stays-untouched');
  assert.equal(user.googleCalendarReconnectRequired, false);
});

test('Calendar marks only its revoked Admin authorization as requiring reconnect', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const user = {
    googleCalendarRefreshTokenEncrypted: encryptSecret('revoked-calendar-token'),
    googleCalendarOAuthClientId: process.env.GOOGLE_CALENDAR_CLIENT_ID,
    googleCalendarConnectedAt: new Date(),
    googleDriveRefreshTokenEncrypted: 'drive-token-stays-untouched',
    save: async () => {},
  };
  __setGoogleCalendarDependenciesForTest({
    createOAuthClient: async () => ({
      setCredentials() {},
      getAccessToken: async () => { throw new Error('invalid_grant'); },
    }),
  });
  t.after(__resetGoogleCalendarDependenciesForTest);

  await assert.rejects(
    __calendarAccessTokenForTest(user),
    (error) => error.code === 'google_calendar_reconnect_required',
  );
  assert.equal(decryptSecret(user.googleCalendarRefreshTokenEncrypted), 'revoked-calendar-token');
  assert.ok(user.googleCalendarConnectedAt instanceof Date);
  assert.equal(user.googleCalendarReconnectRequired, true);
  assert.equal(user.googleDriveRefreshTokenEncrypted, 'drive-token-stays-untouched');
});

test('Calendar retains legacy authorizations and requires reconnect when their OAuth client is unknown', async (t) => {
  t.mock.method(SystemSetting, 'findById', () => ({ lean: async () => null }));
  const user = {
    googleCalendarRefreshTokenEncrypted: encryptSecret('legacy-calendar-token'),
    googleCalendarOAuthClientId: '',
    save: async () => {},
  };
  __setGoogleCalendarDependenciesForTest({
    createOAuthClient: async () => {
      throw new Error('A mismatched OAuth client must not refresh this token.');
    },
  });
  t.after(__resetGoogleCalendarDependenciesForTest);

  await assert.rejects(
    __calendarAccessTokenForTest(user),
    (error) => error.code === 'google_calendar_reconnect_required',
  );
  assert.equal(decryptSecret(user.googleCalendarRefreshTokenEncrypted), 'legacy-calendar-token');
  assert.equal(user.googleCalendarReconnectRequired, true);
});

test('Calendar sync requires an explicit institution Calendar ID instead of targeting the Admin primary calendar', async (t) => {
  const { env } = await import('../src/config/env.js');
  assert.equal(env.googleCalendarId, '');
  t.mock.method(SystemSetting, 'findById', (key) => ({
    lean: async () => key === 'google_calendar_enabled' ? { value: true } : null,
  }));
  const result = await syncEventToCalendar({ _id: 'event-1' }, { _id: 'admin-1' }, { session: {} });
  assert.equal(result.ok, false);
  assert.match(result.reason, /GOOGLE_CALENDAR_ID/);
});

test('Calendar sync creates and updates events in the configured shared Calendar', async (t) => {
  t.after(__resetGoogleCalendarDependenciesForTest);
  t.mock.method(SystemSetting, 'findById', (key) => ({
    lean: async () => key === 'google_calendar_enabled' ? { value: true } : null,
  }));

  const adminUser = {
    googleCalendarRefreshTokenEncrypted: encryptSecret('test-refresh-token'),
    googleCalendarOAuthClientId: process.env.GOOGLE_CALENDAR_CLIENT_ID,
  };
  __setGoogleCalendarDependenciesForTest({
    User: { findById: () => ({ select: async () => adminUser }) },
    createOAuthClient: async () => ({
      setCredentials() {},
      getAccessToken: async () => ({ token: 'test-access-token' }),
    }),
    Event: { updateOne: async () => ({ modifiedCount: 1 }) },
    getCalendarId: () => 'shared-calendar@example.invalid',
  });

  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url: String(url), method: options.method || 'GET' });
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: 'shared-event-123', htmlLink: 'https://calendar.google.com/event?eid=test' }),
    };
  });

  const event = {
    _id: 'event-1',
    name: 'Orientation',
    description: 'Bring your ID.',
    venue: 'Test Hall',
    startsAt: '2026-11-02T01:00:00.000Z',
    endsAt: '2026-11-02T03:00:00.000Z',
    googleCalendarEventId: null,
  };
  const organizer = { _id: 'admin-1' };
  const request = { session: {} };

  const created = await syncEventToCalendar(event, organizer, request);
  assert.equal(created.ok, true);
  assert.equal(event.googleCalendarEventId, 'shared-event-123');
  assert.equal(requests[0].method, 'GET');
  assert.match(requests[0].url, /\/calendars\/shared-calendar%40example\.invalid\/events\?/);
  assert.equal(requests[1].method, 'POST');
  assert.match(requests[1].url, /\/calendars\/shared-calendar%40example\.invalid\/events$/);

  const updated = await syncEventToCalendar(event, organizer, request);
  assert.equal(updated.ok, true);
  assert.equal(requests[2].method, 'GET');
  assert.equal(requests[3].method, 'PATCH');
  assert.match(requests[3].url, /\/calendars\/shared-calendar%40example\.invalid\/events\/shared-event-123$/);
});

test('event serializers expose only a safe Calendar URL for valid synced IDs', () => {
  const event = {
    _id: 'event-1',
    name: 'Orientation',
    description: '',
    startsAt: '2026-11-02T01:00:00.000Z',
    endsAt: '2026-11-02T03:00:00.000Z',
    lateCutoff: '2026-11-02T01:30:00.000Z',
    checkInOpensAt: '2026-11-02T01:00:00.000Z',
    checkInClosesAt: '2026-11-02T03:00:00.000Z',
    venue: 'Test Hall',
    audience: 'all',
    attendanceMethod: 'qr',
    status: 'published',
    registrationRequired: false,
    requiredForAttendance: false,
    googleCalendarEventId: 'calendar-event_123',
    googleCalendarHtmlLink: 'https://calendar.google.com/calendar/event?eid=canonical-event-link',
  };
  const expected = 'https://calendar.google.com/calendar/event?eid=canonical-event-link';
  assert.equal(calendarUrlForEvent(event), expected);
  assert.equal(calendarLinkReasonForEvent(event), null);
  assert.equal(serializeAdminEvent(event, null).calendar_url, expected);
  assert.equal(serializeEventContext(event, {
    userRole: 'student',
    status: 'upcoming',
    eventAllows: true,
    now: new Date('2026-11-01T00:00:00.000Z'),
  }).calendar_url, expected);
  assert.equal(calendarUrlForEvent({ googleCalendarEventId: 'not safe/id' }), null);
  assert.equal(calendarUrlForEvent({ googleCalendarEventId: null }), null);
  assert.equal(calendarUrlForEvent({
    googleCalendarEventId: 'calendar-event_123',
    googleCalendarHtmlLink: 'http://example.test/event',
  }), null);
  assert.equal(calendarLinkReasonForEvent({ googleCalendarEventId: 'calendar-event_123' }), 'permission_unavailable');
  assert.equal(calendarLinkReasonForEvent({}), 'not_synced');
});
