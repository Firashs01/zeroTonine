use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Feedback style chosen by the room host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackStyle {
    /// Reports both exact position matches and wrong-position digit matches.
    ExactAndMisplaced,
    /// Reports only exact position matches.
    ExactOnly,
}

/// Difficulty mode controlling per-digit color hints.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Difficulty {
    /// Green (exact), Orange (misplaced), Red (absent) per digit.
    Easy,
    /// Green (exact), Red (wrong position or absent) per digit.
    Medium,
    /// Classic mode: aggregate counts only, no per-digit color hints.
    #[default]
    Difficult,
}

/// Per-digit hint for Easy and Medium difficulty modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DigitHint {
    Exact,
    Misplaced,
    Absent,
}

/// Room-level game rules configured by the host before play starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameRules {
    pub digit_count: u8,
    pub allow_duplicates: bool,
    pub allow_leading_zero: bool,
    pub feedback_style: FeedbackStyle,
    pub turn_timer_secs: Option<u16>,
    #[serde(default)]
    pub difficulty: Difficulty,
}

impl Default for GameRules {
    fn default() -> Self {
        Self {
            digit_count: 4,
            allow_duplicates: false,
            allow_leading_zero: false,
            feedback_style: FeedbackStyle::ExactAndMisplaced,
            turn_timer_secs: Some(60),
            difficulty: Difficulty::Difficult,
        }
    }
}

/// Validation errors for room rules, secrets, and guesses.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum RuleError {
    #[error("digit_count must be between 3 and 6 (got {0})")]
    InvalidDigitCount(u8),
    #[error("turn_timer_secs must be between 15 and 180 seconds (got {0})")]
    InvalidTurnTimer(u16),
    #[error("expected {expected} digits, got {actual}")]
    WrongLength { expected: u8, actual: usize },
    #[error("number must contain only ASCII digits 0-9")]
    NonDigitCharacter,
    #[error("leading zero is not allowed by room rules")]
    LeadingZeroDisallowed,
    #[error("duplicate digits are not allowed by room rules")]
    DuplicateDigitsDisallowed,
}

/// Result of scoring a guess against a hidden secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Feedback {
    pub exact: u8,
    pub misplaced: Option<u8>,
    #[serde(default)]
    pub digit_hints: Option<Vec<DigitHint>>,
}

impl GameRules {
    /// Validates that the room rule configuration is within supported bounds.
    pub fn validate(&self) -> Result<(), RuleError> {
        if !(3..=6).contains(&self.digit_count) {
            return Err(RuleError::InvalidDigitCount(self.digit_count));
        }
        if let Some(secs) = self.turn_timer_secs {
            if !(15..=180).contains(&secs) {
                return Err(RuleError::InvalidTurnTimer(secs));
            }
        }
        Ok(())
    }
}

/// Validates a secret or guess string against the active room rules.
pub fn validate_number(input: &str, rules: &GameRules) -> Result<(), RuleError> {
    rules.validate()?;

    let bytes = input.as_bytes();
    if bytes.len() != rules.digit_count as usize {
        return Err(RuleError::WrongLength {
            expected: rules.digit_count,
            actual: bytes.len(),
        });
    }

    if !bytes.iter().all(|b| b.is_ascii_digit()) {
        return Err(RuleError::NonDigitCharacter);
    }

    if !rules.allow_leading_zero && bytes[0] == b'0' {
        return Err(RuleError::LeadingZeroDisallowed);
    }

    if !rules.allow_duplicates {
        let mut seen = [false; 10];
        for &b in bytes {
            let idx = (b - b'0') as usize;
            if seen[idx] {
                return Err(RuleError::DuplicateDigitsDisallowed);
            }
            seen[idx] = true;
        }
    }

    Ok(())
}

/// Scores `guess` against `secret` according to `rules`.
/// Handles both unique-digit and duplicate-digit modes accurately.
pub fn score_guess(secret: &str, guess: &str, rules: &GameRules) -> Result<Feedback, RuleError> {
    validate_number(secret, rules)?;
    validate_number(guess, rules)?;

    let s = secret.as_bytes();
    let g = guess.as_bytes();

    let mut exact: u8 = 0;
    let mut secret_counts = [0u8; 10];
    let mut guess_counts = [0u8; 10];

    for i in 0..s.len() {
        if s[i] == g[i] {
            exact += 1;
        } else {
            secret_counts[(s[i] - b'0') as usize] += 1;
            guess_counts[(g[i] - b'0') as usize] += 1;
        }
    }

    let misplaced = match rules.feedback_style {
        FeedbackStyle::ExactAndMisplaced => {
            let mut m: u8 = 0;
            for d in 0..10 {
                m += secret_counts[d].min(guess_counts[d]);
            }
            Some(m)
        }
        FeedbackStyle::ExactOnly => None,
    };

    let digit_hints = match rules.difficulty {
        Difficulty::Easy => {
            let mut hints = vec![DigitHint::Absent; s.len()];
            let mut remaining = secret_counts;
            for i in 0..s.len() {
                if s[i] == g[i] {
                    hints[i] = DigitHint::Exact;
                } else {
                    let d = (g[i] - b'0') as usize;
                    if remaining[d] > 0 {
                        hints[i] = DigitHint::Misplaced;
                        remaining[d] -= 1;
                    }
                }
            }
            Some(hints)
        }
        Difficulty::Medium => {
            let hints = (0..s.len())
                .map(|i| {
                    if s[i] == g[i] {
                        DigitHint::Exact
                    } else {
                        DigitHint::Absent
                    }
                })
                .collect();
            Some(hints)
        }
        Difficulty::Difficult => None,
    };

    Ok(Feedback {
        exact,
        misplaced,
        digit_hints,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_rules_bounds() {
        let mut rules = GameRules::default();
        assert!(rules.validate().is_ok());

        rules.digit_count = 2;
        assert_eq!(rules.validate(), Err(RuleError::InvalidDigitCount(2)));

        rules.digit_count = 4;
        rules.turn_timer_secs = Some(10);
        assert_eq!(rules.validate(), Err(RuleError::InvalidTurnTimer(10)));
    }

    #[test]
    fn validates_numbers_against_rules() {
        let rules = GameRules {
            digit_count: 4,
            allow_duplicates: false,
            allow_leading_zero: false,
            feedback_style: FeedbackStyle::ExactAndMisplaced,
            turn_timer_secs: None,
            difficulty: Difficulty::Difficult,
        };

        assert!(validate_number("1234", &rules).is_ok());
        assert_eq!(
            validate_number("0123", &rules),
            Err(RuleError::LeadingZeroDisallowed)
        );
        assert_eq!(
            validate_number("1123", &rules),
            Err(RuleError::DuplicateDigitsDisallowed)
        );
        assert_eq!(
            validate_number("123", &rules),
            Err(RuleError::WrongLength {
                expected: 4,
                actual: 3
            })
        );
        assert_eq!(
            validate_number("12a4", &rules),
            Err(RuleError::NonDigitCharacter)
        );
    }

    #[test]
    fn scores_unique_and_duplicate_guesses_accurately() {
        let unique_rules = GameRules::default();
        assert_eq!(
            score_guess("4271", "4729", &unique_rules).unwrap(),
            Feedback {
                exact: 1,
                misplaced: Some(2),
                digit_hints: None,
            }
        );
        assert_eq!(
            score_guess("4271", "4271", &unique_rules).unwrap(),
            Feedback {
                exact: 4,
                misplaced: Some(0),
                digit_hints: None,
            }
        );

        let dup_rules = GameRules {
            digit_count: 4,
            allow_duplicates: true,
            allow_leading_zero: true,
            feedback_style: FeedbackStyle::ExactAndMisplaced,
            turn_timer_secs: None,
            difficulty: Difficulty::Difficult,
        };
        assert_eq!(
            score_guess("1122", "1212", &dup_rules).unwrap(),
            Feedback {
                exact: 2,
                misplaced: Some(2),
                digit_hints: None,
            }
        );
        assert_eq!(
            score_guess("1123", "1111", &dup_rules).unwrap(),
            Feedback {
                exact: 2,
                misplaced: Some(0),
                digit_hints: None,
            }
        );

        let exact_only_rules = GameRules {
            feedback_style: FeedbackStyle::ExactOnly,
            ..dup_rules
        };
        assert_eq!(
            score_guess("1122", "1212", &exact_only_rules).unwrap(),
            Feedback {
                exact: 2,
                misplaced: None,
                digit_hints: None,
            }
        );
    }

    #[test]
    fn scores_easy_and_medium_digit_hints_without_double_counting() {
        let easy_rules = GameRules {
            digit_count: 4,
            allow_duplicates: true,
            allow_leading_zero: true,
            feedback_style: FeedbackStyle::ExactAndMisplaced,
            turn_timer_secs: None,
            difficulty: Difficulty::Easy,
        };
        // Secret 1123 vs Guess 1211:
        // pos 0: 1 == 1 -> Exact (remaining secret: 1:1, 2:1, 3:1)
        // pos 1: 2 -> Misplaced (remaining 2:0)
        // pos 2: 1 -> Misplaced (remaining 1:0)
        // pos 3: 1 -> Absent (remaining 1 is 0)
        let fb_easy = score_guess("1123", "1211", &easy_rules).unwrap();
        assert_eq!(
            fb_easy.digit_hints,
            Some(vec![
                DigitHint::Exact,
                DigitHint::Misplaced,
                DigitHint::Misplaced,
                DigitHint::Absent
            ])
        );

        let medium_rules = GameRules {
            difficulty: Difficulty::Medium,
            ..easy_rules
        };
        // Medium only uses Exact (green) and Absent (red, no orange)
        let fb_med = score_guess("1123", "1211", &medium_rules).unwrap();
        assert_eq!(
            fb_med.digit_hints,
            Some(vec![
                DigitHint::Exact,
                DigitHint::Absent,
                DigitHint::Absent,
                DigitHint::Absent
            ])
        );
    }
}
