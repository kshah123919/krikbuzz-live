# ₹0 deployment guide

Preparation only. Keep the repository private. Confirm capacity, cost and permission to deploy before connecting a Git provider or clicking Create. Linking a repository can trigger a deployment immediately.

## Decisions before launch

Use one always-on Node 24 process and one Vercel static site. Serve HTTPS and native WebSocket upgrades on the same backend port. Vercel serves React routes, with the browser connecting directly to the API. The backend owns the simulator, writes, socket subscriptions, quota counters and settlement. A second process, including a Codespace pointed at production Atlas, can advance the same match and break ordering. Disable autoscaling, automatic deploys and preview backends. Stop the old writer before starting a replacement, including during rolling updates. Expect a short reconnect window.

### Hosting under a strict ₹0 budget

The most practical candidate is **an existing university or student lab Linux machine with permission for continuous use**, power, internet, a stable allowed outbound address and a public TLS ingress already included. Run Node and Ollama on the same host with a reverse proxy for HTTPS and WSS. Plan for 8 GB RAM and several CPU cores as a starting test size for a small quantized model. Measure contention under 50 clients before accepting the host. Obtain approval for external access, private credentials, data handling and uninterrupted use through January 31. An ordinary sleeping laptop cannot meet this requirement.

| Option | Free eligibility and capacity | Uptime and suitability |
| --- | --- | --- |
| [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | Historically up to 4 Arm OCPUs and 24 GB aggregate on A1, subject to current tenancy quota, region, identity and card verification. | Full VM supports Node, native WS, TLS and loopback inference. Free shape availability and idle reclamation are risks. Verify current grants, never select billable resources or rely on trial credits. |
| [Render Free](https://render.com/docs/free) | Historically 512 MB, 0.1 CPU and 750 free instance hours per workspace/month. Check account eligibility, remaining hours and egress. | Supports WebSockets but can sleep after 15 minutes without qualifying inbound traffic. Internal simulator ticks do not guarantee uptime. Too small for a local LLM. |
| [GitHub Codespaces](https://docs.github.com/en/codespaces/setting-your-user-preferences/setting-your-timeout-period-for-github-codespaces) | A typical two-core machine has 8 GB. Personal free hours are metered. | Development only. GitHub documents a 30-minute default idle timeout and maximum session lifetime of 12 hours. |
| [Hugging Face Spaces](https://huggingface.co/docs/hub/spaces-overview) | Free CPU Basic has 2 vCPU, 16 GB RAM and ephemeral disk. | [Sleeps after 48 inactive hours](https://huggingface.co/docs/hub/spaces-gpus). Only outbound ports 80, 443 and 8080 are allowed. This rules out ordinary direct Atlas connections. |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby) | Static React client only, subject to personal noncommercial eligibility, Git integration and transfer limits. | Keep Node, WebSockets and the simulator on the persistent host. Do not use a scheduled serverless function to emulate a persistent process. |

GitHub and Hugging Face restrictions were checked in their published documentation sources. The direct Oracle and Render documentation pages returned HTTP 403 here. Their figures are planning references requiring confirmation before signup. No account eligibility or public uptime was tested. Avoid synthetic keep-alives, billing upgrades and services requiring overage charges. If no suitable host is available, uninterrupted public availability cannot be guaranteed for ₹0.

## Manual setup after approval

1. Reserve stable frontend and backend hostnames. Confirm the storage and Groq budgets below. Stop other writers. Add only the backend's documented egress IPs to Atlas network access. Keep the working restricted readWrite account, database path `/krikbuzz` and existing URI options. Never allow the whole internet.
2. For local inference prefer native Node on the approved machine. For a containerized API, configure a single Docker web service from the approved revision at repository root. Use the supplied Dockerfile, host-provided PORT, health path `/api/health`, TLS and WebSocket upgrades on `/ws`. Alternatively use Node 24, `npm ci --workspace server --omit=dev` and `node server/src/index.js`. Set the server variables below in encrypted settings. Start manually. Check for MongoDB connected and a rising demo sequence at `/api/matches`. Health is process liveness only.
3. Configure Vercel at the repository root with Node 24 and the checked-in `vercel.json`. Set **only** `VITE_API_ORIGIN=https://api.example.com` to the real public backend origin. No path or trailing slash. Build the approved revision. Redeploy the client when this value changes. Avoid preview URLs for production access. Only the configured frontend origin receives CORS permission and browser WebSocket upgrades.
4. Open the canonical site in a fresh browser. Check login, guest access and refreshing /dashboard. Verify OPTIONS and authenticated API calls, a 101 upgrade to `wss://api.example.com/ws?matchId=demo&since=...`, rising sequences, and catch-up after briefly disconnecting. Check a prediction, moderated chat, a grounded answer and commentary using test accounts. Confirm the sequence resumes after one controlled restart. Keep alerts on sequence age, Atlas size, AI backlog, 429s and service availability through January 31. Back up before launch. After v1 compact writes begin, roll back only to a v1-aware reader. The Phase 8 binary cannot interpret new rows.

| Server setting | Value |
| --- | --- |
| NODE_ENV, PORT | production, host-injected port (default 3000) |
| CLIENT_ORIGIN | Exact canonical HTTPS frontend origin, e.g. `https://fans.example.com`. No trailing slash, wildcard or path. |
| TRUST_PROXY_HOPS | Default 0. Use 1 only with one trusted proxy that sets or appends the real client IP and blocks direct backend access. Verify IP-based throttling. Other topologies need a reviewed proxy policy. |
| MONGODB_URI, JWT_SECRET | Existing Atlas secret and stable high-entropy signing secret of at least 32 characters. Never set these on Vercel. |
| AI_PROVIDER, OLLAMA_MODEL | ollama and qwen2.5:1.5b for the local candidate. No cloud key needed. |
| GROQ_MODEL, GROQ_API_KEY | Only for limited AI_PROVIDER=groq testing. Keep the existing server secret. |
| AI_RPM, AI_DAILY_LIMIT, AI_TPM, AI_DAILY_TOKENS | Set each to the lower of the account limit and the approved budget. Defaults are local safeguards only. |
| COMMENTARY_BATCH_SIZE, COMMENTARY_MAX_WAIT_MS | 5 and 11000 by default. Replace explicit 4 and 8500 overrides to use full five-ball batches |
| AI_FALLBACK_PROVIDER, GEMINI_FALLBACK_VERIFIED | Empty and false pending independent verification |

Local Codespaces development retains `npm run preview`, same-origin API paths and Vite WebSocket proxying. Use a separate development database once production is live. Keep credentials out of logs, build arguments and Git. Gitleaks scans full history with redaction on pushes and pull requests.

## Atlas capacity through January 31, 2027

**The new deliveries fit in 512 MB under the sample assumptions.** This excludes existing data, other collections, manual deliveries and operating margin. Atlas was not queried. Check current usage before committing to the free tier.

| First full day in December 2026 | Days including Jan 31 | At 2.5 seconds/ball | New ball data plus indexes |
| --- | ---: | ---: | ---: |
| 25 | 38 | 1,313,280 | 290.47 MB |
| 26 | 37 | 1,278,720 | 282.83 MB |

Run `node server/checks/storage.js` with MongoDB 8 on loopback port 27017. This creates and removes only a uniquely named scratch database. It never reads the Atlas secret. The repeat benchmark inserted 20,000 simulated deliveries reaching cycle 79, transitioned every row through pending, running and ready with a synthetic selection ID, then waited 65 seconds for a WiredTiger checkpoint. No model or published content was involved.

- Mean BSON data was 178.58 bytes including 8.75 bytes of compressed checkpoints per delivery. Four indexes added 42.60 allocated bytes per delivery. Total **221.18 bytes** versus 2,774.25 previously, a 92% reduction. A separate direct-insert sample measured 221.27 bytes.
- Use decimal MB for planning. Daily growth is 34,560 × 221.181 bytes or 7.64 MB. For 38 days, 221.53 MB remains for all prior data, chat, predictions, users and headroom. Reserving 20% of the cluster leaves about 119 MB for existing and other data. A 250-byte stress scenario requires 328.32 MB for new deliveries alone.
- [Atlas free limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/) also include operations and bandwidth. Local index allocation and compression can differ. Check actual data and index size daily, including the first full day. Review at 70% and 85% usage. Avoid frequent complete history downloads. No TTL, pruning or migration is included. Do not run two writers.
- Older rows keep their full scorecards. The new format retains scoring fields, outcome, timestamps and durable commentary status. Every 64th block boundary carries a compressed checkpoint. See [recovery and compatibility](ARCHITECTURE.md#compact-journal-version-1).

## AI feasibility and verification

M6 requires one model-generated line from each ball. The engine does not manufacture a line when the provider is absent. It supplies only valid wording options derived from recorded facts. The model composes by choosing opening and ending IDs per unique sequence, then the server validates, persists and replays the selection. This is constrained composition with reusable phrases. It does not generate unrestricted prose. Confirm this interpretation with judges if they require free-form generation. A cached phrase chosen without inference for a new ball would not meet the requirement.

### Verified account limits supplied for Groq GPT-OSS 20B

The application clamps configured Groq budgets to 10 RPM, 100 requests/day, 8,000 TPM and 200,000 tokens/day, retaining lower user settings. The scheduler protects 20% of minute and 10% of daily budgets for interactive traffic. Headers, cooldowns, retries and competing activity can reduce available capacity. The process-local counters reset on restart. Provider limits remain authoritative across processes and restarts. Never restart to obtain more quota.

| Batch | Calls/min | Calls/day | Base calls in 38 days | Maximum lines/day with 85 commentary calls |
| --- | ---: | ---: | ---: | ---: |
| 3 | 8 | 11,520 | 437,760 | 255 |
| 4 | 6 | 8,640 | 328,320 | 340 |
| 5 | 4.8 | 6,912 | 262,656 | 425 |

This assumes perfect batches and zero repairs. A five-ball batch needs COMMENTARY_MAX_WAIT_MS of at least 10500 at this cadence. Even then at most 16,150 of 1,313,280 lines (1.23%) fit the request allowance. At exactly three seconds per ball the minimum is still 5,760 five-ball calls/day. Five daily background calls are protected for innings summaries. Long quota blocks end as quota_exhausted and stale pending jobs expire without deleting the delivery. Posting fails closed and Ask can be unavailable when interactive quotas run out.

Across 38 days the account provides at most 3,800 calls and 7.6 million tokens including chat and Ask. At the illustrative prior reservation of 1,793 tokens per four-ball request, demand would be 10,758 tokens/minute, 15,491,520/day and 588,677,760 over 38 days. Actual billed tokens depend on provider usage reports. Even unusually short answers cannot solve the daily request limit.

### Free AI candidates

- **Local Ollama** is implemented as an opt-in alternative for all three features. It has no hosted model quota. It requires an existing authorized machine with enough memory, compute, electricity and network already covered. A small model can misclassify abuse or misunderstand questions. Do not approve it solely from a fixture test.
- [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) lists 10,000 free neurons/day. The [published pricing source](https://github.com/cloudflare/cloudflare-docs/blob/1a32f045780625361212566fe08c07ca1205bb79/src/content/docs/workers-ai/platform/pricing.mdx) lists Llama 3.2 1B at 2,457 neurons per million input tokens and 18,252 per million output tokens. An illustrative 600 input and 100 output tokens × 8,640 calls would consume 28,507 neurons/day before interactive traffic. A much smaller encoding would need independent testing. No integration or signup was performed.
- [Gemini free tier](https://ai.google.dev/gemini-api/docs/rate-limits) availability depends on model, region and project. Its prior fallback remains unverified and disabled. Check account entitlements and data-use terms before allowing fan content. Do not split traffic across accounts to bypass limits.

### Local candidate checklist

1. On an approved existing machine, check model license, disk and memory first. Install [Ollama](https://github.com/ollama/ollama/blob/main/docs/api.md) and pull one local model such as `ollama pull qwen2.5:1.5b`. Alternatives are llama3.2:1b and llama3.2:3b. Use only downloaded local weights. Keep Ollama private on 127.0.0.1:11434 and disable its cloud features. The API and model must share loopback. The standalone API Docker image cannot see a host daemon via its own loopback.
2. Set AI_PROVIDER=ollama, OLLAMA_MODEL=qwen2.5:1.5b, AI_FALLBACK_PROVIDER empty and GEMINI_FALLBACK_VERIFIED=false. Remove any Groq-specific overrides of shared AI limits when switching to local execution. For loopback only, use the generic .env.example budgets. No cloud key is sent. Requests use a fixed URL, schema, bounded output and eight-second timeout.
3. With local scratch MongoDB available and preview stopped, run `npm run verify:ai` then `npm run verify:commentary -- 120`. Check all 120 lines, ordered ball latency below one second, simultaneous questions and moderation, sustained throughput above 0.4 balls/second and no accumulating queue. Test multiple languages, abuse, innocent cricket phrases, prompt injection and unknown questions. Reject the setup if those checks fail. First warm the model to avoid cold-start timeouts.
4. The adapter was tested with simulated Ollama responses only. No installed model was available in the development environment. Continuous real inference, physical device latency, public hosting and moderation quality are outstanding. If an eligible host cannot deliver these, the full always-live and M5/M6 requirements remain unproven at ₹0.

## Optional G1 and G2 settings

For the ₹0 Render Free and Vercel Hobby setup keep one backend and leave REDIS_URL, INSTANCE_ROLE and WRITER_ORIGIN unset. The default writer retains the existing MongoDB, VAPID, CORS, WSS and AI settings. No frontend variable changes are needed. Allow creation of the summary collection and unique index. Monitor Atlas space for two small additional records per complete cycle. Groq production limits still apply, including 100 requests per day across tasks for the configured free model. Local scheduler counters reset on process restart. Provider limits remain authoritative.

The two-instance exercise in README uses local Redis 7 and MongoDB. Both processes require the same MongoDB database, Redis endpoint and CLIENT_ORIGIN. Set INSTANCE_ROLE to writer on one and gateway on the other. Set WRITER_ORIGIN only on the gateway to the exact trusted writer origin without a trailing slash. Only loopback allows HTTP. Avoid routing that origin back to the gateway. Keep Redis private and use authenticated rediss:// outside loopback. Use distinct database names per environment. Never expose Redis credentials in Vite. Gateways need no AI or VAPID keys.

Stop any old standalone writer first. Start the configured writer, then the gateway. Verify a rising sequence on both sockets and test reconnect with a known cursor. After a crash allow up to 15 seconds for lease expiry before starting the replacement writer. Health checks alone do not establish pub/sub readiness. Roll back by stopping both instances and restarting a single process without Redis variables. No data migration or historical deletion is required.

Verification is local only. No hosted multi-instance service, public latency, free-tier uptime, live provider summary coverage or 100,000-client capacity was verified. Do not provision another hosted instance or broker on the assumption that it is free.

## Dedicated Gemma 4 verification

Use only an existing free, billing-disabled Google project with both model IDs available. Keep the existing GEMINI_API_KEY and GROQ_API_KEY in Codespaces secrets or the ignored root .env. Never paste them into a terminal command. Stop any other test sharing these quotas. The comparison uses no database and the full test uses a disposable local database, never Atlas.

### Short comparison first

Run in the Codespaces terminal at the repository root. Keep the same settings for both models. Omit the checkout commands if the current checkout already contains this revision.

```bash
git fetch origin
git switch feat/gemma-commentary
git pull --ff-only origin feat/gemma-commentary
npm ci
export AI_PROVIDER=groq AI_BACKGROUND_PROVIDER=gemma AI_FALLBACK_PROVIDER=''
export GEMMA_OUTPUT_MODE=schema GEMMA_THINKING_LEVEL=minimal
export COMMENTARY_BATCH_SIZE=5 COMMENTARY_MAX_WAIT_MS=11000
export GEMMA_FALLBACK_MODEL=''
npm run compare:gemma
```

The comparison disables fallback so a success belongs to the displayed model. Each model gets the same first and last five deliveries of a controlled innings plus one recap. Expect six generation calls across both models before retries, at most 18, plus model discovery. A 60-second pause separates generation windows. The comparison stops switching models on throttling. A nonzero exit means at least one check failed. Inspect each model’s JSON separately. Look for ready 10, recap 3, few 503s and low elapsedMs. If neither passes, stop and investigate. Missing usage counts do not imply free tokens.

### Full run after comparison

Keep the same terminal environment. Wait for any cooldown and check the remaining project quota. Use **one** of these selections based on the observed result. The first command is an example, not a model recommendation.

```bash
export GEMMA_MODEL=gemma-4-26b-a4b-it
# For 31B instead, uncomment the next line.
# export GEMMA_MODEL=gemma-4-31b-it
docker start krikbuzz-mongo
npm run verify:gemma
```

Skip the Docker command when MongoDB is already running locally on port 27017. If the container is missing and the port is free, create it with `docker run -d --name krikbuzz-mongo -p 127.0.0.1:27017:27017 -v krikbuzz-mongo-data:/data/db mongo:8`. Do not run another simulator against production.

1. The check requires successful model discovery and a valid five-ball response via the same adapter as the writer. It exits on failure. Network failures establish nothing about model access.
2. If a provider 400 identifies thinking configuration as unsupported, omit it by setting `GEMMA_THINKING_LEVEL=''` and test again. For rejected response schema or MIME fields, explicitly try `GEMMA_OUTPUT_MODE=prompt`. This sends the schema in the prompt and applies the same strict local validation. A prompt-mode pass does not certify native structured output. Do not retry authorization, quota or billing failures as format errors.
3. A successful preflight starts a roughly five-minute run. It uses a defined sequence of 120 legal outcomes, actual simulator cadence, native sockets and one completed innings. Expect 24 full batches and one summary plus one preflight generation before retries. Check for 120 ready lines, zero missing sequences, a ready three-highlight summary and a zero process exit. Peak rolling requests, provider-reported tokens, latency percentiles and extrapolated daily calls describe this sample only. Missing usage reports fail verification. The aggregate usage object includes preflight, the throughput sample excludes it.
4. Use only the settings that passed. The owner confirmed native 26B JSON preflight, but the original sustained run delivered only 30/120 lines. Verify again after these changes. Never turn on billing to resolve quota issues.

### Render writer settings after approval

Keep the existing server-side GROQ_API_KEY, GEMINI_API_KEY, MongoDB URI, JWT secret, frontend origin, port and TRUST_PROXY_HOPS=1. Do not configure keys on Vercel. The following candidate settings require successful verification first. Blank entries can be removed in Render.

```dotenv
AI_PROVIDER=groq
GROQ_MODEL=openai/gpt-oss-20b
AI_RPM=10
AI_TPM=8000
AI_DAILY_LIMIT=100
AI_DAILY_TOKENS=200000
AI_FALLBACK_PROVIDER=
GEMINI_FALLBACK_VERIFIED=false
AI_BACKGROUND_PROVIDER=gemma
GEMMA_MODEL=gemma-4-26b-a4b-it
GEMMA_FALLBACK_MODEL=
GEMMA_OUTPUT_MODE=schema
GEMMA_THINKING_LEVEL=minimal
COMMENTARY_BATCH_SIZE=5
COMMENTARY_MAX_WAIT_MS=11000
```

Use the verified winner as GEMMA_MODEL. Keep GEMMA_FALLBACK_MODEL empty unless both models passed independently. If 26B is primary, test optional failover separately with `GEMMA_FALLBACK_MODEL=gemma-4-31b-it npm run verify:gemma`. Reverse the IDs if 31B is primary. Check alternateCalls to see whether fallback actually occurred. Without an alternate call, the live failover path remains untested.

Both Google models have reported limits of 30 RPM, 16,000 TPM and 14,400 RPD. Shared project quota is unknown. The application uses one combined ledger with the same ceilings, never their sum. It retains the 80% minute and 90% daily background safeguards. A steady 25 requests per five minutes projects to 7,200/day. An extra retry on every request would reach 14,400/day and exceed the local background allowance of 12,960/day. Retries improve transient recovery but cannot fix sustained provider overload.

The dedicated route uses GEMMA_MODEL independently of GEMINI_MODEL. It enforces the supplied 30 RPM, 16,000 TPM and 14,400 RPD with the existing background safeguards. No separate provider daily token allowance was supplied. The internal daily upper bound derives from 16,000 × 1,440. Provider limits and headers remain authoritative. The per-process ledgers are independent, so avoid sharing the same keys across concurrent test and production workloads. Removing AI_BACKGROUND_PROVIDER restores the original routing. No migration is needed.
