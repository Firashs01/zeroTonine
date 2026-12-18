# CipherDuel Worker — Cloudflare Workers Free plan

SQLite-backed Durable Object per room (`new_sqlite_classes = ["GameRoom"]`, see `wrangler.toml`),
WebSocket Hibernation (`acceptWebSocket` + `webSocketMessage/Close/Error`, auth via
`serializeAttachment`), 30-min cleanup alarm on creation, `deleteAll()` wipe on finish.
No accounts, no persistent DB — finished matches leave zero rows.

## Run locally
```bash
npm run dev:worker            # root: wrangler dev --local --port 8787 -c worker/wrangler.toml
npm run dev:client            # second terminal — http://localhost:5173
node worker/e2e-test.mjs      # while dev is up: create→join→lock→reconnect→win→wipe verified
```

## Deploy to Cloudflare (Free plan)
```bash
cd worker && npx wrangler login   # once
npm run deploy:worker             # root: wrangler deploy -c worker/wrangler.toml
# -> https://cipherduel-worker.<your-subdomain>.workers.dev  (wss://…/ws/<CODE> works automatically)
VITE_API_BASE_URL=https://cipherduel-worker.<your-subdomain>.workers.dev cargo tauri android dev
```

## Staying inside Free limits
- **100,000 requests/day**: a whole match ≈ 3 HTTP calls (create/join) — WS messages are not billed as requests.
- **SQLite DO storage**: 1 row/room, dropped on finish; abandoned rooms self-delete via alarm ≤30 min. Free SQLite DO limits (storage/rows) are never approached.
- **GB-seconds / duration**: hibernation means idle DOs consume **zero** active duration; CPU only burns on message handling. Don't add `setInterval` polling — alarms drive timers.
- **Alarms**: one pending alarm per DO at a time (`setAlarm` replaces); we always arm the *earliest* of idle/turn-deadline/reconnect-grace.
