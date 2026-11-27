# Independent development on Windows

Install Node 24.12+ with npm 10+. Extract the ZIP, open the folder containing package.json in VS Code, and run these commands in PowerShell.

```powershell
node --version
npm --version
npm ci
Copy-Item .env.example .env
npm run typecheck
npm test
npm start
```

`npm test` builds the project. Open `http://127.0.0.1:3000` and use the same hostname each time. After changing source, stop the server with Ctrl+C, run `npm run build`, then `npm start`. No external accounts or API keys are needed. A single Node process serves the webpages and game API. The rules run locally for offline play and on the server for online play.

## Use two accounts

1. Start the app and play a local game or an AI match as a guest.
2. Open a normal browser window and an incognito window or another browser profile. Regular tabs usually share cookies. Register different usernames in the two windows.
3. Create a private room in the first window. Paste its code or invite link into the second window. After X plays, O must play in the corresponding destination sector.
4. Refresh one browser during play and reopen the room if needed. Both players should see the same marks. When a targeted sector already belongs to someone, its owner picks the next sector. Their clock runs during that decision.
5. Finish the match, or resign and confirm. Check both players' history and profiles. To test rated play instead, enter the ranked queue with both accounts and the same time setting.
6. Stop and restart the server. Sessions and online results survive on disk. An expired session requires signing in again.

## Configuration and deployment

| Variable | Default | Use |
| --- | --- | --- |
| HOST | 127.0.0.1 | Set the interface explicitly for a reverse proxy or container. |
| PORT | 3000 | One port for browser files and the API. |
| PUBLIC_ORIGIN | Empty | Use the external HTTPS origin under a proxy. Enables secure cookies. When empty, the local HTTP origin comes from the request hostname. |
| DATABASE_PATH | data/tactix.sqlite | Use a durable writable SQLite path. Configured relative paths resolve from the process working directory. |

For independent hosting, use a single Node server with a persistent disk. Run `npm ci` and `npm run build`, configure the four settings above, and start with `npm start`. Terminate HTTPS at your reverse proxy and restrict direct access to the backend. The server ignores identity and forwarded address headers from network clients. Visitors behind a shared proxy count toward its IP rate limits. Tune limits after testing your expected traffic.

The server applies the game migration from `server/schema.sql` once. Local credentials and sessions have their own versioned migration in `server/sqlite.mjs`. Applied names are recorded in local_migrations. For schema extensions, add a new named local migration and a corresponding hosted migration. For backup, stop the server and copy its data directory. Keep this data and .env out of Git. Guest saves and preferences stay in each browser.

## Authentication

`server/local.mjs` hashes passwords using scrypt with a random salt. A successful login issues a seven-day random HTTP-only session cookie and stores its digest. A new login rotates the current browser's session. Logout revokes that token. Browser mutations use the application's origin. API scripts may send an explicit Origin header or omit Origin and send `X-Tactix-Client: api`. Local registration provides no email recovery or MFA.

Hosted Sites supplies its own authenticated identity. Local login supplies a local identity to the same match service. To integrate another identity provider, replace the authentication adapter and account routes. Retain online validation, clocks, and scoring in the game service. Standalone and hosted accounts and databases are independent.

## Hosted build

The Sites entry point is dist/server/index.js with a D1 binding named DB. The build embeds public assets in the Worker. The project manifest retains the private project's identity. The drizzle folder contains versioned SQL and a migration journal. Use your own project identity for a separate installation. Live hosted sign-in and migrations require an authorized deployment.

Standalone uses authenticated server-sent events at /api/matches/{id}/stream to notify participants of committed actions. Disable reverse-proxy response buffering for that path. The periodic snapshot transport also tracks clocks, presence and reconnection. The SQL migration for spectator links is applied once after the initial game and account schema.
