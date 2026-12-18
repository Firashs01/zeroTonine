export type FeedbackStyle = "exact_and_misplaced" | "exact_only";
export type Difficulty = "easy" | "medium" | "difficult";
export type DigitHint = "exact" | "misplaced" | "absent";

export interface GameRules {
  digit_count: number;
  allow_duplicates: boolean;
  allow_leading_zero: boolean;
  feedback_style: FeedbackStyle;
  turn_timer_secs: number | null;
  difficulty: Difficulty;
}

export type PlayerRole = "host" | "guest";

export type RoomPhase =
  | "waiting_for_guest"
  | "secret_setup"
  | "playing"
  | "finished";

export interface PlayerPresence {
  role: PlayerRole;
  connected: boolean;
  secret_locked: boolean;
}

export interface GuessRecord {
  round: number;
  by: PlayerRole;
  guess: string;
  exact: number;
  misplaced: number | null;
  digit_hints?: DigitHint[] | null;
}

export type GameFinishReason =
  | "guessed_exact"
  | "forfeit"
  | "disconnect_timeout"
  | "turn_timeout"
  | "room_expired";

export interface RevealedSecrets {
  host: string | null;
  guest: string | null;
}

export type ClientMessage =
  | { type: "auth"; room_code: string; player_token: string }
  | { type: "lock_secret"; secret: string }
  | { type: "submit_guess"; guess: string }
  | { type: "forfeit" }
  | { type: "ping" };

export type ServerMessage =
  | {
      type: "room_snapshot";
      room_code: string;
      you_are: PlayerRole;
      phase: RoomPhase;
      rules: GameRules;
      players: PlayerPresence[];
      current_turn: PlayerRole | null;
      turn_deadline_ms: number | null;
      history: GuessRecord[];
      your_secret_locked: boolean;
    }
  | { type: "player_joined"; role: PlayerRole; connected: boolean }
  | { type: "player_connection"; role: PlayerRole; connected: boolean }
  | { type: "secret_locked"; role: PlayerRole }
  | {
      type: "game_started";
      current_turn: PlayerRole;
      turn_deadline_ms: number | null;
    }
  | {
      type: "guess_result";
      round: number;
      by: PlayerRole;
      guess: string;
      exact: number;
      misplaced: number | null;
      digit_hints?: DigitHint[] | null;
      next_turn: PlayerRole;
      turn_deadline_ms: number | null;
    }
  | {
      type: "game_finished";
      reason: GameFinishReason;
      winner: PlayerRole | null;
      secrets_revealed: RevealedSecrets;
      wiped: boolean;
    }
  | { type: "error"; code: string; message: string }
  | { type: "pong" };

export type DigitMark = "unknown" | "eliminated" | "possible" | "confirmed";

export interface RoomSessionCredentials {
  room_code: string;
  player_token: string;
  role: PlayerRole;
  rules: GameRules;
}
