use std::sync::Mutex;

use game_core::{
    score_guess, validate_number, EphemeralMatchState, Feedback, GameRules, ServerMessage,
};
use tauri::State;

struct MatchStateGuard(Mutex<EphemeralMatchState>);

#[tauri::command]
fn validate_number_cmd(input: String, rules: GameRules) -> Result<(), String> {
    validate_number(&input, &rules).map_err(|e| e.to_string())
}

#[tauri::command]
fn score_guess_cmd(secret: String, guess: String, rules: GameRules) -> Result<Feedback, String> {
    score_guess(&secret, &guess, &rules).map_err(|e| e.to_string())
}

#[tauri::command]
fn apply_server_message_cmd(
    msg: ServerMessage,
    state: State<'_, MatchStateGuard>,
) -> Result<EphemeralMatchState, String> {
    let mut guard = state.0.lock().map_err(|_| "state lock poisoned".to_string())?;
    guard.apply_server_message(msg);
    Ok(guard.clone())
}

#[tauri::command]
fn wipe_match_state_cmd(state: State<'_, MatchStateGuard>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "state lock poisoned".to_string())?;
    guard.wipe_ephemeral();
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(MatchStateGuard(Mutex::new(EphemeralMatchState::default())))
        .invoke_handler(tauri::generate_handler![
            validate_number_cmd,
            score_guess_cmd,
            apply_server_message_cmd,
            wipe_match_state_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CipherDuel Tauri application");
}
