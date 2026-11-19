import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';
import test from 'node:test';

import {
  createMongoRateLimitStore,
  createRateLimiter,
  trafficMetricsMiddleware,
} from '../src/middleware/rateLimits.js';
import { errorHandler } from '../src/middleware/errors.js';
import { AppError } from '../src/utils/errors.js';

function fakeMongoCollection() {
  const buckets = new Map();
  return {
    buckets,
    createIndex: async () => 'traffic_limit_bucket_expiry',
    findOneAndUpdate: async ({ _id }, update) => {
      const current = buckets.get(_id) || { _id, ...update.$setOnInsert, hits: 0 };
      current.hits += update.$inc.hits;
      buckets.set(_id, current);
      return { ...current };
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
  assert.deepEqual(blocked.body, { detail: 'Too many requests. Try again shortly.' });
  assert.match(blocked.headers['retry-after'], /^[1-9]\d*$/);
  assert.equal(blocked.headers['ratelimit-remaining'], '0');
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

test('rate-limit store failures fail closed with 503 and Retry-After', async (t) => {
  t.mock.method(console, 'warn', () => {});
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
  });
  assert.equal(response.headers['retry-after'], '5');
  assert.equal(JSON.stringify(response.body).includes('private database details'), false);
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
