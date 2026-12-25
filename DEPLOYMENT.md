# Phase 8 deployment guide

Preparation only. Keep the repository private. Confirm capacity, cost and permission to deploy before connecting a Git provider or clicking Create. Linking a repository can trigger a deployment immediately.

## Decisions before launch

Use one always-on Node 24 process and one Vercel static site. Serve HTTPS and native WebSocket upgrades on the same backend port. Vercel serves React routes, with the browser connecting directly to the API. The backend owns the simulator, writes, socket subscriptions, quota counters and settlement. A second process, including a Codespace pointed at production Atlas, can advance the same match and break ordering. Disable autoscaling, automatic deploys and preview backends. Stop the old writer before starting a replacement, including during rolling updates. Expect a short reconnect window.

| Option | Suitability |
| --- | --- |
| [Render paid web service](https://render.com/pricing) | Simple managed option with [native WebSockets](https://render.com/docs/websocket). Budget roughly US$7/month for entry compute, plus transfer and data. Check outbound IP ranges and how to stop the old instance before a rollout. |
| [Render free](https://render.com/docs/free) | Idle spin-down makes it unsuitable for an unattended match. Internal ticks do not guarantee an awake instance. |
| [Small VPS](https://www.digitalocean.com/pricing/droplets) | Roughly US$6–12/month for a small VM. A fixed IP simplifies Atlas allowlisting. Run the container under restart supervision behind Caddy with TLS and WebSocket upgrades. You manage patching and monitoring. |
| [Oracle Always Free](https://www.oracle.com/cloud/free/) | Potential zero-cost VM if available. Capacity and idle reclamation make contest availability uncertain. |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby) | Consider for the static client if eligibility, private Git access, bandwidth and competition use fit the plan. |

Indicative budgets only. Current rates and account limits could not be checked from the build environment. Check taxes, bandwidth, database capacity, AI spend and any static outbound IP fees. Do not use artificial keep-alives. Choose regions close to Atlas and Indian fans.

## Manual setup after approval

1. Reserve stable frontend and backend hostnames. Confirm the storage and Groq budgets below. Stop other writers. Add only the backend's documented egress IPs to Atlas network access. Keep the working restricted readWrite account, database path `/krikbuzz` and existing URI options. Never allow the whole internet.
2. Configure a single Docker web service from the approved revision at repository root. Use the supplied Dockerfile, host-provided PORT, health path `/api/health`, TLS and WebSocket upgrades on `/ws`. Alternatively use Node 24, `npm ci --workspace server --omit=dev` and `node server/src/index.js`. Set the server variables below in encrypted settings. Start manually. Check for MongoDB connected and a rising demo sequence at `/api/matches`. Health is process liveness only.
3. Configure Vercel at the repository root with Node 24 and the checked-in `vercel.json`. Set **only** `VITE_API_ORIGIN=https://api.example.com` to the real public backend origin. No path or trailing slash. Build the approved revision. Redeploy the client when this value changes. Avoid preview URLs for production access. Only the configured frontend origin receives CORS permission and browser WebSocket upgrades.
4. Open the canonical site in a fresh browser. Check login, guest access and refreshing /dashboard. Verify OPTIONS and authenticated API calls, a 101 upgrade to `wss://api.example.com/ws?matchId=demo&since=...`, rising sequences, and catch-up after briefly disconnecting. Check a prediction, moderated chat, a grounded answer and commentary using test accounts. Confirm the sequence resumes after one controlled restart. Keep alerts on sequence age, Atlas size, AI backlog, 429s and service availability through January 31. Roll back by stopping the writer and starting the previous approved image with the same settings and database.

| Server setting | Value |
| --- | --- |
| NODE_ENV, PORT | production, host-injected port (default 3000) |
| CLIENT_ORIGIN | Exact canonical HTTPS frontend origin, e.g. `https://fans.example.com`. No trailing slash, wildcard or path. |
| TRUST_PROXY_HOPS | Default 0. Use 1 only with one trusted proxy that sets or appends the real client IP and blocks direct backend access. Verify IP-based throttling. Other topologies need a reviewed proxy policy. |
| MONGODB_URI, JWT_SECRET | Existing Atlas secret and stable high-entropy signing secret of at least 32 characters. Never set these on Vercel. |
| AI_PROVIDER, GROQ_MODEL, GROQ_API_KEY | groq, openai/gpt-oss-20b, existing server secret |
| AI_RPM, AI_DAILY_LIMIT, AI_TPM, AI_DAILY_TOKENS | Set each to the lower of the account limit and the approved budget. Defaults are local safeguards only. |
| COMMENTARY_BATCH_SIZE, COMMENTARY_MAX_WAIT_MS | 4 and 8500, or 5 and at least 10500 to reduce request count |
| AI_FALLBACK_PROVIDER, GEMINI_FALLBACK_VERIFIED | Empty and false pending independent verification |

Local Codespaces development retains `npm run preview`, same-origin API paths and Vite WebSocket proxying. Use a separate development database once production is live. Keep credentials out of logs, build arguments and Git. Gitleaks scans full history with redaction on pushes and pull requests.

## Atlas capacity through January 31, 2027

**512 MB is insufficient.** One delivery every 2.5 seconds produces 24/minute or 34,560/day without viewers. The end boundary is February 1 at 00:00 in the same time zone. These are full-day conservative estimates excluding admin deliveries, prior data and other collections.

| First day in December 2026 | Days including Jan 31 | Deliveries | Estimated ball data plus indexes |
| --- | ---: | ---: | ---: |
| 25 | 38 | 1,313,280 | 3.64 GB |
| 26 | 37 | 1,278,720 | 3.55 GB |

Reproduce with `node server/checks/storage.js` using local MongoDB 8 on port 27017. It generates a unique local scratch database and removes only that scratch database. It never reads MONGODB_URI. One 20,000-ball sample reached cycle 78 with 60 bytes of placeholder text per commentary. Mean uncompressed BSON was 2,731.7 bytes, including 2,326.5 bytes of state. Four indexes added about 42.6 allocated bytes per ball after a checkpoint. This is a local estimate of [Atlas storage usage](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/), not a measurement of the existing cluster. Index packing, commentary lengths and match distribution vary.

Multiply 95.88 MB by remaining days and add **existing usage**, fan data, predictions, chat, indexes and safety margin. Empty 512 MB lasts about 5.34 days (512 MiB about 5.60). Check the Atlas metrics now. For the current schema consider [Atlas Flex](https://www.mongodb.com/pricing) if its current capacity and traffic limits fit. Even a 5 GB allowance leaves only about 1.36 GB for everything else over 38 days. Prefer more headroom if traffic is uncertain. Check growth daily and alert at 70% and 85%. Do not rely on disk compression or TTL deletion.

### Lower-storage alternative requiring separate review

Removing every state snapshot alone still costs approximately 588 MB over 38 days. A remaining budget of 512 MB gives only 390 bytes/ball before any other data. Aim below 250 bytes amortized and measure again before relying on this option.

- Preserve immutable older records and the unique match/sequence cursor. For future writes use compact versioned events with numeric player/outcome IDs, timestamps, cycle, innings, over, scoring facts, status and exact commentary or lossless versioned wording IDs. Keep indexed over lookups and durable pending jobs.
- Save a full checkpoint at each innings boundary and periodically, for example every 60 deliveries. Rebuild from the nearest prior checkpoint using pinned engine rules and roster versions, never new randomness. Preserve exact stats, extras, free hits, targets and transitions. Verify against full records across cycles.
- Support mixed formats for old and new documents. Stream all requested REST records in sequence within the existing JSON envelope, and rebuild replay frames in bounded batches under the current watermark. Continue buffering live deliveries during replay. Current unrestricted REST history reads materialize all matching balls in memory, so avoid large since=0 probes in production. Add streaming and load tests before large-history use.
- Compare recovered states, leaderboard results, Ask statistics, replay and exact rendered lines before any cutover. No migration, expiry, pruning or historical data changes are included here.

## Groq capacity

Check [organization limits](https://console.groq.com/settings/limits) for the exact model and [rate-limit headers](https://console.groq.com/docs/rate-limits). Account quotas were not available. The scheduler reserves 20% of minute budgets and 10% of daily budgets for interactive traffic. This table assumes full batches with no repairs, retries, missed assembly deadlines or competing applications.

| Batch | Mean requests/min | Calls/day | Minimum configured RPM | Minimum daily requests |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 8 | 11,520 | 10 | 12,800 |
| 4 | 6 | 8,640 | 8 | 9,600 |
| 5 | 4.8 | 6,912 | 7 | 7,680 |

Four-ball batches require 328,320 base calls over 38 days. At a sample scheduler reservation of 1,793 tokens per four-ball request, plan for 10,758 tokens/minute and 15,491,520/day. Including the reserves requires at least 13,448 TPM and 17,212,800 tokens/day at that estimate. The reservation includes the response allowance and differs from measured billed tokens. Five-ball requests have larger prompts. Measure each setting with `npm run verify:commentary -- 24` in isolation after authorizing provider use. Divide reported total tokens by measured calls and review peaks, retries, header resets and missing usage. Budget extra for moderation, questions and repairs.

For example, 1,000 requests/day would permit at most 900 background requests or 3,600 balls at batch four. A 200,000 token/day ceiling at 1,793 tokens per call would allow only 100 background requests. These are illustrative limits. A low free quota cannot sustain continuous commentary. Use an approved higher quota or explicitly accept gaps. Never bypass moderation. A depleted budget can delay or prevent AI features while delivery continues. Local counters reset on restart. Apply provider spending limits independently.
