pub mod protocol;
pub mod rules;
pub mod state;

pub use protocol::{
    ClientMessage, GameFinishReason, GuessRecord, PlayerPresence, PlayerRole, RevealedSecrets,
    RoomPhase, ServerMessage,
};
pub use rules::{
    score_guess, validate_number, Difficulty, DigitHint, Feedback, FeedbackStyle, GameRules,
    RuleError,
};
pub use state::{DigitMark, EphemeralMatchState, FinishSummary};
