# ZeroToNine

A **mobile-first, 2-player real-time number-guessing duel** built with **Rust + Tauri v2** on the client and **Cloudflare Workers + Durable Objects** on the backend.

- **Zero Login / Zero Accounts:** Open the app, create a room or join with a 6-character code, and play immediately.
- **Difficulty Modes:**
  - **Facile (Easy):** Per-digit color feedback — **Green** (exact), **Orange** (misplaced, duplicate-safe without double-counting), **Red** (absent).
  - **Medium:** Per-digit **Green** (exact) and **Red** (wrong position or absent).
  - **Difficile (Classic):** Aggregate `Exact` and `Mis` counts only.
- **Win & Lose Profile Effects:** Session profile card with celebratory animations (`+1 Win`, confetti burst, green glow) on victory and shake/dim feedback on loss.
- **Zero-Trace Ephemeral Data:** Secrets, guess history, and session tokens live only in an active Durable Object (`GameRoom`) and are **immediately wiped** (`storage.deleteAll()`, `DROP TABLE`, `deleteAlarm()`) when a match finishes or expires.

---

## Screenshots

| Home & Mode Picker | Active Play (`Facile`) | Win Profile Effect | Session Leaderboard |
| :---: | :---: | :---: | :---: |
| ![Home](docs/screenshots/home.png) | ![Gameplay](docs/screenshots/gameplay-easy.png) | ![Win Result](docs/screenshots/win-result.png) | ![Leaderboard](docs/screenshots/leaderboard.png) |

---

## Architecture

```mermaid
flowchart LR
  subgraph Mobile["Mobile Client (Tauri v2 + Vite TS)"]
    UI["Playful Light UI<br/>(Home, Setup, Match, Stats)"]
    CORE["Rust Core (game-core)<br/>Validation & Scoring"]
    WS_C["RoomSocketClient<br/>(wss:// + Auto-Reconnect)"]
    UI --> CORE
    UI --> WS_C
  end

  subgraph CF["Cloudflare Edge"]
    W["Worker Router<br/>POST /rooms, /rooms/:code/join, GET /ws/:code"]
    DO["GameRoom Durable Object<br/>(1 instance per room_code)"]
    SQL["Ephemeral SQLite + Alarms<br/>(Wiped on Finish/Expiry)"]
    W --> DO
    DO --> SQL
  end

  WS_C <-->|"HTTPS / WSS"| W
```

---

## Real-Time Match & Wipe Flow

```mermaid
sequenceDiagram
  actor Host
  participant DO as GameRoom Durable Object
  actor Guest

  Host->>DO: POST /rooms (rules + difficulty)
  DO-->>Host: room_code + host_token
  Host->>DO: WSS auth(room_code, host_token)

  Guest->>DO: POST /rooms/:code/join
  DO-->>Guest: guest_token + rules
  Guest->>DO: WSS auth(room_code, guest_token)

  Host->>DO: lock_secret(secret)
  Guest->>DO: lock_secret(secret)
  DO-->>Host: game_started (turn: host)
  DO-->>Guest: game_started (turn: host)

  loop Round-by-Round
    Host->>DO: submit_guess(guess)
    DO-->>Host: guess_result (exact, misplaced, digit_hints)
    DO-->>Guest: guess_result (exact, misplaced, digit_hints)
  end

  Note over DO: Exact match / Forfeit / Timeout
  DO-->>Host: game_finished (secrets_revealed, wiped: true)
  DO-->>Guest: game_finished (secrets_revealed, wiped: true)
  DO->>DO: Close sockets + deleteAlarm() + DROP TABLE + deleteAll()
```

---

## Project Structure

```text
.
├── crates/game-core/       # Shared Rust crate: GameRules, Difficulty, protocol, scoring & tests
├── client/                 # Vite + TypeScript mobile-first UI
│   ├── src/                # main.ts, styles.css, transport.ts, types.ts
│   └── src-tauri/          # Tauri v2 mobile shell (Android & iOS)
├── worker/                 # Cloudflare Worker + WebSocket-Hibernation GameRoom Durable Object
│   ├── src/index.ts        # HTTP/WS router
│   ├── src/room-do.ts      # GameRoom DO state machine + immediate wipe
│   ├── src/rules.ts        # Rule validation & Easy/Medium/Difficult scoring
│   └── e2e-test.mjs        # End-to-end WebSocket + wipe verification
├── .env.example            # Root environment template
├── client/.env.example     # Client Vite environment template
└── .gitignore              # Excludes .env, signing/, dist-apk/, target/, node_modules/, .wrangler/
```

---

## Environment & Security Setup

1. **Client Environment:**
   ```bash
   cp client/.env.example client/.env
   ```
   Set `VITE_API_BASE_URL` in `client/.env`:
   - Local development: `http://127.0.0.1:8787`
   - Deployed Worker: `https://your-worker.your-subdomain.workers.dev`

2. **Android Signing (Local Only — Never Committed):**
   Store your `.jks` keystore inside `signing/` (gitignored) and keep passwords out of git.

---

## Running & Testing

### 1. Start the Backend (Cloudflare Worker)
```bash
npm run dev:worker
```

### 2. Start the Frontend (Mobile Web Preview)
```bash
npm run dev:client
```
Open `http://localhost:5173` in two mobile-sized browser tabs (`390×844` in DevTools) to play Host vs. Guest locally.

### 3. Run Automated Tests
```bash
# Rust core unit tests
npm run test:core

# Client TypeScript & Vite production build
npm run build:client

# Worker TypeScript check
npm --prefix worker run typecheck

# Full E2E test (requires `npm run dev:worker` running on :8787)
npm run test:e2e
```

### 4. Deploy Worker & Build Android APK
```bash
# Deploy Cloudflare Worker + Durable Object
npm run deploy:worker

# Build Android APK (from client/)
cd client && npx tauri android build --apk --target aarch64 armv7 x86_64
```
