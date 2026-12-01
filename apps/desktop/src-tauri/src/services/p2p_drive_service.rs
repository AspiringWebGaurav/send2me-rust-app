use anyhow::Result;
use iroh::net::endpoint::Connection;
use p2p_drive::protocol::DriveFileMeta;
use p2p_drive::DriveManager;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, State};

pub struct DriveStateContainer(pub Arc<DriveManager>);

#[derive(Serialize)]
pub struct DriveGuestSnapshot {
    pub node_id: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct DriveRequestSnapshot {
    pub id: String,
    pub request_type: String,
    pub guest_node_id: String,
    pub guest_name: String,
    pub file_name: String,
    pub file_size: u64,
    pub timestamp: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveStateSnapshot {
    pub is_online: bool,
    pub guest_connected: bool,
    pub virtual_files: Vec<DriveFileMeta>,
    pub remote_files: Vec<DriveFileMeta>,
    pub active_guests: Vec<DriveGuestSnapshot>,
    pub pending_requests: Vec<DriveRequestSnapshot>,
}

pub async fn handle_incoming_connection(
    connection: Connection,
    _app_handle: AppHandle,
    drive_manager: Arc<DriveManager>,
) {
    drive_manager.handle_connection(connection).await;
}

async fn sync_drive_download_dir(
    drive: &DriveManager,
    app_state: &crate::AppState,
) {
    let raw = app_state.cached_settings.read().await.downloads_folder.clone();
    let resolved = crate::services::settings_service::resolve_receive_folder_path(&raw);
    drive.set_download_dir(resolved).await;
}

#[tauri::command]
pub async fn get_drive_state(
    state: State<'_, DriveStateContainer>,
) -> Result<DriveStateSnapshot, String> {
    let st = state.0.state.read().await;
    let virtual_files = st.files.values().map(|v| v.meta.clone()).collect();
    let active_guests = st
        .active_guests
        .iter()
        .map(|(node_id, (name, _))| DriveGuestSnapshot {
            node_id: node_id.clone(),
            name: name.clone(),
        })
        .collect();
    let pending_requests = st
        .pending_requests
        .values()
        .map(|r| DriveRequestSnapshot {
            id: r.id.clone(),
            request_type: r.request_type.clone(),
            guest_node_id: r.guest_node_id.clone(),
            guest_name: st
                .active_guests
                .get(&r.guest_node_id)
                .map(|(n, _)| n.clone())
                .unwrap_or_else(|| "Guest".to_string()),
            file_name: r.file_name.clone(),
            file_size: r.file_size,
            timestamp: r.timestamp,
        })
        .collect();

    Ok(DriveStateSnapshot {
        is_online: st.is_online,
        guest_connected: st.guest_connected,
        virtual_files,
        remote_files: st.remote_files.clone(),
        active_guests,
        pending_requests,
    })
}

#[tauri::command]
pub async fn start_drive_room(
    state: State<'_, DriveStateContainer>,
    app_state: State<'_, crate::AppState>,
) -> Result<(), String> {
    sync_drive_download_dir(&state.0, &app_state).await;
    state.0.start_room().await;
    Ok(())
}

#[tauri::command]
pub async fn close_drive_room(state: State<'_, DriveStateContainer>) -> Result<(), String> {
    state.0.close_room().await;
    Ok(())
}

#[tauri::command]
pub async fn add_virtual_file(
    absolute_path: String,
    state: State<'_, DriveStateContainer>,
) -> Result<DriveFileMeta, String> {
    let path = PathBuf::from(absolute_path);
    state.0.add_virtual_file(path).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_virtual_file(
    file_id: String,
    state: State<'_, DriveStateContainer>,
) -> Result<(), String> {
    state.0.remove_virtual_file(&file_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn approve_request(
    request_id: String,
    state: State<'_, DriveStateContainer>,
) -> Result<(), String> {
    use p2p_drive::DriveCommand;
    let st = state.0.state.read().await;

    if let Some(req) = st.pending_requests.get(&request_id) {
        if let Some((_, sender)) = st.active_guests.get(&req.guest_node_id) {
            sender
                .send(DriveCommand::ApproveRequest(request_id))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn deny_request(
    request_id: String,
    state: State<'_, DriveStateContainer>,
) -> Result<(), String> {
    use p2p_drive::DriveCommand;
    let st = state.0.state.read().await;

    if let Some(req) = st.pending_requests.get(&request_id) {
        if let Some((_, sender)) = st.active_guests.get(&req.guest_node_id) {
            sender
                .send(DriveCommand::DenyRequest(request_id))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn kick_guest(
    guest_node_id: String,
    state: State<'_, DriveStateContainer>,
) -> Result<(), String> {
    use p2p_drive::DriveCommand;
    let st = state.0.state.read().await;

    if let Some((_, sender)) = st.active_guests.get(&guest_node_id) {
        sender
            .send(DriveCommand::Kick)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn join_drive_room(
    pairing_code: String,
    state: State<'_, DriveStateContainer>,
    app_state: State<'_, crate::AppState>,
) -> Result<(), String> {
    sync_drive_download_dir(&state.0, &app_state).await;

    let normalized_code = pairing_code.trim().to_uppercase();
    let node_id_str = {
        let registry = app_state.peer_registry.read().await;
        if let Some((beacon, _)) = registry.get(&normalized_code) {
            beacon.node_id.clone()
        } else if let Some((_, (beacon, _))) = registry
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(&normalized_code))
        {
            beacon.node_id.clone()
        } else {
            return Err("Pairing code not found or expired".to_string());
        }
    };

    let connection = app_state
        .network_manager
        .connect_drive(&node_id_str)
        .await
        .map_err(|e| e.to_string())?;

    state.0.join_room(connection).await;
    Ok(())
}

#[tauri::command]
pub async fn leave_drive_room(state: State<'_, DriveStateContainer>) -> Result<(), String> {
    state.0.leave_room().await;
    Ok(())
}

#[tauri::command]
pub async fn request_download(
    file_id: String,
    state: State<'_, DriveStateContainer>,
) -> Result<(), String> {
    use p2p_drive::DriveCommand;
    let st = state.0.state.read().await;

    if let Some(tx) = &st.host_cmd_tx {
        tx.send(DriveCommand::RequestDownload(file_id))
            .map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err("Not connected to a Drive room".to_string())
    }
}

#[tauri::command]
pub async fn request_upload(
    file_path: String,
    state: State<'_, DriveStateContainer>,
) -> Result<(), String> {
    use p2p_drive::DriveCommand;
    let st = state.0.state.read().await;

    if let Some(tx) = &st.host_cmd_tx {
        tx.send(DriveCommand::RequestUpload(PathBuf::from(file_path)))
            .map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err("Not connected to a Drive room".to_string())
    }
}
