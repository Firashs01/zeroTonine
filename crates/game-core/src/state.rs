use serde::{Deserialize, Serialize};

use crate::protocol::{
    GameFinishReason, GuessRecord, PlayerPresence, PlayerRole, RevealedSecrets, RoomPhase,
    ServerMessage,
};
use crate::rules::GameRules;

/// Local-only digit elimination scratchpad state (0-9).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DigitMark {
    #[default]
    Unknown,
    Eliminated,
    Possible,
    Confirmed,
}

/// Summary shown on the match-over screen before local state is wiped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinishSummary {
    pub reason: GameFinishReason,
    pub winner: Option<PlayerRole>,
    pub secrets_revealed: RevealedSecrets,
    pub wiped: bool,
}

/// Ephemeral in-memory match state held on the mobile client.
/// Never persisted to disk; wiped on match completion or exit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EphemeralMatchState {
    pub room_code: Option<String>,
    pub player_token: Option<String>,
    pub you_are: Option<PlayerRole>,
    pub phase: RoomPhase,
    pub rules: GameRules,
    pub players: Vec<PlayerPresence>,
    pub current_turn: Option<PlayerRole>,
    pub turn_deadline_ms: Option<u64>,
    pub history: Vec<GuessRecord>,
    pub your_secret_locked: bool,
    pub scratchpad: [DigitMark; 10],
    pub finish_summary: Option<FinishSummary>,
}

impl Default for EphemeralMatchState {
    fn default() -> Self {
        Self {
            room_code: None,
            player_token: None,
            you_are: None,
            phase: RoomPhase::WaitingForGuest,
            rules: GameRules::default(),
            players: Vec::new(),
            current_turn: None,
            turn_deadline_ms: None,
            history: Vec::new(),
            your_secret_locked: false,
            scratchpad: [DigitMark::Unknown; 10],
            finish_summary: None,
        }
    }
}

impl EphemeralMatchState {
    /// Applies a `ServerMessage` to the local ephemeral match state.
    pub fn apply_server_message(&mut self, msg: ServerMessage) {
        match msg {
            ServerMessage::RoomSnapshot {
                room_code,
                you_are,
                phase,
                rules,
                players,
                current_turn,
                turn_deadline_ms,
                history,
                your_secret_locked,
            } => {
                self.room_code = Some(room_code);
                self.you_are = Some(you_are);
                self.phase = phase;
                self.rules = rules;
                self.players = players;
                self.current_turn = current_turn;
                self.turn_deadline_ms = turn_deadline_ms;
                self.history = history;
                self.your_secret_locked = your_secret_locked;
            }
            ServerMessage::PlayerJoined { role, connected } => {
                if let Some(p) = self.players.iter_mut().find(|p| p.role == role) {
                    p.connected = connected;
                } else {
                    self.players.push(PlayerPresence {
                        role,
                        connected,
                        secret_locked: false,
                    });
                }
                if self.phase == RoomPhase::WaitingForGuest && self.players.len() >= 2 {
                    self.phase = RoomPhase::SecretSetup;
                }
            }
            ServerMessage::PlayerConnection { role, connected } => {
                if let Some(p) = self.players.iter_mut().find(|p| p.role == role) {
                    p.connected = connected;
                }
            }
            ServerMessage::SecretLocked { role } => {
                if let Some(p) = self.players.iter_mut().find(|p| p.role == role) {
                    p.secret_locked = true;
                }
                if self.you_are == Some(role) {
                    self.your_secret_locked = true;
                }
            }
            ServerMessage::GameStarted {
                current_turn,
                turn_deadline_ms,
            } => {
                self.phase = RoomPhase::Playing;
                self.current_turn = Some(current_turn);
                self.turn_deadline_ms = turn_deadline_ms;
            }
            ServerMessage::GuessResult {
                round,
                by,
                guess,
                exact,
                misplaced,
                digit_hints,
                next_turn,
                turn_deadline_ms,
            } => {
                self.history.push(GuessRecord {
                    round,
                    by,
                    guess,
                    exact,
                    misplaced,
                    digit_hints,
                });
                self.current_turn = Some(next_turn);
                self.turn_deadline_ms = turn_deadline_ms;
            }
            ServerMessage::GameFinished {
                reason,
                winner,
                secrets_revealed,
                wiped,
            } => {
                self.phase = RoomPhase::Finished;
                self.current_turn = None;
                self.turn_deadline_ms = None;
                // Clear token immediately on finish so no stale reconnect is attempted.
                self.player_token = None;
                self.finish_summary = Some(FinishSummary {
                    reason,
                    winner,
                    secrets_revealed,
                    wiped,
                });
            }
            ServerMessage::Error { .. } | ServerMessage::Pong => {}
        }
    }

    /// Wipes all ephemeral match data from memory when leaving the match-over screen.
    pub fn wipe_ephemeral(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::FeedbackStyle;

    #[test]
    fn wipes_token_on_finish_and_resets_cleanly() {
        let mut state = EphemeralMatchState {
            room_code: Some("ABC234".to_string()),
            player_token: Some("tok_secret".to_string()),
            ..Default::default()
        };

        state.apply_server_message(ServerMessage::RoomSnapshot {
            room_code: "ABC234".to_string(),
            you_are: PlayerRole::Host,
            phase: RoomPhase::Playing,
            rules: GameRules {
                digit_count: 4,
                allow_duplicates: false,
                allow_leading_zero: false,
                feedback_style: FeedbackStyle::ExactAndMisplaced,
                turn_timer_secs: Some(60),
                difficulty: crate::rules::Difficulty::Difficult,
            },
            players: vec![
                PlayerPresence {
                    role: PlayerRole::Host,
                    connected: true,
                    secret_locked: true,
                },
                PlayerPresence {
                    role: PlayerRole::Guest,
                    connected: true,
                    secret_locked: true,
                },
            ],
            current_turn: Some(PlayerRole::Host),
            turn_deadline_ms: Some(123456),
            history: vec![],
            your_secret_locked: true,
        });

        state.apply_server_message(ServerMessage::GameFinished {
            reason: GameFinishReason::GuessedExact,
            winner: Some(PlayerRole::Host),
            secrets_revealed: RevealedSecrets {
                host: Some("1234".to_string()),
                guest: Some("5678".to_string()),
            },
            wiped: true,
        });

        assert_eq!(state.phase, RoomPhase::Finished);
        assert!(state.player_token.is_none());
        assert!(state.finish_summary.as_ref().unwrap().wiped);

        state.wipe_ephemeral();
        assert!(state.room_code.is_none());
        assert!(state.history.is_empty());
        assert!(state.finish_summary.is_none());
    }
}
