export type FeedbackStyle = "exact_and_misplaced" | "exact_only";
export type Difficulty = "easy" | "medium" | "difficult";
export type DigitHint = "exact" | "misplaced" | "absent";

export interface GameRules {
  digit_count: number;
  allow_duplicates: boolean;
  allow_leading_zero: boolean;
  feedback_style: FeedbackStyle;
  turn_timer_secs: number | null;
  difficulty?: Difficulty;
}

export interface Feedback {
  exact: number;
  misplaced: number | null;
  digit_hints: DigitHint[] | null;
}

export function validateRules(rules: GameRules): string | null {
  if (
    !Number.isInteger(rules.digit_count) ||
    rules.digit_count < 3 ||
    rules.digit_count > 6
  ) {
    return "digit_count must be between 3 and 6";
  }
  if (typeof rules.allow_duplicates !== "boolean") {
    return "allow_duplicates must be a boolean";
  }
  if (typeof rules.allow_leading_zero !== "boolean") {
    return "allow_leading_zero must be a boolean";
  }
  if (
    rules.feedback_style !== "exact_and_misplaced" &&
    rules.feedback_style !== "exact_only"
  ) {
    return "invalid feedback_style";
  }
  if (rules.turn_timer_secs !== null) {
    if (
      !Number.isInteger(rules.turn_timer_secs) ||
      rules.turn_timer_secs < 15 ||
      rules.turn_timer_secs > 180
    ) {
      return "turn_timer_secs must be between 15 and 180 or null";
    }
  }
  if (
    rules.difficulty !== undefined &&
    rules.difficulty !== "easy" &&
    rules.difficulty !== "medium" &&
    rules.difficulty !== "difficult"
  ) {
    return "invalid difficulty";
  }
  return null;
}

export function validateNumber(input: string, rules: GameRules): string | null {
  if (typeof input !== "string" || input.length !== rules.digit_count) {
    return `Expected ${rules.digit_count} digits`;
  }
  if (!/^\d+$/.test(input)) {
    return "Number must contain only digits 0-9";
  }
  if (!rules.allow_leading_zero && input[0] === "0") {
    return "Leading zero is not allowed by room rules";
  }
  if (!rules.allow_duplicates && new Set(input).size !== input.length) {
    return "Duplicate digits are not allowed by room rules";
  }
  if (
    rules.difficulty !== undefined &&
    rules.difficulty !== "easy" &&
    rules.difficulty !== "medium" &&
    rules.difficulty !== "difficult"
  ) {
    return "invalid difficulty";
  }
  return null;
}

export function scoreGuess(
  secret: string,
  guess: string,
  rules: GameRules
): Feedback {
  let exact = 0;
  const secretCounts = new Array<number>(10).fill(0);
  const guessCounts = new Array<number>(10).fill(0);

  for (let i = 0; i < secret.length; i++) {
    if (secret[i] === guess[i]) {
      exact++;
    } else {
      secretCounts[secret.charCodeAt(i) - 48]++;
      guessCounts[guess.charCodeAt(i) - 48]++;
    }
  }

  let misplaced: number | null = null;
  if (rules.feedback_style !== "exact_only") {
    misplaced = 0;
    for (let d = 0; d < 10; d++) {
      misplaced += Math.min(secretCounts[d], guessCounts[d]);
    }
  }

  const difficulty: Difficulty = rules.difficulty ?? "difficult";
  let digit_hints: DigitHint[] | null = null;

  if (difficulty === "easy") {
    const hints = new Array<DigitHint>(secret.length).fill("absent");
    const remaining = [...secretCounts];
    for (let i = 0; i < secret.length; i++) {
      if (secret[i] === guess[i]) {
        hints[i] = "exact";
      } else {
        const d = guess.charCodeAt(i) - 48;
        if (remaining[d] > 0) {
          hints[i] = "misplaced";
          remaining[d]--;
        }
      }
    }
    digit_hints = hints;
  } else if (difficulty === "medium") {
    digit_hints = Array.from({ length: secret.length }, (_, i) =>
      secret[i] === guess[i] ? "exact" : "absent"
    );
  }

  return { exact, misplaced, digit_hints };
}
