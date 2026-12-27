# Krikbuzz Live architecture

## System architecture

```mermaid
flowchart LR
  UI[React dashboard] <-->|HTTPS| API[Express API]
  UI <-->|WSS and cursor| Hub[WebSocket hub]
  API -->|Picks and admin tick| Writer[Match writer]
  Timer[2.5 second timer] --> Writer
  Writer -->|Commit delivery| DB[(MongoDB)]
  Writer -->|After commit| Hub
  DB -->|Ordered replay| Hub
  Writer -->|Async jobs| AI[Priority scheduler]
  API -->|Ask and moderation| AI
  AI <-->|Chat and Ask| Model[Groq]
  AI -.->|Optional commentary and recaps| Gemma[Gemma 4 via Gemini API]
  AI -->|Validated results| DB
  AI -->|After persistence| Hub
  Hub -.->|Optional fan-out| Redis[Redis pub/sub]
  Redis -.-> Gateway[Socket gateway]
  DB -->|Replay| Gateway
  Gateway -.->|WSS| UI
```

The diagram shows dedicated Gemma mode. In Groq-only mode one scheduler serves both workloads. Redis and the gateway are optional. The only path to a new score is a committed writer event. Commentary patches a sequence later and cannot advance the replay cursor.

## Data model and ownership

| Record | Identity and relationship |
| --- | --- |
| Match | Permanent string ID `demo` owns the two immutable lineups across cycles. |
| Ball | Unique match + sequence. Outcome, over coordinates, optional checkpoint and commentary selection form the replay journal. |
| User | Unique normalized email, bcrypt hash and current role. Public views exclude the hash. |
| Prediction | Unique match + cycle + innings + over + user. Settled rows supply leaderboard totals without a second points counter. |
| Chat | Match and user IDs plus display name, accepted text and timestamp. Only persisted messages are broadcast. |
| InningsSummary | One document per match + cycle + innings, with a processing state and rendered highlights. |
| WicketDevice | Stores a unique browser endpoint and subscription keys. The notification cursor prevents duplicate sends. |
| Writer lease | In Redis mode the MongoDB record for the match protects simulation ownership. Redis carries ephemeral events. |

## Failure boundaries and security

- **Database** — A failed insert produces no broadcast. A healthy HTTP process alone cannot certify fresh scores. Check the latest sequence twice.
- **Network** — Validate browser origins on HTTP and upgrades. Authenticate protected writes separately. Recover the public delivery log by cursor and refresh secondary state over HTTP. A saved offline score always shows its age.
- **AI** — Treat model responses as untrusted. Constrained selections sacrifice open-ended prose for verifiable statistics. Failed moderation prevents publication. Missing commentary and recaps remain visibly unavailable. See [measured coverage](./README.md#ai-usage-log).
- **Secrets** — Keep signing keys, provider credentials, Atlas URIs and VAPID private keys server-side. Use TLS and a database-scoped account. Limit proxy trust to the known ingress. Review bearer-token exposure and process-local limits before adding replicas.

## Runtime

One npm workspace root manages a React SPA and one Node.js modular monolith. Vite compiles TypeScript and Tailwind for the browser. The client renders the latest scorecard and recent deliveries.

Node loads root environment settings before Express starts. Zod validates the port, HTTP origin, mode and MongoDB URI format. When configured, Mongoose connects before the listener opens. Connection failure stops startup. Production requires a URI. Local health-only development can omit it. Health indicates HTTP liveness and does not query the database.

Express allows browser access from the configured origin, limits JSON bodies to 32 KiB and returns generic JSON errors. CORS is a browser policy. Protected routes check the signed token and load the current role from MongoDB independently.

## Cricket engine and persistence

### From startup to one ball

1. After connecting, index.js calls ensureDemo in store.js. Match uses the unique string _id demo and stores the two elevens. An upsert inserts the teams only on first use. Existing names therefore survive restarts.
2. Once Express listens, simulator.js calls tick every 2.5 seconds. A pending promise keeps a slow write from overlapping the next tick. A skipped tick creates no backlog. Shutdown stops the timer and waits for an outstanding write.
3. appendDelivery reads the latest committed Ball or builds an empty scorecard. randomOutcome samples a weighted list. deliver in cricket.js copies the state and returns a delivery and the resulting scorecard. Tests can supply exact outcomes without a clock or database.
4. One atomic insert stores the compact event and, once every 64 sequences, a compressed pre-delivery checkpoint. The unique compound index on matchId and seq supports latest-first lookup and ascending history. Two writers attempting the same sequence cannot both succeed. The save waits for majority acknowledgement and journaling before returning the event.
5. app.js serves the current snapshot through listMatches. history uses a strict greater-than filter and hides the internal snapshot. A delivery records the players who faced or bowled it, even when the snapshot already shows the next pair.

### Explaining the scoreboard

- At 3.2 overs the team has faced 20 legal balls. With 30 runs the rate is 30 × 6 / 20 = 9.00. Display zero before the first legal ball. Runs include extras.
- A wide or no-ball adds one extra without completing a legal delivery. The simplified model uses unhit no-balls and single wides. A no-ball counts as a batter delivery and grants a free hit. Wides preserve that protection. The only dismissal simulated is bowled.
- Odd bat runs swap the batters. Completing an over swaps them again, so a single on ball six leaves the same batter facing. Five bowlers rotate in order for up to four overs each. Batting tracks runs, balls, boundaries and dismissals. Bowling tracks legal balls, runs conceded, extras and wickets.
- Ten wickets or 120 legal balls end an innings. Team two needs one more than team one. Even an extra can win the chase. An exhausted chase with equal scores is a tie. The final score remains visible until the next tick starts a new cycle with the same match ID.

### Failure and scale

A rejected insert leaves the previous score intact. After a lost acknowledgement or process restart, reading the majority-committed head and replaying its block resolves whether the write occurred. A cycle resets the scoreboard while seq continues from the previous Ball. Never derive seq from legal deliveries because extras also need unique positions.

Run one simulator process per database. The index prevents duplicate sequences but does not elect a leader across servers. At full cadence the demo adds 34,560 documents daily. Use incremental cursors and monitor storage before deployment.

### Compact journal version 1

The existing collection retains the same unique matchId/seq, over and commentary queue indexes. New rows keep the version, match, sequence, cycle, innings, over, outcome, runs, creation time and commentary status. This lets settlement still sum the persisted runs including extras. Ask uses a reconstructed head and the over index for last-over queries. No account, chat or prediction schemas change.

The first ball of each block (1, 65, 129, …) stores the state **before** that ball in cp as deflated JSON. Recovery reads at most 64 events to recover a single scorecard. If a block starts on an older record, its original post-ball state supplies the base. Old commentary text remains readable. Only the latest committed snapshot is cached for writes, guarded by the re-read MongoDB ID and sequence. A failed insert cannot advance this cache.

expand in compact.js replays recorded outcomes through the deterministic cricket engine and checks the stored scoring fields. Invalid formats or gaps abort the read. Keep the original Match.teams immutable. Future engine changes must preserve v1 rules for old events and introduce a new format before changing semantics. phrases-v1.js is also part of the data format. Only after the model selects a validated pair for that specific ball do we store its numeric index k. Decoding reproduces the original line without a second model call. Missing responses have no selection and cannot generate text. Never reorder the dictionary.

HTTP history takes a fixed upper watermark and streams the JSON envelope through a backpressure-aware pipeline. WebSocket replay reconstructs each 32-ball page from its block boundary. Full historical requests still consume CPU and bandwidth. A client should request only the suffix it lacks.

## WebSocket ordering and recovery

### How a returning fan catches up

The browser gets a scorecard at sequence 80 and requests the last 24 deliveries for context. It discards history beyond 80 so the WebSocket alone advances the score. Even if ball 81 arrives while REST is loading, subscribing with since=80 retrieves it. Reconnects reuse the in-memory cursor. A page refresh takes a new snapshot.

1. hub.js checks the route, ID format, safe nonnegative integer cursor and any supplied Origin before upgrading. Production browser origins must match CLIENT_ORIGIN. When the development origin matches Codespaces metadata, the hub also accepts exact HTTP loopback origins on port 5173 for local forwarding. Vite preserves Origin. No forwarding header grants permission. Clients without Origin can connect for native testing. Unknown matches and future cursors close with code 1008.
2. subscribe registers the socket in replay mode **before** querying MongoDB. Suppose the last committed sequence is now 85. That fixed upper bound prevents replay from chasing a moving target.
3. replayBatch reads at most 32 committed documents at a time, in ascending order, through 85. Live broadcasts arriving meanwhile enter a per-client queue. If 85 was also queued, send skips it because the cursor has reached 85.
4. The hub drains the queue and switches to live delivery without awaiting anything between those steps. JavaScript cannot interleave another broadcast in that section. Only the matching subscribers receive a saved ball.
5. useMatch keeps its cursor outside React's render cycle. With cursor 85, it ignores 85, applies 86 and reconnects from 85 if 87 arrives first. Each accepted event replaces the scorecard and prepends one feed row. React retains only 24 rows. Reconnect delays start between 250 and 500 ms, double with jitter and cap at 30 seconds. The Live badge requires an applied WebSocket delivery. While reconnecting, the browser can use HTTP updates and displays the transport explicitly.

### Failure limits

The hub serializes a committed ball once for all live subscribers. Replay still checks each individual cursor. The browser coalesces concurrent history refreshes and performs a follow-up read if another refresh arrived during the first one. Chat IDs and ball sequences prevent duplicate display.

A 30-second ping interval removes sockets that miss a pong by the next check. The server terminates a connection with a sequence gap, more than 512 KiB queued for transport, or a replay queue that would exceed 128 balls. The returning browser recovers from its own applied cursor. The simulator awaits the journaled insert before publishing. A crash between save and publish is covered by replay after restart.

This is one in-process hub. At high fan counts, per-client JSON serialization, repeated full scorecards and network bandwidth can dominate. Measure those costs before scaling. A second server would need shared event distribution and simulator coordination.

## Authentication and authorization

1. App.tsx selects standalone routes before mounting the dashboard. Account.tsx shares one labelled form between login and signup. Successful submission replaces the current page with the dashboard, which restores the session. Watching the match requires no account.
2. user.js uses Zod to trim names, normalize email case and reject invalid passwords before bcrypt. The byte limit prevents bcrypt truncation. Signup ignores unknown fields, including role. MongoDB's unique index resolves concurrent signups. Duplicate email returns 409, which reveals registration status. Password hashes are excluded from normal queries. Responses explicitly select only public profile fields.
3. auth.js compares bcrypt hashes at cost 12, including a dummy comparison for an unknown email. Login failures share one message. express-rate-limit allows 15 combined login and signup requests per minute per connecting IP. The counter is process-local and a proxy may group users together. Review trusted proxy topology before deployment.
4. jsonwebtoken signs an HS256 token with subject, issuer and one-hour expiry. authenticate verifies those constraints and loads the current database user. Missing or invalid credentials and deleted users return 401. requireRole checks the current database role and returns 403 for fans. Reuse authenticate for future protected endpoints. An admin calls the same guarded simulator tick as the timer, so persistence still precedes broadcast.
5. sessionStorage keeps the bearer token across refreshes in the tab. GET /api/auth/me restores the profile. The UI only reads expiry for display cleanup. An injected script could read this token, so avoid untrusted HTML and use HTTPS. Logout clears local state. A copied token remains valid until expiration unless the account is removed or the secret rotates. There are no refresh tokens.

## Prediction locking, settlement and leaderboard

1. The dashboard shows the next over in the current innings. During over 20 there is no further over in that innings. At an innings change the target becomes over 1 of the chase. At completion it becomes over 1 of the next cycle. Those first-over windows may last only one simulator interval (2.5 seconds).
2. The API verifies the fan and validates the body. The same per-match promise queue serializes the latest committed ball check and prediction insert with timer and admin delivery writes. Once even an illegal delivery is recorded its over has begun. The server derives the cycle when omitted, so clients should include it to detect stale requests across loops. This queue assumes a single writer process.
3. Prediction stores the bucket, status, timestamps and eventual runs and points. MongoDB uniquely indexes (matchId, cycle, innings, over, userId). Additional indexes cover (matchId, status) and (matchId, userId, createdAt descending). Ball indexes (matchId, cycle, innings, over) for totals.
4. After publishing a committed ball, the server schedules a background pass over pending groups. Startup does the same. A running pass suppresses overlap and the next delivery retries outstanding work. Six legal balls or an innings ending makes a result final. Sum Ball.runs through the observed sequence, including extras and wicket deliveries. For early endings we score the actual partial over and void targets with no deliveries.
5. Bucket distance 0, 1 or 2 earns 10, 3 or 0. Each update requires pending status. After a crash the remaining pending rows can finish without changing earlier awards. The board aggregates settled records across cycles and ranks by points descending, correct picks descending and user ID ascending. No separate counter can be incremented twice.
6. A changed pass sends `{"type":"leaderboard","matchId":"demo"}` to match subscribers outside the ball sequence. The client reloads the board and signed-in fan's picks on notification and reconnect. No private picks travel over the public socket. Results can lag delivery and bucket writes are individually visible. Full aggregation and fan-by-fan HTTP refreshes suit the demo. Larger audiences would need cached rankings and coordinated writers.

## AI routing, chat and grounding

### Provider boundary

ai.js selects a fixed Gemini or Groq HTTPS endpoint with credentials in headers, or a keyless local Ollama endpoint on loopback. It disables cloud fallback for local inference, rejects redirects and gives each attempt eight seconds. Each scheduler runs at most six requests concurrently. Interactive tasks can retry a 5xx once after 200 ms. GPT-OSS uses low reasoning effort and strict JSON Schema on initial requests. The completion allowance is 1,024 tokens for interactive and summary work, 640 for commentary arrays and 512 for compact repairs. All models pass through local Zod validation. Timeouts, malformed JSON, invalid schemas and exhaustion become sanitized unavailability. Request and reported token counters are process-local. See the README for daily cost planning.

### Shared provider scheduler

In shared mode one scheduler in the API process serves moderation, Ask and both commentary workers. A bounded queue admits 64 jobs including six active requests. Interactive jobs go first, followed by innings summaries and then commentary, FIFO within each priority. Five of the 90 Groq background calls are protected for summaries at the full 100-call daily limit. Each provider tracks its own rolling minute, UTC day, background allowance and reset times. Background work can spend up to 80% of minute and 90% of daily capacity. All attempts also count against shared limits. No cluster coordination is implied. Other processes using the same key can still exhaust account quota.

A 429 pauses that provider across tasks. Respect Retry-After seconds or HTTP date and the longer exhausted request or token reset. Parse compound duration and timestamp reset headers. If a limit is exhausted without timing information, wait 60 seconds. Track soft request and token reserves separately. A fresh balance for the same resource replaces the old estimate without clearing hard cooldowns. Capacity diagnostics identify the binding resource and reported balance when available. A single probe tests recovery after throttling. Queued jobs hold no network slot and wake on capacity, completion or deadline. Explicit fallback can dispatch while the primary lacks quota. The adapter switches credentials and payload format while retaining local validation. Malformed moderation, unsafe verdicts and authentication errors cannot cause a second opinion from another provider.

Interactive operations have 26 seconds including waits, below the browser timeout. Commentary gets 90 seconds once claimed. Verification allows 90 seconds for either class. A scheduler job permits three attempts across both providers. A reset beyond the background deadline ends that attempt with an explicit quota status. Future deliveries are assessed independently. Exhaustion fails closed. The simulator publishes before enqueueing and never awaits provider work. Shutdown leaves unclaimed work in MongoDB and closes interrupted claims as unavailable. Counters and cooldowns are in memory. For multiple API instances use a shared rate limiter and provider budget ledger.

The scheduler independently checks rolling and daily request counts and token usage for each provider. It estimates input from serialized bytes divided by three, adds the output allowance and reserves that amount before dispatch. Provider totals replace estimates when reported. An estimate remains charged when a total is missing. This heuristic is not an exact tokenizer. Remaining-token headers below estimated cost can trigger fallback before a 429. Chat and Ask retain priority. Provider configuration validation checks distinct providers and key presence, not credential validity or model entitlement.

### Fan chat

1. Verify the JWT and current account. Record attempts in a sliding ten-second window keyed by account across matches. The sixth receives 429. Use the same rolling approach with a separate IP budget for questions.
2. Check the match and trimmed text. Reject obvious instruction overrides. Pass text separately as untrusted JSON to the moderation model. Only an exact allow verdict can proceed. Block returns 422. Invalid or unavailable moderation returns 503. No rejected text enters chat storage or fan-out. A model can still misclassify content or miss novel injections.
3. Store Chat with MongoDB _id, matchId, userId, name, text and createdAt. The compound index (matchId, createdAt descending, _id descending) serves the latest 50. Publish only id, matchId, name, text and createdAt. React renders plain text nodes.
4. On opening the match socket, reload recent history and merge by message ID, including HTTP echoes and concurrent broadcasts. A disconnect longer than 50 posts can omit older messages. A manual resubmission is a new message.

### Commentary and replay

A synchronous in-memory check sets commentaryStatus to pending, quota_exhausted for a known long block or unavailable if AI is disabled or the check fails. No model call is on the scoring path. Immediately after publishing the committed ball, enqueue its matchId and seq. The queue reads the oldest pending records through the published watermark. Each of two workers claims up to five balls. The oldest record sets a timer for a partial batch. The default batch fills after five deliveries or flushes after 11 seconds. The pending window is the latest 24 deliveries up to two minutes old. A conditional MongoDB transition from pending to running claims each job. The existing unique (matchId, seq) identifies the line. A (matchId, commentaryStatus, seq descending) index supports startup recovery.

Workers send each sequence and its verified phrase options, which already describe the outcome and score. Groq GPT-OSS uses strict response_format.json_schema. Gemini uses generationConfig.responseJsonSchema with the JSON MIME type. Both receive a fixed lines array of objects with seq, opening and ending. The allowed sequence strings come from that request. The provider chooses wording IDs. Only verified fragments for that specific ball can be rendered. Gemini text parts are joined in order, excluding thought parts.

The server validates the envelope, then each row against the actual ball. It accepts a canonical decimal ID or a positive safe integer. Unknown IDs never create records. Duplicate IDs invalidate that sequence even if one row looks valid. Response order is irrelevant. The worker stores and publishes validated lines before scheduling at most one repair for unresolved IDs. An unreadable envelope leaves all IDs unresolved. Each pass goes through the same scheduler, request limits, token accounting and provider cooldowns. Explicit provider blocks, network failures, timeouts and configuration errors do not trigger format repair. If repair fails, only unresolved rows are marked unavailable or quota_exhausted.

A Groq HTTP 400 with json_validate_failed means structured decoding failed. An error naming response_format or the schema can also signal an incompatible request. A successful plain JSON probe does not test that contract. For a rejected schema or unreadable generation, the one repair uses a flat object such as `{"ball_81":"start0_end1"}`. Each key binds the choice to one missing sequence. Groq uses JSON object mode on that pass to avoid repeating the failed upstream schema constraint. Local Zod enums still permit only verified pairs for each requested sequence. Partial arrays instead retry just their missing rows in the original format. No provider error text is rendered or used as commentary. Unknown 400 responses remain failures. Confirm the sanitized error code and field before attributing any particular live failure to schema compatibility.

Gemini fallback requires a configured key and explicit GEMINI_FALLBACK_VERIFIED=true after independent verification. A fixture pass does not authorize this switch.

Startup expires stale pending work, resumes only eligible recent jobs and retires interrupted running claims as unavailable. A storage failure may leave work unresolved until restart.

The existing match socket adds two event shapes.

- `{type:"chat", matchId, message}` carries the saved public message.
- `{type:"commentary", matchId, seq, commentaryStatus, commentary?}` patches one ball after the update is stored. Final status is ready, quota_exhausted or unavailable. The browser distinguishes pending and running from terminal states.

Only ball events move the replay cursor. Commentary can complete out of order. The browser keys updates by sequence and reloads the last 24 records on open to repair missed annotations. HTTP fallback also refreshes history. Older documents without a status display unavailable.

### Ask the Match

The server screens for a supported single question. The backend identifies one candidate intent. A mismatch, unsupported intent or missing evidence returns 422. Read the latest majority-committed scorecard from MongoDB. Match leaders include ties across both innings. Sum batter fours and sixes for boundaries. Use the engine's legal-ball run rate and subtract the current score from the chase target. For the previous completed over, read that cycle and innings through the same sequence, including extras. No model writes queries or calculates numbers.

One model request checks the question against verified answers and chooses a wording ID or unsupported. The server validates the ID and attaches the cycle, innings and sequence stamp itself. A stale answer remains identifiable by its sequence. Classification can misunderstand a question and conservative English matching can refuse valid paraphrases. Questions and chat use separate prompts and neither is included in commentary.

## Proposed architecture for 100,000 concurrent fans

**Capacity proposal only.** Local load tests used 50 simultaneous clients. Production capacity has not been established.

The default process owns the simulator, socket registry and provider budgets. G1 allows additional socket gateways while keeping one writer. At 100,000 viewers and one delivery every 2.5 seconds, a single match averages 40,000 outbound ball frames per second with bursts of 100,000. A hypothetical 4 KiB frame would require about 164 MB/s before TLS, replay, chat and commentary. Measure actual frame sizes and peak egress first.

1. Keep a fenced writer per match. Publish committed sequences to a durable stream partitioned by match. Recover gaps from MongoDB after writer or broker failure.
2. Distribute sockets across gateways behind a WebSocket-aware load balancer. Each gateway subscribes once per active match, serializes once and keeps bounded per-client queues. Preserve register-before-replay and cursor deduplication. Cache shared history pages to absorb reconnect bursts.
3. Cache public score snapshots and paginate rankings. Keep private prediction reads separate. Share authentication throttles, moderation limits and provider budgets across replicas. Move generation to workers with expiring claims, idempotent writes and one cached result per ball.
4. Load-test gradual joins and mass reconnects. Monitor p95 and p99 commit-to-client latency, memory per socket, replay backlog, queue age, failed moderation and token spend. These are proposed changes. The automated benchmark exercises 50 local clients.

## Competition bonus walkthrough

### Speech without a second answer path

Voice.tsx feature-detects SpeechRecognition and webkitSpeechRecognition. A user gesture starts a single en-IN utterance. Cancellation, unmounting or editing clears the active recognizer so a late result cannot overwrite a newer question. The transcript is editable and goes through the existing 300-character Ask form, rate limits, intent checks and scorecard grounding. Speech synthesis is independent and reads only the returned answer. Neither recording nor playback is stored in the offline cache.

### Public-only offline state

The production build fingerprints the worker and Vite assets. Each worker installs one version of the static shell using requests without credentials. Navigation tries the network first, then the cached public shell for known app paths. The fetch handler excludes other origins, authenticated requests, non-GET operations and API paths. Activation removes only older Krikbuzz shell caches.

scoreCache.ts stores one allowlisted public scorecard per backend and match, with its sequence and update time. It does not save sessions, chat, predictions, questions, answers or private network responses. The existing sessionStorage token is separate. The offline view hides connected controls, names its last update and never labels a restored snapshot Live. A normal online visit bootstraps through REST. An interrupted tab or offline reload resumes at its last applied sequence. Ordered frames reconstruct state, duplicates are ignored and gaps reconnect. Old deliveries show Catching up until a fresh frame arrives. The freshness check compares server creation time with the device clock, so a badly skewed clock can delay the Live label. A very long absence may require substantial replay.

### Wicket delivery

The only added runtime package is web-push for standard VAPID signatures and payload encryption. Express exposes authenticated GET, POST and DELETE at /api/matches/demo/wickets. GET returns the public key or null. POST takes a PushSubscription with endpoint and p256dh/auth keys. DELETE uses the endpoint and matching auth secret. The API rate-limits by account and accepts only HTTPS endpoints on fcm.googleapis.com, updates.push.services.mozilla.com or web.push.apple.com. Other gateways require a separate allowlist review. Treat stored endpoints and keys as private capabilities.

A separate MongoDB collection uniquely indexes the endpoint. Subscription starts at the current majority-committed watermark. After a successful delivery insert and immediate socket publication, only a wicket schedules asynchronous push work. Each device must atomically advance lastSeq before sending. Duplicate work and old sequences cannot claim it again. The gateway topic and notification tag include the sequence. A notification click focuses or opens /dashboard. No replay consumer sends push.

The trade-off is at-most-once **attempts**. A crash after claiming, overlapping fan-outs, a timeout, a sleeping host or gateway rejection can lose a notification. Payloads expire after 60 seconds. Gone subscriptions (404/410) are removed. The match journal, sequence allocation, predictions and AI scheduler remain independent of push delivery. Monitor device collection size and fan-out time before widening access.

### G1 implementation and recovery

When REDIS_URL is set, the writer takes a majority-acknowledged MongoDB lease in writers under _id demo. A random owner renews every three seconds against MongoDB server time. Another writer cannot insert the same key or replace a live lease. A failed renewal or the conservative 12-second local deadline stops the process before the 15-second lease expires under normal timing. The append path checks ownership time after reading the head. The unique ball index remains the final protection against concurrent inserts at one sequence. Shutdown drains writes before releasing the lease. There is no automatic promotion or distributed transaction across the lease and ball. Never mix a standalone simulator with this group.

The writer keeps the existing prediction queue, settlement, moderation, push and provider scheduler. A gateway forwards only /api/ traffic to a configured origin and strips client forwarding headers. IP throttles can therefore group users behind a gateway. Each gateway handles its own native socket upgrades, origin checks and MongoDB replay. After a commit the writer delivers locally and publishes asynchronously to one ordered channel scoped to the database name. Ball, commentary, chat, leaderboard and summary events use their existing local handlers. The writer does not subscribe to its own events.

Redis pub/sub has no replay log. A subscriber interruption, publisher epoch change or missing heartbeat disconnects gateway clients. A healthy heartbeat opens admission again. The writer keeps scoring through Redis outages. Clients reconnect with their contiguous cursor, register before the majority history read, then drain overlapping live frames with sequence deduplication. Chat, recent commentary, rankings and summaries refresh from persisted state. Transient invalidations can be missed during outages. Only balls have durable ordered replay. The 100,000-fan strategy above would still need durable streams, shared caches, load testing and operational capacity.

### G2 summary lifecycle

After publishing the innings-ending delivery, the writer separately inserts a pending InningsSummary. The unique index on matchId, cycle descending and innings descending arbitrates concurrent claims and supports the latest-two query. The worker reconstructs the committed scorecard through that exact seq using the compact journal. It builds candidate statements from batters who faced a ball, active bowlers and the recorded target or result, including ties and extras-only chases. A strict schema permits one candidate ID per category. The server renders only the corresponding statements. The model chooses emphasis and cannot introduce new names or arithmetic.

The shared scheduler charges both request and token budgets and puts interactive work first. A summary receiving HTTP 429 ends as quota_exhausted. Disabled AI and invalid output result in unavailable. Pending and terminal changes emit summary invalidations with matchId, cycle and innings. On startup the writer closes abandoned pending claims as unavailable because a request could already have incurred cost. It checks the current cycle's completed innings for missing claims. It never regenerates an existing claim or scans all historical cycles. This favors at-most-once generation over retrying uncertain requests. Storage failures may delay recovery until restart.

### Gemma availability and retry boundaries

In dedicated mode Groq processes interactive jobs independently. The two allowed Gemini API model IDs share a single background scheduler. Commentary and summaries that receive HTTP 503 release the network slot and re-enter the same bounded queue with equal jitter. The first delay is 500–999 ms and the second is 1,000–1,999 ms. A longer provider cooldown wins. Each dispatch checks token and request budgets again. The original deadline stays fixed. Closing the scheduler cancels queued attempts.

A scheduled request permits three attempts total, including quota retries. After two 503s the third attempt may use an explicitly configured, different Gemma model. A 429 never selects an alternate. HTTP 503 exhaustion leaves the job unavailable. It does not start a JSON repair. The existing separate format repair applies only to rejected or incomplete output, targets unresolved sequences and goes through the same scheduler. Neither path delays the simulator or replays successful lines.
