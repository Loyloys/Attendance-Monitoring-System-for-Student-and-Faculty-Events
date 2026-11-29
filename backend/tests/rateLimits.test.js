import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';
import test from 'node:test';

import {
  createMongoRateLimitStore,
  createRateLimiter,
  endpointGroup,
  enforceRateLimitIdentity,
  trafficMetricsMiddleware,
} from '../src/middleware/rateLimits.js';
import { requestLogGroup } from '../src/app.js';
import { errorHandler } from '../src/middleware/errors.js';
import { AppError } from '../src/utils/errors.js';

function fakeMongoCollection() {
  const buckets = new Map();
  return {
    buckets,
    createIndex: async () => 'traffic_limit_bucket_expiry',
    findOne: async ({ _id }) => {
      const current = buckets.get(_id);
      return current ? { ...current } : null;
    },
    findOneAndUpdate: async (filter, update, options = {}) => {
      if (Array.isArray(update)) throw new Error('Update pipelines are unavailable.');
      const { _id, ...conditions } = filter;
      const existing = buckets.get(_id);
      if (existing && !Object.entries(conditions).every(([key, expected]) => {
        const actual = existing[key];
        if (actual instanceof Date && expected instanceof Date) {
          return actual.getTime() === expected.getTime();
        }
        return actual === expected;
      })) return null;
      if (!existing && !options.upsert) return null;

      const current = existing || { _id, ...update.$setOnInsert };
      if (update.$inc) {
        for (const [key, increment] of Object.entries(update.$inc)) {
          current[key] = (current[key] || 0) + increment;
        }
      }
      if (update.$set) Object.assign(current, update.$set);
      buckets.set(_id, current);
      return { ...current };
    },
  };
}

function memoryRateLimitStore() {
  const windows = new Map();
  const bursts = new Map();
  return {
    async increment(key, windowMs, now) {
      const window = Math.floor(now / windowMs);
      const id = `${key}:${window}`;
      const hits = (windows.get(id) || 0) + 1;
      windows.set(id, hits);
      return { hits, resetAt: (window + 1) * windowMs };
    },
    async consumeBurst(key, capacity, refillWindowMs, now) {
      const current = bursts.get(key) || { tokens: capacity, updatedAt: now };
      const tokens = Math.min(
        capacity,
        current.tokens + Math.max(0, now - current.updatedAt) * capacity / refillWindowMs,
      );
      const allowed = tokens >= 1;
      const remaining = allowed ? tokens - 1 : tokens;
      bursts.set(key, { tokens: remaining, updatedAt: now });
      return {
        allowed,
        remaining,
        retryAfterSeconds: Math.max(1, Math.ceil((1 - remaining) / (capacity / refillWindowMs) / 1_000)),
        resetAfterSeconds: Math.max(
          1,
          Math.ceil((capacity - remaining)
            / (capacity / refillWindowMs) / 1_000),
        ),
      };
    },
  };
}

function testApp(limiter, { trustProxy = false, userFromHeaders = false } = {}) {
  const app = express();
  app.set('trust proxy', trustProxy);
  if (userFromHeaders) {
    app.use((request, _response, next) => {
      if (request.get('x-test-account')) {
        request.user = {
          _id: request.get('x-test-account'),
          profile: { role: request.get('x-test-role') },
        };
      }
      next();
    });
  }
  app.use(trafficMetricsMiddleware);
  app.use(limiter);
  app.get('/resource', (_request, response) => response.json({ ok: true }));
  app.use(errorHandler);
  return app;
}

test('legacy and versioned API paths use the same rate-limit and request log groups', () => {
  const paths = [
    '/api/auth/login/',
    '/api/v1/auth/login/',
    '/api/v1/auth/login',
    '/API/V1/AUTH/LOGIN/',
  ];
  assert.deepEqual(paths.map((originalUrl) => endpointGroup({ originalUrl })), ['login', 'login', 'login', 'login']);
  assert.deepEqual(paths.map((originalUrl) => requestLogGroup({ originalUrl })), [
    'auth-login',
    'auth-login',
    'auth-login',
    'auth-login',
  ]);
});

test('anonymous IP limits ignore spoofed forwarding headers and return a generic 429 with Retry-After', async (t) => {
  const events = [];
  t.mock.method(console, 'warn', (value) => events.push(JSON.parse(value)));
  const store = createMongoRateLimitStore(fakeMongoCollection());
  const app = testApp(createRateLimiter({
    group: 'test-public',
    windowMs: 60_000,
    limit: 1,
    identities: (request) => [{ type: 'ip', value: request.ip }],
    secret: 'test-session-secret',
    store,
  }));

  const accepted = await supertest(app).get('/resource').set('X-Forwarded-For', '198.51.100.10');
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.ok, true);

  const blocked = await supertest(app).get('/resource').set('X-Forwarded-For', '203.0.113.20');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.detail, 'Too many requests. Try again shortly.');
  assert.equal(blocked.body.retryAfterSeconds, Number(blocked.headers['retry-after']));
  assert.match(blocked.headers['retry-after'], /^[1-9]\d*$/);
  assert.equal(blocked.headers['ratelimit-limit'], '1');
  assert.equal(blocked.headers['ratelimit-remaining'], '0');
  assert.match(blocked.headers['ratelimit-reset'], /^\d+$/);
  assert.equal(JSON.stringify(events).includes('198.51.100.10'), false);
  assert.equal(JSON.stringify(events).includes('203.0.113.20'), false);
  assert.equal(events[0].group, 'test-public');
  assert.equal(events[0].status, 429);
  assert.equal(typeof events[0].consumer, 'string');
});

test('authenticated limits key by account and stored role, not shared client IP', async () => {
  const store = createMongoRateLimitStore(fakeMongoCollection());
  const app = testApp(createRateLimiter({
    group: 'test-account',
    windowMs: 60_000,
    limit: (_request, identity) => (identity.role === 'faculty' ? 2 : 1),
    identities: (request) => [{
      type: 'account',
      value: request.user._id,
      role: request.user.profile.role,
    }],
    secret: 'test-session-secret',
    store,
  }), { userFromHeaders: true });

  const student = supertest(app);
  const studentHeaders = { 'X-Test-Account': 'account-1', 'X-Test-Role': 'student' };
  assert.equal((await student.get('/resource').set(studentHeaders)).status, 200);
  assert.equal((await student.get('/resource').set(studentHeaders)).status, 429);
  assert.equal((await student.get('/resource').set({ ...studentHeaders, 'X-Test-Account': 'account-2' })).status, 200);

  const facultyHeaders = { 'X-Test-Account': 'account-1', 'X-Test-Role': 'faculty' };
  assert.equal((await student.get('/resource').set(facultyHeaders)).status, 200);
  assert.equal((await student.get('/resource').set(facultyHeaders)).status, 200);
  assert.equal((await student.get('/resource').set(facultyHeaders)).status, 429);
});

test('separate limiter instances share MongoDB-backed counters', async () => {
  const collection = fakeMongoCollection();
  const firstStore = createMongoRateLimitStore(collection);
  const secondStore = createMongoRateLimitStore(collection);
  const makeLimiter = (store) => createRateLimiter({
    group: 'test-shared',
    windowMs: 60_000,
    limit: 1,
    identities: (request) => [{ type: 'ip', value: request.ip }],
    secret: 'test-session-secret',
    store,
  });
  const firstInstance = testApp(makeLimiter(firstStore));
  const secondInstance = testApp(makeLimiter(secondStore));

  assert.equal((await supertest(firstInstance).get('/resource')).status, 200);
  const blocked = await supertest(secondInstance).get('/resource');
  assert.equal(blocked.status, 429);
  assert.equal(collection.buckets.size, 1);
});

test('MongoDB burst throttles preserve the atomic token bucket without update pipelines', async () => {
  const collection = fakeMongoCollection();
  const store = createMongoRateLimitStore(collection);
  const attempts = await Promise.all(
    Array.from({ length: 6 }, () => store.consumeBurst('google-auth', 3, 10_000, 59_900)),
  );
  assert.equal(attempts.filter((attempt) => attempt.allowed).length, 3);
  assert.equal(attempts.filter((attempt) => !attempt.allowed).length, 3);

  const beforeRefill = await store.consumeBurst('google-auth', 3, 10_000, 60_000);
  assert.equal(beforeRefill.allowed, false);

  const afterRefill = await store.consumeBurst('google-auth', 3, 10_000, 69_900);
  assert.equal(afterRefill.allowed, true);
});

test('rate-limit store failures fail closed with 503 and Retry-After', async (t) => {
  const events = [];
  t.mock.method(console, 'error', (value) => events.push(JSON.parse(value)));
  const app = testApp(createRateLimiter({
    group: 'test-store-failure',
    windowMs: 60_000,
    limit: 1,
    identities: (request) => [{ type: 'ip', value: request.ip }],
    store: { increment: async () => { throw new Error('private database details'); } },
  }));

  const response = await supertest(app).get('/resource');
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, {
    detail: 'Service temporarily unavailable. Please try again shortly.',
    retryAfterSeconds: 5,
  });
  assert.equal(response.headers['retry-after'], '5');
  assert.equal(JSON.stringify(response.body).includes('private database details'), false);
  assert.deepEqual(events, [{
    event: 'rate_limit_store_failure',
    group: 'test-store-failure',
    errorName: 'Error',
  }]);
});

test('one shared IP can serve 100 distinct login identifiers while one identifier stays capped across IPs', async () => {
  let now = 60_000;
  const limiter = createRateLimiter({
    group: 'login-shared-network-test',
    windowMs: 60_000,
    limit: (_request, identity) => (identity.type === 'target' ? 20 : 300),
    burstCapacity: (_request, identity, limit) => (identity.type === 'target' ? limit : 100),
    burstWindowMs: 10_000,
    clock: () => now,
    identities: (request) => [
      { type: 'ip', value: request.ip, role: 'anonymous' },
      { type: 'target', value: request.body.identifier.toLowerCase() },
    ],
    secret: 'test-session-secret',
    store: memoryRateLimitStore(),
  });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(limiter);
  app.post('/login', (_request, response) => response.sendStatus(204));

  for (let index = 0; index < 100; index += 1) {
    const response = await supertest(app)
      .post('/login')
      .set('X-Forwarded-For', '198.51.100.10')
      .send({ identifier: `student-${index}` });
    assert.equal(response.status, 204, `distinct identifier ${index} should be accepted`);
  }

  now += 60_000;
  let accepted = 0;
  let blocked = 0;
  for (let index = 0; index < 25; index += 1) {
    const response = await supertest(app)
      .post('/login')
      .set('X-Forwarded-For', `203.0.113.${index + 1}`)
      .send({ identifier: 'same-student' });
    if (response.status === 204) accepted += 1;
    else {
      blocked += 1;
      assert.equal(response.status, 429);
    }
  }
  assert.equal(accepted, 20);
  assert.equal(blocked, 5);
});

test('burst token bucket throttles fixed-window boundary bursts', async () => {
  let now = 59_900;
  const app = testApp(createRateLimiter({
    group: 'boundary-burst',
    windowMs: 60_000,
    limit: 3,
    burstCapacity: 3,
    burstWindowMs: 10_000,
    clock: () => now,
    identities: (request) => [{ type: 'ip', value: request.ip }],
    secret: 'test-session-secret',
    store: memoryRateLimitStore(),
  }));

  for (let index = 0; index < 3; index += 1) {
    assert.equal((await supertest(app).get('/resource')).status, 200);
  }
  now = 60_000;
  const response = await supertest(app).get('/resource');
  assert.equal(response.status, 429);
  assert.equal(response.body.retryAfterSeconds, Number(response.headers['retry-after']));
  assert.equal(response.headers['ratelimit-limit'], '3');
  assert.equal(response.headers['ratelimit-remaining'], '0');
  assert.match(response.headers['ratelimit-reset'], /^\d+$/);
});

test('verified Google identity budgets are shared across requests and fail closed', async (t) => {
  t.mock.method(Date, 'now', () => 1_000);
  const store = memoryRateLimitStore();
  const app = express();
  app.use(trafficMetricsMiddleware);
  app.get('/google', async (request, response, next) => {
    try {
      await enforceRateLimitIdentity(request, {
        group: 'google-account-test',
        identity: { type: 'account', role: 'google', value: 'verified-subject' },
        windowMs: 60_000,
        limit: 20,
        store,
      }, response);
      response.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
  app.use(errorHandler);

  let allowed;
  for (let index = 0; index < 20; index += 1) {
    allowed = await supertest(app).get('/google');
    assert.equal(allowed.status, 204);
  }
  assert.equal(allowed.headers['ratelimit-limit'], '20');
  assert.equal(allowed.headers['ratelimit-remaining'], '0');
  const response = await supertest(app).get('/google');
  assert.equal(response.status, 429);
  assert.equal(response.body.detail, 'Too many requests. Try again shortly.');
  assert.equal(response.body.retryAfterSeconds, Number(response.headers['retry-after']));
  assert.equal(response.headers['ratelimit-limit'], '20');
  assert.equal(response.headers['ratelimit-remaining'], '0');
});

test('503 monitoring records endpoint groups without raw paths, query strings, or client IPs', async (t) => {
  const events = [];
  t.mock.method(console, 'warn', (value) => events.push(JSON.parse(value)));
  const app = express();
  app.use(trafficMetricsMiddleware);
  app.get('/api/admin/users/:accountId/', (_request, response) => {
    response.status(503).json({ detail: 'Temporarily unavailable.' });
  });

  const response = await supertest(app).get('/api/admin/users/private-account/?access_token=secret-query');
  assert.equal(response.status, 503);
  assert.equal(events.length, 1);
  assert.equal(events[0].group, 'admin');
  assert.equal(events[0].status, 503);
  assert.equal(events[0].count, 1);
  const output = JSON.stringify(events);
  assert.equal(output.includes('private-account'), false);
  assert.equal(output.includes('secret-query'), false);
  assert.equal(output.includes('127.0.0.1'), false);
});

test('503 overload errors include Retry-After', async (t) => {
  t.mock.method(console, 'error', () => {});
  const app = express();
  app.get('/resource', () => {
    const error = new AppError(503, 'Temporarily busy.');
    error.retryAfterSeconds = 5;
    throw error;
  });
  app.use(errorHandler);

  const response = await supertest(app).get('/resource');
  assert.equal(response.status, 503);
  assert.equal(response.headers['retry-after'], '5');
  assert.deepEqual(response.body, { detail: 'Temporarily busy.', retryAfterSeconds: 5 });
});

test('unexpected server errors are logged without message or request data', async (t) => {
  const events = [];
  t.mock.method(console, 'error', (value) => events.push(JSON.parse(value)));
  const app = express();
  app.get('/api/private/:id', (_request, _response, next) => {
    next(Object.assign(new Error('password=private-value'), { status: 500 }));
  });
  app.use(errorHandler);

  const response = await supertest(app).get('/api/private/account-123?token=private-token');
  assert.equal(response.status, 500);
  assert.deepEqual(response.body, { detail: 'An unexpected server error occurred.' });
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'api_server_error');
  assert.equal(events[0].status, 500);
  const output = JSON.stringify(events);
  assert.equal(output.includes('password=private-value'), false);
  assert.equal(output.includes('account-123'), false);
  assert.equal(output.includes('private-token'), false);
});
