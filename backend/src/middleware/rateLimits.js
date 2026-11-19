import crypto from 'node:crypto';
import { env } from '../config/env.js';

const RATE_LIMIT_MESSAGE = { detail: 'Too many requests. Try again shortly.' };
const SERVICE_UNAVAILABLE_MESSAGE = { detail: 'Service temporarily unavailable. Please try again shortly.' };
let sharedStore;

export function createMongoRateLimitStore(collection) {
  const ready = collection.createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'traffic_limit_bucket_expiry' },
  );

  return {
    ready,
    async increment(key, windowMs, now = Date.now()) {
      await ready;
      const window = Math.floor(now / windowMs);
      const id = `${key}:${window}`;
      const result = await collection.findOneAndUpdate(
        { _id: id },
        {
          $inc: { hits: 1 },
          $setOnInsert: { expiresAt: new Date((window + 2) * windowMs) },
        },
        { upsert: true, returnDocument: 'after' },
      );
      const bucket = result?.value ?? result;
      if (!bucket || !Number.isSafeInteger(bucket.hits)) {
        throw new Error('Rate-limit counter was not returned by MongoDB.');
      }
      return { hits: bucket.hits, resetAt: (window + 1) * windowMs };
    },
  };
}

export async function configureRateLimitCollection(collection) {
  sharedStore = createMongoRateLimitStore(collection);
  await sharedStore.ready;
}

function opaqueId(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

export function recordTrafficMetric({ event, status, group, identity, secret = env.sessionSecret }) {
  const record = {
    event,
    status,
    group,
    count: 1,
    ...(identity
      ? {
        actorType: identity.type,
        ...(identity.role ? { role: identity.role } : {}),
        consumer: opaqueId(
          secret,
          `${identity.type}\0${identity.role || ''}\0${identity.value}`,
        ).slice(0, 20),
      }
      : {}),
  };
  console.warn(JSON.stringify(record));
}

function endpointGroup(request) {
  const path = (request.path || '').replace(/^\/api(?=\/|$)/, '');
  if (path.startsWith('/auth/login/')) return 'login';
  if (path.startsWith('/auth/email/') || path.startsWith('/auth/password/')) return 'email-action';
  if (path.startsWith('/auth/google/')) return 'google-auth';
  if (path.startsWith('/attendance/') || path.includes('/registrations/')) return 'attendance';
  if (path.startsWith('/reports/') || path.startsWith('/certificates/')) return 'report-generation';
  if (path.startsWith('/admin/reports/google-drive/')) return 'drive-upload';
  if (path.includes('/settings/integrations/')) return 'integration-validation';
  if (path.startsWith('/admin/settings/')) return 'admin-settings';
  if (path.startsWith('/admin/')) return 'admin';
  return 'api';
}

export function trafficMetricsMiddleware(request, response, next) {
  response.once('finish', () => {
    if (response.statusCode !== 429 && response.statusCode !== 503) return;
    recordTrafficMetric({
      event: 'api_response',
      status: response.statusCode,
      group: request.trafficGroup && request.trafficGroup !== 'api'
        ? request.trafficGroup
        : endpointGroup(request),
      identity: request.trafficIdentity || requestIdentity(request),
    });
  });
  next();
}

function requestIdentity(request) {
  const userId = request.user?._id ?? request.user?.id;
  if (userId !== undefined && userId !== null) {
    return {
      type: 'account',
      value: String(userId),
      role: request.user?.profile?.role || 'unknown',
    };
  }
  return {
    type: 'ip',
    value: request.ip || request.socket?.remoteAddress || 'unknown',
    role: 'anonymous',
  };
}

function emailActionIdentities(request) {
  const identities = [requestIdentity(request)];
  const target = request.body?.email || request.body?.identifier;
  if (typeof target === 'string' && target.trim()) {
    identities.push({ type: 'target', value: target.trim().toLowerCase() });
  }
  return identities;
}

export function createRateLimiter({
  group,
  windowMs,
  limit,
  identities = (request) => [requestIdentity(request)],
  secret = env.sessionSecret,
  store,
}) {
  return async (request, response, next) => {
    request.trafficGroup = group;
    const activeStore = store || sharedStore;
    if (!activeStore) {
      response.set('Retry-After', '5');
      response.set('Cache-Control', 'no-store');
      return response.status(503).json(SERVICE_UNAVAILABLE_MESSAGE);
    }

    try {
      const now = Date.now();
      const limits = [];
      const requestIdentities = identities(request);
      request.trafficIdentity = requestIdentities[0];
      for (const identity of requestIdentities) {
        const allowed = typeof limit === 'function' ? limit(request, identity) : limit;
        const counterKey = opaqueId(
          secret,
          `${group}\0${identity.type}\0${identity.role || ''}\0${identity.value}`,
        );
        const bucket = await activeStore.increment(counterKey, windowMs, now);
        limits.push({ ...bucket, allowed, identity });
      }

      const exceeded = limits.filter((item) => item.hits > item.allowed);
      const retryAfter = Math.max(
        1,
        ...exceeded.map((item) => Math.ceil((item.resetAt - now) / 1_000)),
      );
      if (exceeded.length) {
        const limitingBucket = exceeded.reduce((lowest, item) => (
          item.hits / item.allowed > lowest.hits / lowest.allowed ? item : lowest
        ));
        request.trafficIdentity = limitingBucket.identity;
        response.set('Retry-After', String(retryAfter));
        response.set('Cache-Control', 'no-store');
        response.set('RateLimit-Limit', String(limitingBucket.allowed));
        response.set('RateLimit-Remaining', '0');
        response.set('RateLimit-Reset', String(Math.ceil(limitingBucket.resetAt / 1_000)));
        return response.status(429).json(RATE_LIMIT_MESSAGE);
      }

      const limitingBucket = limits.reduce((lowest, item) => (
        item.hits / item.allowed > lowest.hits / lowest.allowed ? item : lowest
      ));
      response.set('RateLimit-Limit', String(limitingBucket.allowed));
      response.set('RateLimit-Remaining', String(Math.max(0, limitingBucket.allowed - limitingBucket.hits)));
      response.set('RateLimit-Reset', String(Math.ceil(limitingBucket.resetAt / 1_000)));
      return next();
    } catch {
      response.set('Retry-After', '5');
      response.set('Cache-Control', 'no-store');
      return response.status(503).json(SERVICE_UNAVAILABLE_MESSAGE);
    }
  };
}

const minute = 60_000;
const quarterHour = 15 * minute;

export const apiLimiter = createRateLimiter({
  group: 'api',
  windowMs: minute,
  limit: (_request, identity) => {
    if (identity.type !== 'account') return env.apiRateLimit;
    if (identity.role === 'student') return env.studentApiRateLimit;
    if (identity.role === 'faculty') return env.facultyApiRateLimit;
    if (identity.role === 'admin') return env.adminApiRateLimit;
    return env.apiRateLimit;
  },
});

export const loginLimiter = createRateLimiter({
  group: 'login',
  windowMs: env.loginFailureWindowSeconds * 1_000,
  limit: (_request, identity) => (
    identity.type === 'target' ? env.loginIdentifierRateLimit : env.loginRateLimit
  ),
  identities: (request) => {
    const identities = [{
      type: 'ip',
      value: request.ip || request.socket?.remoteAddress || 'unknown',
      role: 'anonymous',
    }];
    const identifier = request.body?.identifier;
    if (typeof identifier === 'string' && identifier.trim()) {
      identities.push({ type: 'target', value: identifier.trim().toLowerCase() });
    }
    return identities;
  },
});

export const googleAuthLimiter = createRateLimiter({
  group: 'google-auth',
  windowMs: env.loginFailureWindowSeconds * 1_000,
  limit: env.googleAuthRateLimit,
  identities: (request) => [{
    type: 'ip',
    value: request.ip || request.socket?.remoteAddress || 'unknown',
    role: 'anonymous',
  }],
});

export const emailActionLimiter = createRateLimiter({
  group: 'email-action',
  windowMs: quarterHour,
  limit: (_request, identity) => {
    if (identity.type === 'target') return env.emailActionRateLimit;
    if (identity.type === 'account') return env.emailActionRateLimit;
    return env.emailActionIpRateLimit;
  },
  identities: emailActionIdentities,
});

export const adminSettingsPinLimiter = createRateLimiter({
  group: 'admin-settings-pin',
  windowMs: quarterHour,
  limit: env.adminSettingsPinRateLimit,
});

export const integrationValidationLimiter = createRateLimiter({
  group: 'integration-validation',
  windowMs: minute,
  limit: env.integrationValidationRateLimit,
});

export const attendanceWriteLimiter = createRateLimiter({
  group: 'attendance-write',
  windowMs: minute,
  limit: env.attendanceWriteRateLimit,
});

export const reportGenerationLimiter = createRateLimiter({
  group: 'report-generation',
  windowMs: minute,
  limit: env.reportGenerationRateLimit,
});

export const driveUploadLimiter = createRateLimiter({
  group: 'drive-upload',
  windowMs: minute,
  limit: env.driveUploadRateLimit,
});
