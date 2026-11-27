# Operational notes

Standalone sessions use random HTTP-only cookies, a stored token digest, seven-day expiration, and Secure cookies when PUBLIC_ORIGIN is HTTPS. Passwords use scrypt with random salts. The standalone server ignores identity headers supplied by clients. The hosted adapter trusts identity headers from the Sites dispatcher and belongs behind that dispatcher.

Match mutations validate caller membership, action type and fields, phase, ownership, action ID and version. Parameterized queries and guarded transaction batches keep settlement consistent. Spectator links grant read-only access. A shared finished replay exposes the recorded game to visitors with its token. Give links only to the intended audience. Private accounts, API data and game events stay outside the offline asset cache. Separate browser profiles are appropriate for shared PCs.

Account data, reports and game history persist until an operator removes them. The device stores up to 100 completed offline games. Set a retention policy, protect backups, and test restoring the database before opening an installation broadly. Configure TLS and a persistent volume for independent hosting. Review player reports in the reports table. There is no moderation console, hosted password recovery for standalone accounts, tournament anti-collusion system, or production load certification.
