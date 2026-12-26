# Krikbuzz Live

**₹0 setup** — Read [the capacity and launch guide](DEPLOYMENT.md) before enabling the simulator. The compact format applies to future deliveries only. Groq Free cannot cover continuous commentary. The optional local Ollama provider needs an already available always-on host and a model quality check.

Solo India AI Open Round 2 entry. Phase 7 integrates the live scorecard, fan predictions, moderated chat, commentary and Ask the Match. Live viewing stays public. See [requirements](REQUIREMENTS.md), [delivery order](PLAN.md), [architecture](ARCHITECTURE.md) and [contributor guidance](AGENTS.md).

## One-command preview in GitHub Codespaces

From the repository root in a Codespaces terminal, run the following command.

```bash
npm run preview
```

Open the printed HTTPS link or use **Ports → 5173**. Keep the port private. No laptop setup is needed. Leave the terminal running. Ctrl+C stops both app servers and leaves MongoDB intact. After a phase merges, run the command again in the same checkout. A second terminal can request a restart of a preview launched by this command.

**First use** A new Codespace created from main after this PR merges already includes the command. For an older checkout, first check `git status`. Once clean, run `git switch main && git pull --ff-only origin main` once to obtain the launcher. Use Node 24, npm 11, Git, Bash, flock and Docker in Codespaces.

- Clean main fetches origin/main and fast-forwards when possible. A loose untracked root FETCH_HEAD is preserved and does not block updates. Other dirty trees (including untracked files), other branches and locally divergent histories keep their own files. Nothing is stashed, reset or pushed. A failed fetch stops startup.
- The launcher checks ports 3000 and 5173 before installation. It leaves unrelated processes alone. Stop old manually launched dev servers with Ctrl+C if they occupy those ports.
- The first run installs from the lockfile with npm ci. Changes to the manifests, lockfile, Node or npm version, or an unhealthy npm dependency tree trigger reinstallation.
- The default database is krikbuzz. The launcher starts krikbuzz-mongo or creates it with a loopback-only port and the named volume krikbuzz-mongo-data. When only the older krik-phase1 exists, it reuses that container to preserve data. An explicit external or custom-port MONGODB_URI selects that database instead of starting Docker. Use a development database because the simulator writes continuously.
- An exported JWT_SECRET or existing root .env secret takes precedence. Otherwise the launcher generates a random 32-byte secret once in the ignored .env. Keep that file private. A short configured secret fails validation and is never replaced automatically.
- The launcher sets the exact Codespaces frontend origin and Vite hostname for the session. It checks the app and proxied demo API before printing the link. Outside Codespaces it uses localhost:5173.

To test the launcher with port 3000 free, run `node --test scripts/preview.test.mjs`. The tests use a temporary Git repository and simulated Docker command responses.

## Run from the repository root

Use Node.js 24 and npm 11. Run each development process in its own terminal.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install both workspaces from the shared lockfile. Append `--cache /tmp/krik-npm` if the home cache is read-only in Cloud. |
| `cp -n .env.example .env` | Optionally create local settings without overwriting an existing file. Restart the API after edits. |
| `npm run dev:server` | Start Express in Node watch mode on port 3000. |
| `npm run dev:client` | Start Vite on http://localhost:5173 with hot reload. |
| `curl -fsS http://localhost:3000/api/health` | Expect exactly `{"status":"ok"}`. |
| `npm test` | Run Vitest and Node's test runner, including HTTP requests on an ephemeral port. |
| `npm run build` | Type-check the client, bundle into client/dist and syntax-check server sources. |
| `NODE_ENV=production npm start` | Run server ES modules directly with a configured database. Serve the built client separately. |

The initial `npm install` resolved the manifests and generated package-lock.json. Use `npm ci` for reproducible installs. The root package.json defines workspaces and commands. Each workspace package.json holds its dependencies and scripts.

## Configuration

.env.example lists server settings. PORT defaults to 3000. CLIENT_ORIGIN must exactly match the browser origin without a trailing slash. NODE_ENV accepts development, test or production. Blank MONGODB_URI permits local health checks only outside production. To exercise a local database with Docker, run the following commands.

```sh
docker run -d --name krik-phase1 -p 127.0.0.1:27017:27017 mongo:8
JWT_SECRET=$(openssl rand -hex 32) MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz NODE_ENV=production PORT=3001 npm start
```

The first command creates a local MongoDB container. For an existing stopped container use `docker start krik-phase1`. The second starts a separate API after connecting. Run only one simulator per database. Check for the connection message and request health on port 3001. Stop MongoDB with `docker stop krik-phase1` after stopping that API.

Keep credentials in local .env or a deployment secret store. .gitignore excludes local environment files, keys, database files, dependencies and builds.

## Client files and direct dependencies

- index.html supplies the browser entry point. src/main.tsx mounts React using react-dom. src/App.tsx renders the scorecard and delivery feed.
- vite.config.ts registers Vite, @vitejs/plugin-react for JSX and refresh, and @tailwindcss/vite for tailwindcss compilation. src/index.css defines styles and color tokens.
- tsconfig.json enables strict TypeScript and mirrors Vite's @ alias. typescript runs the compiler. @types/react, @types/react-dom and @types/node describe the UI, renderer and Node configuration APIs.
- components.json configures shadcn/ui for Vite and Tailwind v4. src/components/ui/card.tsx is a local adaptation of the shadcn Card. No runtime shadcn package is required. src/lib/utils.ts combines conditional classes with clsx and resolves conflicts with tailwind-merge.
- src/App.test.tsx uses vitest and React DOM server rendering to check the heading and shared card.

## Server files and direct dependencies

- src/config.js uses zod to validate environment settings. Node loads .env natively.
- src/index.js owns startup, the mongoose connection and shutdown.
- src/app.js configures express routing, cors origin permissions, JSON parsing, health and error responses.
- test/app.test.js uses built-in Node tests, assertions and fetch for configuration and HTTP contracts. The MongoDB integration group below requires a test server.

## Live demo

Start MongoDB as above. Set MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz in the root .env and run `npm run dev:server`. Without a URI the local health route still works and match routes return 503. Start `npm run dev:client` in another terminal and open http://localhost:5173. Vite proxies /api and /ws to localhost:3000. Use the matching CLIENT_ORIGIN.

- `curl -fsS http://localhost:3000/api/matches` returns `{"matches":[...]}`. Find id demo and read seq, cycle, status, target, result and innings. The last innings contains the current scorecard.
- `curl -fsS 'http://localhost:3000/api/matches/demo/balls?since=10'` returns `{"balls":[...]}` with every sequence above 10 in order. An omitted cursor starts at zero. Invalid cursors return 400 and unknown matches return 404. Save the last seq to avoid repeatedly downloading the full history.
- Run `TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test` from the root against a local test instance. The integration group creates and drops a random test database and needs permission to change its collection validator. Without the variable the database tests skip. Run `npm run build` separately.

See the [walkthrough](ARCHITECTURE.md) for scoring examples, module responsibilities and recovery.

### Live transport

The server uses ws on the existing Express HTTP listener. Connect with `/ws?matchId=demo&since=0` for full replay. A ball frame contains type "ball", matchId, seq, the delivery fields and state (the scorecard after that ball). Reuse the last contiguous seq on reconnect. In production, forward both /api and WebSocket upgrades on /ws from the frontend host to the same API instance. Use HTTPS and WSS and set CLIENT_ORIGIN to the exact public frontend origin.

The MongoDB test command above also runs server/test/live.test.js. Use a single-host local test URI. The test starts a separate Node process with a random database and port, replays 33 seeded deliveries, measures five live deliveries at 50 clients, reconnects ten clients, then restarts the API. It reports nearest-rank p50, p95, p99 and maximum milliseconds from the server's pre-save createdAt to client receipt and JSON parsing. This includes the write and uses a shared machine clock. It excludes browser rendering and public network delays. server/test/hub.test.js covers validation, replay overlap, heartbeats and backpressure without MongoDB.

### Create a new administrator

Only a trusted operator with database access should run this from the root. Use a fresh, operator-controlled email. The CLI refuses existing accounts. Passwords require at least eight characters and at most 72 UTF-8 bytes. Use a password manager.

```bash
export MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz
read -r -p 'Admin name: ' admin_name
read -r -p 'Admin email: ' admin_email
read -r -s -p 'Admin password: ' admin_password
printf '\n'
printf '%s' "$admin_password" | node --env-file-if-exists=.env server/src/create-admin.js "$admin_name" "$admin_email"
unset admin_password
```

POST /api/auth/signup with name, email and password returns 201. POST /api/auth/login with email and password returns 200. Both return `{ "token": "...", "user": { "id": "...", "name": "...", "email": "...", "role": "fan" } }` for a fan. Use `Authorization: Bearer <token>` on GET /api/auth/me and POST /api/matches/demo/simulate. The latter adds one delivery and returns its seq. An overlapping tick returns 409. No admin control appears on the scoreboard.

Run `TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test` against local MongoDB to include the account, persistence and live suites. Run `npm run build` for TypeScript, Vite and Node syntax checks.

### Account pages and Codespaces troubleshooting

Opening `/` renders the login form directly and redirects only verified sessions to `/dashboard`. Login, signup and Continue as guest all open the public `/dashboard`. Logging out returns to `/login`. In a production static host, serve index.html for all frontend routes while forwarding /api and /ws separately.

If the score stays on Reconnecting, check Network → WS in the browser. The match connection should use the frontend host over WSS and return HTTP 101. HTTP 400 may indicate an origin mismatch. In Codespaces development, Vite accepts the exact port 5173 host from workspace metadata and Express infers its HTTPS origin when CLIENT_ORIGIN is unset or the localhost:5173 default. Remove stale custom origins or set CLIENT_ORIGIN to the exact current forwarded origin, then restart both processes. Keep origin checks enabled.

### Checking a stale Codespaces preview

1. Run `npm run preview` and check the printed branch and commit. A dirty checkout or feature branch intentionally stays on its own code. Open the printed root URL in a fresh tab. A valid session goes to the dashboard. New visitors see login. A bookmark to /dashboard always permits guests.
2. The launcher probes Vite using the expected forwarded Host and Origin. It waits for the next numbered demo delivery before announcing readiness. This verifies the internal path through Vite and Express. GitHub's private forwarding gateway is outside this check.
3. The dashboard says Live after applying a WebSocket ball. If upgrades fail or the stream stalls, it reconnects and fetches the current score and contiguous missed history over HTTP. Updating via HTTP means the scoreboard is refreshing at a slower cadence. A failed HTTP refresh shows a disconnected warning.
4. If HTTP works but WSS fails, check the browser Network panel for the match socket and compare its Origin with the launcher's printed HTTPS origin. An origin rejection logs expected and sanitized received origins. Codespaces development also permits HTTP loopback on port 5173 for local forwarding. Production retains the single configured origin. An HTTP 401 or 403 upstream may require refreshing GitHub's private-port session. Keep port visibility private and never share authentication cookies or headers.

## Phase 5 predictions

Open /dashboard as a guest to see the leaderboard. Sign in as a fan, choose 0-5, 6-10 or 11+ for the displayed upcoming over and submit once. The first delivery locks that over, including a wide or no-ball. The server totals persisted runs including extras. Exact picks earn 10 points, neighboring buckets earn 3 and opposite extremes earn 0. A shortened final over counts as played. An over that never starts is void.

- POST /api/matches/:id/predictions accepts a fan bearer token and `{"innings":1,"over":5,"bucket":"6-10"}`. The dashboard also sends the optional positive cycle number to reject stale picks. Returns 201 with `{prediction}`, 400 for invalid input, 401 for missing or invalid credentials, 403 for other roles, 404 for an unknown match or 409 for duplicates and unavailable overs.
- GET /api/matches/:id/predictions returns the signed-in fan's five latest picks as `{predictions}`, including status and settled runs and points.
- GET /api/matches/:id/leaderboard returns public `{leaderboard:[{rank,userId,name,points,correct,settled}]}` across all demo cycles. A leaderboard WebSocket event triggers a refresh. Reconnecting also reloads results.

Run one server per database. Its match queue orders submissions and deliveries, and MongoDB enforces unique picks. Startup retries pending results and rankings use stored awards. See [Phase 5 architecture](ARCHITECTURE.md#phase-5-walkthrough) for indexes and scaling limits. Run `TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test` with a development MongoDB instance. Run `node --test scripts/preview.test.mjs` with preview ports free.

## Phase 6 AI and fan chat

Use the ignored root .env or Codespaces secrets and restart with `npm run preview`. Choose one row. Supply cloud keys only on the server. Never use a VITE_ prefix.

| AI_PROVIDER | Secret | Model setting and default |
| --- | --- | --- |
| gemini | GEMINI_API_KEY | GEMINI_MODEL=gemini-3.1-flash-lite |
| groq | GROQ_API_KEY | GROQ_MODEL=openai/gpt-oss-20b |
| ollama | None, fixed loopback | OLLAMA_MODEL=qwen2.5:1.5b |

Check model availability, JSON support, pricing and your account quota first. Leaving AI_PROVIDER or a required cloud key blank disables generation. Chat reading, the live score and predictions remain available. Posting needs a moderation verdict. No fallback text is presented as generated commentary. Chat text and questions go to the selected provider, so avoid sending sensitive information.

- GET /api/matches/:id/chat returns `{messages}` with up to 50 recent posts, oldest first. Guests may read.
- POST /api/matches/:id/chat with a bearer token and `{"text":"What a fantastic six!"}` returns 201 with `{message}`. The rolling limit is five attempts per account in ten seconds, including rejected attempts.
- POST /api/matches/:id/ask with `{"question":"Who is the highest run scorer?"}` returns 200 with `{"answer":"..."}`. Guests may ask. Ten attempts per connecting IP per minute. Try the six dashboard suggestions. The last over means the most recent completed over of the current innings.
- Both inputs accept a single line of 1–300 characters after trimming. Errors use `{error}`. Expect 400 for malformed input, 401 for unauthenticated posting, 404 for unknown matches, 422 for blocked messages or unsupported questions, 429 for local throttling and 503 for AI failures. Wait before retrying.
- The existing match socket also carries chat messages and commentary updates. See [Phase 6 walkthrough](ARCHITECTURE.md#phase-6-walkthrough) for event fields, restart behavior and limitations.

**Budget before enabling continuous generation.** A 2.5-second cadence means 34,560 balls per day even with zero viewers. Full batches of four require 8,640 calls per day. Allow additional calls for moderation (one per eligible post), Ask (one before retries) and transient retries. Groq is capped at 100 attempts per process per UTC day across all features, including fallback use. The generic AI_DAILY_LIMIT default is 40000. Counters reset on restart. This is not a billing guarantee. Set provider-side spending limits and check request and token quotas. The app logs aggregate requests, reported tokens and failures at graceful shutdown. Costs depend on model input and output pricing. Quota exhaustion can leave gaps and block chat and questions.

For verification run `TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test`, `node --test scripts/preview.test.mjs` with preview ports free, then `npm run build`. AI tests use isolated deterministic providers. The second 50-client run delays commentary by 3.2 seconds and sends five moderated messages plus a concurrent question. To check a real provider, enable it in development, restart, watch for a line beside a new ball, send a respectful post, ask for the top scorer and compare against the indicated sequence. A passing mock test cannot verify provider credentials, classification quality or quotas.

### Verify the Phase 6 provider path

For Groq, set AI_PROVIDER=groq and GROQ_MODEL=openai/gpt-oss-20b in the ignored root .env or Codespaces secrets, with GROQ_API_KEY available to Node. An explicit older model setting overrides the new default. Restart the preview after changing secrets. Stop the preview temporarily to avoid competing for quota with the separate verification process. MongoDB stays running. With local development MongoDB on 127.0.0.1:27017, run `npm run verify:ai` from the checkout you want to test. It uses real provider quota (normally seven calls), starts a loopback server and creates a disposable database with its own random name and signing key. It tests a safe post, abusive post, persisted commentary, top scorer and concurrent activity, then drops only its temporary database. It exits unsuccessfully without credentials or when any check fails. It does not verify external Codespaces forwarding.

The verifier waits up to 90 seconds per AI operation, including cooldowns. It prints elapsed time, cumulative attempts, reported tokens, rate limits, retries, fallback calls and failures. A recovered 429 is visible. Unavailable commentary, rejected safe posts, incorrect answers and exhausted retry budgets still fail the run. To test one provider in isolation leave fallback disabled. Restart the preview with `npm run preview` afterwards.

### Provider limits and optional fallback

Set the primary caps AI_RPM and AI_DAILY_LIMIT to the account limits or lower. Fallback is **off by default**. To opt in with Groq primary, first verify Gemini independently with the isolated command below. Only after a successful check set GEMINI_FALLBACK_VERIFIED=true alongside AI_FALLBACK_PROVIDER=gemini and GEMINI_API_KEY. An existing Gemini fallback selection stays inactive without the verification flag. For Gemini primary select groq and supply GROQ_API_KEY. Configure both model names and set AI_FALLBACK_RPM and AI_FALLBACK_DAILY_LIMIT independently. Selecting the same provider twice or a fallback without its key fails configuration validation. Enabling fallback permits the other provider to process chat, questions and cricket data and may incur separate charges.

### Continuous simulation capacity

M3 requires live delivery of the ball within one second. M6 requires a grounded line for every ball and does not specify one provider request per ball. The score publishes first. Batching adds waiting time to commentary only. Each sequence has its own validated line and WebSocket update.

Set `COMMENTARY_BATCH_SIZE` from 3 to 5 (default 4). `COMMENTARY_MAX_WAIT_MS` defaults to 8500. It limits assembly time from the oldest recorded delivery when a worker is available. A partial batch may contain one or two balls. Queue delay, provider time and rate limits are additional. Use at least 10500 ms for five-ball batches at normal cadence.

| Full batch | Mean requests/min | Requests/day | First ball waits for batch | Reduction vs single calls |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 8 | 11,520 | 5 s | 66.7% |
| 4 | 6 | 8,640 | 7.5 s | 75% |
| 5 | 4.8 | 6,912 | 10 s | 80% |

Set `AI_TPM` and `AI_DAILY_TOKENS` separately from request limits. Configure `AI_FALLBACK_TPM` and `AI_FALLBACK_DAILY_TOKENS` for the secondary account. Groq is capped at 8,000 TPM and 200,000 tokens/day. Generic defaults of 30,000 tokens/minute and 30 million tokens/day are local ceilings, not provider allowances. The scheduler reserves 20% of minute capacity and 10% of daily capacity for interactive traffic in both dimensions. Actual provider quotas, usage by other processes and billing limits still apply.

For four-ball batches, allow at least seven background calls per minute and 9,504 per day for 10% retries. That requires at least 9 RPM and 10,560 requests/day before additional interactive load. At an illustrative 1,500 tokens per batch the baseline is 9,000 tokens/minute and 12.96 million tokens/day. Size token limits for the larger of reported usage and admission estimates, with spare capacity for retries, partial batches and user requests. Two workers need average service time below 20 seconds per full batch for this cadence. Sustained undercapacity grows the MongoDB backlog.

### Measure live coverage

With the preview stopped and local MongoDB running, use `npm run verify:commentary -- 120` for a five-minute check (30 full batches at default settings). The verifier uses real provider capacity, a temporary isolated MongoDB database and a loopback WebSocket. It checks that every ball reaches the socket and that its stored line matches the socket event. It reports coverage, missing sequence numbers, ball and commentary latency from Ball creation, attempts, fallback calls and reported tokens by provider. Missing provider usage is unknown. A failed or incomplete run exits nonzero. This does not test external forwarding. A separate test fixture exercises 429 responses without using credentials.

For provider-specific checks, run each command separately. These overrides apply only to the verification process and disable fallback so a secondary provider cannot mask a primary failure.

```bash
AI_PROVIDER=groq AI_FALLBACK_PROVIDER= GROQ_MODEL=openai/gpt-oss-20b npm run verify:commentary -- 12
AI_PROVIDER=gemini AI_FALLBACK_PROVIDER= GEMINI_MODEL=gemini-3.1-flash-lite npm run verify:commentary -- 12
```

Each check normally needs three full batches. A malformed batch can incur one extra scheduled request for the unresolved IDs, in addition to any provider throttling retries. Inspect **AI response rejected** for upstream status and allowlisted error code and field. **Commentary validation** shows row indexes, sequence IDs, validation issue codes, missing IDs and accepted count. **AI output rejected** reports invalid JSON, truncation or envelope errors. These logs omit raw provider content and prompts.

Look for **AI request failed** in the server terminal. Check provider selection and secret availability for check_provider_and_key, DNS and outbound access for dns_lookup_failed or network, credentials for 401/403, model and schema support for 400/404, and provider limits for provider_quota. The log includes the task, upstream status and retry delay when applicable. completion_truncated indicates an exhausted generation budget. schema_mismatch means the output was rejected. AI retry decision records throttling and provider delay. AI capacity wait identifies the limiting resource, estimated tokens and reset delay. quota_deferred returns a batch to pending until the known reset. quota_deadline means the wait exceeds the interactive deadline or a request cannot fit. For token_request_too_large check the token allowance and reduce batch size. For low request limits check configured RPM, daily caps and fallback. retry_limit means the attempt bound was reached. No prompt, response body or key is logged.


## Phase 7 review

Run `npm run preview` from the repository root. Open the printed URL, choose **Continue as guest**, and use the section links to reach the scorecard, feed, predictions and fan zone. Guests can read the leaderboard and ask questions. Sign up with a separate account to predict or chat. Use two independent sessions to check live updates. The dot and text in the header show connection status. A cached score can be stale while reconnecting.

### Repeatable checks

Use Node 24 with dependencies installed and MongoDB on loopback. Stop preview first so ports 3000 and 5173 are free. Run these commands sequentially. A preview dependency refresh can replace packages under an active test.

```sh
TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test
node --test scripts/preview.test.mjs
npm run build
node scripts/browser-check.cjs
```

The last command is optional for development and needs Playwright available to Node and Chromium installed in the test environment. Use NODE_PATH for an existing external Playwright module and CHROMIUM_PATH for a system Chromium executable. Set SCREENSHOTS to an output directory to capture the dashboard at 320, 390, 768 and 1280 CSS pixels. No browser package is needed by the app.

The browser check starts its own Express and Vite servers and uses a disposable MongoDB database. It checks guest navigation, signup, logout, login, fan access restrictions, over locking and scoring, live rankings, two-way chat, rejection and throttling, a boundary count against recorded balls, batch recovery and WebSocket continuity after restarting Express. AI responses including the first batch HTTP 400 come from a fixture. This checks integration and grounding, not model accuracy. The real-provider commands above can incur charges. Run them separately with fallback off before submission.

### Remaining verification

Local latency measures loopback delivery. It excludes mobile networks, a public TLS proxy and production load. Browser width checks do not substitute for physical devices or assistive technology testing. Continuous coverage requires sufficient request and token quotas. Generation errors can leave individual balls unavailable even after one repair. No deployment or public access is part of these checks.

## Zero-cost deployment preparation

See the [manual deployment and capacity guide](DEPLOYMENT.md) for Vercel, the native WebSocket backend, Atlas sizing, provider budgets and release checks. Production requires an explicit HTTPS CLIENT_ORIGIN. Local preview is unchanged.

## Competition bonuses

### Voice Ask the Match

Open **Dashboard → Fan zone → Ask the match** in an HTTPS browser or on localhost. Select **Use microphone**, allow access, speak an English question and review or edit the transcript. Select **Ask the match** to submit it. Dictation alone does not spend an AI request. **Read answer aloud** and **Stop playback** use browser speech synthesis when available.

Recognition depends on browser support, microphone permission, language and connectivity. Some browsers send audio to their own speech service. Krikbuzz receives only the text you submit. Typing and suggested questions remain available after denial or errors. Existing grounded answers and Groq limits still apply.

### Offline scorecard

Open /dashboard online at least once and wait for a score. Use the browser's install or Add to Home Screen option if supported. The installed app opens the public dashboard. Disconnect and reload /dashboard to see the timestamped last known score, batting and bowling. The offline view is read-only. Return online to reconnect and catch up. If storage is disabled, evicted or cleared, a previous score may be unavailable.

The production build generates sw.js and fingerprinted shell assets. Vercel uses the existing build command. Development mode deliberately avoids installing a worker. Codespaces dev also omits the manifest to avoid GitHub sign-in redirects. Production keeps the same-origin manifest with credentials. To try the production client locally, leave VITE_API_ORIGIN unset, run the API on port 3000 with local MongoDB, then run these commands from the repository root with port 5173 free.

```sh
npm run build
npm exec -w client -- vite preview --port 5173 --strictPort
```

### Optional wicket Web Push

Only signed-in viewers on supported browsers can enable alerts. This needs the production service worker, notification permission, a supported browser push gateway and three server-only settings. Without configuration the alert control stays hidden. On iOS use an installed Home Screen web app where supported.

1. Generate one stable VAPID pair on a trusted machine using the installed web-push CLI. Run `npx --no-install web-push generate-vapid-keys` in a **private** terminal. Its output contains a secret. Never put it in chat, screenshots, build logs or Git.
2. Store VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT (a real mailto: contact URI) in the backend secret settings. Do not set a VITE_ variable for these. Keep keys stable across restarts. No paid notification provider is needed.
3. On the production dashboard select **Enable wicket alerts** and allow notifications. Background the tab and wait for a newly committed wicket. Reconnect and confirm that replay does not repeat the alert. Select **Disable wicket alerts** to opt out. Alerts belong to the browser installation and can continue after logout. Disable them before leaving a shared device or revoke site permission.

Push is best effort. Browser/OS settings, delivery expiry and Render Free sleeping can prevent notifications. Only new simulator events generate alerts. Offline history and replay never send them.

### Bonus verification

Run the existing MongoDB-backed tests, production build and browser checks. Run `node scripts/browser-check.cjs --codespaces` to check real loopback WebSocket frames with simulated Codespaces metadata. This does not test GitHub forwarding. For the additional Chromium checks use `node scripts/browser-check.cjs --bonus` after building with VITE_API_ORIGIN unset. This uses the same optional Playwright setup as the standard browser check and expects free ports 3000 and 5173. Set SCREENSHOTS to a directory for captures.

Browser tests use real service worker registration, offline reload, API and WebSocket recovery. Recognition, speech playback, provider responses, browser push subscriptions and incoming push events are simulated. Server tests generate signed encrypted Web Push requests and validate MongoDB subscription handling without contacting a gateway. Validate microphone accuracy, audible playback, device installation and remote push delivery separately on a supported phone.

[Voice and playback screenshot](docs/bonus/voice.png) · [Offline scorecard screenshot](docs/bonus/offline.png)

## G1 · Two local WebSocket instances

The normal `npm run preview` and one-server deployment need no Redis variables. To try the optional mode, install with `npm ci`, use a dedicated local MongoDB and stop any standalone simulator using that database. Run the following from the root with Node 24. Keep the existing client origin and JWT configuration in your ignored local environment. The example overrides the database to avoid touching Atlas.

```sh
docker compose -f compose.redis.yaml up -d
# Terminal A
MONGODB_URI=mongodb://127.0.0.1:27017/krik_two REDIS_URL=redis://127.0.0.1:6379 INSTANCE_ROLE=writer PORT=3000 npm start
# Terminal B
MONGODB_URI=mongodb://127.0.0.1:27017/krik_two REDIS_URL=redis://127.0.0.1:6379 INSTANCE_ROLE=gateway WRITER_ORIGIN=http://127.0.0.1:3000 PORT=3001 npm start
```

After the first heartbeat both ports serve `/ws?matchId=demo&since=0`. The gateway forwards API requests to the writer. Stop both processes before running `docker compose -f compose.redis.yaml down`. Redis carries transient public events only.

Run the integration suite against disposable local services with
`TEST_MONGODB_URI=mongodb://127.0.0.1:27017 TEST_REDIS_URL=redis://127.0.0.1:6379 npm test`.
The cluster test uses a random database, starts real backend processes on ephemeral ports, rejects a duplicate writer, tests 25 sockets per process, and interrupts its own named Redis connections to exercise recovery. The latency measurement includes persistence and JSON parsing on one host. The AI transport is a fixture. Without both test URLs the cluster test skips.

## G2 · Innings highlights

The online dashboard shows up to two recent recaps with their match cycle and innings. On completion the model selects exactly three verified highlights covering batting, bowling and match context. A public `GET /api/matches/demo/summaries` returns `{ summaries: [...] }` newest first. Each entry includes matchId, cycle, innings, terminal seq, status and highlights. Only `ready` has three lines. The other states are `pending`, `quota_exhausted` and `unavailable`. The WebSocket `summary` message signals a refresh. Reopening a page never starts AI work.

Use the existing AI configuration on the writer. Summaries share background capacity with commentary. The free Groq allowance cannot cover continuous commentary and every innings. Missing credentials, rejected answers or interrupted jobs leave no invented recap.
