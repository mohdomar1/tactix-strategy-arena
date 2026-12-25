# TACTIX v1.3.0 - Cloud Persistence and Public Launch

## Features

- Optional Turso/libSQL cloud database backend.
- Preserved standalone SQLite operation.
- Persistent account authentication and sessions.
- Cross-browser training progress synchronization.
- Persistent multiplayer matches, spectators and match history.
- Automatic versioned database migrations.
- Separate staging and production databases.
- Public HTTPS deployment from the main branch.

## Live website

https://tactixgg.onrender.com

## Cloud integration verification

The integrated cloud source completed:

- 511 automated tests.
- 18 browser regression groups.
- Windows and Linux CI verification.
- 10/10 live browser checks.
- 10/10 live authentication checks.
- 11/11 live multiplayer checks.
- 10/10 hosted restart persistence checks.
- 10/10 mobile responsiveness checks, using browser emulation.
- 6/6 post-merge smoke checks.

Production database initialization verified all three migrations and thirteen
tables. Account registration and training writes were confirmed directly
against the production database.

Staging and clean production SQLite backups passed integrity checks.
SHA-256 checksums were generated.

## Final v1.3.0 Windows regression verification

- Verification date: 26 December 2026.
- Node.js: 24.15.0.
- npm: 11.12.1.
- TypeScript: passed.
- ESLint: passed.
- Production build: passed.
- Automated tests: 511/511 passed, zero failed or skipped.
- Browser regression groups: 18/18 passed.
- npm audit: zero reported vulnerabilities at verification time.
- Existing gameplay and standalone SQLite compatibility preserved.

ESLint 9.39.1 emitted a deprecation warning. Updating it is deferred
to a separate maintenance change.

## Performance observations

A lightweight warm-instance test returned 10/10 successful HTTP requests,
with an average response time of approximately 213 ms. This is not a load
test, browser rendering benchmark or cold-start benchmark.

## Security observations

Unauthenticated training and history requests were rejected. Tested private
file paths were inaccessible. Secure and HttpOnly cookie flags, SameSite=Lax
and the cookie path were observed. One cookie-domain check remained
unconfirmed. The tested cross-origin training modification was rejected.

These checks are not a comprehensive security audit.

## Deployment limitations

- Free hosting can sleep and introduce cold-start delays.
- Free-tier usage quotas and resource limitations apply.
- Concurrent player capacity has not been established.
- Reverse proxy rate-limiting behavior requires further evaluation.
- SSE and match event notifications use a single server process.
- A full database restoration rehearsal remains pending.
- Container runtime acceptance remains pending.
- Release-branch and merged-main CI must pass before tagging.

The public service is a hosted personal project, not a guaranteed-availability
production service.
