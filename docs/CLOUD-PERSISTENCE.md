# TACTIX - Cloud Persistence

TACTIX v1.3.0 includes optional remote Turso/libSQL persistence for the standalone Node server. It does not change game rules,
browser storage formats, training import controls, or the hosted Sites adapter.

## Local (default)

Run Node 24.12+ and npm ci, npm run build, npm start. Use DATABASE_BACKEND=sqlite
(or omit it), and DATABASE_PATH=data/tactix.sqlite. The local account store
continues to use the same existing database and migration ledger.

## Cloud deployment

Create a **new, empty** Turso database on the Free plan. Keep the database URL
and read/write token private. Do not add the token to Git, client files, chat,
or a release archive. Configure these only as server-side environment variables:

| Variable | Value |
| --- | --- |
| DATABASE_BACKEND | turso |
| TURSO_DATABASE_URL | libsql://your-database-host |
| TURSO_AUTH_TOKEN | your secret read/write database token |
| HOST | 0.0.0.0 |
| PUBLIC_ORIGIN | actual HTTPS service URL, without path or query |
| NODE_ENV | production |

Render supplies PORT; do not override it unless required. The code accepts its
RENDER_EXTERNAL_URL as the HTTPS origin when PUBLIC_ORIGIN is empty. The server
uses TLS over HTTPS for the libSQL connection. It performs the same three
versioned migrations before serving requests. Cloud startup errors do not
silently switch to a local database.

For a Render Node Web Service use npm ci --include=dev && npm run build for Build Command
and npm start for Start Command. Select the main branch for the public service,
use a separate staging database for testing, and configure secrets only in
the service dashboard. The verified deployment uses the Free instance type. No local Docker or WSL is needed. Set health check path /auth/info
if desired (this checks HTTP availability, not continuous database readiness).

This is a separate database and new accounts are required unless a carefully
planned, authorized migration of existing accounts and game records is
performed. No local account database is uploaded by these changes.

## Acceptance gates

- Run npm ci, npm run typecheck, npm run lint, npm test, npm audit.
- Run the browser suite against local temporary SQLite with
  python tests/browser/training_manager.py. It explicitly forces local SQLite
  even when cloud environment variables exist.
- Before an internet rollout, use a separate test Turso database, verify
  startup/migrations, registration, login, secure cookies, training sync
  (including account isolation), online multiplayer, spectators, and
  preservation after host restart. Verify failures do not create a silent
  local database. The SDK tests use local libSQL, not a live Turso endpoint.
- Verify Render proxy behavior, rate limits, concurrency and database quotas.
  Shared proxy IPs may share limits; SSE connections and match event
  notifications are single-process. Free hosting can sleep and online game
  sessions may be interrupted. Do not scale to multiple instances without
  further work. Check free quotas for the entire workspace and database
  before deployment. Avoid paid instance types and add-ons.
- Review remote backups and a restore procedure before admitting real users.
- Docker configuration now includes migration files and production
  dependencies, but container runtime acceptance is still pending.

## Public deployment

- Website: https://tactixgg.onrender.com
- Application hosting: Render Free, Singapore.
- Database hosting: Turso/libSQL Free, Singapore.
- Separate staging and production databases.
- Production deployment verified from main.
- Database credentials are configured only on the server.
- Rotate expiring database tokens before their expiration date.
- Maintain private, protected database backups and periodically verify restoration.

See RELEASE-v1.3.0.md for verification evidence and outstanding limitations.
