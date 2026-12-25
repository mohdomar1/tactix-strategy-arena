# TACTIX release candidate — development verification

This source release is based on the supplied TACTIX-Latest-Local.zip, not an earlier autonomous build or a GitHub copy. The release version is 1.2.0. The uploaded archive contained 69 files and the read-only D5 progress manager. No gameplay engine, AI policy, tactical catalog, server game settlement, database schema or migrations were changed.

## Completed changes

- Training Progress Manager: readable lesson/puzzle labels, source-specific reviews, account identity, duplicate eligibility, select/clear/cancel controls, explicit confirmation, verified selective import, local-first status and pending upload retry.
- Explicit interrupted journal recovery: individual entry selection/consent; only unassigned storage receives recovery. Journal cleanup is performed by the existing controller after persistence. An account import remains separate.
- Review invalidation on identity/source changes and collapse, disabled controls during operations, safe text rendering, keyboard focus, responsive scoped styling.
- Route lifecycle: stale community navigation and error responses cannot replace a newer screen; spectator responses are ignored after cancellation; slow preferences responses cannot overwrite an edit from the same settings visit.
- Standalone HTTP: exact JSON authentication media-type handling and anti-framing CSP. The hosted adapter retains its embedding contract and is not modified.
- Build works without the private Sites manifest (standalone and an unbound Worker). Existing manifest is preserved when available. No live Sites deployment was performed.
- GitHub Actions configuration for Windows/Linux typecheck, lint and Node suites, and Linux browser checks. Optional non-root single-process Docker configuration with persistent database path and health check.

## Cross-tab hardening update

- Uses stable origin-scoped Web Locks to serialize short training storage writes (migration, journal staging and cleanup, completion, import, reconciliation and recovery).
- Separate shared completion gate permits concurrent ownership checks while preventing recovery from consuming an actively verified entry. Recovery fails safely as busy, permitting a later explicit retry.
- Training journal-only notifications refresh the manager without restarting identity verification. Other training storage notifications received during recording are deferred until recording exits.
- No storage lock is held across identity/API network calls. Account uploads remain server-bound and idempotent; two tabs may still issue redundant requests. The local merge preserves the union and removes only confirmed pending IDs.
- The supplied Windows-audited dependency versions are retained, with package version metadata updated to 1.2.0. The user reported zero audit findings after updating and successful Windows browser checks for the previous candidate. Windows acceptance and integrated repository verification passed: 482 automated tests, 18 browser regression groups, and zero npm audit findings.

## Verification

Environment: Linux, Node 24.24.0, npm 11.21.3; real headless Chromium via Python Playwright 1.62.0; temporary SQLite, no production credentials.
Baseline: typecheck, lint, build, and 477/477 Node tests passed.
Final test counts and browser output are recorded in TEST_RESULTS_RELEASE.txt.
A separate build without .openai/hosting.json succeeded.
The browser suite uses real local HTTP sessions, localStorage and IndexedDB-independent service-worker caching. It seeds only synthetic test records and uses temporary databases. Original gameplay rules were preserved.

### Reproduce locally (Windows PowerShell)

Extract into a new folder instead of replacing an existing project. In its root:

```powershell
npm ci
npm run typecheck
npm run lint
npm test
npm start
```

Open http://127.0.0.1:3000. If your configured port or database is different, reuse your local .env privately. Keep the original database and browser profile intact (localStorage is tied to the origin).

Optional repeatable browser verification:

```powershell
python -m pip install playwright==1.62.0
python -m playwright install chromium
python tests/browser/training_manager.py
```

The script starts/stops a separate server on a temporary loopback port and never uses the default production database. Use CHROMIUM_PATH for an alternate Chromium executable.

### Optional single-server container

Docker was not available during this verification, so the Dockerfile is supplied for testing, not certified as built here.

```powershell
docker build -t tactix:rc .
docker run --rm --name tactix -p 127.0.0.1:3000:3000 -v tactix-data:/app/data tactix:rc
```

For public hosting, configure PUBLIC_ORIGIN to the external HTTPS origin, terminate TLS at a trusted reverse proxy, keep direct backend access restricted, and disable proxy buffering for SSE. Back up the persistent SQLite volume before updating. Test restore into a separate environment. See STANDALONE.md. The image intentionally excludes the private Sites manifest.

### GitHub

Integration was performed on release/rc2-integration with Windows verification completed before the release commit. Include .github/workflows/ci.yml but never your .env, database, runtime logs, or private Sites manifest. GitHub Actions has not been executed on GitHub yet.

## Remaining acceptance and operating limits

This is a functional release candidate, not an independently audited production certification.

- An original master specification was not supplied with the current archive; the available README and architecture/decision documents define the verified scope. Optional territory victory and paid features are explicitly disabled in the existing design; neither was invented or enabled.
- Live Sites authentication/D1, public TLS, real deployment, backups/restore drill, production load, ongoing dependency vulnerability checks and physical mobile/assistive technology testing remain external checks.
- The standalone app has no email recovery/MFA or moderation administration console. These need product/operations decisions if required for the public audience.
- Training mutations are coordinated between upgraded tabs on the same origin. This requires Web Locks (HTTPS or localhost); unsupported/restricted browsers fail closed for training persistence, not silently to unsafe writes. Close or reload older tabs before exercising the new version. Web Locks do not make multiple localStorage keys an atomic database transaction: crashes after journal staging can require explicit recovery, and closure before staging can lose the current action. Identity verification is a snapshot, not an atomic transaction with cookie changes. Source records remain on device; recovery does not automatically transfer them to an account.
- Training completions are client-reported and do not grant ranked outcomes. For competitive training rewards, server-side validation of tactics would be required.
- No live deployment, Git push or account changes were performed. No real user data or credentials are included.
