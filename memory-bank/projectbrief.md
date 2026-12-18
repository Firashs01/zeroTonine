# Project Brief — CipherDuel (2-Player Mobile Number Guessing Game)

## Global Objective
Build a mobile-only (Android & iOS) 2-player real-time number-guessing game using **Rust** and **Tauri v2** on the client, backed by **Cloudflare Workers + Durable Objects** for real-time room state and WebSockets (`wss://`).

## Core Product Rules
1. **Mobile-First Only:** Portrait-first, thumb-friendly numeric keypads, zero desktop chrome or multi-column clutter.
2. **Zero Login / Instant Access:** No accounts, emails, or passwords. Players immediately **Create a Room** or **Join with a Room Code**. Short-lived, per-session player tokens (`player_token`) live only in ephemeral memory/session state.
3. **Host Room & Rule Setup:**
   - `digit_count`: 3 to 6 digits
   - `allow_duplicates`: boolean (duplicate digits allowed vs. unique digits only)
   - `allow_leading_zero`: boolean (leading zero allowed vs. disallowed)
   - `feedback_style`: `exact_and_misplaced` (bulls & cows) | `exact_only` (exact position count only)
   - `turn_timer_secs`: optional (`null` or seconds e.g. 30, 45, 60, 90)
4. **Secret Lock-In & Round-by-Round Real-Time Play:**
   - Both players enter and lock in their private secret number. Opponent's secret is never revealed during active play.
   - Once both secrets are locked, play proceeds round-by-round over WebSockets.
   - Server validates guesses against room rules, scores against opponent's hidden secret, appends to shared round history, and broadcasts results and turn changes immediately.
   - Reconnect grace window via `(room_code, player_token)` for brief mobile network drops or app backgrounding.
5. **Ephemeral Data — Delete Everything When Game Finishes:**
   - No persistent user profiles, accounts, or long-term match history database.
   - Active room state is ephemeral in a Cloudflare Durable Object (one instance per `room_code`) with alarms/TTL.
   - As soon as a game finishes (win, forfeit, or room closed/expired), **wipe/delete all room data** (secrets, guess history, tokens, room state) from Durable Object memory and storage (`state.storage.deleteAll()`) immediately, and reset local ephemeral match state on both clients.
