# TACTIX — Strategy Arena

Every Move Matters. TACTIX is a nine-sector strategy game where the owner of a closed target sector can direct the next player. The opening screen is a playable AI drill built from fourteen legal moves. Choose **New match** to play from an empty board.

## Play Online

**Live website:** https://tactixgg.onrender.com

**Version:** v1.3.0

TACTIX is hosted on Render with Turso/libSQL cloud persistence for accounts,
training progress, online matches and match history.

Local standalone SQLite operation remains supported.

The public service uses free-tier hosting and may experience cold starts
or temporary availability and resource limitations.

## Run on Windows

Install Node.js 24.12 or later in the 24.x series, with npm 10 or 11. Extract the ZIP. In VS Code, open the TACTIX folder that contains package.json. Run in PowerShell:

```powershell
npm.cmd ci
Copy-Item .env.example .env
npm.cmd run build
npm.cmd start
```

Open **http://127.0.0.1:3000**. A single Node process serves the pages and API. First launch creates a SQLite database under data/. Local operation needs no external accounts or keys. Stop the process with Ctrl+C. After editing TypeScript, rebuild and restart. Closing old app tabs allows an updated offline cache to activate.

- **Local game.** Choose New match → Local two-player, select a clock, and start. Tab reaches legal controls, arrow keys move through playable cells, and Enter or Space makes a move.
- **AI and training.** Choose AI practice for four difficulty levels. How to play has ten interactive lessons. Puzzles has seven legal tactical positions and a rotating daily puzzle.
- **Two online players.** Open Account → Register and choose a username and password. Create a private room. Use a second browser profile and a different account to join by code. For play from different computers, both clients must reach the same running server. See docs/STANDALONE.md.
- **Training progress.** Expand Training Progress Manager on any lesson or puzzle. Sign in to selectively copy preserved guest, historical or unassigned records to your account. Review the destination, select records and confirm. Existing completions are skipped; source records remain intact. Imported records are saved locally first, then synchronized; use Sync pending uploads to retry. Interrupted entries can be explicitly recovered to unassigned storage, never directly to an account.
- **Review.** Open Match history after a game ends. Step through the replay and analyze a position. Participants can create a read-only spectator link during a game and share a replay after it ends.
- **Offline.** Open the application once online and allow the service worker to finish installing. Local matches, AI, puzzles and lessons work from the cached app. Browser installation is available where the browser supports it.

## Check the project

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
```

Tests use temporary databases. To understand the project, start with the move walkthrough and API contract in docs/ARCHITECTURE.md. docs/FILE_TREE.md lists every file. docs/DECISIONS.md explains the rules and stack choices. docs/VERIFICATION.md records feature coverage and test limits. docs/STANDALONE.md covers two-browser play, configuration, migrations and deployment.

| Entry point | Responsibility |
| --- | --- |
| shared/engine.ts | Validates actions and applies board closure, control and victory rules |
| shared/ai.ts, shared/training.ts | AI policies and legal tutorial/puzzle traces |
| client/app.ts, client/board.ts | UI, keyboard navigation, effects and controls |
| client/match.ts | Local persistence, undo, online synchronization and workers |
| client/practice.ts, client/community.ts | Training, replays, accounts and multiplayer screens |
| server/service.ts | Authoritative match state and result settlement |
| server/local.mjs, server/sqlite.mjs | Standalone accounts, HTTP, SSE and SQLite |
| server/turso.mjs | Optional remote libSQL persistence and migrations |
| server/worker.mjs | Sites identity and D1 adapter |
| scripts/build.mjs | Browser, offline and hosted build outputs |

## Release and deployment checks

Training persistence uses origin-scoped Web Locks (HTTPS or localhost) to coordinate upgraded browser tabs; close older tabs before updating.

See [v1.3.0 release verification](docs/RELEASE-v1.3.0.md) and [cloud persistence](docs/CLOUD-PERSISTENCE.md) for current deployment details. The [v1.2.0 release record](docs/RELEASE-CANDIDATE.md) is retained for historical reference.
