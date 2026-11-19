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
import { LOCATION_POLICY } from './utils/domain.js';
import apiRoutes from './routes/index.js';

function requestLogGroup(request) {
  const path = request.path || '';
  if (path.startsWith('/api/auth/login/')) return 'auth-login';
  if (path.startsWith('/api/auth/email/') || path.startsWith('/api/auth/password/')) return 'auth-email';
  if (path.startsWith('/api/auth/google/')) return 'google-auth';
  if (path.startsWith('/api/attendance/') || path.includes('/registrations/')) return 'attendance';
  if (path.startsWith('/api/reports/') || path.startsWith('/api/certificates/')) return 'reports';
  if (path.startsWith('/api/admin/reports/google-drive/')) return 'drive-upload';
  if (path.includes('/settings/integrations/')) return 'integration-validation';
  if (path.startsWith('/api/admin/')) return 'admin';
  if (path.startsWith('/api/events/')) return 'events';
  if (path === '/api/health/') return 'health';
  return 'api-other';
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
  morgan.token('request-group', requestLogGroup);
  app.use(morgan(':method :request-group :status :response-time ms', {
    skip: (request) => request.path === '/api/health/',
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
  app.use('/api', loadAuthentication, trafficMetricsMiddleware, apiLimiter, csrfProtection);
  // The label and the cookie names are public: the first so the frontend can
  // label a test instance honestly, the second so it can read the CSRF cookie
  // this instance actually issues.
  //
  // The effective location policy is published for the same reason. A test
  // instance is configured to a STRICT fence, and "configured to 0 m slack" is
  // only worth anything if it can be confirmed against the process that is
  // actually serving requests. Reading it back here proves the value reached
  // LOCATION_POLICY rather than being assumed from the launcher's shell.
  app.get('/api/health/', (request, response) => response.json({
    status: 'ok',
    database: 'mongodb',
    environment: env.nodeEnvironment,
    deploymentLabel: env.deploymentLabel,
    csrfCookieName: env.csrfCookieName,
    // The limits actually in force, as the request handlers see them.
    // Read-only and instance-specific: it describes this server, it does not
    // let a caller change anything.
    locationPolicy: {
      maxAccuracyMeters: LOCATION_POLICY.maxAccuracyMeters,
      maxAgeSeconds: LOCATION_POLICY.maxAgeSeconds,
      slackMeters: LOCATION_POLICY.slackMeters,
    },
  }));
  app.use('/api', apiRoutes);
  app.use(notFound);
  app.use(errorHandler);
  app.locals.sessionClient = sessionClient;
  return app;
}
