# Krikbuzz Live

Solo India AI Open Round 2 entry. Phase 4 adds fan accounts and server-enforced admin simulation. Live viewing stays public. See [requirements](REQUIREMENTS.md), [delivery order](PLAN.md), [architecture](ARCHITECTURE.md) and [contributor guidance](AGENTS.md).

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

AI_PROVIDER, GEMINI_API_KEY and GROQ_API_KEY are unused placeholders. Keep credentials in local .env or a deployment secret store. .gitignore excludes local environment files, keys, database files, dependencies and builds.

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

## Phase 4 in GitHub Codespaces

Use Node 24, npm 11 and Docker. From a clean checkout before merge, fetch and switch to the review branch. After merge use updated main instead. Run in Bash from the repository root.

```bash
git fetch origin
git switch phase-4-auth-rbac
npm ci
docker start krik-phase1 || docker run -d --name krik-phase1 -p 127.0.0.1:27017:27017 mongo:8
cp -n .env.example .env
chmod 600 .env
if ! grep -q '^JWT_SECRET=.' .env; then
  sed -i '/^JWT_SECRET=$/d' .env
  printf '\nJWT_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env
fi
export MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz
export CLIENT_ORIGIN="https://${CODESPACE_NAME}-5173.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
npm run dev:server
```

In a second root terminal run the following and open port 5173 from the Ports panel. Keep ports private. The API and MongoDB need no browser forwarding.

```bash
export __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS="${CODESPACE_NAME}-5173.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
npm run dev -w client -- --host 0.0.0.0 --port 5173
```

Use the actual HTTPS origin without a trailing slash if Codespaces shows a different address. The example uses local MongoDB. If using an existing database, set MONGODB_URI consistently for the server and admin command. JWT_SECRET must be random, private and at least 32 characters. Production requires it. Development without it permits viewing but account operations return 503. Keep the secret stable across restarts. Rotation invalidates existing sessions.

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

Open `/login` or `/signup` directly. Both pages return to `/` after authentication. Continue as guest opens the public scoreboard. In a production static host, serve index.html for both routes while forwarding /api and /ws separately.

If the score stays on Reconnecting, check Network → WS in the browser. The match connection should use the frontend host over WSS and return HTTP 101. HTTP 400 may indicate an origin mismatch. In Codespaces development, Vite accepts the exact port 5173 host from workspace metadata and Express infers its HTTPS origin when CLIENT_ORIGIN is unset or the localhost:5173 default. Remove stale custom origins or set CLIENT_ORIGIN to the exact current forwarded origin, then restart both processes. Keep origin checks enabled.
