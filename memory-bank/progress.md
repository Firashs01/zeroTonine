# Progress

## Done
- Step 1: Architecture, `ClientMessage`/`ServerMessage` contracts, `memory-bank/`, and `graphify` mapping.
- Step 2: Mobile-first UI system (`taste-skill` 8px grid, tactile keypad, 0–9 scratchpad, high-contrast warm-obsidian theme).
- Step 3: `crates/game-core` + `client/src-tauri` Tauri v2 mobile shell + `client/` Vite build.
- Step 4: `worker/` Cloudflare Worker + `GameRoom` Durable Object with strict immediate post-finish deletion.
- Step 5: End-to-end verification (`worker/e2e-test.mjs` against `wrangler dev --local` passed all 7 stages).

## v3 Update (Profile Effects & Difficulty Modes)
- Win & Lose Profile Effects (`client/src/styles.css`, `client/src/main.ts`): celebratory win glow/pulse/confetti/`+1 Win` and loss shake/dim/streak-reset, cleanly reset on new match.
- Difficulty Modes (`Facile` / `Medium` / `Difficile`) in `crates/game-core/src/rules.rs`, `worker/src/rules.ts`, `worker/src/room-do.ts`, `client/src/main.ts`: duplicate-safe per-digit hints, color legends, mid-round switch confirmation.
- Verification: `cargo test -p game-core` (6/6), `client` (`tsc --noEmit && vite build`), `worker` (`tsc --noEmit`), `worker/e2e-test.mjs` (7/7).
- Deployed Worker: `https://cipherduel-worker.deploy-cloudflare-wrangler.workers.dev` (Version ID `00095a34-f126-4098-aee3-499d562caf14`).
- APK v3: `dist-apk/number-guess-v3.apk` (24M, `arm64-v8a` + `armeabi-v7a` + `x86_64`, v2 & v3 signed).
