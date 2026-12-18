use serde::{Deserialize, Serialize};

use crate::rules::{DigitHint, GameRules};

/// Role of a player in a 2-player room.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlayerRole {
    Host,
    Guest,
}

impl PlayerRole {
    pub fn opponent(self) -> Self {
        match self {
            PlayerRole::Host => PlayerRole::Guest,
            PlayerRole::Guest => PlayerRole::Host,
        }
    }
}

/// Lifecycle phase of an active room.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomPhase {
    WaitingForGuest,
    SecretSetup,
    Playing,
    Finished,
}

/// Public presence and readiness of a player (never exposes secret or token).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerPresence {
    pub role: PlayerRole,
    pub connected: bool,
    pub secret_locked: bool,
}

/// A single scored guess in the shared round history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GuessRecord {
    pub round: u32,
    pub by: PlayerRole,
    pub guess: String,
    pub exact: u8,
    pub misplaced: Option<u8>,
    #[serde(default)]
    pub digit_hints: Option<Vec<DigitHint>>,
}

/// Reason a match ended and triggered immediate room data deletion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GameFinishReason {
    GuessedExact,
    Forfeit,
    DisconnectTimeout,
    TurnTimeout,
    RoomExpired,
}

/// Secrets revealed only at match completion right before room deletion.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RevealedSecrets {
    pub host: Option<String>,
    pub guest: Option<String>,
}

/// Messages sent from the mobile client to the Cloudflare Durable Object.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    Auth {
        room_code: String,
        player_token: String,
    },
    LockSecret {
        secret: String,
    },
    SubmitGuess {
        guess: String,
    },
    Forfeit,
    Ping,
}

/// Messages broadcast from the Cloudflare Durable Object to connected clients.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    RoomSnapshot {
        room_code: String,
        you_are: PlayerRole,
        phase: RoomPhase,
        rules: GameRules,
        players: Vec<PlayerPresence>,
        current_turn: Option<PlayerRole>,
        turn_deadline_ms: Option<u64>,
        history: Vec<GuessRecord>,
        your_secret_locked: bool,
    },
    PlayerJoined {
        role: PlayerRole,
        connected: bool,
    },
    PlayerConnection {
        role: PlayerRole,
        connected: bool,
    },
    SecretLocked {
        role: PlayerRole,
    },
    GameStarted {
        current_turn: PlayerRole,
        turn_deadline_ms: Option<u64>,
    },
    GuessResult {
        round: u32,
        by: PlayerRole,
        guess: String,
        exact: u8,
        misplaced: Option<u8>,
        #[serde(default)]
        digit_hints: Option<Vec<DigitHint>>,
        next_turn: PlayerRole,
        turn_deadline_ms: Option<u64>,
    },
    GameFinished {
        reason: GameFinishReason,
        winner: Option<PlayerRole>,
        secrets_revealed: RevealedSecrets,
        wiped: bool,
    },
    Error {
        code: String,
        message: String,
    },
    Pong,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_client_and_server_messages() {
        let client_msg = ClientMessage::SubmitGuess {
            guess: "4271".to_string(),
        };
        let json = serde_json::to_string(&client_msg).unwrap();
        assert_eq!(json, r#"{"type":"submit_guess","guess":"4271"}"#);
        let decoded: ClientMessage = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, client_msg);

        let server_msg = ServerMessage::GameFinished {
            reason: GameFinishReason::GuessedExact,
            winner: Some(PlayerRole::Host),
            secrets_revealed: RevealedSecrets {
                host: Some("1234".to_string()),
                guest: Some("4271".to_string()),
            },
            wiped: true,
        };
        let sjson = serde_json::to_string(&server_msg).unwrap();
        let sdecoded: ServerMessage = serde_json::from_str(&sjson).unwrap();
        assert_eq!(sdecoded, server_msg);
    }
}
