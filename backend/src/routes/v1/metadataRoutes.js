import { Router } from 'express';
import { env } from '../../config/env.js';
import { LOCATION_POLICY } from '../../utils/domain.js';

export function createMetadataRoutes({ current, supported, deprecated }) {
  const router = Router();

  // These public values identify the running instance and the effective policy
  // enforced by its request handlers; they do not let callers change settings.
  router.get('/health/', (_request, response) => response.json({
    status: 'ok',
    database: 'mongodb',
    environment: env.nodeEnvironment,
    deploymentLabel: env.deploymentLabel,
    csrfCookieName: env.csrfCookieName,
    apiVersion: current,
    locationPolicy: {
      maxAccuracyMeters: LOCATION_POLICY.maxAccuracyMeters,
      maxAgeSeconds: LOCATION_POLICY.maxAgeSeconds,
      slackMeters: LOCATION_POLICY.slackMeters,
    },
  }));

  router.get('/versions/', (_request, response) => response.json({
    current,
    supported,
    deprecated,
  }));

  return router;
}
