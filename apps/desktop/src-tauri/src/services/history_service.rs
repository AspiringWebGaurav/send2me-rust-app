
use tauri::State;
use crate::AppState;
use transfer::history::HistoryRecord;


#[tauri::command]
pub async fn get_transfer_history(state: State<'_, AppState>) -> Result<Vec<HistoryRecord>, String> {
    let manager = state.history_manager.read().await;
    Ok(manager.records.clone())
}

#[tauri::command]
pub async fn clear_history(state: State<'_, AppState>) -> Result<(), String> {
    let mut manager = state.history_manager.write().await;
    manager.clear();
    Ok(())
}

#[tauri::command]
pub async fn delete_history_record(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut manager = state.history_manager.write().await;
    manager.remove_record(&id);
    Ok(())
}

#[tauri::command]
pub async fn open_history_file_location(file_path: Option<String>, state: State<'_, AppState>) -> Result<(), String> {
    if let Some(raw) = file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let target = std::path::PathBuf::from(raw);
        if target.exists() {
            return super::settings_service::reveal_path_in_os(&target, target.is_file());
        }
        if let Some(parent) = target.parent() {
            if parent.exists() {
                return super::settings_service::reveal_path_in_os(parent, false);
            }
        }
    }
    let fallback_raw = state.cached_settings.read().await.downloads_folder.clone();
    let dir = super::settings_service::resolve_receive_folder_path(&fallback_raw);
    super::settings_service::reveal_path_in_os(&dir, false)
}

