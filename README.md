# COT Event Attendance Monitoring System

A secure **event-attendance** system for the College of Technologies. The application remains intentionally limited to student and faculty event attendance; the conversion did not introduce class attendance or change the existing workflows.

## Preserved functionality

- Server-assigned Student, Faculty, and Administrator roles.
- ID/username login, MongoDB-backed sessions, CSRF protection, logout, and session restoration after refresh.
- Upcoming, ongoing, completed, and cancelled event visibility.
- Student event registration with duplicate protection.
- QR, barcode, and RFID/ID check-in using the existing scanner formats.
- Server-calculated Present/Late status; success is displayed only after MongoDB persistence.
- Personal attendance history, percentage, and PDF report.
- Faculty monitoring and PDF export limited to assigned events.
- Student and faculty profile updates with administrator-managed identity fields protected.
- One feedback response per authenticated user and event.
- Owner-only participation-certificate download.
- Administrator event management, account management, manual attendance, reports, and evaluation-form administration backed by MongoDB.

Branding, colors, assets, routes, layouts, responsive behavior, validation messages, and API response fields remain unchanged. The administrator workspace keeps its existing design; only its data operations now use authenticated Express endpoints instead of browser storage.

## Technology

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, QR Scanner, jsPDF.
- **Backend:** JavaScript `.js`, Node.js 20+, Express 4, Mongoose.
- **Database:** MongoDB.
- **Authentication:** HttpOnly server session cookie, MongoDB session store, session CSRF token, trusted-origin checks, login throttling, and server-derived roles.

## Project structure

```text
frontend/                 React/TypeScript application
backend/
  src/config/             Environment and MongoDB connection
  src/models/             Mongoose schemas and indexes
  src/routes/             Express routes
  src/controllers/        HTTP request/response handling
  src/services/           Business rules and PDF generation
  src/middleware/         Authentication, CSRF, validation, errors, rate limits
  src/utils/              Password, ID, event, and validation helpers
  scripts/                SQLite migration, verification, and separate demo seed
  tests/                  Node integration tests
  .env.example
  package.json
legacy/django/            Archived pre-conversion Django source and SQLite database
start-app.ps1             Windows launcher for MongoDB + Express + Vite
```

## Requirements

- Node.js 20 or newer and npm.
- MongoDB Community/Enterprise 6 or newer, reachable at the URI in `backend/.env`.
- Windows PowerShell is required only for `start-app.ps1`; the application itself runs with standard `npm` commands.

## Data model and normalization

The model keeps identity/profile data separate (`User` to one `UserProfile`), and stores event participation as distinct `EventRegistration`, `EventAttendance`, and `AttendanceSession` relationships. The Mongoose collection set is grouped as follows:

- Identity and access: `User`, `UserProfile`, `SignupRequest`, `RevokedIdentifier`, `LoginAttempt`, `EmailActionToken`, and `PushDevice`.
- Events and participation: `Event`, `Venue`, `EventRegistration`, `EventAttendance`, `AttendanceSession`, `EventFeedback`, `EventCertificate`, `AttendanceCode`, `EvaluationForm`, and `EvaluationResponse`.
- Administration and migration support: `AuditLog`, `Announcement`, `SystemSetting`, `Counter`, `MigrationRun`, and `LegacyBrowserSnapshot`.

Feedback, evaluation forms/responses, certificates, and attendance codes are separate records because each has its own lifecycle, permissions, or uniqueness rules.

Some repeated values are deliberate historical snapshots, not normalization defects: an event copies a saved venue's location/geofence so editing the template cannot move an existing event; attendance records mirror verified session qualification for reporting and manual corrections; signup requests retain their review/proof state; and audit, announcement, and legacy-browser records preserve historical labels or payloads. These snapshots are not updated by this change.

`UserProfile.displayName` is the canonical editable name. The older `User.firstName` and `User.lastName` fields remain available as legacy fallbacks, but new signup approvals no longer populate them. Existing documents are not rewritten. This change requires no data migration; rollback is a code rollback, with no database transformation to reverse.

## Database concurrency and consistency

The application uses MongoDB through Mongoose 8.18 (`backend/package.json`). Its supported MongoDB baseline is 6+, but the running server's exact version and topology are deployment properties and are not read from or recorded in source configuration. An operator can verify the deployed version with MongoDB's `buildInfo` command without exposing connection credentials.

MongoDB's WiredTiger storage engine already uses MVCC and snapshot isolation internally: readers can observe a consistent database snapshot while writes proceed. That protects database-level consistency, but it does not by itself prevent an application from saving an old form over a newer edit. For that lost-update problem, the editable Event, EventAttendance, EvaluationForm, SignupRequest, User, UserProfile, and Venue schemas use Mongoose's `revision` version key with optimistic concurrency. The API returns the revision with the affected admin records, and edit requests must submit the revision they originally read. Mongoose compares it during document saves; query-based archive/delete operations use a revision-conditional write. If another edit won first, the server returns HTTP 409 with a reload-and-review message instead of overwriting or deleting newer data. Legacy documents without a revision are initialized conditionally on first edit, so no mass data migration is required.

This protection covers event edits and archive/restore, saved-venue edits and deletion, attendance corrections and removals, account/profile edits and account archive/restore/deletion, signup approval or rejection, and evaluation-form edits/deletion. Evaluation forms and account/event archive actions include the current revision in their API responses and mutation requests. Signup approval constructs the account and profile before persistence, then writes them with the reviewed request inside the existing transaction (or compensating standalone fallback), so a stale approval cannot leave a newly created account behind. Automatic attendance qualification, Google Calendar metadata writes, and other query-based changes to versioned records also increment the revision so an open editor detects them. Attendance scans themselves remain governed by their existing unique event/attendee constraint and duplicate handling; immutable history and append-only records do not need a form revision.

Signup approval and account/profile edits can touch multiple documents. When MongoDB reports a replica set or sharded topology, these operations use an explicit transaction; transaction callbacks are not automatically retried by the application. Transactions require a replica set or sharded cluster (including a single-node replica set for local deployments), not a standalone `mongod`. On standalone deployments, the fallback uses revision-checked writes and compensating cleanup/rollback for handled failures. Compensation cannot guarantee atomicity across an abrupt process or machine failure, so configure a replica set where crash-atomic multi-document updates are required.

Example: if two administrators open the same event at revision 4, the first save succeeds and advances its revision. The other save receives `409 Conflict` and a message such as “This record was changed by another user. Reload and review the latest data before saving again.” The application does not retry or merge the stale form automatically.

To validate changes safely, use only a separately provisioned throwaway database on the isolated test port and set `TEST_MONGODB_URI` explicitly as described in [Tests and builds](#tests-and-builds). Never point the test variable at the local primary or Atlas database: the integration suite clears its test database. This normalization/concurrency change has no migration script and does not create indexes; it does not require a database backup/restore or production data change.

## Configuration

Create the backend environment file:

```powershell
cd backend
Copy-Item .env.example .env
```

Replace `SESSION_SECRET` with a random value of at least 32 characters. Important variables:

| Variable | Purpose |
| --- | --- |
| `PORT` | Express port; defaults to `8000`. |
| `MONGODB_URI` | MongoDB connection string. |
| `SESSION_SECRET` | Signs session cookies; keep secret. |
| `TRUSTED_ORIGINS` | Comma-separated browser origins allowed to call the API. |
| `TRUSTED_PROXY_ADDRESSES` | Optional comma-separated proxy IPs/CIDRs. Leave empty unless requests arrive through a known reverse proxy; do not use a hop count or wildcard. |
| `SECURE_COOKIES` | Set `true` behind HTTPS in production. |
| `API_RATE_LIMIT`, `API_STUDENT_RATE_LIMIT`, `API_FACULTY_RATE_LIMIT`, `API_ADMIN_RATE_LIMIT` | Per-minute API budgets; see the rate-limit defaults below. |
| `LOGIN_RATE_LIMIT`, `LOGIN_IDENTIFIER_RATE_LIMIT`, `GOOGLE_AUTH_RATE_LIMIT`, `GOOGLE_AUTH_ACCOUNT_RATE_LIMIT`, `EMAIL_ACTION_RATE_LIMIT`, `EMAIL_ACTION_IP_RATE_LIMIT` | Public login, verified Google identity, and email-action abuse budgets. |
| `ATTENDANCE_WRITE_RATE_LIMIT`, `REPORT_GENERATION_RATE_LIMIT`, `DRIVE_UPLOAD_RATE_LIMIT` | Per-account budgets for sensitive operations. |
| `DRIVE_UPLOAD_CONCURRENCY` | Maximum simultaneous Drive report uploads per backend instance. |
| `ADMIN_SETTINGS_PIN_RATE_LIMIT`, `INTEGRATION_VALIDATION_RATE_LIMIT` | Per-account administrator PIN and external-integration check budgets. |
| `RATE_LIMIT_BURST_WINDOW_SECONDS`, `RATE_LIMIT_IP_BURST_LIMIT`, `RATE_LIMIT_ACCOUNT_BURST_LIMIT`, `RATE_LIMIT_TARGET_BURST_LIMIT` | Short token-bucket burst settings for sensitive groups; defaults are 10 seconds, 100/IP, and 10/account or target, capped by each primary limit. |
| `SQLITE_SOURCE` | Legacy SQLite source used only by the migration script. |
| `MIGRATION_BACKUP_DIR` | Destination for pre-migration SQLite backups. |
| `LOCATION_MAX_ACCURACY_METERS` | Reported location accuracy, in metres, above which a check-in is refused as imprecise. Defaults to `100`. |
| `LOCATION_MAX_AGE_SECONDS` | Age of a location fix, in seconds, above which it is refused as stale. **Governs the one-shot scan.** Defaults to `120` (2 minutes). |
| `ATTENDANCE_MAX_OBSERVATION_AGE_SECONDS` | Age of a fix, in seconds, above which it is refused during **continuous tracking**. Deliberately separate from and stricter than `LOCATION_MAX_AGE_SECONDS`. Tracking samples every 10 s, so an older reading is a replayed cached position; resending one every 10 s satisfies the 30 s crediting-spacing rule on every call. Defaults to `30`. Only ever tightens the general limit, never relaxes it. |
| `LOCATION_FENCE_SLACK_METERS` | Metres allowed *outside* the event radius. The check-in limit is `radius + slack`, so the default `25` means a "150 m" venue really accepts 175 m. Set `0` for a strict fence. |
| `DEMO_*_PASSWORD` | Passwords for optional, separately tagged demo accounts. |
| `SU_PIN` | Backend-only PIN required to open administrator settings; use a private value of at least 6 characters. |
| `SU_EMAIL` | Recipient for one-time email codes required before each administrator setting change and PIN reset. SMTP must be configured. |

Backend secrets are read only by the backend. No backend secret is exposed through Vite or frontend configuration.

### API traffic protection

The API uses shared, MongoDB-backed fixed-window counters in the existing application database, plus short token buckets for sensitive route groups to blunt fixed-window boundary bursts. The `traffic_limit_counters` collection is created by the backend and its expiry index removes old buckets. This keeps limits consistent across backend instances that use the same MongoDB database; counters are not process-local. If MongoDB cannot update a counter, the API fails closed with a generic `503` and `Retry-After: 5` rather than silently disabling protection.

To measure limiter overhead locally, set `TEST_MONGODB_URI` to an approved throwaway database on a non-27017 port, then run `node scripts/benchmark-rate-limiter.mjs` from `backend/`. The script refuses unapproved databases, uses and drops only a uniquely named benchmark collection, and reports baseline versus limited p50/p95 latency and MongoDB writes per second. It must not be pointed at a live or shared application database.

Production defaults are intentionally scoped by endpoint and caller:

| Scope | Default |
| --- | --- |
| General anonymous API traffic | 1,200 requests per IP per minute (`API_RATE_LIMIT`), leaving room for a campus cohort sharing one public IP. |
| Authenticated API traffic | 240/minute per Student, 360/minute per Faculty, 480/minute per Administrator. Keys use the authenticated account ID and server-stored role, not the browser's role or campus IP. |
| Password login | 300 requests per IP and 20 per submitted identifier per minute (`LOGIN_RATE_LIMIT`, `LOGIN_IDENTIFIER_RATE_LIMIT`); the existing failed-password lock remains a separate control. Identifier keys are HMACed and do not depend on whether the account exists. |
| Google sign-in | 300 requests per IP and 20 per verified Google identity per minute (`GOOGLE_AUTH_RATE_LIMIT`, `GOOGLE_AUTH_ACCOUNT_RATE_LIMIT`). The identity budget is applied only after the ID token is verified. |
| Email signup, verification, and password setup | 1,000 requests per IP and 5 per target/account per 15 minutes (`EMAIL_ACTION_IP_RATE_LIMIT`, `EMAIL_ACTION_RATE_LIMIT`). Target identifiers are keyed with a backend-secret HMAC and are never logged. |
| Attendance writes/scans and event registration | 30 requests per authenticated account per minute (`ATTENDANCE_WRITE_RATE_LIMIT`). |
| PDF reports and certificate generation/download | 6 requests per authenticated account per minute (`REPORT_GENERATION_RATE_LIMIT`). |
| Google Drive report uploads | 3 requests per authenticated account per minute plus at most 3 simultaneous uploads per backend instance (`DRIVE_UPLOAD_RATE_LIMIT`, `DRIVE_UPLOAD_CONCURRENCY`). |
| Administrator PIN verification | 10 requests per authenticated account per 15 minutes (`ADMIN_SETTINGS_PIN_RATE_LIMIT`). |
| External integration validation | 6 requests per authenticated account per minute (`INTEGRATION_VALIDATION_RATE_LIMIT`). |

Sensitive groups also have a token bucket with a 10-second refill interval (`RATE_LIMIT_BURST_WINDOW_SECONDS`): by default it permits up to 100 requests in a burst per IP and 10 per account or target, capped at the group's primary limit (`RATE_LIMIT_IP_BURST_LIMIT`, `RATE_LIMIT_ACCOUNT_BURST_LIMIT`, `RATE_LIMIT_TARGET_BURST_LIMIT`). This protects fixed-window boundaries without adding reads to every `/api` request. The attendance budget allows the app's 10-second live-tracking cadence plus check-in/session actions without letting one account flood write endpoints. General authenticated budgets are account-scoped so students sharing a campus network do not share one low IP quota; the heavier PDF/provider work gets its own lower, dedicated budget.

Development defaults retain a larger general API budget and less restrictive administrator/integration limits. All applicable limits can be raised or lowered with the variables shown above. A rejected request receives `429 Too Many Requests`, a generic message, and `Retry-After`; the response does not reveal whether an account exists. HTTP access logs and 429/503 monitoring use endpoint groups rather than raw paths, and omit IP addresses, query strings, and request bodies. Structured status logs include the endpoint group, status, role where known, and a session-secret-HMAC consumer tag. They contain no raw IP, account ID, password, or token; aggregate these logs in the deployment's monitoring system to track 429/503 rates and top consumers.

Proxy trust is disabled by default. If deploying behind a reverse proxy or load balancer, configure it to remove client-supplied forwarding headers, set its own `X-Forwarded-For`, and prevent direct public access to the backend. Then set `TRUSTED_PROXY_ADDRESSES` to only the proxy's actual IP addresses or CIDRs. Do not set a numeric hop count, `*`, or trust a proxy range that includes untrusted clients. With multiple instances, point all instances at the same MongoDB database and use the same `SESSION_SECRET`. Proxy, load-balancer, and autoscaling configuration remains a separate deployment task and is not changed here.

Provider HTTP requests use bounded timeouts. Drive uploads are load-shed when the per-instance concurrency budget is full and receive `503` with `Retry-After`; no operation is automatically retried. The frontend's existing CSRF recovery only replays a request after the server rejects it in CSRF middleware, before route handlers execute. Do not automatically replay event creation, attendance registration/scans, or report uploads after ambiguous network failures; use explicit idempotency guarantees before adding such retries. If safe idempotent reads are retried by a client, use exponential backoff with jitter and honor `Retry-After`.

Administrator Settings asks for `SU_PIN` before displaying settings. Each setting change also requires a short-lived email code sent to `SU_EMAIL`; configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, and `PUBLIC_APP_URL` (and SMTP credentials when required) for delivery. To reset a forgotten PIN, verify the code sent to `SU_EMAIL`, change `SU_PIN` in `backend/.env`, and restart the backend. The login page's public reCAPTCHA status remains available before sign-in.

Editable API credentials in Administrator Settings can be validated as drafts before they are applied. Saving reuses a recent validation result for the exact draft; `INVALID` blocks the change, while `PENDING` and other non-invalid results allow it with a warning. Google OAuth and reCAPTCHA require a real sign-in or CAPTCHA flow for full verification. Firebase uses a non-delivering FCM validation request. The optional tile-provider key cannot be verified because the current OpenStreetMap tile layer does not use it. Environment-only services such as SMTP and MongoDB remain available through **API Health**.

### API Integration Health

After unlocking Administrator Settings with `SU_PIN`, use **API Integration Health** to check Google OAuth, Google Calendar, Google Drive, Firebase Cloud Messaging, reCAPTCHA, SMTP, and MongoDB. Results are cached briefly in memory and refreshed automatically; manual checks are rate-limited. Status responses include configuration readiness, a safe diagnostic, and a suggested next step, but never credentials or provider response bodies. These routes retain administrator authentication, settings-PIN, CSRF, and trusted-origin protections; diagnostics do not require the email confirmation used for configuration changes.

Checks verify service credentials where a safe provider-side check exists: Calendar uses a read-only event request on the configured shared Calendar, Drive checks only metadata for app-created reports under the current Admin's separate authorization, Firebase uses FCM's non-delivering `validate_only` request, SMTP uses `transporter.verify()` without sending an email, and MongoDB performs a ping. The Firebase check never targets a registered device and never sends a notification. If only frontend Firebase defaults are present, health still verifies backend FCM access but remains **PENDING** until an Admin-saved web config lets the backend compare the browser and service-account project IDs. Google sign-in and reCAPTCHA can only be confirmed using a real user-submitted credential/token; their status remains **PENDING** until a real authentication flow is completed. A syntactically valid client/site key alone is not proof of provider access. Google Drive remains **PENDING** until an Admin authorizes it. OpenStreetMap tiles do not require an API key and are not included.

## Install

```powershell
cd backend
npm install
cd ..\frontend
npm install
```

The frontend and backend have separate dependency trees and startup commands.

## Migrate the existing database

The original SQLite database is preserved at `legacy/django/db.sqlite3`. The migration:

1. Verifies the source exists and calculates its SHA-256 fingerprint.
2. Creates a timestamped backup in `backend/backups/` before writing.
3. Maps legacy numeric user IDs to MongoDB references while preserving public account IDs.
4. Preserves event UUIDs and numeric registration, attendance, feedback, certificate, and check-in-code IDs.
5. Imports users, profiles, events, supervisor relationships, attendance, feedback, certificates, and active attendance codes.
6. Verifies record counts and every relationship.
7. Skips writes when the same source fingerprint was already migrated, protecting later MongoDB edits.

```powershell
cd backend
npm run migrate
npm run verify:migration
```

The migration is rerun-safe: legacy records are upserted by stable IDs, and a completed source fingerprint is not imported again. Demo data is never mixed with migrated data.

### Existing browser administrator data

The previous administrator prototype stored data under `cot-admin-requirements-v1` in browser storage. On the first administrator load after conversion, the frontend sends that snapshot once to the authenticated Express endpoint. MongoDB archives it in `legacybrowsersnapshots` with a SHA-256 fingerprint, credential fields are removed before storage, and the browser removes the key only after archival succeeds. The archive does not overwrite canonical migrated users or events and is duplicate-safe, including concurrent requests.

## Optional demo data

Demo records are separate from migrated data and use `DEMO_*` account IDs:

```powershell
cd backend
npm run seed
```

| Role | ID | Default development password |
| --- | --- | --- |
| Student | `DEMO_STU001` | `student123` |
| Faculty | `DEMO_FAC001` | `faculty123` |
| Administrator | `DEMO_ADM001` | `admin123` |

Override the `DEMO_*_PASSWORD` values before seeding when needed. Never run demo seeding in production.

## Start the application

Start MongoDB first. Then either run the VS Code **Run Attendance App** task or use two terminals.

Recommended on Windows: run `start-app.ps1` once. It reuses an already healthy API or frontend rather than starting duplicate processes on ports 8000 and 5173.

```powershell
powershell -ExecutionPolicy Bypass -File .\start-app.ps1
```

To run the backend and frontend manually, use one terminal for each:

```powershell
cd backend
npm start
```

```powershell
cd frontend
npm run dev
```

Do not start a second backend in another terminal while the API is already running on port 8000; the Vite proxy uses that single API instance. Open `http://localhost:5173`. Vite proxies `/api` to `http://127.0.0.1:8000`. Port 5173 is strict because only the documented local origins are trusted for CSRF.

The launcher checks Node and MongoDB, creates `backend/.env` from the example with a random development secret when needed, installs missing dependencies, checks the API health endpoint, and starts only services that are not already running.

Health check:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health/
```

### Isolated test instance

Browser verification runs against a **separate instance**, not the live app. It shares no port, no database and no session secret with the one above, so a test run cannot write to real attendance:

| | Live | Isolated test instance |
| --- | --- | --- |
| MongoDB | `127.0.0.1:27017` | `127.0.0.1:27019` |
| Database | `university_attendance` | `university_attendance_e2e_test` |
| API | `8000` | `8100` |
| UI | `5173` | `5174` |

Start it with:

```powershell
powershell -ExecutionPolicy Bypass -File .\start-e2e.ps1
```

This starts MongoDB, seeds the fixtures, and launches the API and UI. It **never reads or edits `backend/.env`**: every setting is exported into the child processes only, and a process variable outranks the `.env` file, so the live configuration and the live backend are left exactly as they were. The launcher also refuses to start if the database is not marked as a test database, or if any port would collide with a live one.

The instance runs with a **strict geofence**: `LOCATION_FENCE_SLACK_METERS=0`, so the limit is `radius + 0` and a "150 m" venue accepts exactly 150 m rather than the shipped default's 175 m. Max accuracy is 100 m, one-shot fix age is 120 s (2 minutes), and **continuous-tracking freshness is a separate, stricter 30 s** (`ATTENDANCE_MAX_OBSERVATION_AGE_SECONDS`). All four are set explicitly and printed at startup, and the effective location values are published on `/api/v1/health/` so a run confirms the configuration instead of assuming it:

```powershell
Invoke-RestMethod http://127.0.0.1:8100/api/v1/health/
```

Then run the browser suite from `frontend\`:

```powershell
npm run test:e2e
```

### HTTPS for the isolated instance

Geolocation requires a secure context on a real phone, and `localhost` is the only plain-HTTP origin a browser treats as secure. To test from an iPhone the isolated UI must be served over HTTPS with a real, trusted certificate.

This is **not run by default** and requires explicit approval, because it installs a CA certificate and (for phone testing) exposes a port beyond loopback. See [`docs/ISOLATED-HTTPS-TEST.md`](docs/ISOLATED-HTTPS-TEST.md) for the full procedure, the mkcert trust inventory, the exact PC and iPhone install/removal steps, and the firewall findings. In short:

```powershell
# dedicated test config; it loads the certificate with readFileSync and refuses
# to start if the files are missing or are not real PEM data
cd frontend
npx vite --config vite.test.config.ts
```

The run is verified by `backend/scripts/verify-https-frontend.mjs`, which keeps certificate verification **on** and checks a real password login, the session cookie, authenticated requests, a refresh and a logout. `curl -k` is not a substitute: it disables verification, so it reports HTTP 200 against a certificate nothing trusts, and it sends no cookies, so it cannot show that a login session works.

## Tests and builds

Backend integration tests **require** an explicit `TEST_MONGODB_URI` pointing at an approved throwaway database on an isolated port. There is deliberately **no default**: the suite calls `dropDatabase()`, so an unset variable used to point it at the live MongoDB on port 27017. The guard in `tests/support/testDatabaseGuard.js` refuses to start — before connecting to anything — if the variable is unset, malformed, on the live port, or names the live or E2E-fixture database. The only approved names are `university_attendance_test` and `university_attendance_unit_test_tmp`.

```powershell
cd backend
$env:TEST_MONGODB_URI = "mongodb://127.0.0.1:27019/university_attendance_test"
npm test
```

The tests cover invalid/valid login, lockout, CSRF/origin rejection, session restoration/logout, role isolation, protected profiles, event CRUD and visibility, idempotent registration, QR/RFID scanning, simultaneous duplicate scans, feedback, faculty assignment scope, personal/admin PDFs, certificate ownership, administrator CRUD, legacy browser archival, and persistence across a MongoDB reconnect.

`tests/googleAuth.test.js` adds 22 more: password login still works, CSRF covers the Google routes, linked identities keep their role, new identities register as passwordless students, profile completion cannot be bypassed, a browser-supplied role is rejected, matching emails never merge, deactivated accounts stay blocked, Google-only accounts reject password login, malformed / wrong-audience / wrong-issuer / expired / unverified-email / missing-subject credentials are rejected, the nonce must match and cannot be replayed, simultaneous registrations create one account, sessions survive refresh and logout invalidates them, linking refuses an already-owned subject and never overwrites the account email, unauthenticated linking is refused, a missing client id yields a clean unavailable state, the approved Workspace domain list is enforced against the verified `hd` claim, the decision comes from that claim rather than the email suffix, selecting Faculty cannot sign into a Student account (and no role is changed), a matching or invented selection behaves correctly, and a new identity chosen on the Faculty screen still registers as a Student.

Frontend checks:

```powershell
cd frontend
npm run lint
npm run build
```

The converted Express suite passes **43/43** against MongoDB (21 pre-existing plus 22 Google). The archived Django suite in `legacy/django/events/tests.py` contains 21 tests, so the original coverage was ported test-for-test. The Django suite itself was **not** re-executed during the conversion, because Django is not installed in this environment; parity was confirmed by test count and by behaviour observed through the live API. The production frontend build and ESLint complete successfully; Vite reports only its existing large-chunk advisory.

The Google tests substitute the token verifier through a single test-only seam, so they exercise this project's audience, issuer, expiry, verified-email, nonce and account-linking rules deterministically. Reaching Google's real endpoints, and a real popup in a browser, requires your own OAuth client id and is not covered by the automated run.

## API

The current stable API is versioned under `/api/v1/`. Every API response carries
`X-API-Version`. The old `/api/` paths remain available as a deprecated alias
and return `Deprecation: true` plus a `Link` header to the v1 equivalent. New
clients should use `/api/v1/`.

The frontend uses `VITE_API_ROOT` when set and otherwise defaults to `/api/v1`.
See [docs/api-versioning.md](./docs/api-versioning.md) for the compatibility
contract, how to add a version, the deprecation policy, and the frozen OAuth
callback paths.

- `GET /api/v1/health/`
- `GET /api/v1/versions/`
- `GET /api/v1/auth/csrf/`
- `POST /api/v1/auth/login/`, `POST /api/v1/auth/logout/`, `GET /api/v1/auth/me/`
- `GET/PATCH /api/v1/profile/`
- `GET /api/v1/events/`, `GET /api/v1/events/<id>/`
- `GET /api/v1/events/managed/`
- `POST /api/v1/events/<id>/registrations/`
- `POST /api/v1/events/<id>/check-in-code/`
- `POST /api/v1/attendance/scan/`, `GET /api/v1/attendance/me/`
- `GET /api/v1/events/<id>/attendance/`
- `POST /api/v1/events/<id>/feedback/`
- `GET /api/v1/reports/me.pdf`
- `GET /api/v1/reports/events/<id>.pdf`
- `GET /api/v1/certificates/<id>/download/`
- `GET/POST /api/v1/admin/events/`, `PATCH /api/v1/admin/events/<id>/`, `POST /api/v1/admin/events/<id>/cancel/`
- `GET /api/v1/admin/state/`
- `POST/PATCH/DELETE /api/v1/admin/users/`
- `POST/PATCH/DELETE /api/v1/admin/attendance/`
- `POST/DELETE /api/v1/admin/forms/`
- `POST /api/v1/admin/import-legacy-browser/`

## Google sign-in

Sign-in supports both the existing ID/password form and **Continue with Google**, using the Google Identity Services popup flow. Password accounts are unaffected.

### The two-step journey

1. **`/login` — Choose your account type.** A split screen: branding and welcome on the left, the account choices on the right. **Student** and **Faculty** are the primary choices, and **Administrator** stays available as a secondary option. Employee and Alumni are deliberately absent, because they are not roles in this system.
2. **`/login/student`, `/login/faculty`, `/login/administrator` — Sign in.** A white card with the existing email/username and password form, password visibility, the Sign In / Create Account tabs, an *or continue with* divider, and the official Google button next to *"Use your institutional Google account."* A **Back to account selection** link returns to step 1.

The account type chosen in step 1 **only chooses which screen you see**. It is never sent as a role, never written to the database, and never grants a permission. What actually opens is always decided by the stored profile role, exactly as before this change.

| Situation | Result |
| --- | --- |
| Google identity already linked, role matches the screen | Signed in directly |
| Google identity already linked, role differs from the screen | **409 `role_mismatch`**, the role is left untouched, and the UI offers a link to the correct sign-in |
| New identity, any screen | Short *Complete Your Profile* step, created as **Student** |
| Domain not on `GOOGLE_ALLOWED_HOSTED_DOMAINS`, or a personal Gmail account | **403 `google_domain_not_allowed`** with a clear message |

Google domain membership alone never proves faculty or administrator status. A mismatch is explained, never resolved by changing the stored role, and Administrator accounts stay pre-authorized.

### How it works

1. The sign-in card asks the backend for a client id and a single-use nonce (`GET /api/v1/auth/google/config/`, then `POST /api/v1/auth/google/session/`). Both live in the HttpOnly session cookie.
2. Google's official button opens the account chooser in a popup. Google returns an **ID token**; no authorization-code exchange and **no client secret** are involved, and the application never sees a Google password.
3. The ID token is posted to `POST /api/v1/auth/google/`. The backend verifies it with Google's official `google-auth-library` and re-checks the signature, audience, issuer, expiry and `email_verified`, then matches the `nonce` that ties the credential to the browser session that started the flow.
4. The account is identified by Google's stable `sub` value.

### Account rules

| Situation | Result |
| --- | --- |
| `sub` already linked to an active account | Signs in, preserving role and records |
| `sub` linked to a deactivated account | **Blocked** |
| No link, but the email matches an account | **Refused (409).** No silent merge. Sign in with the existing password, then link Google |
| New identity | Short *Complete Your Profile* step |
| Two simultaneous registrations for one `sub` | One account, via a unique partial index |

New accounts are created as **Student** with **no password at all**. A browser-supplied `role` is rejected outright, so nobody can self-assign Faculty or Administrator. Google-only accounts cannot sign in with a password, and that attempt fails with the same generic message used for any wrong password.

Linking an identity to an account you are already signed in to is `POST /api/v1/auth/google/link/`. It never overwrites the account's own email, and a `sub` already owned by another account is refused.

### Set up Google Cloud

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or pick a project.
2. Configure the OAuth consent screen: app name, support email, and the **test audience** (add your own Google address while the app is in *Testing*; the consent warning is expected and harmless for a Web client ID token flow).
3. Create credentials → **OAuth client ID** → application type **Web application**.
4. Under *Authorized JavaScript origins*, add every origin the frontend is served from. Register the exact host, including the port, with no trailing slash and no path:
   - `http://localhost:5173` (the Vite dev server, fixed by `strictPort` in `vite.config.ts`)
   - `http://127.0.0.1:5173`
   - your production origin, e.g. `https://attendance.cot.edu`
5. Copy the client id. It looks like `1234567890-abc.apps.googleusercontent.com`.
6. Configure three independent Web application OAuth clients: Google Sign-in, Google Drive, and Google Calendar. Add the frontend hosts under *Authorized JavaScript origins* for the Sign-in client. Register `http://localhost:8000/api/auth/google/drive/callback/` only on the Drive client and `http://localhost:8000/api/auth/google/calendar/callback/` only on the Calendar client. For production, use the matching deployed backend origin and callback path for each provider.
7. Enable **Google Drive API** on the Drive client’s project and **Google Calendar API** on the Calendar client’s project.

Google Sign-in uses the existing Google Identity Services popup and has no OAuth redirect callback. For a real sign-in check, add the authorized frontend origin, configure the OAuth consent screen's audience and support details, and add the test account under *Test users* while the app is in Testing. Publish and complete any required Google verification before allowing external users. A real user authorization is still required; client configuration alone cannot verify sign-in.

### Environment variables

Backend — `backend/.env`:

```dotenv
CUSTOM_GOOGLE_CLIENT_ID=<google-sign-in-web-client-id>.apps.googleusercontent.com
GOOGLE_DRIVE_CLIENT_ID=<google-drive-web-client-id>.apps.googleusercontent.com
GOOGLE_DRIVE_CLIENT_SECRET=<google-drive-backend-only-client-secret>
GOOGLE_DRIVE_REDIRECT_URI=http://localhost:8000/api/auth/google/drive/callback/
GOOGLE_CALENDAR_CLIENT_ID=<google-calendar-web-client-id>.apps.googleusercontent.com
GOOGLE_CALENDAR_CLIENT_SECRET=<google-calendar-backend-only-client-secret>
GOOGLE_CALENDAR_REDIRECT_URI=http://localhost:8000/api/auth/google/calendar/callback/
GOOGLE_ALLOWED_ISSUERS=accounts.google.com,https://accounts.google.com
GOOGLE_CLOCK_SKEW_SECONDS=60
# Required before going live. Ask your institution's Workspace administrator for
# the exact domain(s); do not guess them.
GOOGLE_ALLOWED_HOSTED_DOMAINS=<approved-workspace-domain>
```

Google Sign-in uses the Google Identity Services ID-token flow and `CUSTOM_GOOGLE_CLIENT_ID`; it does not use a client secret or OAuth redirect callback. `CUSTOM_GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`, and the old shared `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` values are not used by the current flows. The sign-in bootstrap response exposes only the Sign-in client ID needed for the popup; protected Admin Settings separately loads each integration's ID into its masked field.

Administrator Settings provides separate masked Client ID fields for Google Sign-in, Drive, and Calendar. Each saved override is scoped to one provider; **Reset to .env default** restores only that provider's corresponding environment value. Drive and Calendar each have a write-only client secret field: secrets are encrypted at rest using `EVENT_QR_ENCRYPTION_KEY`, and the `GOOGLE_DRIVE_CLIENT_SECRET` / `GOOGLE_CALENDAR_CLIENT_SECRET` environment values remain fallbacks. Removing a saved secret restores that provider's environment fallback. Saving a secret requires `EVENT_QR_ENCRYPTION_KEY` to be at least 32 characters; after rotating that key, re-enter any saved Drive, Calendar, and reCAPTCHA secrets in Admin Settings. Admin Settings can check the active Drive/Calendar client ID and secret pair with Google without restarting the backend. After changing either credential, verify the pair and reconnect the Admin authorization: Google ties saved authorizations to the OAuth client, so an authorization issued for the previous client must be re-established.

#### Google Drive attendance report uploads

The Admin Settings card can enable private uploads of the existing Student and Faculty attendance PDFs to the Google Drive account authorized by the current Admin. The existing PDF preview and download actions remain unchanged. Drive files are created without sharing permissions, and repeated saves of the same report return the existing file instead of creating another. **Reset / Disconnect** disables Drive uploads and removes only the current Admin's stored Drive authorization; it does not affect Calendar authorization. API Health reports Drive as **PENDING** until an Admin connects it, then performs a metadata-only check of app-created reports; missing or revoked authorization is reported as pending or expired, not valid.

Use the Google Drive OAuth Web client and its matching `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` fallback, and `GOOGLE_DRIVE_REDIRECT_URI`. The matching secret can instead be set write-only in Admin Settings and is applied without a backend restart. After changing the Client ID or secret, check the pair in Admin Settings and reconnect the Admin's Drive authorization; existing refresh tokens belong to the OAuth client that issued them. Register the exact full `GOOGLE_DRIVE_REDIRECT_URI` under **Authorized redirect URIs** on the Web client whose ID is in use, including scheme, host, port, path, and trailing slash. The local example is `http://localhost:8000/api/auth/google/drive/callback/`. A `redirect_uri_mismatch` must be fixed in the Google Cloud Console; adding a user as a test user or changing the app's account policy does not fix a URI mismatch. Enable the **Google Drive API** and request only `https://www.googleapis.com/auth/drive.file`.

#### Google Calendar event synchronization

Use the separate Google Calendar OAuth Web client and its matching `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` fallback, and `GOOGLE_CALENDAR_REDIRECT_URI`. The matching secret can instead be set write-only in Admin Settings and is applied without a backend restart. After changing the Client ID or secret, check the pair and reconnect the Admin authorization; Calendar refresh tokens remain tied to the client that issued them. Register the exact redirect URI on that client. Enable the **Google Calendar API** and request only `https://www.googleapis.com/auth/calendar.events`; its Admin-specific encrypted refresh token remains separate from Drive's.

Drive and Calendar callbacks are handled by the same state-aware server flow at separate routes: `/api/auth/google/drive/callback/` and `/api/auth/google/calendar/callback/`. The session state binds each callback to its initiating provider, and each redirect must be registered on that provider’s own OAuth client. The Admin Settings status reports configuration and authorization separately without exposing client secrets.

Never put either server-side provider secret in frontend configuration. The write-only Admin Settings fields store Drive and Calendar secrets encrypted; neither is returned by settings APIs or shown in audit logs. After changing backend environment values, restart the backend to load them.

Set `GOOGLE_CALENDAR_ID` to the ID of the institution's shared Google Calendar. The Admin account authorized by the app must have permission to create and edit events on that calendar. In Google Calendar / Workspace, share the calendar with the intended institutional users or group (for example, the `@buksu.edu.ph` domain); include separately managed Student/Faculty domains if applicable, and grant appropriate viewing access. The app does not change Calendar sharing or make events public. Without an explicit Calendar ID, events remain saved in the app and Calendar sync reports that it is not configured rather than writing to an Admin's private primary calendar. Synced events use the event's app start/end times in `Asia/Manila` and include its venue.

Password login uses one Google **reCAPTCHA v2 Checkbox** site key. The Admin-saved site key is active; `VITE_RECAPTCHA_SITE_KEY` in `frontend/.env.local` is used only when there is no Admin override. An Administrator can save the matching write-only secret in Admin Settings; it is encrypted at rest and requires `EVENT_QR_ENCRYPTION_KEY` to be configured in `backend/.env`. The backend-only `RECAPTCHA_SECRET_KEY` value remains the fallback when no Admin secret is saved. Never put the secret in frontend files. Register the site key for every domain serving the login page (for example, `localhost` for local development and the exact production hostnames). When replacing a site key, save its matching secret in Admin Settings or update the backend environment fallback. Secret presence does not prove that the pair is valid; only a successful real login CAPTCHA verification does. Admin Settings can validate the saved/draft key format, while API Health remains pending until a real token verifies the pair. Rotating `EVENT_QR_ENCRYPTION_KEY` makes the saved secret unreadable, so re-enter it in Admin Settings after rotating the key. The Leaflet venue map picker does not require a client ID or API key.

Admin Settings shows Sign-in, Calendar, and Drive configuration/readiness separately. Credential configuration does not mean authorization is verified: Sign-in stays **PENDING** until a real ID-token flow succeeds, and Calendar/Drive each require their own Admin authorization and provider check. Changing the Sign-in setting does not alter either integration’s credentials. Google OAuth secrets are write-only and never returned by the API or shown in audit logs. The reCAPTCHA site and secret keys and Firebase browser configuration use password-style fields; the reCAPTCHA secret is write-only and is never returned by the API. API Health reports reCAPTCHA as **PENDING** until a real login token verifies the site-key/secret pair; a secret merely being present is not proof of validity. After saving a key/configuration, Settings runs the matching API Health check and shows its provider result. The tile-provider key is encrypted at rest but is not used by the current OpenStreetMap tile source, so no provider validation is available for it.

Reset actions are scoped: each Google Client ID field resets only its own override to its corresponding environment default. reCAPTCHA reset removes the Admin site-key override and restores the frontend `VITE_RECAPTCHA_SITE_KEY` default without changing whether CAPTCHA is enabled; **Remove saved secret** separately deletes the encrypted Admin secret and restores the backend `RECAPTCHA_SECRET_KEY` fallback. Venue map picker reset hides the picker and deletes its unused tile-provider key (there is no configured environment default). Firebase web-configuration reset deletes only its Admin override and restores the frontend `VITE_FIREBASE_*` defaults; the separate Firebase Cloud Messaging reset only disables announcement delivery and preserves browser registrations/configuration. Calendar reset restores its default enabled state without changing its Client ID or authorization. Drive reset disables uploads and removes only the current Admin's Drive authorization; it does not change Calendar. Existing Drive/Calendar authorizations whose originating OAuth client cannot be confirmed are marked for reconnection and their encrypted tokens are retained until reconnection or an explicit disconnect. Each reset refreshes the applicable provider health result.

#### Firebase Cloud Messaging browser notifications

FCM sends a browser push notification to opted-in Students and Faculty when an Admin publishes an announcement. The announcement remains available in the app if push delivery is unconfigured or unavailable. Push requires HTTPS in production (localhost is allowed for development).

1. Create or select one Firebase project, register the Web app in that project, enable Cloud Messaging, and generate a Web Push certificate key pair (VAPID key). Enable **Firebase Cloud Messaging API** in the matching Google Cloud project.
2. Copy the Web app’s public values into `frontend/.env.local` using the `VITE_FIREBASE_*` names in `frontend/.env.example`, and set `VITE_FIREBASE_VAPID_KEY` to the public VAPID key. Rebuild/restart the frontend after changing these values.
3. Create a Firebase service account in that same project and grant it Firebase Cloud Messaging send permission (for example, **Firebase Cloud Messaging API Admin**). Put its JSON credentials in the backend-only environment variable `FIREBASE_SERVICE_ACCOUNT_JSON` as one-line JSON; keep this credential private and never commit it. The service-account `project_id` must match the Web config `projectId`; Admin Settings reports only whether they match.
4. Set `FCM_TOKEN_ENCRYPTION_KEY` in the backend to a separate random value of at least 32 characters. For example, generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Keep it backend-only; never enter it in Admin Settings or frontend configuration. Restart the backend.
5. In Admin **Settings → Firebase Cloud Messaging**, enable the integration. It is disabled by default; the toggle is unavailable until the backend credentials are configured.
6. Students and Faculty can opt in or out from their **Announcements** page. Browser tokens are encrypted at rest; announcement delivery is limited to the selected audience. Disabling FCM from Settings pauses delivery without deleting registrations.

API Health authenticates the configured service account and sends an FCM `validate_only` request addressed to a synthetic topic; this validates the FCM endpoint without delivering a notification or using any device token. If the project is not found, confirm the Web config and service account are from the same Firebase project, that it is an active Firebase project, and that **Firebase Cloud Messaging API** is enabled there. Health diagnostics never show project identifiers, service-account fields, access tokens, or provider error bodies.

#### Google access policy (`GOOGLE_ACCESS_POLICY`)

One explicit value chooses who may sign in. It is **never** inferred from whether a domain list happens to be empty, so `open` can only ever be reached deliberately.

| `GOOGLE_ACCESS_POLICY` | Who may sign in | Notes |
| --- | --- | --- |
| `off` (default) | Nobody | Google sign-in unavailable; password sign-in still works |
| `open` | Any valid, verified Google account | New accounts are activated as **Student** immediately. Identity only: never checked against a school roster, and never granted Faculty or Administrator |
| `institutional` | Accounts whose verified `hd` claim is on `GOOGLE_ALLOWED_HOSTED_DOMAINS` | Startup **fails** if that list is empty, rather than silently behaving like `open` |
| `development_test` | Only the addresses in `GOOGLE_DEV_TEST_EMAILS` | Refused at startup when `NODE_ENV=production` |

Whatever the policy, the ID token is verified on the server by `google-auth-library`: RSA signature against Google's published keys, `aud` against this application's own client id, `iss` against the accepted issuers, `exp` with a small clock-skew allowance, and then an explicit `email_verified` check. Nothing the browser sends takes part in any of it.

**Google proves identity, never eligibility.** A verified account is not thereby a student or a faculty member. Completing the required profile **is** the registration step, so a new self-registration is created as an active **Student** and goes straight to the dashboard. This is not a bypass of authentication: the credential was already verified above, the role is forced to Student on the server, a browser-supplied `role` is rejected outright, and the account still passes `requireAuthentication` and CSRF on every request. Faculty and Administrator remain administrator-assigned only.

Automatic activation never clears an administrative restriction. An account an administrator has blocked (`rejected`), deactivated (`isActive: false`), or one left `pending` by the previous manual-approval policy still reaches no attendance feature: `requireApprovedAccount` blocks events, scanning, history, reports and every administrator API for them, and no code path sets those states automatically.

#### Institutional domains (`GOOGLE_ALLOWED_HOSTED_DOMAINS`)

Used **only** by the `institutional` policy. It is the approved Google Workspace domain list, comma separated, written exactly as Google's `hd` claim reports it (`youruniversity.edu`; a leading `@` and any casing are normalised away).

The check runs **server-side against the verified `hd` claim** from the ID token, after `google-auth-library` has already validated the signature. It deliberately does **not** use the email address suffix, and it does not trust anything the browser sends. Personal Gmail accounts carry no `hd` claim at all and are refused with a clear message.

`GET /api/v1/auth/google/config/` reports the `mode` and the `policy` actually in force, plus `domainRestricted`, `openRegistration`, `developmentTesting` and `schoolApproved`. `schoolApproved` is driven by a separate `GOOGLE_SCHOOL_APPROVED` flag and is **never** inferred from a domain list or from the policy: a working configuration is not a school authorisation.

#### Private development testing (`development_test`)

For local work with named, developer-owned accounts. It is a separate, narrower policy, and selecting `institutional` or `off` makes it irrelevant.

```dotenv
GOOGLE_ACCESS_POLICY=development_test
GOOGLE_DEV_TEST_EMAILS=your.address@gmail.com,second.tester@gmail.com
```

- Off by default. The server **refuses to start** if it is set while `NODE_ENV=production`.
- Only the addresses listed there may sign in, compared **exactly** after trimming and case-folding. There is no wildcard, suffix or domain matching, so a listed account cannot be extended to `someone+extra@` or `...@evil.example`.
- The list is never returned by the configuration endpoint.
- An **empty** list fails closed: the mode reports `unavailable` and nothing is accepted.
- The interface is labelled *"Development testing only — not school-approved."*

> This is a testing tool, not an approval. It must run only on a local machine, against a separate test database, with no public exposure. A hosted domain observed from a test account is technical evidence only; it does not become an allowlist entry and is not proof of school authorisation.

### If Google is not configured

`GET /api/v1/auth/google/config/` reports `enabled: false` and `mode: "unavailable"`, and the card shows *"Google sign-in is not available on this server yet"* above a working ID/password form. No existing sign-in path is lost.

### New API endpoints

- `GET /api/v1/auth/google/config/`
- `POST /api/v1/auth/google/session/`
- `POST /api/v1/auth/google/`
- `POST /api/v1/auth/google/complete-profile/`
- `POST /api/v1/auth/google/link/`

All unsafe routes sit behind the existing CSRF middleware and trusted-origin check.

### Browser headers

`backend/src/app.js` allows only `https://accounts.google.com` in the CSP for `script-src`, `frame-src` and `connect-src`, plus Google avatar hosts in `img-src`, and sets `Cross-Origin-Opener-Policy: same-origin-allow-popups` so the popup can return to this page. Nothing else was relaxed. **If you serve the built frontend from a host you control, give it the same CSP** — Vite's dev server does not set one:

```text
script-src 'self' https://accounts.google.com;
frame-src 'self' https://accounts.google.com;
connect-src 'self' https://accounts.google.com https://*.googleapis.com;
img-src 'self' data: blob: https://*.googleusercontent.com;
```

## Data model and constraints

MongoDB collections represent users, profiles, events, event registrations, attendance, feedback, certificates, short-lived attendance codes, evaluation forms/responses, revoked identifiers, login throttles, migration audit records, and archived browser snapshots.

Unique indexes enforce:

- normalized account ID, username, and card identifier;
- one registration per user and event;
- one attendance row per user and event, including concurrent requests;
- one feedback response per user and event;
- one certificate per student and event, plus unique certificate reference;
- unique active check-in token hashes;
- one account per Google `sub`, via a **partial** unique index so password-only accounts are unaffected.

The event workflow still uses the QR format `COT-EVENT:<event UUID>:<secret>`. Password hashes imported from Django remain `pbkdf2_sha256` values and are verified in Node.js; no plaintext conversion is performed.

## Security

- Roles are loaded from MongoDB on each authenticated request; the browser cannot supply its own role or user ID.
- Passwords are never returned by administrator APIs.
- Unsafe requests require a session-bound CSRF token and an allowed `Origin` when supplied.
- Login failures are persisted and throttled by IP plus identifier.
- Event audience, registration, check-in window/method, card ownership, faculty assignment, and duplicate attendance are validated on the server.
- Personal reports, history, and certificates have no user-selection parameter and are owner-scoped.
- Helmet headers, MongoDB session storage, HttpOnly cookies, and production HTTPS cookie support are enabled.

## Database backups

Take a backup **before** any migration or schema change. Backups go to `backend/backups/`, which is ignored by Git.

```powershell
cd backend
npm run backup                 # backend/backups/mongodb.<timestamp>/
npm run backup -- before-v2    # optional label
```

Every collection is written as Extended JSON, which preserves BSON types (dates, decimals, binary) so a restore does not degrade values. A `manifest.json` records the document count and a SHA-256 per collection.

Restore:

```powershell
# Safe default: inserts only documents whose _id is missing, so live records are
# never overwritten.
npm run restore -- backend/backups/mongodb.<timestamp>

# Destructive: replaces each collection wholesale. Use deliberately.
npm run restore -- backend/backups/mongodb.<timestamp> --replace
```

These scripts use the MongoDB driver directly, which is already a project dependency, so `mongodump` and `mongoexport` are **not** required.

### Change history for this database

| When | Change | Backup taken first? |
| --- | --- | --- |
| 2026-09-25 | SQLite → MongoDB migration | Yes, `backups/db.pre-mongodb.*.sqlite3` plus the untouched `legacy/django/db.sqlite3` |
| 2026-09-25 | Demo seed (`DEMO_*`, `dataSource: "demo"`) | n/a, additive and separate from migrated data |
| 2026-09-26 | Google sign-in schema (additive fields + `unique_google_sub` partial index) | **No.** Backed up afterwards to `backups/mongodb-post-google-schema-change.2026-09-26T11-55-05Z` |

The Google change was additive and was verified non-destructive after the fact: the original SQLite source still matched every migrated user record, so no data was lost. Only one **demo** document (`DEMO_STU001`) was rewritten, by ordinary sign-in, which added the new defaulted fields; its password hash and role were unchanged. The authoritative pre-change copy of the original data is `legacy/django/db.sqlite3` and the `db.pre-mongodb.*` backups, both of which predate the Google work.

### What the Google change does and does not touch

- Adds `googleSub`, `googleEmail`, `googleEmailNormalized`, `googlePictureUrl`, `googleLinkedAt`, `authProviders`, `profileCompleted` to `users`. Mongoose does not backfill defaults, so existing documents keep their original shape; the new fields simply appear on the next write.
- Relaxes `passwordHash` from required to optional. Existing hashes are untouched and still verify as `pbkdf2_sha256`.
- Adds the `unique_google_sub` **partial** unique index. It only applies where `googleSub` is a string, so every password-only account stays valid.
- **Never** drops or renames a collection, and **never** merges accounts by matching email. An unlinked Google identity whose email matches an existing account is refused with a 409 and must be linked through an existing sign-in.

## Recovery and known non-runtime warnings

The original Django source, original SQLite database, pre-migration backup, and Git history are retained. Migration failures leave the SQLite source untouched and create a backup before any MongoDB write.

The Vite build emits an advisory about a JavaScript chunk larger than 500 kB; this is not a build failure and existed independently of the backend conversion.

The frontend diff against commit `f7eb4ba` touches only the data layer and dev configuration: `src/data/eventApi.ts`, `src/data/adminStore.ts`, `src/pages/admin/Workspace.tsx`, `vite.config.ts`, and the READMEs. No component, layout, route, branding, or CSS file was modified, so the rendered design, navigation, and responsive behaviour are unchanged by construction. This is a source-level guarantee; a pixel-level screenshot comparison at desktop and mobile widths was not run in this environment, so the original and converted UIs have not been diffed screenshot-to-screenshot.
