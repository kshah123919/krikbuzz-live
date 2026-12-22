# Krikbuzz Live architecture

## Runtime

One npm workspace root manages a React SPA and one Node.js modular monolith. Vite compiles TypeScript and Tailwind for the browser. The client currently renders a static development shell.

Node loads root environment settings before Express starts. Zod validates the port, HTTP origin, mode and MongoDB URI format. When configured, Mongoose connects before the listener opens. Connection failure stops startup. Production requires a URI. Local health-only development can omit it. Health indicates HTTP liveness and does not query the database.

Express allows browser access from the configured origin, limits JSON bodies to 32 KiB and returns generic JSON errors. CORS is a browser policy. Future protected routes must verify identity and roles independently.

## Approved boundaries for later phases

- Keep HTTP and native WebSocket (ws) handling in the same server. Authenticate with JWT and bcrypt.
- Buffer incoming events during ordered replay and discard duplicates before switching to live delivery.
- Enforce prediction uniqueness and over locks on the server. Make settlement idempotent.
- Select Gemini or Groq through server configuration. Generate commentary asynchronously. Compute statistics including top scorer deterministically in MongoDB and refuse unsupported questions.

## Phase 2 technical walkthrough

### From startup to one ball

1. After connecting, index.js calls ensureDemo in store.js. Match uses the unique string _id demo and stores the two elevens. An upsert inserts the teams only on first use. Existing names therefore survive restarts.
2. Once Express listens, simulator.js calls tick every 2.5 seconds. A pending promise keeps a slow write from overlapping the next tick. A skipped tick creates no backlog. Shutdown stops the timer and waits for an outstanding write.
3. appendDelivery reads the latest committed Ball or builds an empty scorecard. randomOutcome samples a weighted list. deliver in cricket.js copies the state and returns a delivery and the resulting scorecard. Tests can supply exact outcomes without a clock or database.
4. One insert stores both together. The unique compound index on matchId and seq supports latest-first lookup and ascending history. Two writers attempting the same sequence cannot both succeed. The save waits for majority acknowledgement and journaling before returning the event.
5. app.js serves the current snapshot through listMatches. history uses a strict greater-than filter and hides the internal snapshot. A delivery records the players who faced or bowled it, even when the snapshot already shows the next pair.

### Explaining the scoreboard

- At 3.2 overs the team has faced 20 legal balls. With 30 runs the rate is 30 × 6 / 20 = 9.00. Display zero before the first legal ball. Runs include extras.
- A wide or no-ball adds one extra without completing a legal delivery. The simplified model uses unhit no-balls and single wides. A no-ball counts as a batter delivery and grants a free hit. Wides preserve that protection. The only dismissal simulated is bowled.
- Odd bat runs swap the batters. Completing an over swaps them again, so a single on ball six leaves the same batter facing. Five bowlers rotate in order for up to four overs each. Batting tracks runs, balls, boundaries and dismissals. Bowling tracks legal balls, runs conceded, extras and wickets.
- Ten wickets or 120 legal balls end an innings. Team two needs one more than team one. Even an extra can win the chase. An exhausted chase with equal scores is a tie. The final score remains visible until the next tick starts a new cycle with the same match ID.

### Failure and scale

A rejected insert leaves the previous score intact. After a lost acknowledgement or process restart, reading the latest persisted snapshot resolves whether the write occurred. A cycle resets the scoreboard while seq continues from the previous Ball. Never derive seq from legal deliveries because extras also need unique positions.

Run one simulator process per database. The index prevents duplicate sequences but does not elect a leader across servers. Keeping a scorecard per ball trades extra disk space for atomic writes on standalone MongoDB and fast recovery. At full cadence the demo adds 34,560 documents per day. History is unbounded and currently materialized in memory per request. Use incremental cursors and monitor storage before deployment.
