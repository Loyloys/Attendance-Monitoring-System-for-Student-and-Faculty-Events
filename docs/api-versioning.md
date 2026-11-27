# API versioning

The current stable API is v1 at `/api/v1/`. The React client defaults to this
prefix; `VITE_API_ROOT` can override it for a deployment. The existing `/api/`
prefix remains a deprecated alias of v1, mounted to the same router so existing
clients, scripts, and tests continue to work.

Every API response includes `X-API-Version`. Both prefixes identify the
implemented version as `v1`. Responses through `/api/` also include
`Deprecation: true` and a `Link` header with `rel="successor-version"` pointing
to the equivalent `/api/v1/` path. `GET /api/v1/versions/` (also available at
the compatibility alias) reports the current, supported, and deprecated
versions. Unsupported paths such as `/api/v9/` receive a JSON 404 listing the
supported versions; they are never served SPA HTML.

Authentication, traffic metrics, rate limiting, and CSRF middleware retain
their existing order for supported API versions. Session and CSRF cookies use
`Path=/`, so they apply to both API prefixes.

## Adding a version

1. Add a route tree under `backend/src/routes/v2/`. Define `createV2Router()`
   and compose its route modules there.
2. Reuse unchanged route modules, controllers, and services from earlier
   versions. Override only routes whose contract must change; do not copy
   controllers or services.
3. Register the factory and supported version in `backend/src/routes/index.js`.
   Update the current-version selection, version discovery, and the API
   middleware that validates prefixes. Keep older routers mounted for the
   duration of their deprecation period.
4. Add tests for the new version, compatibility behavior, middleware, and
   response shapes. The response-shape contract describes keys and JSON types,
   not example values.
5. Point clients to the new prefix when they adopt it. The Vite proxy continues
   to match `/api`, including versioned paths.

## Compatibility contract

Removing or renaming a response field, changing its JSON type, or tightening
request validation in a way that rejects previously valid requests is a
breaking change. Such changes require a new API version. Adding optional
response fields is compatible; clients should ignore fields they do not
recognize. Keep the v1 response-shape tests current when making compatible
additions.

## Deprecation and removal

Deprecation is announced in release notes and deployment communication before
clients are expected to migrate. While a path is deprecated, responses carry
`Deprecation: true` and a successor `Link`. Once a removal date is announced,
responses also carry a `Sunset` header with that date. Keep the compatibility
route available through the announced migration window, monitor its use without
logging request contents or secrets, and remove it only after the sunset date
and an announced final release. Update `supported` and `deprecated` in the
versions endpoint and retain tests for the resulting behavior.

## Frozen Google OAuth callbacks

The registered Google Drive and Calendar redirect URIs remain exactly:

- `/api/auth/google/drive/callback/`
- `/api/auth/google/calendar/callback/`

These paths are intentionally unversioned because they are already registered
in Google Cloud Console. Changing them requires updating every deployed OAuth
client and would interrupt existing connections. Keep the constants in
`googleOAuthService.js` and the matching checks in
`integrationValidationService.js` unchanged. The callback handlers remain
available at their registered URLs; versioning other API endpoints does not
change the configured redirect URIs.
