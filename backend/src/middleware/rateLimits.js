import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { normalizeApiPath } from '../utils/apiPath.js';

const RATE_LIMIT_DETAIL = 'Too many requests. Try again shortly.';
const SERVICE_UNAVAILABLE_DETAIL = 'Service temporarily unavailable. Please try again shortly.';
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
    async consumeBurst(key, capacity, refillWindowMs, now = Date.now()) {
      await ready;
      if (!Number.isSafeInteger(capacity) || capacity < 1
        || !Number.isSafeInteger(refillWindowMs) || refillWindowMs < 1) {
        throw new Error('Rate-limit burst settings must be positive integers.');
      }

      const currentTokens = {
        $min: [
          capacity,
          {
            $add: [
              { $ifNull: ['$tokens', capacity] },
              {
                $multiply: [
                  {
                    $max: [
                      0,
                      { $subtract: [now, { $ifNull: ['$updatedAt', now] }] },
                    ],
                  },
                  capacity / refillWindowMs,
                ],
              },
            ],
          },
        ],
      };
      const canConsume = { $gte: [currentTokens, 1] };
      // The stable-key atomic bucket catches sensitive-route boundary bursts without adding reads to every API request.
      const result = await collection.findOneAndUpdate(
        { _id: `burst:${key}` },
        [{
          $set: {
            tokens: {
              $cond: [
                canConsume,
                { $subtract: [currentTokens, 1] },
                currentTokens,
              ],
            },
            updatedAt: new Date(now),
            expiresAt: new Date(now + refillWindowMs * 2),
            lastAllowed: canConsume,
          },
        }],
        { upsert: true, returnDocument: 'after' },
      );
      const bucket = result?.value ?? result;
      if (!bucket || typeof bucket.tokens !== 'number' || typeof bucket.lastAllowed !== 'boolean') {
        throw new Error('Rate-limit burst counter was not returned by MongoDB.');
      }
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((1 - bucket.tokens) / (capacity / refillWindowMs) / 1_000),
      );
      const resetAfterSeconds = Math.max(
        1,
        Math.ceil((capacity - bucket.tokens)
          / (capacity / refillWindowMs) / 1_000),
      );
      return {
        allowed: bucket.lastAllowed,
        remaining: bucket.tokens,
        retryAfterSeconds,
        resetAfterSeconds,
      };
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

export function endpointGroup(request) {
  const normalizedPath = normalizeApiPath(request.originalUrl || request.path || '');
  const path = normalizedPath.endsWith('/') ? normalizedPath : `${normalizedPath}/`;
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

function getRateLimitError(status, retryAfterSeconds, headers) {
  const error = new AppError(
    status,
    status === 429 ? RATE_LIMIT_DETAIL : SERVICE_UNAVAILABLE_DETAIL,
  );
  error.retryAfterSeconds = retryAfterSeconds;
  error.rateLimitHeaders = {
    ...(status === 503 ? { 'Cache-Control': 'no-store' } : {}),
    ...headers,
  };
  return error;
}

function rateLimitHeaders(limit, remaining, resetAt) {
  return {
    'RateLimit-Limit': String(limit),
    'RateLimit-Remaining': String(Math.max(0, Math.floor(remaining))),
    'RateLimit-Reset': String(Math.ceil(resetAt / 1_000)),
  };
}

export async function enforceRateLimitIdentity(request, {
  group,
  identity,
  windowMs,
  limit,
  burstCapacity,
  burstWindowMs,
  store,
}, response) {
  request.trafficGroup = group;
  request.trafficIdentity = identity;
  const activeStore = store || sharedStore;
  if (!activeStore) throw getRateLimitError(503, 5);

  try {
    const now = Date.now();
    const counterKey = opaqueId(
      env.sessionSecret,
      `${group}\0${identity.type}\0${identity.role || ''}\0${identity.value}`,
    );
    const bucket = await activeStore.increment(counterKey, windowMs, now);
    const burst = burstCapacity
      ? await activeStore.consumeBurst(counterKey, burstCapacity, burstWindowMs, now)
      : null;
    const fixedExceeded = bucket.hits > limit;
    const burstExceeded = burst && !burst.allowed;
    if (fixedExceeded || burstExceeded) {
      const fixedRetryAfter = fixedExceeded ? Math.ceil((bucket.resetAt - now) / 1_000) : 0;
      const burstRetryAfter = burstExceeded ? burst.retryAfterSeconds : 0;
      const retryAfterSeconds = Math.max(1, fixedRetryAfter, burstRetryAfter);
      const burstIsTighter = burstExceeded && burstRetryAfter >= fixedRetryAfter;
      const headers = burstIsTighter
        ? rateLimitHeaders(burstCapacity, 0, now + burstRetryAfter * 1_000)
        : rateLimitHeaders(limit, 0, bucket.resetAt);
      headers['Cache-Control'] = 'no-store';
      throw getRateLimitError(429, retryAfterSeconds, headers);
    }

    if (response) {
      const budgets = [{
        hits: bucket.hits,
        allowed: limit,
        resetAt: bucket.resetAt,
      }];
      if (burst) {
        budgets.push({
          hits: burstCapacity - burst.remaining,
          allowed: burstCapacity,
          resetAt: now + burst.resetAfterSeconds * 1_000,
        });
      }
      const limitingBudget = budgets.reduce((lowest, item) => (
        item.hits / item.allowed > lowest.hits / lowest.allowed ? item : lowest
      ));
      for (const [header, value] of Object.entries(rateLimitHeaders(
        limitingBudget.allowed,
        limitingBudget.allowed - limitingBudget.hits,
        limitingBudget.resetAt,
      ))) {
        response.set(header, value);
      }
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw getRateLimitError(503, 5);
  }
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
  burstCapacity,
  burstWindowMs = env.rateLimitBurstWindowSeconds * 1_000,
  clock = Date.now,
}) {
  return async (request, response, next) => {
    request.trafficGroup = group;
    const activeStore = store || sharedStore;
    if (!activeStore) {
      response.set('Retry-After', '5');
      response.set('Cache-Control', 'no-store');
      return response.status(503).json({
        detail: SERVICE_UNAVAILABLE_DETAIL,
        retryAfterSeconds: 5,
      });
    }

    try {
      const now = clock();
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
        limits.push({ ...bucket, allowed, identity, blocked: bucket.hits > allowed, kind: 'window' });
        const burstAllowed = typeof burstCapacity === 'function'
          ? burstCapacity(request, identity, allowed)
          : burstCapacity;
        if (burstAllowed) {
          const burst = await activeStore.consumeBurst(counterKey, burstAllowed, burstWindowMs, now);
          limits.push({
            hits: burstAllowed - burst.remaining,
            allowed: burstAllowed,
            resetAt: now + burst.resetAfterSeconds * 1_000,
            identity,
            blocked: !burst.allowed,
            retryAfterSeconds: burst.retryAfterSeconds,
            kind: 'burst',
          });
        }
      }

      const exceeded = limits.filter((item) => item.blocked);
      const retryAfter = Math.max(
        1,
        ...exceeded.map((item) => item.retryAfterSeconds
          || Math.ceil((item.resetAt - now) / 1_000)),
      );
      if (exceeded.length) {
        const limitingBucket = exceeded.reduce((lowest, item) => {
          const itemRetry = item.retryAfterSeconds || Math.ceil((item.resetAt - now) / 1_000);
          const lowestRetry = lowest.retryAfterSeconds || Math.ceil((lowest.resetAt - now) / 1_000);
          return itemRetry > lowestRetry
            || (itemRetry === lowestRetry && item.hits / item.allowed > lowest.hits / lowest.allowed)
            ? item
            : lowest;
        });
        request.trafficIdentity = limitingBucket.identity;
        response.set('Retry-After', String(retryAfter));
        response.set('Cache-Control', 'no-store');
        for (const [header, value] of Object.entries(rateLimitHeaders(
          limitingBucket.allowed,
          0,
          limitingBucket.resetAt,
        ))) {
          response.set(header, value);
        }
        return response.status(429).json({
          detail: RATE_LIMIT_DETAIL,
          retryAfterSeconds: retryAfter,
        });
      }

      const limitingBucket = limits.reduce((lowest, item) => (
        item.hits / item.allowed > lowest.hits / lowest.allowed ? item : lowest
      ));
      for (const [header, value] of Object.entries(rateLimitHeaders(
        limitingBucket.allowed,
        limitingBucket.allowed - limitingBucket.hits,
        limitingBucket.resetAt,
      ))) {
        response.set(header, value);
      }
      return next();
    } catch {
      response.set('Retry-After', '5');
      response.set('Cache-Control', 'no-store');
      return response.status(503).json({
        detail: SERVICE_UNAVAILABLE_DETAIL,
        retryAfterSeconds: 5,
      });
    }
  };
}

const minute = 60_000;
const quarterHour = 15 * minute;

function burstCapacityForIdentity(_request, identity, limit) {
  const configuredCapacity = identity.type === 'ip'
    ? env.rateLimitIpBurstLimit
    : identity.type === 'target'
      ? env.rateLimitTargetBurstLimit
      : env.rateLimitAccountBurstLimit;
  return Math.min(limit, configuredCapacity);
}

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
  burstCapacity: burstCapacityForIdentity,
});

export const googleAuthLimiter = createRateLimiter({
  group: 'google-auth',
  windowMs: env.loginFailureWindowSeconds * 1_000,
  limit: env.googleAuthRateLimit,
  burstCapacity: burstCapacityForIdentity,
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
  burstCapacity: burstCapacityForIdentity,
});

export const adminSettingsPinLimiter = createRateLimiter({
  group: 'admin-settings-pin',
  windowMs: quarterHour,
  limit: env.adminSettingsPinRateLimit,
  burstCapacity: burstCapacityForIdentity,
});

export const integrationValidationLimiter = createRateLimiter({
  group: 'integration-validation',
  windowMs: minute,
  limit: env.integrationValidationRateLimit,
  burstCapacity: burstCapacityForIdentity,
});

export const attendanceWriteLimiter = createRateLimiter({
  group: 'attendance-write',
  windowMs: minute,
  limit: env.attendanceWriteRateLimit,
  burstCapacity: burstCapacityForIdentity,
});

export const reportGenerationLimiter = createRateLimiter({
  group: 'report-generation',
  windowMs: minute,
  limit: env.reportGenerationRateLimit,
  burstCapacity: burstCapacityForIdentity,
});

export const driveUploadLimiter = createRateLimiter({
  group: 'drive-upload',
  windowMs: minute,
  limit: env.driveUploadRateLimit,
  burstCapacity: burstCapacityForIdentity,
});
