use tauri::{State, AppHandle, Emitter};
use crate::AppState;
use transfer::stream::StreamMessage;
use serde_json;
use tokio::io::AsyncWriteExt;

#[tauri::command]
pub async fn send_bind_request(
    _app: AppHandle,
    target_code: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let network_manager = state.network_manager.clone();

    // 1. Resolve Code -> NodeId
    tracing::info!("Looking up node for code: {}", target_code);
    
    let registry = state.peer_registry.read().await;
    let mut target_node_id = None;
    for (beacon, _seen_at) in registry.values() {
        if beacon.pairing_code.to_uppercase() == target_code.to_uppercase() {
            target_node_id = Some(beacon.node_id.clone());
            break;
        }
    }
    drop(registry);

    let node_id_str = match target_node_id {
        Some(id) => {
            tracing::info!("Resolved {} -> NodeId {} via local discovery", target_code, id);
            id
        }
        None => {
            tracing::info!("Local discovery failed for code {}. Attempting Global DHT lookup...", target_code);
            match network_manager.resolve_code_mapping(&target_code).await {
                Ok(id) => id.to_string(),
                Err(_e) => {
                    return Err("No active device found with this code. Please check the submitted code and make sure the other PC is online.".to_string());
                }
            }
        }
    };

    // 1.5 Check if already bonded
    {
        let manager = state.sync_manager.read().await;
        if manager.bonded_devices.iter().any(|d| d.node_id == node_id_str) {
            return Err("Device already paired".into());
        }
    }

    // 2. Connect
    tracing::info!("Connecting to node: {}", node_id_str);
    let connection = match network_manager.connect(&node_id_str).await {
        Ok(c) => c,
        Err(e) => {
            return Err(format!("Failed to connect to node: {}", e));
        }
    };

    // 3. Open bi-directional stream
    let (mut send, mut recv) = match connection.open_bi().await {
        Ok(streams) => streams,
        Err(e) => {
            return Err(format!("Failed to open stream: {}", e));
        }
    };

    let device_name = std::env::var("COMPUTERNAME")
        .unwrap_or_else(|_| std::env::var("HOSTNAME").unwrap_or_else(|_| "This PC".into()));
    let os = std::env::consts::OS.to_string();
    let node_id = network_manager.node_id().to_string();

    // 4. Send Request
    let msg = StreamMessage::FolderSyncBindRequest {
        node_id,
        device_name,
        os,
    };
    let msg_json = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
    let msg_bytes = msg_json.as_bytes();
    if let Err(e) = send.write_all(&(msg_bytes.len() as u32).to_be_bytes()).await {
        return Err(format!("Failed to write length: {}", e));
    }
    if let Err(e) = send.write_all(msg_bytes).await {
        return Err(format!("Failed to write request: {}", e));
    }
    let _ = send.flush().await;
    
    // 5. Wait for Response
    let response_bytes_res = tokio::time::timeout(tokio::time::Duration::from_secs(120), async {
        let mut len_buf = [0u8; 4];
        recv.read_exact(&mut len_buf).await?;
        let len = u32::from_be_bytes(len_buf) as usize;
        if len > transfer::stream::TransferStream::MAX_CONTROL_MESSAGE_SIZE {
            return Err(anyhow::anyhow!("Response too large"));
        }
        let mut buf = vec![0u8; len];
        recv.read_exact(&mut buf).await?;
        Ok::<Vec<u8>, anyhow::Error>(buf)
    }).await;
    
    let response_bytes = match response_bytes_res {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(e)) => return Err(format!("Failed to read response: {}", e)),
        Err(_) => return Err("Request timed out after 120 seconds".into()),
    };

    let response: StreamMessage = serde_json::from_slice(&response_bytes).map_err(|e| e.to_string())?;
    match response {
        StreamMessage::FolderSyncBindResponse { accepted, device_name: resp_name, os: resp_os, reason } => {
            if !accepted {
                if reason.as_deref() == Some("SYNC_NOT_ACTIVATED") {
                    let target_label = resp_name.unwrap_or_else(|| "This user".into());
                    return Err(format!(
                        "{} has not activated the Sync feature. Ask them to enable Folder Sync in Settings.",
                        target_label
                    ));
                }
                return Ok(false);
            }
            
            // 6. Receiver accepted, now Sender must accept terms
            let prompt_id = format!("{}_finalize", node_id_str);
            let (tx, rx) = tokio::sync::oneshot::channel();
            {
                let mut prompts = state.transfer_prompts.lock().await;
                prompts.insert(prompt_id.clone(), tx);
            }
            
            let target_name = resp_name.unwrap_or_else(|| {
                let registry = state.peer_registry.try_read();
                registry
                    .ok()
                    .and_then(|r| r.values().find(|(b, _)| b.node_id == node_id_str).map(|(b, _)| b.hostname.clone()))
                    .unwrap_or_else(|| "Bonded PC".into())
            });
            let target_os = resp_os.unwrap_or_else(|| {
                let registry = state.peer_registry.try_read();
                registry
                    .ok()
                    .and_then(|r| r.values().find(|(b, _)| b.node_id == node_id_str).map(|(b, _)| b.os.clone()))
                    .unwrap_or_else(|| "Unknown".into())
            });
            
            let payload = serde_json::json!({
                "remote_endpoint_id": node_id_str,
                "device_name": target_name,
                "os": target_os,
            });
            let _ = _app.emit("folder-sync-bind-finalize-prompt", payload);
            
            let user_accepted = match rx.await {
                Ok((accept, _)) => accept,
                Err(_) => false,
            };
            
            // 7. Send Finalize
            let finalize_msg = StreamMessage::FolderSyncBindFinalize { accepted: user_accepted };
            let finalize_json = serde_json::to_string(&finalize_msg).map_err(|e| e.to_string())?;
            let finalize_bytes = finalize_json.as_bytes();
            if let Err(e) = send.write_all(&(finalize_bytes.len() as u32).to_be_bytes()).await {
                return Err(format!("Failed to write finalize length: {}", e));
            }
            if let Err(e) = send.write_all(finalize_bytes).await {
                return Err(format!("Failed to write finalize request: {}", e));
            }
            let _ = send.flush().await;
            let _ = send.finish();
            
            // 8. Verify receiver ACK before recording bonded device (prevents half-bonded state)
            let ack_verified = tokio::time::timeout(tokio::time::Duration::from_secs(10), async {
                let mut len_buf = [0u8; 4];
                recv.read_exact(&mut len_buf).await?;
                let len = u32::from_be_bytes(len_buf) as usize;
                if len > transfer::stream::TransferStream::MAX_CONTROL_MESSAGE_SIZE {
                    return Err(anyhow::anyhow!("Ack too large"));
                }
                let mut buf = vec![0u8; len];
                recv.read_exact(&mut buf).await?;
                let ack_msg: StreamMessage = serde_json::from_slice(&buf)?;
                Ok::<bool, anyhow::Error>(matches!(ack_msg, StreamMessage::FolderSyncBindAck))
            })
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or(false);

            if user_accepted {
                if !ack_verified {
                    return Err("Remote device did not confirm finalization".into());
                }
                let mut manager = state.sync_manager.write().await;
                manager.add_bonded_device(node_id_str.clone(), target_name, target_os);
                let _ = _app.emit("folder-sync-bind-success", ());
            }
            
            Ok(user_accepted)
        },
        _ => Err("Unexpected response message".into()),
    }
}

#[tauri::command]
pub async fn respond_to_bind_request(
    id: String,
    _device_name: String,
    _os: String,
    accept: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let mut prompts = state.transfer_prompts.lock().await;
    if let Some(tx) = prompts.remove(&id) {
        let _ = tx.send((accept, None));
    }
    
    // Do NOT add to bonded device yet, wait for finalize event.
    
    Ok(())
}

#[tauri::command]
pub async fn finalize_bind_request(
    id: String,
    accept: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let prompt_id = format!("{}_finalize", id);
    let mut prompts = state.transfer_prompts.lock().await;
    if let Some(tx) = prompts.remove(&prompt_id) {
        let _ = tx.send((accept, None));
    }
    Ok(())
}

#[tauri::command]
pub async fn get_bonded_devices(state: tauri::State<'_, AppState>) -> Result<Vec<sync::manager::BondedDevice>, String> {
    let manager = state.sync_manager.read().await;
    Ok(manager.bonded_devices.clone())
}

#[tauri::command]
pub async fn remove_bonded_device(id: String, state: tauri::State<'_, AppState>, app: tauri::AppHandle) -> Result<(), String> {
    // 1. Remove locally & persist pending unbind so offline peers unbind when back online
    {
        let mut manager = state.sync_manager.write().await;
        manager.remove_bonded_device(&id);
        manager.add_pending_unbind(&id);
    }
    let _ = app.emit("bonded-devices-updated", ());

    // 2. Try notifying remote immediately (if offline, pipeline_maintainer delivers it later)
    let network_manager = state.network_manager.clone();
    let sync_manager_arc = state.sync_manager.clone();
    let node_id_clone = id.clone();
    let my_node_id = network_manager.node_id().to_string();
    tokio::spawn(async move {
        if let Ok(Ok(connection)) = tokio::time::timeout(std::time::Duration::from_secs(10), network_manager.connect(&node_id_clone)).await {
            if let Ok((mut send, mut recv)) = connection.open_bi().await {
                let unbind_req = transfer::stream::StreamMessage::FolderSyncUnbind { node_id: my_node_id };
                if let Ok(bytes) = serde_json::to_vec(&unbind_req) {
                    let _ = send.write_u32(bytes.len() as u32).await;
                    let _ = send.write_all(&bytes).await;
                    let _ = send.flush().await;
                }
                let _ = send.finish();
                let mut buf = [0u8; 1];
                let _ = recv.read(&mut buf).await;
                let mut manager = sync_manager_arc.write().await;
                manager.remove_pending_unbind(&node_id_clone);
            }
        }
    });
    
    Ok(())
}

#[tauri::command]
pub async fn get_action_history(state: State<'_, AppState>) -> Result<Vec<sync::manifest::SyncTransactionRecord>, String> {
    let db = state.manifest_db.clone();
    tokio::task::spawn_blocking(move || {
        db.get_transactions(200)
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clear_action_history(state: State<'_, AppState>) -> Result<(), String> {
    let db = state.manifest_db.clone();
    tokio::task::spawn_blocking(move || {
        db.clear_transactions()
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn retry_sync_file(
    file_name: String,
    op_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let db = state.manifest_db.clone();
    tokio::task::spawn_blocking(move || {
        let _ = db.delete_transaction(&op_id);
        db.enqueue_retry_for_file_name(&file_name)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_sync_file_from_disk(
    file_name: String,
    op_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let folders: Vec<String> = {
        let manager = state.sync_manager.read().await;
        manager
            .bonded_devices
            .iter()
            .flat_map(|d| d.sync_folders.iter().map(|f| f.path.clone()))
            .collect()
    };

    let mut deleted_any = false;
    for folder in folders {
        let candidate = std::path::Path::new(&folder).join(&file_name);
        if candidate.exists() && candidate.is_file() {
            if std::fs::remove_file(&candidate).is_ok() {
                deleted_any = true;
            }
        }
    }

    let db = state.manifest_db.clone();
    let _ = tokio::task::spawn_blocking(move || db.delete_transaction(&op_id)).await;
    Ok(deleted_any)
}

#[tauri::command]
pub async fn open_bonded_sync_folder(state: State<'_, AppState>) -> Result<(), String> {
    let path = {
        let manager = state.sync_manager.read().await;
        manager
            .bonded_devices
            .iter()
            .flat_map(|d| d.sync_folders.iter().map(|f| f.path.clone()))
            .next()
    };
    if let Some(p) = path {
        crate::services::sync_service::open_sync_folder(p).await?;
    }
    Ok(())
}



#[tauri::command]
pub async fn get_sync_queue(state: State<'_, AppState>) -> Result<Vec<sync::manifest::QueueViewRecord>, String> {
    let db = state.manifest_db.clone();
    
    // Perform SQLite fetch in blocking pool
    let records = tokio::task::spawn_blocking(move || {
        db.get_queue_view(100)
    }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    
    Ok(records)
}

#[derive(serde::Serialize, Debug)]
pub struct BridgeTestResult {
    pub is_online: bool,
    pub latency_ms: u64,
    pub route_type: String,
    pub folders_healthy: usize,
    pub folders_total: usize,
    pub status_message: String,
    pub logs: Vec<String>,
}

#[tauri::command]
pub async fn test_sync_bridge(
    target_node_id: String,
    state: State<'_, AppState>,
) -> Result<BridgeTestResult, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let mut logs = Vec::new();
    let network_manager = state.network_manager.clone();
    let my_node_id = network_manager.node_id().to_string();
    let sync_manager = state.sync_manager.read().await;
    
    logs.push(format!("[Sender] Initiating bidirectional test bridge to peer {}...", target_node_id));
    logs.push("[Sender] Checking local bonded folder configurations...".into());

    let (folders_total, folders_healthy) = if let Some(device) = sync_manager.bonded_devices.iter().find(|d| d.node_id == target_node_id) {
        let healthy = device.sync_folders.iter().filter(|f| f.status == "active" && std::path::Path::new(&f.path).exists()).count();
        logs.push(format!("[Sender] Found {} bonded sync folder(s), {} healthy locally", device.sync_folders.len(), healthy));
        (device.sync_folders.len(), healthy)
    } else {
        logs.push("[Sender] Warning: Device node ID not found in local bonded list".into());
        (0, 0)
    };
    drop(sync_manager);

    logs.push("[Sender] Dialing target peer over ALPN send2me-sync/1...".into());
    let start = std::time::Instant::now();
    
    match tokio::time::timeout(std::time::Duration::from_secs(5), network_manager.connect_sync(&target_node_id)).await {
        Ok(Ok(connection)) => {
            let latency_ms = start.elapsed().as_millis() as u64;
            logs.push(format!("[Sender] Connected in {} ms", latency_ms));
            logs.push("[Sender] Opening bi-directional control stream for peer diagnostic...".into());
            
            let req_msg = StreamMessage::FolderSyncTestBridgeRequest { sender_node_id: my_node_id };
            
            let diag_res = tokio::time::timeout(std::time::Duration::from_secs(4), async {
                let (mut send, mut recv) = connection.open_bi().await?;
                let bytes = serde_json::to_vec(&req_msg)?;
                send.write_u32(bytes.len() as u32).await?;
                send.write_all(&bytes).await?;
                send.flush().await?;
                
                let resp_len = recv.read_u32().await?;
                let mut resp_buf = vec![0u8; resp_len as usize];
                recv.read_exact(&mut resp_buf).await?;
                let resp: StreamMessage = serde_json::from_slice(&resp_buf)?;
                Ok::<StreamMessage, anyhow::Error>(resp)
            }).await;

            let route_type = if latency_ms < 35 {
                "Direct P2P (UDP / Local)".to_string()
            } else {
                "Relayed P2P Tunnel".to_string()
            };

            match diag_res {
                Ok(Ok(StreamMessage::FolderSyncTestBridgeResponse(remote_resp))) => {
                    logs.push(format!("[Sender] Received diagnostic response from remote peer '{}' ({})", remote_resp.remote_device_name, remote_resp.remote_os));
                    logs.extend(remote_resp.remote_logs);
                    logs.push("[Sender] Both sides verified live! Bridge is fully active & operational.".into());

                    Ok(BridgeTestResult {
                        is_online: true,
                        latency_ms: std::cmp::max(latency_ms, 1),
                        route_type,
                        folders_healthy,
                        folders_total,
                        status_message: "Live Bridge Active & Verified (Both Sides Passed)".into(),
                        logs,
                    })
                }
                _ => {
                    logs.push("[Sender] Remote peer connected, but basic handshake returned".into());
                    Ok(BridgeTestResult {
                        is_online: true,
                        latency_ms: std::cmp::max(latency_ms, 1),
                        route_type,
                        folders_healthy,
                        folders_total,
                        status_message: "Connected (Direct ALPN)".into(),
                        logs,
                    })
                }
            }
        }
        _ => {
            logs.push("[Sender] Connection timeout: Unable to reach target node ID over network".into());
            Ok(BridgeTestResult {
                is_online: false,
                latency_ms: 0,
                route_type: "Offline / Disconnected".to_string(),
                folders_healthy,
                folders_total,
                status_message: "Target peer unavailable or unreachable over network".to_string(),
                logs,
            })
        }
    }
}

#[tauri::command]
pub async fn open_sync_folder(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(path.trim());
    crate::services::network_health_monitor::ensure_sync_folder_exists(&target);
    super::settings_service::reveal_path_in_os(&target, false)
}

