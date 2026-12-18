# Tech Context

## Stack
- **Shared Core (`crates/game-core`)**: Rust crate (`serde`, `serde_json`, `thiserror`) defining `GameRules`, `ClientMessage`, `ServerMessage`, `RoomPhase`, `GuessRecord`, `Feedback`, number validation, and guess scoring.
- **Mobile Client (`client/`)**:
  - **Tauri v2** (`client/src-tauri`) with `#[cfg_attr(mobile, tauri::mobile_entry_point)]`, `tokio-tungstenite` (or WebSocket in Rust/webview), and Tauri commands for validation, scoring preview, and session management.
  - **Frontend (`client/src/`)**: Vite + TypeScript + vanilla CSS (strict 8px grid, mobile-only portrait layout, `taste-skill` anti-slop high-contrast design).
- **Realtime Backend (`worker/`)**:
  - **Cloudflare Workers + Durable Objects** (`wrangler.toml`, TypeScript).
  - One `GameRoom` Durable Object per `room_code` (unambiguous 6-char alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` avoiding `0/O/1/I`).
  - WebSocket Hibernation / in-memory + transactional DO storage for active match, with alarm TTL and immediate `storage.deleteAll()` on finish/expiry.

## Key WebSocket Message Contracts
### `ClientMessage` (Client -> Server)
- `auth { room_code, player_token }` (initial handshake / reconnect)
- `lock_secret { secret }`
- `submit_guess { guess }`
- `forfeit`
- `ping`

### `ServerMessage` (Server -> Client)
- `room_snapshot { room_code, you_are, phase, rules, players, current_turn, turn_deadline_ms, history, your_secret_locked }`
- `player_joined { role, connected }`
- `player_connection { role, connected }`
- `secret_locked { role }`
- `game_started { current_turn, turn_deadline_ms }`
- `guess_result { round, by, guess, exact, misplaced, next_turn, turn_deadline_ms }`
- `game_finished { reason, winner, secrets_revealed, wiped: true }`
- `error { code, message }`
- `pong`

## Durable Object Lifecycle & Cleanup Rules
- **Creation**: `POST /rooms` generates a 6-char `room_code`, derives `idFromName(room_code)`, initializes DO with `rules` and `host_token`, sets idle alarm (e.g. 15 min).
- **Join**: `POST /rooms/:code/join` (or `GET /ws/:code` with `?action=join`) issues `guest_token` if slot is open.
- **Disconnect / Reconnect Grace**: If a player disconnects during `SecretSetup` or `Playing`, DO starts a 45-second reconnect grace timer (alarm). If they reconnect with `(room_code, player_token)` in time, state is restored via `room_snapshot`. If grace expires, opponent wins by forfeit.
- **Immediate Wipe on Finish**: On `win`, `forfeit`, `timeout_forfeit`, or `expired`:
  1. Broadcast `game_finished` (with `wiped: true`).
  2. Close both WebSockets (`1000`, `"game_finished"`).
  3. Clear all in-memory maps/fields (`roomState = null`).
  4. Call `await this.state.storage.deleteAll()` and `await this.state.storage.deleteAlarm()`.
