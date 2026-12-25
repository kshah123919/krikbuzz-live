# Delivery order
1. Foundation (merged) — workspaces, client shell, server configuration, database connection, health contract, tests and builds. Stop for review.
2. Phase 2 (merged) — M2 engine, persisted scorecard and ordered HTTP history. Stop for review.
3. Phase 3 (merged) — M3 WebSocket hub, ordered replay, live scoreboard and 50-client verification. Stop for review.
4. Phase 4 (merged) — M1 fan authentication and server-enforced admin simulation. Stop for review.
5. Phase 5 (merged) — uniquely indexed fan picks per cycle and over, serialized first-ball locking, asynchronous persisted 10/3/0 scoring, pending recovery on restart and leaderboard WebSocket refresh. Verify the single-writer and full-board limits in [the walkthrough](ARCHITECTURE.md#phase-5-walkthrough).
6. Phase 6 (merged) — M5 moderated fan chat and M6 asynchronous commentary and grounded questions. Verify real provider quotas, output quality and pricing with a configured account. See the [walkthrough](ARCHITECTURE.md#phase-6-walkthrough). Stop for approval.
7. Phase 7 (in review) — M7 responsive dashboard, bounded commentary repair, browser integration and local load checks. Verify provider coverage independently and rehearse the walkthrough. Deployment and visibility changes are deferred until approval. Follow the submission dates in REQUIREMENTS.md.
