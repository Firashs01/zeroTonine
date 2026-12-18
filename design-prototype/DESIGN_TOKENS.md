# CipherDuel — Tactile Neo-Minimalist Design Tokens

## Colors
| Token | Dark | Light |
|---|---|---|
| `--canvas` | `#0B0F17` | `#F8FAFC` |
| `--surface` (card, 1px border `--border`) | `#141B29`, border `#222D42` | `#FFFFFF`, border `#CBD5E1` |
| `--keycap` / pressed | `#1B2436` / `#253149` | `#EEF2F7` / `#E2E8F0` |
| `--accent` (your turn / primary) | `#38BDF8` (ink `#06101D`) | `#0284C7` (ink `#FFFFFF`) |
| `--indigo` alt accent | `#6366F1` | `#4F46E5` |
| `--amber` (waiting/misplaced) | `#F59E0B` | `#D97706` |
| `--emerald` (exact) | `#10B981` | `#059669` |
| `--crimson` (error/wipe) | `#EF4444` | `#DC2626` |
| `--eliminated` | `#334155` + strikethrough, opacity .4–.6 | `#CBD5E1` |

Feedback is never color-only: Exact = filled badge + ✓ (`●`), Misplaced = ring badge + ⇄, Eliminated = strikethrough tile.

## Typography
- UI: Plus Jakarta Sans / Inter; Numbers/codes/timers: JetBrains Mono / Space Mono, `font-variant-numeric: tabular-nums`.
- Scale: Display 28/700, Title 20/700, Body 16/600, Caption 12/700 uppercase-tracking.

## Spacing / Radius / Motion
- 4pt base: 4, 8, 12, 16, 24, 32. Canvas max-width 440px, safe-area insets, `100dvh`.
- Radius: 8 (keys) / 12 (cards) / 16 (sheets) / 999 (pills).
- Touch: keypad ≥48×48dp in bottom 45%. Press `scale(.97)` 120ms; error `shake` 450ms; amber dot pulse 1.6s; `prefers-reduced-motion` disables all.

## Component states
- Keypad: idle / pressed (`--keycap-pressed`) / disabled-on-opponent-turn (opacity .4, `pointer-events:none`, desaturated) / error (shake + crimson border).
- Scratchpad: neutral → suspected (amber dot/soft bg) → eliminated (muted, strikethrough) → neutral (tap cycles).
- Toggle: 52×32 pill, thumb 24px, accent when on.
- Turn banner: mine = cyan + glow ring; waiting = amber pulse.
