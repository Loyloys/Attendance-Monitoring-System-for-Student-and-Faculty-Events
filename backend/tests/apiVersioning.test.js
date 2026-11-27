import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import {
  agent,
  createEvent,
  createUser,
  reset,
  setup,
  teardown,
} from './helpers.js';
import {
  GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH,
  GOOGLE_DRIVE_OAUTH_CALLBACK_PATH,
} from '../src/services/googleOAuthService.js';

before(setup);
after(teardown);
beforeEach(reset);

function responseShape(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return {
      type: 'array',
      items: value.length ? responseShape(value[0]) : null,
    };
  }
  if (typeof value !== 'object') return typeof value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, responseShape(value[key])]),
  );
}

test('v1 and the deprecated alias return the same endpoint body with version headers', async () => {
  const [versioned, legacy] = await Promise.all([
    agent().get('/api/v1/health/'),
    agent().get('/api/health/'),
  ]);

  assert.equal(versioned.status, 200);
  assert.equal(legacy.status, versioned.status);
  assert.deepEqual(legacy.body, versioned.body);
  assert.equal(versioned.headers['x-api-version'], 'v1');
  assert.equal(legacy.headers['x-api-version'], 'v1');
  assert.equal(versioned.headers.deprecation, undefined);
  assert.equal(versioned.headers.link, undefined);
  assert.equal(legacy.headers.deprecation, 'true');
  assert.equal(legacy.headers.link, '</api/v1/health/>; rel="successor-version"');
});

test('version discovery reports the active API version', async () => {
  const response = await agent().get('/api/v1/versions/');

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    current: 'v1',
    supported: ['v1'],
    deprecated: ['/api'],
  });
  assert.equal(response.headers['x-api-version'], 'v1');
});

test('unknown API versions return a JSON 404 listing supported versions', async () => {
  const response = await agent().get('/api/v9/events/');

  assert.equal(response.status, 404);
  assert.match(response.headers['content-type'], /application\/json/);
  assert.equal(response.headers['x-api-version'], 'unknown');
  assert.deepEqual(response.body, {
    detail: 'Unsupported API version.',
    supported: ['v1'],
  });
});

test('CSRF and session cookies work for writes under v1', async () => {
  const client = agent();
  const csrf = await client.get('/api/v1/auth/csrf/');

  assert.equal(csrf.status, 200);
  assert.equal(csrf.headers['x-api-version'], 'v1');
  assert.equal(typeof csrf.body.csrfToken, 'string');
  assert.ok(csrf.headers['set-cookie'].some((cookie) => /;\s*Path=\//i.test(cookie)));

  const logout = await client
    .post('/api/v1/auth/logout/')
    .set('X-CSRFToken', csrf.body.csrfToken);
  assert.equal(logout.status, 204);
  assert.equal(logout.headers['x-api-version'], 'v1');
});

test('v1 login continues to use the shared authentication route', async () => {
  const identifier = `V1_RATE_GROUP_${Date.now()}`;
  await createUser({ username: identifier, role: 'student' });

  const client = agent();
  const csrf = await client.get('/api/v1/auth/csrf/');
  const response = await client
    .post('/api/v1/auth/login/')
    .set('X-CSRFToken', csrf.body.csrfToken)
    .send({ identifier, password: 'test-pass-123' });
  assert.equal(response.status, 200);
  assert.equal(response.headers['x-api-version'], 'v1');
});

test('registered Google OAuth callback paths remain frozen', () => {
  assert.equal(GOOGLE_DRIVE_OAUTH_CALLBACK_PATH, '/api/auth/google/drive/callback/');
  assert.equal(GOOGLE_CALENDAR_OAUTH_CALLBACK_PATH, '/api/auth/google/calendar/callback/');
});

test('v1 main endpoint response shapes remain compatible', async () => {
  const { user } = await createUser({ username: 'API_VERSION_STUDENT', role: 'student' });
  await createEvent(user);
  const client = agent();

  const csrf = await client.get('/api/v1/auth/csrf/');
  const loginResponse = await client
    .post('/api/v1/auth/login/')
    .set('X-CSRFToken', csrf.body.csrfToken)
    .send({ identifier: 'API_VERSION_STUDENT', password: 'test-pass-123' });
  assert.equal(loginResponse.status, 200);

  const health = await client.get('/api/v1/health/');
  const versions = await client.get('/api/v1/versions/');
  const currentUser = await client.get('/api/v1/auth/me/');
  const events = await client.get('/api/v1/events/');
  assert.equal(health.status, 200);
  assert.equal(versions.status, 200);
  assert.equal(currentUser.status, 200);
  assert.equal(events.status, 200);

  assert.deepEqual(responseShape(health.body), {
    apiVersion: 'string',
    csrfCookieName: 'string',
    database: 'string',
    deploymentLabel: 'string',
    environment: 'string',
    locationPolicy: {
      maxAccuracyMeters: 'number',
      maxAgeSeconds: 'number',
      slackMeters: 'number',
    },
    status: 'string',
  });
  assert.deepEqual(responseShape(versions.body), {
    current: 'string',
    deprecated: { type: 'array', items: 'string' },
    supported: { type: 'array', items: 'string' },
  });
  assert.deepEqual(responseShape(csrf.body), { csrfToken: 'string' });
  assert.deepEqual(responseShape(currentUser.body), {
    approvalStatus: 'string',
    authProviders: { type: 'array', items: 'string' },
    department: 'string',
    email: 'string',
    googleLinked: 'boolean',
    id: 'string',
    name: 'string',
    phone: 'string',
    picture: 'string',
    profileCompleted: 'boolean',
    profileRevision: 'number',
    revision: 'number',
    role: 'string',
    username: 'string',
  });
  assert.deepEqual(responseShape(events.body), {
    type: 'array',
    items: {
      audience: 'string',
      attendance_method: 'string',
      attendance_status: 'null',
      calendar_link_reason: 'string',
      calendar_url: 'null',
      can_check_in: 'boolean',
      can_register: 'boolean',
      certificate_id: 'null',
      check_in_closes_at: 'string',
      check_in_opens_at: 'string',
      description: 'string',
      duration_minutes: 'number',
      end_time: 'string',
      ends_at: 'string',
      feedback_submitted: 'boolean',
      id: 'string',
      is_organizer: 'boolean',
      late_cutoff: 'string',
      location_verification_required: 'boolean',
      name: 'string',
      organizer_name: 'string',
      registration_deadline: 'null',
      registration_required: 'boolean',
      registration_status: 'string',
      registration_unavailable_reason: 'null',
      required_attendance_minutes: 'null',
      revision: 'number',
      start_time: 'string',
      starts_at: 'string',
      status: 'string',
      venue: 'string',
      venue_geofence_configured: 'boolean',
    },
  });
});
