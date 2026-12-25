# Feature coverage and verification

For the newer source release and current test results, see [RELEASE-CANDIDATE.md](RELEASE-CANDIDATE.md). The following records the original build.

The build was checked on Linux with Node 24.22.3, npm 11.19.1 and TypeScript 5.9.3. Run npm run typecheck, npm run lint and npm test to repeat the checks. TEST_RESULTS.txt contains the test names and counts.

| Area | Status | Coverage and limit |
| --- | --- | --- |
| Board, terminal rules and Positional Control | Implemented and verified | Every redirection, controller versus marking player, instant victory and draws. Fixtures include generated reachable complete games |
| Local, AI and match history | Implemented and verified | Saved games, redo branching, turn-grouped undo, timeouts, rematch, AI worker and legal search choices |
| Rooms and online lifecycle | Implemented and verified | Two independent HTTP accounts, code-based joining, server restart and recovery, clocks, draw, resignation, abandonment, concurrency and rematch |
| Ranked and casual matchmaking | Implemented and verified | Real pairing, cancellation, season standings, rating separation and exactly-once result settlement. A ranked test plays to a legal alignment through control selection |
| Live transport and spectators | Implemented and verified | Real HTTP event stream receives an opponent notification. Tests check read-only access, grant and revocation |
| Training | Implemented and verified | Ten lessons, seven puzzles, a UTC daily rotation, legal position reconstruction and accepted solutions |
| Social, profiles, achievements and replay | Implemented, partly verified | Service integration covers friendship, blocking, reporting, invitations, progression and replay permissions. Full visual coverage of every social flow is pending |
| Responsive layout, keyboard and settings | Implemented, partly verified | Browser arena and tutorial smoke checks. Physical phones, screen readers and native Windows hardware remain untested |
| PWA | Implemented and verified at worker level | Tests exercise precaching, offline lookup and bypassing private requests. Native install prompts and device airplane-mode behavior need device testing |
| Sites Worker and D1 | Built and locally tested | The packaged Worker serves the app and uses its identity/database binding in tests. Live hosted sign-in and migrations require deployment |
| Independent deployment | External configuration required | TLS, a persistent volume and backups. Use STANDALONE.md |
| Territory victory and paid features | Not implemented | Optional territory rule is disabled. No payment service is required |

## Manual acceptance pass

1. Start a local game, make a move, undo, redo and reload. Check the forced destination and move history.
2. Open How to play, pick Choose for your opponent and select the top-left board. Verify that O keeps the next marking turn.
3. In two separate browser profiles, join a private room, refresh one player, decline a draw, resign, then request a rematch from both seats. Review the preserved original result.
4. Watch an active match from a third window using a spectator token, revoke it, and verify that access ends. After completion, replay the marks and destination selections step by step.
5. Test at 360 CSS pixels and desktop width, with keyboard, reduced motion, both themes and enlarged text. Check forced sectors, board ownership and focus rings.
6. Open online once, wait for the service worker, then go offline and reload. Play local, AI and training modes. Restore connectivity before checking account features.
