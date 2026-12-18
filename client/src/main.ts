import "./styles.css";
import {
  createRoom,
  joinRoom,
  RoomSocketClient,
  validateNumberWithCore,
} from "./transport";
import type {
  Difficulty,
  DigitHint,
  DigitMark,
  GameFinishReason,
  GameRules,
  GuessRecord,
  PlayerPresence,
  PlayerRole,
  RevealedSecrets,
  RoomPhase,
  ServerMessage,
} from "./types";

type Screen = "home" | "rules" | "stats" | "host_setup" | "join" | "match";

interface AppState {
  screen: Screen;
  loading: boolean;
  error: string | null;
  showRulesModal: boolean;
  rulesDraft: GameRules;
  joinCodeDraft: string;
  // Ephemeral match state (wiped on finish/exit)
  roomCode: string | null;
  playerToken: string | null;
  youAre: PlayerRole | null;
  phase: RoomPhase;
  rules: GameRules;
  players: PlayerPresence[];
  currentTurn: PlayerRole | null;
  turnDeadlineMs: number | null;
  matchStartedAtMs: number | null;
  matchDurationSecs: number;
  history: GuessRecord[];
  yourSecretLocked: boolean;
  keypadBuffer: string;
  scratchpad: DigitMark[];
  wsConnected: boolean;
  profile: {
    wins: number;
    losses: number;
    streak: number;
    points: number;
    effect: "none" | "win" | "lose";
  };
  finishSummary: {
    reason: GameFinishReason;
    winner: PlayerRole | null;
    secretsRevealed: RevealedSecrets;
    wiped: boolean;
  } | null;
}

const DEFAULT_RULES: GameRules = {
  digit_count: 4,
  allow_duplicates: false,
  allow_leading_zero: false,
  feedback_style: "exact_and_misplaced",
  turn_timer_secs: 60,
  difficulty: "easy",
};

function createInitialState(prevProfile?: AppState["profile"]): AppState {
  return {
    screen: "home",
    loading: false,
    error: null,
    showRulesModal: false,
    rulesDraft: { ...DEFAULT_RULES },
    joinCodeDraft: "",
    roomCode: null,
    playerToken: null,
    youAre: null,
    phase: "waiting_for_guest",
    rules: { ...DEFAULT_RULES },
    players: [],
    currentTurn: null,
    turnDeadlineMs: null,
    matchStartedAtMs: null,
    matchDurationSecs: 0,
    history: [],
    yourSecretLocked: false,
    keypadBuffer: "",
    scratchpad: Array<DigitMark>(10).fill("unknown"),
    wsConnected: false,
    profile: prevProfile
      ? { ...prevProfile, effect: "none" }
      : { wins: 0, losses: 0, streak: 0, points: 100, effect: "none" },
    finishSummary: null,
  };
}

let state: AppState = createInitialState();
let socket: RoomSocketClient | null = null;
let countdownInterval: number | null = null;

function wipeMatchState(nextScreen: Screen = "home"): void {
  if (socket) {
    socket.close();
    socket = null;
  }
  if (countdownInterval !== null) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
  const rulesDraft = { ...state.rulesDraft };
  const profile = { ...state.profile, effect: "none" as const };
  state = createInitialState(profile);
  state.rulesDraft = rulesDraft;
  state.screen = nextScreen;
  render();
}

function handleServerMessage(msg: ServerMessage): void {
  state.error = null;
  switch (msg.type) {
    case "room_snapshot":
      state.roomCode = msg.room_code;
      state.youAre = msg.you_are;
      state.phase = msg.phase;
      state.rules = msg.rules;
      state.players = msg.players;
      state.currentTurn = msg.current_turn;
      state.turnDeadlineMs = msg.turn_deadline_ms;
      state.history = msg.history;
      state.yourSecretLocked = msg.your_secret_locked;
      if (msg.phase === "playing" && state.matchStartedAtMs === null) {
        state.matchStartedAtMs = Date.now();
      }
      break;
    case "player_joined": {
      const existing = state.players.find((p) => p.role === msg.role);
      if (existing) {
        existing.connected = msg.connected;
      } else {
        state.players.push({
          role: msg.role,
          connected: msg.connected,
          secret_locked: false,
        });
      }
      if (state.phase === "waiting_for_guest" && state.players.length >= 2) {
        state.phase = "secret_setup";
      }
      break;
    }
    case "player_connection": {
      const target = state.players.find((p) => p.role === msg.role);
      if (target) target.connected = msg.connected;
      break;
    }
    case "secret_locked": {
      const target = state.players.find((p) => p.role === msg.role);
      if (target) target.secret_locked = true;
      if (state.youAre === msg.role) {
        state.yourSecretLocked = true;
        state.keypadBuffer = "";
      }
      break;
    }
    case "game_started":
      state.phase = "playing";
      state.currentTurn = msg.current_turn;
      state.turnDeadlineMs = msg.turn_deadline_ms;
      state.matchStartedAtMs = Date.now();
      state.keypadBuffer = "";
      break;
    case "guess_result":
      state.history.push({
        round: msg.round,
        by: msg.by,
        guess: msg.guess,
        exact: msg.exact,
        misplaced: msg.misplaced,
        digit_hints: msg.digit_hints ?? null,
      });
      state.currentTurn = msg.next_turn;
      state.turnDeadlineMs = msg.turn_deadline_ms;
      if (msg.by === state.youAre) {
        state.keypadBuffer = "";
      }
      break;
    case "game_finished":
      state.phase = "finished";
      state.currentTurn = null;
      state.turnDeadlineMs = null;
      state.matchDurationSecs = state.matchStartedAtMs
        ? Math.max(1, Math.round((Date.now() - state.matchStartedAtMs) / 1000))
        : 0;
      state.playerToken = null;
      if (msg.winner === state.youAre) {
        state.profile.wins += 1;
        state.profile.streak =
          state.profile.streak >= 0 ? state.profile.streak + 1 : 1;
        state.profile.points += 50;
        state.profile.effect = "win";
      } else if (msg.winner !== null) {
        state.profile.losses += 1;
        state.profile.streak = 0;
        state.profile.effect = "lose";
      } else {
        state.profile.effect = "none";
      }
      state.finishSummary = {
        reason: msg.reason,
        winner: msg.winner,
        secretsRevealed: msg.secrets_revealed,
        wiped: msg.wiped,
      };
      if (socket) {
        socket.close();
        socket = null;
      }
      break;
    case "error":
      state.error = msg.message;
      break;
    case "pong":
      return;
  }
  render();
}

function connectToRoom(
  roomCode: string,
  playerToken: string,
  role: PlayerRole,
  rules: GameRules
): void {
  state.screen = "match";
  state.roomCode = roomCode;
  state.playerToken = playerToken;
  state.youAre = role;
  state.rules = rules;
  state.error = null;
  state.showRulesModal = false;
  state.matchStartedAtMs = null;
  state.matchDurationSecs = 0;
  state.profile.effect = "none";

  socket = new RoomSocketClient(
    roomCode,
    playerToken,
    handleServerMessage,
    (connected) => {
      state.wsConnected = connected;
      render();
    }
  );
  socket.connect();

  if (countdownInterval !== null) clearInterval(countdownInterval);
  countdownInterval = window.setInterval(() => {
    const el = document.getElementById("turn-timer");
    if (el && state.turnDeadlineMs) {
      const secs = Math.max(
        0,
        Math.ceil((state.turnDeadlineMs - Date.now()) / 1000)
      );
      el.textContent = `${secs}s`;
    }
  }, 500);

  render();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function difficultyLabel(diff: Difficulty): string {
  if (diff === "easy") return "Facile";
  if (diff === "medium") return "Medium";
  return "Difficile";
}

function formatDuration(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function renderDigitSlots(value: string, count: number): string {
  let html = `<div class="digit-slots">`;
  for (let i = 0; i < count; i++) {
    const ch = value[i] ?? "";
    html += `<div class="digit-slot ${ch ? "filled" : ""}">${escapeHtml(ch)}</div>`;
  }
  html += `</div>`;
  return html;
}

function renderKeypad(disabled: boolean, submitLabel: string): string {
  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  return `
    <div class="keypad">
      ${digits
        .map(
          (d) =>
            `<button class="key-btn" data-key="${d}" ${disabled ? "disabled" : ""}>${d}</button>`
        )
        .join("")}
      <button class="key-btn action" data-action="backspace" ${disabled ? "disabled" : ""}>DEL</button>
      <button class="key-btn" data-key="0" ${disabled ? "disabled" : ""}>0</button>
      <button class="key-btn action submit" data-action="submit" ${disabled ? "disabled" : ""}>${submitLabel}</button>
    </div>
  `;
}

function renderConfetti(): string {
  const colors = ["#10b981", "#ff4d4f", "#f59e0b", "#2563eb", "#34d399"];
  const vectors = [
    [-70, -48, 120],
    [-35, -62, -90],
    [12, -68, 180],
    [52, -52, 220],
    [76, -22, -140],
    [-64, 24, 95],
    [68, 28, -110],
    [0, -56, 145],
  ];
  return `<div class="confetti-layer" aria-hidden="true">${vectors
    .map(
      ([tx, ty, rot], i) =>
        `<span class="confetti-dot" style="background:${colors[i % colors.length]};--tx:${tx}px;--ty:${ty}px;--rot:${rot}deg;animation-delay:${i * 25}ms;"></span>`
    )
    .join("")}</div>`;
}

function renderProfileCard(): string {
  const { wins, losses, streak, effect } = state.profile;
  const effectClass =
    effect === "win" ? "win-effect" : effect === "lose" ? "lose-effect" : "";
  const statusBadge =
    effect === "win"
      ? `<span class="pill pill-emerald">You Won!</span>`
      : effect === "lose"
        ? `<span class="pill pill-crimson">Game Over</span>`
        : `<span class="pill pill-sky">Session Status</span>`;

  return `
    <div class="card profile-card stack-sm ${effectClass}">
      ${effect === "win" ? `<span class="float-win-badge">+1 Win</span>${renderConfetti()}` : ""}
      <div class="row-between">
        <span style="font-weight: 800; font-size: 14px;">Player Profile</span>
        ${statusBadge}
      </div>
      <div class="profile-stats">
        <div class="profile-stat ${effect === "win" ? "highlight" : ""}">
          <div class="profile-stat-val">${wins}</div>
          <div class="profile-stat-label">Wins</div>
        </div>
        <div class="profile-stat ${effect === "lose" ? "highlight-loss" : ""}">
          <div class="profile-stat-val">${losses}</div>
          <div class="profile-stat-label">Losses</div>
        </div>
        <div class="profile-stat ${effect === "win" ? "highlight" : effect === "lose" ? "highlight-loss" : ""}">
          <div class="profile-stat-val">${streak}</div>
          <div class="profile-stat-label">Streak</div>
        </div>
      </div>
    </div>
  `;
}

function renderDifficultyLegend(diff: Difficulty): string {
  if (diff === "easy") {
    return `
      <div class="difficulty-legend" aria-label="Easy mode color legend">
        <span class="legend-item"><span class="legend-swatch exact"></span>Green: Exact</span>
        <span class="legend-item"><span class="legend-swatch misplaced"></span>Orange: Misplaced</span>
        <span class="legend-item"><span class="legend-swatch absent"></span>Red: Absent</span>
      </div>
    `;
  }
  if (diff === "medium") {
    return `
      <div class="difficulty-legend" aria-label="Medium mode color legend">
        <span class="legend-item"><span class="legend-swatch exact"></span>Green: Exact</span>
        <span class="legend-item"><span class="legend-swatch absent"></span>Red: Wrong / Absent</span>
      </div>
    `;
  }
  return "";
}

function renderGuessDigits(guess: string, hints?: DigitHint[] | null): string {
  if (!hints || hints.length !== guess.length) {
    return `<span class="mono" style="font-size: 20px; font-weight: 800; letter-spacing: 0.12em;">${escapeHtml(guess)}</span>`;
  }
  return `<div class="digit-hints-row">${guess
    .split("")
    .map(
      (ch, idx) =>
        `<span class="digit-chip hint-${hints[idx]}">${escapeHtml(ch)}</span>`
    )
    .join("")}</div>`;
}

function renderBottomNav(active: "home" | "rules" | "stats"): string {
  return `
    <nav class="bottom-nav" aria-label="Primary navigation">
      <button class="nav-item ${active === "rules" ? "active" : ""}" data-nav="rules">
        <span style="font-size: 16px;">?</span>
        <span>Rules</span>
      </button>
      <button class="nav-center-btn" data-nav="home" aria-label="Play Home">
        Play
      </button>
      <button class="nav-item ${active === "stats" ? "active" : ""}" data-nav="stats">
        <span style="font-size: 16px;">★</span>
        <span>Stats</span>
      </button>
    </nav>
  `;
}

function renderRulesModal(): string {
  if (!state.showRulesModal) return "";
  return `
    <div class="modal-overlay" role="dialog" aria-modal="true">
      <div class="card modal-card stack-md">
        <div class="row-between">
          <h3 style="font-size: 18px;">How to Play</h3>
          <button class="icon-btn" data-action="toggle_rules" aria-label="Close">✕</button>
        </div>
        <div class="stack-sm muted">
          <p><strong>1. Lock Secret:</strong> Both players pick a hidden ${state.rules.digit_count}-digit code.</p>
          <p><strong>2. Facile (Easy):</strong> Green = exact, Orange = misplaced, Red = absent.</p>
          <p><strong>3. Medium:</strong> Green = exact, Red = wrong position or absent.</p>
          <p><strong>4. Difficile:</strong> Classic Exact &amp; Misplaced counts only.</p>
          <p><strong>5. Ephemeral:</strong> All room data is wiped immediately when the match finishes.</p>
        </div>
        <button class="btn btn-coral" data-action="toggle_rules">Got It</button>
      </div>
    </div>
  `;
}

function renderHome(): string {
  const diff = state.rulesDraft.difficulty;
  return `
    <div class="view-scroll">
      <div class="home-header">
        <div class="stack-xs">
          <span class="muted" style="font-weight: 600;">Hi, Player</span>
          <h1 style="font-size: 26px;">ZeroToNine</h1>
          <span class="pill pill-gold" style="align-self: flex-start;">★ ${state.profile.points} pts</span>
        </div>
        <div class="avatar-circle" aria-hidden="true">Z9</div>
      </div>

      <div class="hero-banner">
        <div class="stack-xs">
          <span class="pill pill-sky" style="align-self: flex-start;">2-PLAYER LIVE</span>
          <h2 style="font-size: 19px;">Daily Number Challenge</h2>
          <p class="muted" style="font-size: 13px;">Crack your rival's secret code. Zero accounts, instant wipe.</p>
        </div>
        <div class="hero-badge-icon" aria-hidden="true">0–9</div>
      </div>

      <div class="stack-sm">
        <div class="row-between">
          <h3 style="font-size: 16px;">Choose Mode</h3>
          <span class="pill pill-coral">${difficultyLabel(diff)}</span>
        </div>
        <div class="mode-grid">
          <button class="mode-card ${diff === "easy" ? "active" : ""}" data-rule="difficulty" data-val="easy">
            <div class="mode-dot-row">
              <span class="mode-dot" style="background: var(--emerald);"></span>
              <span class="mode-dot" style="background: var(--amber);"></span>
              <span class="mode-dot" style="background: var(--crimson);"></span>
            </div>
            <span class="mode-title">Facile</span>
            <span class="mode-sub">3-color hints</span>
          </button>

          <button class="mode-card ${diff === "medium" ? "active" : ""}" data-rule="difficulty" data-val="medium">
            <div class="mode-dot-row">
              <span class="mode-dot" style="background: var(--emerald);"></span>
              <span class="mode-dot" style="background: var(--crimson);"></span>
            </div>
            <span class="mode-title">Medium</span>
            <span class="mode-sub">Green &amp; Red</span>
          </button>

          <button class="mode-card ${diff === "difficult" ? "active" : ""}" data-rule="difficulty" data-val="difficult">
            <div class="mode-dot-row">
              <span class="mode-dot" style="background: var(--ink);"></span>
              <span class="mode-dot" style="background: var(--ink-subtle);"></span>
            </div>
            <span class="mode-title">Difficile</span>
            <span class="mode-sub">Classic counts</span>
          </button>
        </div>
      </div>

      ${state.error ? `<div class="error-banner">${escapeHtml(state.error)}</div>` : ""}

      <div class="stack-sm">
        <button class="btn btn-coral" data-nav="host_setup">Create a Room</button>
        <button class="btn btn-white" data-nav="join">Join with Room Code</button>
      </div>
    </div>

    ${renderBottomNav("home")}
  `;
}

function renderRulesScreen(): string {
  return `
    <div class="sheet-layout">
      <div class="pastel-header">
        <div class="row-between">
          <span class="pill pill-sky">GAME GUIDE</span>
          <span class="pill pill-gold">★ ${state.profile.points} pts</span>
        </div>
        <h1 style="font-size: 26px;">Rules &amp; Modes</h1>
      </div>

      <div class="main-sheet" style="overflow-y: auto; padding-bottom: 104px;">
        <div class="card stack-xs" style="background: var(--emerald-soft);">
          <strong style="color: #047857;">Facile (Easy)</strong>
          <p class="muted">Every digit is color-coded: Green = exact position, Orange = misplaced (no double-counting), Red = not in code.</p>
        </div>
        <div class="card stack-xs" style="background: var(--amber-soft);">
          <strong style="color: #b45309;">Medium</strong>
          <p class="muted">Green = exact position, Red = wrong position or absent. No orange hints.</p>
        </div>
        <div class="card stack-xs" style="background: var(--silver-row);">
          <strong>Difficile (Classic)</strong>
          <p class="muted">Pure deduction using only total Exact &amp; Misplaced counts per round.</p>
        </div>
        <div class="card stack-xs" style="background: var(--peach);">
          <strong style="color: var(--coral);">Zero-Trace Privacy</strong>
          <p class="muted">No accounts. All secrets, tokens, and guesses are wiped immediately when a match ends.</p>
        </div>
      </div>
    </div>

    ${renderBottomNav("rules")}
  `;
}

function renderStatsScreen(): string {
  const { wins, losses, streak, points } = state.profile;
  return `
    <div class="sheet-layout">
      <div class="pastel-header coral-banner">
        <div class="row-between">
          <span class="pill pill-glass">SESSION STATS</span>
          <span class="pill pill-gold">★ ${points} pts</span>
        </div>
        <h1 style="font-size: 26px;">Leaderboard</h1>
      </div>

      <div class="main-sheet" style="overflow-y: auto; padding-bottom: 104px;">
        ${renderProfileCard()}

        <div class="stack-sm">
          <h3 style="font-size: 15px;">Session Standings</h3>
          <div class="rank-row rank-1">
            <div class="row-gap">
              <span class="rank-badge">★</span>
              <strong>Top Streak Goal</strong>
            </div>
            <span class="mono" style="font-weight: 800;">5 wins</span>
          </div>
          <div class="rank-row rank-2">
            <div class="row-gap">
              <span class="rank-badge">2</span>
              <span>Quick Solver</span>
            </div>
            <span class="mono muted">≤ 4 rounds</span>
          </div>
          <div class="rank-row rank-3">
            <div class="row-gap">
              <span class="rank-badge">3</span>
              <span>Zero-Trace Duelist</span>
            </div>
            <span class="mono muted">100 pts</span>
          </div>
          <div class="rank-row rank-you">
            <div class="row-gap">
              <span class="rank-badge" style="background: var(--coral-soft); color: var(--coral);">You</span>
              <strong>${wins}W · ${losses}L · ${streak} Streak</strong>
            </div>
            <span class="pill pill-gold">★ ${points}</span>
          </div>
        </div>
      </div>
    </div>

    ${renderBottomNav("stats")}
  `;
}

function renderHostSetup(): string {
  const r = state.rulesDraft;
  return `
    <div class="sheet-layout">
      <div class="pastel-header">
        <div class="row-between">
          <button class="icon-btn" data-nav="home" aria-label="Back">&lt;</button>
          <span class="pill pill-sky">${difficultyLabel(r.difficulty)}</span>
          <button class="icon-btn" data-action="toggle_rules" aria-label="Rules">i</button>
        </div>
        <h1 style="font-size: 24px;">Room Rules</h1>
      </div>

      <div class="main-sheet">
        ${state.error ? `<div class="error-banner">${escapeHtml(state.error)}</div>` : ""}

        <div class="history-scroll" style="gap: 14px;">
          <div class="stack-xs">
            <span class="muted" style="font-weight: 700;">Difficulty Mode</span>
            <div class="segmented">
              <button class="seg-btn ${r.difficulty === "easy" ? "active" : ""}" data-rule="difficulty" data-val="easy">Facile</button>
              <button class="seg-btn ${r.difficulty === "medium" ? "active" : ""}" data-rule="difficulty" data-val="medium">Medium</button>
              <button class="seg-btn ${r.difficulty === "difficult" ? "active" : ""}" data-rule="difficulty" data-val="difficult">Difficile</button>
            </div>
          </div>

          <div class="stack-xs">
            <span class="muted" style="font-weight: 700;">Digits</span>
            <div class="segmented">
              ${[3, 4, 5, 6]
                .map(
                  (n) =>
                    `<button class="seg-btn ${r.digit_count === n ? "active" : ""}" data-rule="digits" data-val="${n}">${n}</button>`
                )
                .join("")}
            </div>
          </div>

          <div class="stack-xs">
            <span class="muted" style="font-weight: 700;">Duplicate Digits</span>
            <div class="segmented">
              <button class="seg-btn ${!r.allow_duplicates ? "active" : ""}" data-rule="duplicates" data-val="false">Unique Only</button>
              <button class="seg-btn ${r.allow_duplicates ? "active" : ""}" data-rule="duplicates" data-val="true">Allowed</button>
            </div>
          </div>

          <div class="stack-xs">
            <span class="muted" style="font-weight: 700;">Leading Zero</span>
            <div class="segmented">
              <button class="seg-btn ${!r.allow_leading_zero ? "active" : ""}" data-rule="leading_zero" data-val="false">Disallowed</button>
              <button class="seg-btn ${r.allow_leading_zero ? "active" : ""}" data-rule="leading_zero" data-val="true">Allowed</button>
            </div>
          </div>

          <div class="stack-xs">
            <span class="muted" style="font-weight: 700;">Feedback Style</span>
            <div class="segmented">
              <button class="seg-btn ${r.feedback_style === "exact_and_misplaced" ? "active" : ""}" data-rule="feedback" data-val="exact_and_misplaced">Exact + Misplaced</button>
              <button class="seg-btn ${r.feedback_style === "exact_only" ? "active" : ""}" data-rule="feedback" data-val="exact_only">Exact Only</button>
            </div>
          </div>

          <div class="stack-xs">
            <span class="muted" style="font-weight: 700;">Turn Timer</span>
            <div class="segmented">
              ${[null, 30, 60, 90]
                .map(
                  (t) =>
                    `<button class="seg-btn ${r.turn_timer_secs === t ? "active" : ""}" data-rule="timer" data-val="${t ?? "none"}">${t ? `${t}s` : "Off"}</button>`
                )
                .join("")}
            </div>
          </div>
        </div>

        <button class="btn btn-coral" data-action="create_room" ${state.loading ? "disabled" : ""}>
          ${state.loading ? "Creating Room..." : "CREATE ROOM"}
        </button>
      </div>
    </div>

    ${renderRulesModal()}
  `;
}

function renderJoin(): string {
  return `
    <div class="sheet-layout">
      <div class="pastel-header">
        <div class="row-between">
          <button class="icon-btn" data-nav="home" aria-label="Back">&lt;</button>
          <span class="pill pill-sky">2-PLAYER JOIN</span>
          <button class="icon-btn" data-action="toggle_rules" aria-label="Rules">i</button>
        </div>
        <h1 style="font-size: 24px;">Join Room</h1>
      </div>

      <div class="main-sheet stack-md">
        ${state.error ? `<div class="error-banner">${escapeHtml(state.error)}</div>` : ""}

        <div class="stack-sm" style="margin-top: 8px;">
          <label class="muted" for="join-code-input" style="font-weight: 700;">Enter 6-character room code</label>
          <input
            id="join-code-input"
            class="text-input"
            type="text"
            maxlength="6"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            placeholder="ABC234"
            value="${escapeHtml(state.joinCodeDraft)}"
          />
        </div>

        <button class="btn btn-coral" data-action="join_room" ${state.loading ? "disabled" : ""}>
          ${state.loading ? "Connecting..." : "JOIN MATCH"}
        </button>
      </div>
    </div>

    ${renderRulesModal()}
  `;
}

function renderMatch(): string {
  const opponentRole: PlayerRole = state.youAre === "host" ? "guest" : "host";
  const opponent = state.players.find((p) => p.role === opponentRole);

  if (state.phase === "finished" && state.finishSummary) {
    const sum = state.finishSummary;
    const iWon = sum.winner === state.youAre;
    const headline =
      sum.winner === null ? "Room Closed" : iWon ? "You Cracked It!" : "Opponent Won";
    return `
      <div class="sheet-layout">
        <div class="pastel-header coral-banner">
          <div class="row-between">
            <span class="pill pill-glass">${escapeHtml(sum.reason.replace("_", " ").toUpperCase())}</span>
            ${sum.wiped ? `<span class="pill pill-glass">ROOM DATA WIPED</span>` : ""}
          </div>
          <h1 style="font-size: 26px;">${headline}</h1>
        </div>

        <div class="main-sheet" style="overflow-y: auto;">
          <div style="text-align: center;">
            <div class="mono" style="font-size: 32px; font-weight: 800; color: var(--ink);">${formatDuration(state.matchDurationSecs)}</div>
            <span class="muted" style="font-size: 12px;">${state.history.length} total guesses · ${difficultyLabel(state.rules.difficulty)}</span>
          </div>

          ${renderProfileCard()}

          <div class="stack-xs">
            <div class="rank-row ${iWon ? "rank-1" : "rank-2"}">
              <div class="row-gap">
                <span class="rank-badge">H</span>
                <strong>Host Secret</strong>
              </div>
              <span class="mono" style="font-size: 18px; font-weight: 800;">${escapeHtml(sum.secretsRevealed.host ?? "—")}</span>
            </div>
            <div class="rank-row ${!iWon && sum.winner !== null ? "rank-1" : "rank-3"}">
              <div class="row-gap">
                <span class="rank-badge">G</span>
                <strong>Guest Secret</strong>
              </div>
              <span class="mono" style="font-size: 18px; font-weight: 800;">${escapeHtml(sum.secretsRevealed.guest ?? "—")}</span>
            </div>
          </div>

          <div class="row-gap" style="margin-top: auto;">
            <button class="btn" style="flex: 1;" data-action="exit_wiped">MENU</button>
            <button class="btn btn-coral" style="flex: 1.4;" data-action="play_again">PLAY AGAIN</button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.phase === "waiting_for_guest" || state.phase === "secret_setup") {
    const waitingGuest = !opponent;
    return `
      <div class="sheet-layout">
        <div class="pastel-header">
          <div class="row-between">
            <button class="icon-btn" data-action="forfeit" aria-label="Leave">&lt;</button>
            <button class="btn btn-sm btn-white mono" data-action="copy_code">CODE: ${escapeHtml(state.roomCode ?? "")}</button>
            <button class="icon-btn" data-action="toggle_rules" aria-label="Rules">i</button>
          </div>
          <div class="row-between">
            <h1 style="font-size: 22px;">${state.yourSecretLocked ? "Secret Locked" : "Set Your Secret"}</h1>
            <span class="pill ${state.wsConnected ? "pill-emerald" : "pill-crimson"}">
              <span class="dot"></span>${state.wsConnected ? "LIVE" : "RETRY"}
            </span>
          </div>
        </div>

        <div class="main-sheet">
          ${state.error ? `<div class="error-banner">${escapeHtml(state.error)}</div>` : ""}

          <div class="rank-row">
            <span class="muted" style="font-weight: 700;">Mode: ${difficultyLabel(state.rules.difficulty)} · ${state.rules.digit_count}d</span>
            <span class="pill ${opponent?.connected ? "pill-emerald" : "pill-gold"}">
              ${waitingGuest ? "Waiting for friend..." : opponent?.secret_locked ? "Opponent Locked" : "Opponent Entering"}
            </span>
          </div>

          <div class="stack-md" style="margin-top: auto;">
            <p class="muted" style="text-align: center;">
              ${state.yourSecretLocked ? "Waiting for opponent to lock their number." : "Your opponent cannot see this number during play."}
            </p>
            ${
              state.yourSecretLocked
                ? renderDigitSlots("•".repeat(state.rules.digit_count), state.rules.digit_count)
                : renderDigitSlots(state.keypadBuffer, state.rules.digit_count)
            }
            ${renderKeypad(state.yourSecretLocked || waitingGuest, "LOCK")}
          </div>
        </div>
      </div>

      ${renderRulesModal()}
    `;
  }

  const isMyTurn = state.currentTurn === state.youAre;
  const secsLeft = state.turnDeadlineMs
    ? Math.max(0, Math.ceil((state.turnDeadlineMs - Date.now()) / 1000))
    : null;

  return `
    <div class="sheet-layout">
      <div class="pastel-header">
        <div class="row-between">
          <button class="icon-btn" data-action="forfeit" aria-label="Forfeit">&lt;</button>
          <span class="pill ${isMyTurn ? "pill-emerald" : "pill-sky"}">
            <span class="dot"></span>${isMyTurn ? "YOUR TURN" : "OPPONENT TURN"}
          </span>
          <div class="row-gap">
            <span class="pill pill-white" style="background: #fff;">${difficultyLabel(state.rules.difficulty)}</span>
            ${secsLeft !== null ? `<span id="turn-timer" class="pill pill-coral mono">${secsLeft}s</span>` : ""}
            <button class="icon-btn" data-action="toggle_rules" aria-label="Rules">i</button>
          </div>
        </div>
      </div>

      <div class="main-sheet">
        ${renderDifficultyLegend(state.rules.difficulty)}

        ${state.error ? `<div class="error-banner">${escapeHtml(state.error)}</div>` : ""}

        <div class="scratchpad" aria-label="Digit elimination scratchpad">
          ${state.scratchpad
            .map(
              (mark, d) =>
                `<button class="scratch-key" data-scratch="${d}" data-mark="${mark}">${d}</button>`
            )
            .join("")}
        </div>

        <div class="history-scroll">
          ${
            state.history.length === 0
              ? `<div class="rank-row muted" style="justify-content: center;">No guesses yet. ${isMyTurn ? "Make the first move!" : "Waiting for opponent..."}</div>`
              : state.history
                  .slice()
                  .reverse()
                  .map((h) => {
                    const mine = h.by === state.youAre;
                    return `
                      <div class="history-row ${mine ? "mine" : "theirs"}">
                        <div class="row-gap">
                          <span class="muted mono" style="font-size: 12px;">#${h.round}</span>
                          ${renderGuessDigits(h.guess, h.digit_hints)}
                        </div>
                        <div class="row-gap">
                          <span class="pill pill-emerald mono">${h.exact} Exact</span>
                          ${
                            h.misplaced !== null
                              ? `<span class="pill pill-amber mono">${h.misplaced} Mis</span>`
                              : ""
                          }
                        </div>
                      </div>
                    `;
                  })
                  .join("")
          }
        </div>

        <div class="stack-sm">
          ${renderDigitSlots(state.keypadBuffer, state.rules.digit_count)}
          ${renderKeypad(!isMyTurn, "SUBMIT")}
        </div>
      </div>
    </div>

    ${renderRulesModal()}
  `;
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;
  switch (state.screen) {
    case "home":
      root.innerHTML = renderHome();
      break;
    case "rules":
      root.innerHTML = renderRulesScreen();
      break;
    case "stats":
      root.innerHTML = renderStatsScreen();
      break;
    case "host_setup":
      root.innerHTML = renderHostSetup();
      break;
    case "join":
      root.innerHTML = renderJoin();
      break;
    case "match":
      root.innerHTML = renderMatch();
      break;
  }
}

async function handleSubmitBuffer(): Promise<void> {
  const err = await validateNumberWithCore(state.keypadBuffer, state.rules);
  if (err) {
    state.error = err;
    render();
    return;
  }
  if (state.phase === "secret_setup" || state.phase === "waiting_for_guest") {
    socket?.send({ type: "lock_secret", secret: state.keypadBuffer });
  } else if (state.phase === "playing") {
    socket?.send({ type: "submit_guess", guess: state.keypadBuffer });
  }
}

document.addEventListener("input", (e) => {
  const target = e.target as HTMLElement;
  if (target.id === "join-code-input") {
    state.joinCodeDraft = (target as HTMLInputElement).value.toUpperCase();
  }
});

document.addEventListener("keydown", (e) => {
  if (state.screen !== "match") return;
  const canType =
    (state.phase === "secret_setup" && !state.yourSecretLocked) ||
    (state.phase === "playing" && state.currentTurn === state.youAre);
  if (!canType) return;

  if (/^[0-9]$/.test(e.key)) {
    if (state.keypadBuffer.length < state.rules.digit_count) {
      state.keypadBuffer += e.key;
      state.error = null;
      render();
    }
  } else if (e.key === "Backspace") {
    state.keypadBuffer = state.keypadBuffer.slice(0, -1);
    render();
  } else if (e.key === "Enter") {
    void handleSubmitBuffer();
  }
});

document.addEventListener("click", async (e) => {
  const target = (e.target as HTMLElement).closest("button");
  if (!target) return;

  const nav = target.getAttribute("data-nav") as Screen | null;
  if (nav) {
    state.error = null;
    state.showRulesModal = false;
    state.screen = nav;
    render();
    return;
  }

  const rule = target.getAttribute("data-rule");
  const val = target.getAttribute("data-val");
  if (rule && val !== null) {
    if (rule === "difficulty") state.rulesDraft.difficulty = val as Difficulty;
    if (rule === "digits") state.rulesDraft.digit_count = Number(val);
    if (rule === "duplicates") state.rulesDraft.allow_duplicates = val === "true";
    if (rule === "leading_zero")
      state.rulesDraft.allow_leading_zero = val === "true";
    if (rule === "feedback")
      state.rulesDraft.feedback_style = val as GameRules["feedback_style"];
    if (rule === "timer")
      state.rulesDraft.turn_timer_secs = val === "none" ? null : Number(val);
    render();
    return;
  }

  const scratch = target.getAttribute("data-scratch");
  if (scratch !== null) {
    const idx = Number(scratch);
    const order: DigitMark[] = ["unknown", "eliminated", "possible", "confirmed"];
    const next = order[(order.indexOf(state.scratchpad[idx]) + 1) % order.length];
    state.scratchpad[idx] = next;
    render();
    return;
  }

  const key = target.getAttribute("data-key");
  if (key !== null) {
    if (state.keypadBuffer.length < state.rules.digit_count) {
      state.keypadBuffer += key;
      state.error = null;
      render();
    }
    return;
  }

  const action = target.getAttribute("data-action");
  if (!action) return;

  if (action === "toggle_rules") {
    state.showRulesModal = !state.showRulesModal;
    render();
    return;
  }

  if (action === "backspace") {
    state.keypadBuffer = state.keypadBuffer.slice(0, -1);
    render();
    return;
  }

  if (action === "create_room") {
    state.loading = true;
    state.error = null;
    render();
    try {
      const creds = await createRoom(state.rulesDraft);
      state.loading = false;
      connectToRoom(creds.room_code, creds.player_token, creds.role, creds.rules);
    } catch (err) {
      state.loading = false;
      state.error = err instanceof Error ? err.message : String(err);
      render();
    }
    return;
  }

  if (action === "join_room") {
    if (state.joinCodeDraft.trim().length !== 6) {
      state.error = "Enter a 6-character room code";
      render();
      return;
    }
    state.loading = true;
    state.error = null;
    render();
    try {
      const creds = await joinRoom(state.joinCodeDraft);
      state.loading = false;
      connectToRoom(creds.room_code, creds.player_token, creds.role, creds.rules);
    } catch (err) {
      state.loading = false;
      state.error = err instanceof Error ? err.message : String(err);
      render();
    }
    return;
  }

  if (action === "submit") {
    await handleSubmitBuffer();
    return;
  }

  if (action === "copy_code" && state.roomCode) {
    await navigator.clipboard?.writeText(state.roomCode).catch(() => {});
    return;
  }

  if (action === "forfeit") {
    socket?.send({ type: "forfeit" });
    return;
  }

  if (action === "play_again") {
    wipeMatchState("host_setup");
    return;
  }

  if (action === "exit_wiped") {
    wipeMatchState("home");
  }
});

render();
