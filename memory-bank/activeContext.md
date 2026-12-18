# Active Context

## Current Focus
v3 features (Win & Lose Profile Effects + Easy/Medium/Difficult Modes) implemented, tested, Worker deployed, and `dist-apk/number-guess-v3.apk` built and signed.

## Summary of Completed Work
- **Win & Lose Profile Effects**: Added session profile card (`Wins`, `Losses`, `Streak`) with celebratory green glow, pulse, floating `+1 Win` badge, CSS confetti burst, and `"You Won!"` badge on win; soft red glow, horizontal shake, dim fade, streak reset, and `"Game Over"` badge on loss. Resets cleanly on new match.
- **Difficulty Modes (`Facile` / `Medium` / `Difficile`)**:
  - Added `Difficulty` & `DigitHint` to `crates/game-core`, `worker/src/rules.ts`, `worker/src/room-do.ts`, and `client/src/`.
  - **Easy (`Facile`)**: Per-digit Green (exact), Orange (misplaced, duplicate-safe without double-counting), Red (absent) + color legend.
  - **Medium (`Medium`)**: Per-digit Green (exact), Red (wrong position or absent) + color legend.
  - **Difficult (`Difficile`)**: Preserves classic aggregate Exact/Misplaced counts.
  - Mid-round difficulty switching requires confirmation and resets/forfeits the active match.
- **Deployment & APK v3**:
  - Deployed Worker to `https://cipherduel-worker.deploy-cloudflare-wrangler.workers.dev` (Version ID `00095a34-f126-4098-aee3-499d562caf14`).
  - Built & signed `dist-apk/number-guess-v3.apk` (24M, `arm64-v8a` + `armeabi-v7a` + `x86_64`, v2/v3 verified).
