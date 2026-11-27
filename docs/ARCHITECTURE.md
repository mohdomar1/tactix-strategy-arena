# From a click to a turn

Suppose X marks cell 2 of sector 4. The browser sends a mark action. The shared engine checks legality and occupancy, applies the mark, closes the small board if appropriate, and checks the large board for victory. If play continues, sector 2 determines where O can play. An open sector forces O there. If X already owns sector 2, X selects an open board and O still places the next mark. A neutral, drawn sector gives O free choice.

For local play, the browser tracks the resulting state and records actions. In AI practice a browser Worker uses the same rules to generate legal candidates. A tutorial reconstructs its starting position by playing legal actions from a blank board. A replay reconstructs an actual match the same way.

For online play the server authenticates the person, finds the corresponding seat, checks the client's expected version, verifies the action, then updates state and events in one database transaction. A finishing transaction also settles XP and ranked results. The browser adopts the returned snapshot. On standalone Node, a server-sent event prompts the opponent to refresh immediately. Periodic snapshots also restore interrupted connections and handle deadlines. Sites Workers use snapshot polling.

## Transport contract

Normal responses are JSON. Errors use an HTTP status and an error string. Mutations use same-origin requests and JSON. Every match action contains a unique id, expected version, and type. Retry the same uncertain action using the same id and payload. A stale version requires a fresh snapshot. Mark adds board and cell. Select adds board alone. Other types are resign, draw_offer, draw_accept, draw_decline, react, rematch, and leave. React includes one allowed reaction string.

| Endpoint | Method | Use |
| --- | --- | --- |
| /auth/info | GET | Identity and supported realtime transport |
| /auth/register, /auth/login, /auth/logout | POST | Standalone account lifecycle |
| /api/me | GET, PATCH | Own profile and preferences |
| /api/rooms, /api/rooms/join | POST | Create room or join by code |
| /api/queue | GET, POST, DELETE | Poll, join with mode and minutes, cancel |
| /api/matches/{id} | GET | Current state, events, clocks and presence |
| /api/matches/{id}/actions | POST | Submit a versioned intent |
| /api/matches/{id}/stream | GET | Standalone SSE event named changed triggers a fresh snapshot |
| /api/matches/{id}/spectators | POST, DELETE | Create/revoke spectator token |
| /api/watch/{token} | GET | Read board and clocks without a seat |
| /api/matches/{id}/share | POST | Create a finished-replay link |
| /api/replays/{token} | GET | Read completed shared replay |
| /api/history | GET | Account match history |
| /api/leaderboard | GET | Season standings. Optional season and friends filters |
| /api/players, /api/friends | GET | Player search and own social state |
| /api/friends | POST | Friend requests, acceptance, blocks and reports |
| /api/training | GET, POST | Training progress IDs |

Internal indexes are 0 through 8. The interface uses A1 through C3 in reading order. Move history displays the sector followed by its cell.
