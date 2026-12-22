# Krikbuzz Live architecture

## Running in Phase 1

One npm workspace root manages a React SPA and one Node.js modular monolith. Vite compiles TypeScript and Tailwind for the browser. The client currently renders a static development shell.

Node loads root environment settings before Express starts. Zod validates the port, HTTP origin, mode and MongoDB URI format. When configured, Mongoose connects before the listener opens. Connection failure stops startup. Production requires a URI. Local health-only development can omit it. Health indicates HTTP liveness and does not query the database.

Express allows browser access from the configured origin, limits JSON bodies to 32 KiB and returns generic JSON errors. CORS is a browser policy. Future protected routes must verify identity and roles independently.

## Approved boundaries for later phases

- Keep HTTP and native WebSocket (ws) handling in the same server. Authenticate with JWT and bcrypt.
- Persist monotonically increasing delivery sequences across demo loops and restarts. Simulate player-aware deliveries with strike rotation every 2.5 seconds. Buffer incoming events during ordered replay and discard duplicates before switching to live delivery.
- Enforce prediction uniqueness and over locks on the server. Make settlement idempotent.
- Select Gemini or Groq through server configuration. Generate commentary asynchronously. Compute statistics including top scorer deterministically in MongoDB and refuse unsupported questions.

These modules have no routes, collections or workers in Phase 1.
