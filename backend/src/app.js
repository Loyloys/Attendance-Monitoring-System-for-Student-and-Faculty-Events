import express from 'express';
import session from 'express-session';
import MongoStore from 'connect-mongo';
import { MongoClient } from 'mongodb';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { csrfProtection } from './middleware/csrf.js';
import { loadAuthentication } from './middleware/authentication.js';
import { originGuard, securityHeaders } from './middleware/security.js';
import { errorHandler, notFound } from './middleware/errors.js';
import {
  apiLimiter,
  configureRateLimitCollection,
  trafficMetricsMiddleware,
} from './middleware/rateLimits.js';
import { normalizeApiPath } from './utils/apiPath.js';
import {
  CURRENT_API_VERSION,
  createApiRouter,
  SUPPORTED_API_VERSIONS,
} from './routes/index.js';

export function requestLogGroup(request) {
  const normalizedPath = normalizeApiPath(request.originalUrl || request.path || '');
  const path = normalizedPath.endsWith('/') ? normalizedPath : `${normalizedPath}/`;
  if (path.startsWith('/auth/login/')) return 'auth-login';
  if (path.startsWith('/auth/email/') || path.startsWith('/auth/password/')) return 'auth-email';
  if (path.startsWith('/auth/google/')) return 'google-auth';
  if (path.startsWith('/attendance/') || path.includes('/registrations/')) return 'attendance';
  if (path.startsWith('/reports/') || path.startsWith('/certificates/')) return 'reports';
  if (path.startsWith('/admin/reports/google-drive/')) return 'drive-upload';
  if (path.includes('/settings/integrations/')) return 'integration-validation';
  if (path.startsWith('/admin/')) return 'admin';
  if (path.startsWith('/events/')) return 'events';
  if (path === '/health/') return 'health';
  return 'api-other';
}

function apiVersionHeaders(request, response, next) {
  const originalUrl = request.originalUrl || request.path || '';
  const requestPath = originalUrl.split(/[?#]/, 1)[0];
  const versionMatch = /^\/api\/(v\d+)(?=\/|$)/i.exec(requestPath);
  const requestedVersion = versionMatch?.[1].toLowerCase();

  if (requestedVersion && !SUPPORTED_API_VERSIONS.includes(requestedVersion)) {
    response.set('X-API-Version', 'unknown');
    request.unsupportedApiVersion = true;
    return next();
  }

  response.set('X-API-Version', requestedVersion || CURRENT_API_VERSION);
  if (!requestedVersion) {
    const successor = originalUrl.replace(
      /^\/api(?=\/|$)/i,
      `/api/${CURRENT_API_VERSION}`,
    );
    response.set('Deprecation', 'true');
    response.set('Link', `<${successor}>; rel="successor-version"`);
  }
  return next();
}

function rejectUnsupportedApiVersion(request, response, next) {
  if (!request.unsupportedApiVersion) return next();
  return response.status(404).json({
    detail: 'Unsupported API version.',
    supported: SUPPORTED_API_VERSIONS,
  });
}

export async function createApp() {
  const app = express();
  const sessionClient = new MongoClient(env.mongoUri);
  let sessionStoreReady = false;
  sessionClient.on('topologyDescriptionChanged', (event) => {
    const isAvailable = !['Unknown', 'ReplicaSetNoPrimary'].includes(event.newDescription.type);
    if (sessionStoreReady !== isAvailable) {
      console[isAvailable ? 'info' : 'warn'](
        `Session-store MongoDB ${isAvailable ? 'connection available' : 'connection unavailable'}.`,
      );
      sessionStoreReady = isAvailable;
    }
  });
  try {
    await sessionClient.connect();
    await configureRateLimitCollection(sessionClient.db().collection('traffic_limit_counters'));
  } catch (error) {
    try {
      await sessionClient.close();
    } catch (closeError) {
      const code = closeError?.code || closeError?.cause?.code;
      console.error(
        `Could not close the failed session-store MongoDB client `
        + `(${code ? `${closeError?.name || 'MongoDB error'}, ${code}` : closeError?.name || 'MongoDB error'}).`,
      );
    }
    throw error;
  }
  const mongoStore = MongoStore.create({
    client: sessionClient,
    collectionName: env.sessionCollection,
    ttl: 8 * 60 * 60,
    autoRemove: 'native',
  });
  app.set('trust proxy', env.trustedProxyAddresses.length ? env.trustedProxyAddresses : false);
  app.disable('x-powered-by');
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'same-site' },
    // Google Identity Services loads its client script, opens a popup frame and
    // posts back over https://accounts.google.com. Only those origins are added;
    // every other directive keeps the helmet defaults.
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'", 'https://accounts.google.com', 'https://www.gstatic.com'],
        'frame-src': ["'self'", 'https://accounts.google.com'],
        'connect-src': [
          "'self'",
          'https://accounts.google.com',
          'https://*.googleapis.com',
          'https://firebaseinstallations.googleapis.com',
          'https://fcmregistrations.googleapis.com',
          'https://fcm.googleapis.com',
        ],
        'worker-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'blob:', 'https://lh3.googleusercontent.com', 'https://*.googleusercontent.com'],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'self'"],
      },
    },
    // The default 'same-origin' would sever the opener handle the Google popup
    // needs, so the popup-friendly policy is used instead. This is a narrowing of
    // nothing else: COOP only controls cross-document window references.
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  }));
  app.use(securityHeaders);
  app.use('/api', apiVersionHeaders);
  morgan.token('request-group', requestLogGroup);
  app.use(morgan(':method :request-group :status :response-time ms', {
    skip: (request) => normalizeApiPath(request.originalUrl || request.path || '') === '/health/',
  }));
  app.use(express.json({ limit: '1mb', strict: true }));
  app.use(cookieParser());
  app.use(session({
    name: env.sessionCookieName,
    secret: env.sessionSecret,
    store: mongoStore,
    resave: false,
    saveUninitialized: true,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.secureCookies,
      maxAge: 8 * 60 * 60 * 1_000,
      path: '/',
    },
  }));
  app.use(originGuard);
  app.use('/api', loadAuthentication, trafficMetricsMiddleware, apiLimiter, rejectUnsupportedApiVersion, csrfProtection);
  const apiRouter = createApiRouter(CURRENT_API_VERSION);
  app.use(`/api/${CURRENT_API_VERSION}`, apiRouter);
  app.use('/api', apiRouter);
  app.use(notFound);
  app.use(errorHandler);
  app.locals.sessionClient = sessionClient;
  return app;
}
