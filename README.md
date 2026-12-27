# Krikbuzz Live

**Follow every ball, predict the next over and ask the scorecard a question.**

[![India AI Open](https://img.shields.io/badge/India_AI_Open-Round_2-0f766e)](./REQUIREMENTS.md)
![Node.js](https://img.shields.io/badge/Node.js-24-43853d)
![React](https://img.shields.io/badge/React-19-087ea4)
![WebSocket](https://img.shields.io/badge/WebSocket-native-334155)

[**Open the live demo**](https://krikbuzz-live-orcin-five.vercel.app/) · [Guest dashboard](https://krikbuzz-live-orcin-five.vercel.app/dashboard) · [Backend health](https://krikbuzz-live-dt9o.onrender.com/api/health) · [Architecture](./ARCHITECTURE.md) · [Run locally](#getting-started)

## Project overview

A fan who loses connectivity during a chase needs every missed delivery in order. A fan who asks who is leading needs an answer that agrees with the scoreboard, even if another wicket falls while the answer is being generated.

Krikbuzz Live is a solo **India AI Open Round 2** project built around a continuous **simulated** T20 match between Surat Comets and Kochi Kites. One MongoDB delivery journal drives scoring, reconnect replay, prediction settlement and AI evidence. A model can choose how to describe a recorded event. It cannot change the score.

> **Try it in a minute.** Choose **Continue as guest**, watch the numbered deliveries, then ask “Who is the top scorer?” Compare the answer with the batting table. Sign up to predict the next over or join chat. Render Free can take time to wake. AI features depend on available quota.

## Key features

| For fans | What happens behind the screen |
| --- | --- |
| Live scorecard and ball-by-ball feed | Two elevens, rotating strike, extras, wickets, batting and bowling figures, target and chase. A new cycle starts after the result. |
| Reconnect without gaps | Native WebSockets resume from the last contiguous sequence. A bounded replay buffer handles deliveries arriving during catch-up. |
| Predictions and live rankings | Choose 0–5, 6–10 or 11+ runs before the next over starts. Correct, adjacent and distant picks earn 10, 3 and 0 points. |
| Fan chat | Guests can read. Signed-in users can post after rate checks and AI moderation. Unsafe posts are blocked. |
| Ask the Match | Type or dictate a supported question. The server calculates answers from stored match data. Optional speech playback reads the answer. |
| AI commentary and recaps | Background workers compose grounded lines by sequence. A successful innings recap has three highlights covering batting, bowling and match context. |
| Offline scorecard | The production PWA labels the saved public scorecard offline, shows its update time and catches up on reconnect. |
| Optional wicket alerts | Web Push requires explicit permission and VAPID configuration. Unconfigured and unverified in production. |
| Optional second socket instance | Redis pub/sub distributes live events to gateways. One writer coordinates simulation and settlement. |

## Technology stack

| Layer | Implementation |
| --- | --- |
| Client | React 19, TypeScript, Vite, Tailwind CSS, shadcn/ui components |
| API | Node.js 24, Express, JavaScript modules, Zod, bcrypt and JWT |
| Persistence | MongoDB, Mongoose, versioned compact events and compressed checkpoints |
| Live transport | Native browser WebSocket, Node `ws`, optional Redis 7 pub/sub |
| AI | Groq `openai/gpt-oss-20b` in production. Optional dedicated Gemma 4 via Gemini API, generic Gemini and local Ollama adapters |
| Hosting | Vercel Hobby frontend, Render Free backend, MongoDB Atlas Free |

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

The diagram shows logical flows within one Node application. In optional two-instance mode the writer publishes the same committed events to its local hub and Redis. Gateway HTTP requests go to the writer. A MongoDB lease guards writer ownership. Redis carries transient events. MongoDB retains replay history.

## Engineering highlights

- **Deterministic state transitions.** Outcomes are sampled randomly. Applying the same recorded outcomes to the same lineups reproduces the scorecard. Only legal deliveries advance overs. Wides and no-balls still add runs and lock the over.
- **Compact journal.** A unique match and sequence index prevents duplicate inserts. Each 64-delivery block starts with a compressed pre-ball checkpoint. Reconstructing one scorecard requires at most 64 events. Sequence numbers continue across innings, cycles and restarts.
- **Replay during live play.** Register before reading the committed watermark, fetch history in pages of 32, discard overlaps and drain live frames in order. Gaps or excessive backpressure trigger reconnect. The dashboard marks HTTP recovery separately.
- **Prediction consistency.** The writer serializes the first-ball check and pick insert with simulation. A unique match, cycle, innings, over and fan key rejects duplicates. Settlement sums recorded runs including extras, resolves partial final overs and voids unplayed overs. Conditional updates prevent duplicate awards.
- **Grounding.** Ask supports leading scorers, wickets, run rate, chase requirements, boundaries and the last completed over. The server computes candidate answers at a specific sequence. The model selects a validated ID. Unsupported or ungrounded questions return 422. Commentary uses verified opening and ending options for each ball. Invalid selections never become published lines.
- **Security.** Signup creates a fan. The API checks bearer JWTs and loads the current role from MongoDB. Passwords are bcrypt-hashed. Chat allows five attempts per account per ten seconds, Ask ten per IP per minute. Moderation fails closed when AI is unavailable. Production restricts browser origins to the configured frontend.

### Groq-only coverage

At 2.5 seconds per ball, continuous play creates **34,560 deliveries per day**. The account allows 10 requests/minute, 100/day, 8,000 tokens/minute and 200,000/day. Request counts alone rule out full coverage.

| Policy | Calls needed per day | Maximum commentary calls | Maximum lines/day | Coverage ceiling |
| --- | ---: | ---: | ---: | ---: |
| Previous default, four per batch, all 90 background calls used for commentary | 8,640 | 90 | 360 | 1.04% |
| New default, five per batch, five calls protected for recaps | 6,912 | 85 | 425 | 1.23% |

These are **upper bounds**, assuming full batches and no repairs. Actual production coverage has not been measured. The model cannot meet the every-ball part of M6 continuously on this allowance. Calls can run out early in the day. Scores and replay continue independently.

<details>
<summary>How the scheduler handles a long reset</summary>

Chat moderation and Ask have first priority, followed by innings summaries, then commentary. Background tasks share at most 80% of minute and 90% of daily request and token budgets. Five of the 90 daily Groq background requests are protected for summaries. Further summaries, repairs, other consumers or token pressure can reduce commentary coverage. Usage estimates reserve input plus output capacity and reconcile reported token totals.

The scheduler respects hard provider cooldowns. A new balance can replace an older soft reserve for the same resource. A short wait can stay queued. A quota wait beyond the job deadline ends visibly as `quota_exhausted`. Unclaimed work outside the newest 24 balls or older than two minutes expires as unavailable. Successful lines and all deliveries stay in the journal. No fallback line is displayed as AI output.

</details>

### Optional Gemma 4 commentary and innings recaps

Set `AI_BACKGROUND_PROVIDER=gemma` only after [verifying the exact model and settings](./DEPLOYMENT.md#dedicated-gemma-4-verification). The writer sends public delivery choices and verified innings facts to `GEMMA_MODEL` using the Gemini API. Choose `gemma-4-26b-a4b-it` (default) or `gemma-4-31b-it`. Chat moderation and Ask stay with Groq. Independent schedulers prevent a cooldown on one provider from blocking the other. Groq never takes over Gemma jobs. An optional second Gemma model shares one conservative budget and can receive only the third attempt after two HTTP 503 responses.

At five deliveries per call, continuous play requires **4.8 calls/minute or 6,912/day** for commentary alone. A 120-legal-ball innings with one recap and no extras or retries would use 25 calls in five minutes. Repeating that workload would use 7,200 calls/day. Against the supplied 30 RPM, 16,000 TPM and 14,400 RPD, the scheduler's conservative background allowances are 24 RPM, 12,800 TPM and 12,960 RPD. At five calls/minute that leaves an average budget of **2,560 tokens per call**. Shorter innings, partial batches, token bursts and repairs change the result.

**Real baseline before retry changes** · The owner’s Codespaces run passed 26B discovery and native structured JSON preflight. Only 30 of 120 lines succeeded (25%). There were 19 provider failures, repeated HTTP 503 responses, no retries or rate limits, an unavailable recap and 8 ms maximum socket latency. Local fixtures validate the retry paths. Updated real coverage and 31B reliability still need measurement.

Run `npm run compare:gemma` with the [Codespaces settings](./DEPLOYMENT.md#dedicated-gemma-4-verification) before a full `npm run verify:gemma`. Compare ready lines, recap size, HTTP statuses, token usage, latency and retries. A small comparison cannot establish long-run reliability.

## Performance and testing

**Production evidence** · The project owner confirmed registration and Ask the Match on the deployed site. Production logs showed commentary deferrals and exhausted summary capacity. Public latency, uptime and continuous AI coverage have not been established.

**Local verification** · Node 24, MongoDB 8 and Redis 7. All 84 server tests, 15 client tests and 3 preview tests passed. The production build passed. Chromium applied 14 consecutive ball frames in the desktop and mobile integration run. Provider responses were fixtures, including throttling and malformed responses. Tests exercised actual backend processes, persistent storage and native sockets.

| Scenario | Clients | Received | p50 | p95 | p99 | Max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Single backend | 50 | 250/250 | 2 ms | 4 ms | 4 ms | 4 ms |
| Slow AI fixture with chat and Ask | 50 | 250/250 | 2 ms | 3 ms | 3 ms | 3 ms |
| Writer and Redis gateway | 25 + 25 | 250/250 | 4 ms | 17 ms | 22 ms | 22 ms |

Each run measures five live balls from the pre-save timestamp through client JSON parsing on one host. Timing varies between runs. These figures exclude the public network and browser rendering. Tests also check ten reconnects, replay across cycles, backend restart, duplicate writer rejection and recovery after interrupting both Redis connections separately.

**Storage benchmark** · 20,000 local deliveries with synthetic selection IDs averaged 178.65 bytes of BSON plus 42.60 bytes of allocated indexes per delivery. That is **221.25 bytes per ball**, roughly 7.65 MB per continuous day. Atlas allocation, other collections and index growth can differ.

## Getting started

Use Node.js 24, npm, Git and Docker on Linux, WSL or GitHub Codespaces. Codespaces users can open the repository directly and skip cloning.

```bash
git clone https://github.com/kshah123919/krikbuzz-live.git
cd krikbuzz-live
npm ci
npm run preview
```

Open the printed Codespaces URL or [localhost:5173](http://localhost:5173). The launcher checks ports, fast-forwards a clean main checkout when safe, updates dependencies, starts or creates the local `krikbuzz-mongo` container and generates a missing JWT secret. It respects an existing database URI. **Never run a development simulator against the production database.** Stop with Ctrl+C. The local database stays running.

<details>
<summary>Environment configuration and optional AI</summary>

Use [the environment template](./.env.example) as a reference. Keep the generated JWT secret in the ignored root `.env`. Add these settings only for a separate development database and a provider you are authorized to use.

```dotenv
MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz
AI_PROVIDER=groq
GROQ_MODEL=openai/gpt-oss-20b
GROQ_API_KEY=
COMMENTARY_BATCH_SIZE=5
COMMENTARY_MAX_WAIT_MS=11000
```

Supply the key privately. Without a provider and valid key, scores, replay and predictions work while AI features and new chat posts are unavailable. Do not put secrets in client variables. The browser only needs a public backend origin for a separate deployment.

</details>

<details>
<summary>Run all tests, check the storage estimate and build</summary>

Use local MongoDB on port 27017 and an isolated local Redis. Stop the preview before testing to release ports 3000 and 5173. The following commands run from the repository root.

```bash
docker compose -f compose.redis.yaml up -d
TEST_MONGODB_URI=mongodb://127.0.0.1:27017 TEST_REDIS_URL=redis://127.0.0.1:6379 npm test
node --test scripts/preview.test.mjs
npm run build
node server/checks/storage.js
docker compose -f compose.redis.yaml down
```

Integration tests skip without the test URIs. The storage check uses a disposable loopback database and waits for a checkpoint. Optional Chromium checks require Playwright and Chromium available to Node. Run `node scripts/browser-check.cjs` with the test ports free. The `--codespaces` option exercises loopback with simulated forwarding metadata. The `--bonus` option uses a production build.

</details>

## API reference

The backend is [krikbuzz-live-dt9o.onrender.com](https://krikbuzz-live-dt9o.onrender.com/api/health). Use JSON bodies and `Authorization: Bearer <token>` for protected routes. The permanent match ID is `demo`.

| Method and route | Access | Request or response |
| --- | --- | --- |
| `GET /api/health` | Public | `{"status":"ok"}` |
| `POST /api/auth/signup` | Public | Send name, email and password. Returns token and user. |
| `POST /api/auth/login` | Public | Send email and password. Returns token and user. |
| `GET /api/auth/me` | Signed in | Current user and role |
| `GET /api/matches` | Public | `{matches}` with scorecards and latest sequences |
| `GET /api/matches/:id/balls?since=123` | Public | `{balls}` with every sequence greater than 123 in ascending order |
| `POST /api/matches/:id/predictions` | Fan | `{"innings":1,"over":5,"bucket":"6-10"}` with optional cycle. Returns 201 or 409 for a duplicate or closed over. |
| `GET /api/matches/:id/predictions` | Fan | Five latest picks for the signed-in fan |
| `GET /api/matches/:id/leaderboard` | Public | Ranked totals, correct picks and settled counts |
| `GET /api/matches/:id/chat` | Public | Latest 50 messages in chronological order |
| `POST /api/matches/:id/chat` | Signed in | `{"text":"Great over!"}` returns 201 after moderation, 422 if blocked |
| `POST /api/matches/:id/ask` | Public | `{"question":"Who is the top scorer?"}` returns `{answer}` |
| `GET /api/matches/:id/summaries` | Public | Two latest innings records, newest first |
| `POST /api/matches/:id/simulate` | Admin only | Trigger one delivery. Returns `{seq}` or 409 if a tick is active. |
| `GET / POST / DELETE /api/matches/demo/wickets` | Signed in | Optional push key, subscription and removal for demo |

**Socket** · `wss://krikbuzz-live-dt9o.onrender.com/ws?matchId=demo&since=123`. Use the last contiguous sequence, or zero for full history. Only `ball` advances the cursor. `commentary` patches an existing sequence, `chat` delivers a saved message, and `leaderboard` and `summary` signal fresh reads.

## Project structure

```text
client/
  src/           Dashboard, auth, predictions, voice and live state
  public/        Manifest, icons and public artwork
  worker.js      Offline shell and push handler
server/
  src/           Cricket engine, journal, API, hub, scheduler and AI
  test/          Unit, integration and load tests
  checks/        Storage and real-provider verification tools
  fixtures/      Controlled provider responses for tests
scripts/         Preview launcher, browser checks and build guards
compose.redis.yaml
vercel.json
```

## Deployment

Vercel Hobby serves the React build from `client/dist`. Set `VITE_API_ORIGIN` to the bare HTTPS API origin. Render Free runs the Node API and native WebSockets on one port. Set `CLIENT_ORIGIN` to the exact Vercel origin and keep MongoDB, JWT and Groq credentials server-side. The current production setup has one writer and no Redis dependency.

See [deployment settings and capacity calculations](./DEPLOYMENT.md), [architecture and recovery](./ARCHITECTURE.md) and [competition requirements](./REQUIREMENTS.md).

## Current limitations and future scalability

- Render Free can sleep after inactivity. Simulation pauses while the process is asleep. Persisted sequences resume on restart.
- Atlas Free has a finite storage allowance. Monitor the entire database, including chat and indexes. The application does not automatically delete history.
- The default Groq budget is shared. Dedicated Gemma mode isolates background tasks. Provider limits remain authoritative across restarts. Local counters are process-local. Voice recognition depends on browser support and permission. Wicket alerts require VAPID keys and an eligible browser.
- **100,000 fans is a design target.** Keep one fenced writer per match, partition a durable event stream by match, distribute sockets behind a WebSocket-aware load balancer, cache replay pages and rankings, and share quota counters. At this cadence one match would average 40,000 outbound ball frames per second before chat or replay. Validate burst traffic and reconnect storms before claiming that scale.

## Author

[**Krish Shah**](https://github.com/kshah123919) · India AI Open Round 2
