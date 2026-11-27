import { createV1Router } from './v1/index.js';

export const CURRENT_API_VERSION = 'v1';
export const SUPPORTED_API_VERSIONS = Object.freeze([CURRENT_API_VERSION]);
export const DEPRECATED_API_PREFIXES = Object.freeze(['/api']);

const ROUTER_FACTORIES = Object.freeze({
  v1: createV1Router,
});

export function createApiRouter(version) {
  const createVersionRouter = ROUTER_FACTORIES[version];
  if (!createVersionRouter) {
    throw new RangeError(`Unsupported API router version: ${version}`);
  }
  return createVersionRouter({
    current: version,
    supported: [...SUPPORTED_API_VERSIONS],
    deprecated: [...DEPRECATED_API_PREFIXES],
  });
}
