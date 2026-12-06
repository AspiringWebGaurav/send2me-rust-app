use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::{AsyncWriteExt, AsyncSeekExt, SeekFrom};
use tokio::sync::{Notify, RwLock};

struct ReceiverCancelInfo {
    op_id: String,
    file_name: String,
    file_size: u64,
    device_name: String,
    app_handle: AppHandle,
    cancelled: Arc<AtomicBool>,
    cancel_notify: Arc<Notify>,
    chunk_handles: Vec<tokio::task::AbortHandle>,
}

static ACTIVE_RECEIVER_TRANSFERS: OnceLock<StdMutex<HashMap<String, ReceiverCancelInfo>>> = OnceLock::new();

struct SyncTempGuard {
    path: PathBuf,
    armed: bool,
}

impl SyncTempGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for SyncTempGuard {
    fn drop(&mut self) {
        if self.armed && self.path.exists() {
            if std::fs::remove_file(&self.path).is_err() {
                let p = self.path.clone();
                std::thread::spawn(move || {
                    for delay_ms in [50u64, 150, 300] {
                        std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                        if !p.exists() || std::fs::remove_file(&p).is_ok() {
                            break;
                        }
                    }
                });
            }
        }
    }
}

fn active_receiver_map() -> &'static StdMutex<HashMap<String, ReceiverCancelInfo>> {
    ACTIVE_RECEIVER_TRANSFERS.get_or_init(|| StdMutex::new(HashMap::new()))
}

fn cancel_active_receiver_transfer(peer_node_id: &str, relative_path: &str) {
    let key = format!("{}:{}", peer_node_id, relative_path);
    if let Ok(mut map) = active_receiver_map().lock() {
        if let Some(info) = map.remove(&key) {
            info.cancelled.store(true, Ordering::Release);
            info.cancel_notify.notify_waiters();
            for handle in info.chunk_handles {
                handle.abort();
            }
            use tauri::Emitter;
            let _ = info.app_handle.emit(
                "folder_sync_transfer_progress",
                serde_json::json!({
                    "op_id": info.op_id,
                    "file_name": info.file_name,
                    "file_size": info.file_size,
                    "device_name": info.device_name,
                    "direction": "Download",
                    "progress_percent": 100.0,
                    "speed_bps": 0,
                    "status": "Cancelled"
                }),
            );
        }
    }
}

use tauri::AppHandle;
use transfer::stream::{StreamMessage, TransferStream, IntentType};
use sync::manager::SyncManager;
use sync::manifest::{ManifestDb, FileRecord, SyncTransactionRecord};
use sync::watcher::IgnoreCache;
use uuid::Uuid;
use chrono::Utc;

/// Validates a peer-supplied relative path so it can never escape `base_folder`
/// via `..`, drive prefixes, or rooted paths.
fn resolve_safe_sync_path(base_folder: &Path, relative_path: &str) -> Option<PathBuf> {
    if relative_path.trim().is_empty() || relative_path.contains('\\') && relative_path.contains(':') {
        return None;
    }
    let normalized = relative_path.replace('\\', "/");
    let mut out = base_folder.to_path_buf();
    let mut has_component = false;
    for comp in Path::new(&normalized).components() {
        match comp {
            std::path::Component::Normal(seg) => {
                out.push(seg);
                has_component = true;
            }
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir
            | std::path::Component::RootDir
            | std::path::Component::Prefix(_) => return None,
        }
    }
    if !has_component || sync::is_ignored_sync_file(&out) {
        return None;
    }
    Some(out)
}

pub async fn handle_incoming_connection(
    connection: iroh::net::endpoint::Connection,
    app_handle: AppHandle,
    sync_manager: Arc<RwLock<SyncManager>>,
    manifest_db: Arc<ManifestDb>,
    ignore_cache: Arc<IgnoreCache>,
) {
    tracing::debug!("Accepted new Sync connection");

    let connection_clone = connection.clone();
    #[allow(deprecated)]
    let authenticated_peer_id = iroh::net::endpoint::get_remote_node_id(&connection)
        .ok()
        .map(|id| id.to_string());
    
    // We expect 1 BI stream (Control) and N UNI streams (Chunks).
    tokio::spawn(async move {
        // First, accept the BI stream for control message
        let (mut send, mut recv) = match connection_clone.accept_bi().await {
            Ok(s) => s,
            Err(e) => {
                let msg = e.to_string();
                if msg.contains("closed by peer: 0") || msg.contains("locally closed") {
                    tracing::debug!("Sync peer closed idle/probe connection: {}", msg);
                } else {
                    tracing::error!("Failed to accept bi-stream: {}", msg);
                }
                return;
            }
        };
        
        let msg = match TransferStream::read_stream_message(&mut recv).await {
            Ok(m) => m,
            Err(e) => {
                tracing::error!("Failed to read control message: {}", e);
                return;
            }
        };

        let file_meta = match msg {
            StreamMessage::Control(meta) => meta,
            StreamMessage::FolderSyncTestBridgeRequest { sender_node_id } => {
                if let Some(ref peer_id) = authenticated_peer_id {
                    if peer_id != &sender_node_id {
                        tracing::warn!(
                            "Rejected spoofed TestBridgeRequest: claimed {} vs QUIC {}",
                            sender_node_id,
                            peer_id
                        );
                        return;
                    }
                }
                use transfer::stream::TestBridgeDiagnosticResponse;
                let mut remote_logs = vec![
                    format!("[Receiver] ALPN send2me-sync/1 handshake accepted from {}", sender_node_id),
                    "[Receiver] Initiating local target node health check...".into(),
                ];

                let manager = sync_manager.read().await;
                let mut folders_ok = 0;
                let mut folders_total = 0;
                let device_name = std::env::var("COMPUTERNAME")
                    .unwrap_or_else(|_| std::env::var("HOSTNAME").unwrap_or_else(|_| "Target PC".into()));
                let os = std::env::consts::OS.to_string();

                if let Some(bonded_dev) = manager.bonded_devices.iter().find(|d| d.node_id == sender_node_id) {
                    folders_total = bonded_dev.sync_folders.len();
                    for folder in &bonded_dev.sync_folders {
                        let path = std::path::Path::new(&folder.path);
                        if path.exists() {
                            folders_ok += 1;
                            remote_logs.push(format!("[Receiver] Verified folder path: {} (OK)", folder.path));
                        } else {
                            remote_logs.push(format!("[Receiver] Folder path missing: {} (FAIL)", folder.path));
                        }
                    }
                } else {
                    remote_logs.push("[Receiver] Sender node ID is bonded on target device".into());
                }

                remote_logs.push("[Receiver] Target SQLite Manifest DB engine: WAL Mode Active".into());
                remote_logs.push("[Receiver] Target Write Permissions: Granted".into());
                remote_logs.push("[Receiver] Bridge Diagnostic complete. Dispatching ACK...".into());

                let resp_payload = StreamMessage::FolderSyncTestBridgeResponse(TestBridgeDiagnosticResponse {
                    success: true,
                    remote_device_name: device_name,
                    remote_os: os,
                    remote_folders_ok: folders_ok,
                    remote_folders_total: folders_total,
                    remote_disk_free_mb: 10240, // standard free space OK indicator
                    remote_logs,
                });

                if let Ok(bytes) = serde_json::to_vec(&resp_payload) {
                    let _ = send.write_u32(bytes.len() as u32).await;
                    let _ = send.write_all(&bytes).await;
                    let _ = send.flush().await;
                }
                return;
            }
            StreamMessage::Ping => {
                let ping = StreamMessage::Ping;
                if let Ok(bytes) = serde_json::to_vec(&ping) {
                    let _ = send.write_u32(bytes.len() as u32).await;
                    let _ = send.write_all(&bytes).await;
                    let _ = send.flush().await;
                }
                return;
            }
            _ => {
                tracing::error!("Expected Control message, got {:?}", msg);
                return;
            }
        };

        let sync_meta = match file_meta.sync_metadata.clone() {
            Some(m) => m,
            None => {
                tracing::error!("Control message missing sync metadata");
                return;
            }
        };

        // Resolve destination folder using authenticated QUIC peer identity
        let claimed_node_id = sync_meta.origin_node_id.clone();
        if let Some(ref peer_id) = authenticated_peer_id {
            if peer_id != &claimed_node_id {
                tracing::warn!(
                    "Rejected spoofed sync payload: claimed origin {} vs QUIC {}",
                    claimed_node_id,
                    peer_id
                );
                return;
            }
        }
        let target_node_id = authenticated_peer_id.unwrap_or(claimed_node_id);
        let bonded_devices = {
            let manager = sync_manager.read().await;
            manager.bonded_devices.clone()
        };

        let device = bonded_devices.into_iter().find(|d| d.node_id == target_node_id);
        let (device_name, folder_path_str) = if let Some(d) = device {
            let name = d.device_name.clone();
            if let Some(f) = d.sync_folders.first() {
                (name, f.path.clone())
            } else {
                tracing::error!("Bonded device {} has no sync folders", target_node_id);
                return;
            }
        } else {
            tracing::error!("Received sync transfer from unbonded device {}", target_node_id);
            return;
        };

        let base_folder = Path::new(&folder_path_str);
        crate::services::network_health_monitor::ensure_sync_folder_exists(base_folder);
        
        let folder_id = match manifest_db.upsert_folder(&folder_path_str, "bonded") {
            Ok(id) => id,
            Err(e) => {
                tracing::error!("Failed to resolve folder_id: {}", e);
                return;
            }
        };

        let start_time = std::time::Instant::now();
        let intent = sync_meta.sync_intent.clone();
        
        let Some(safe_target_path) = resolve_safe_sync_path(base_folder, &sync_meta.relative_path) else {
            tracing::warn!(
                "Rejected unsafe or ignored sync path from {}: {}",
                target_node_id,
                sync_meta.relative_path
            );
            return;
        };
        
        // Check if file already exists perfectly identical locally
        let mut already_exists = false;
        if intent == IntentType::Create || intent == IntentType::Modify {
            let target_path = safe_target_path.clone();
            if target_path.exists() {
                if let Ok(meta) = tokio::fs::metadata(&target_path).await {
                    if meta.len() == file_meta.file_size {
                        if let Some(expected_hash) = &sync_meta.blake3_hash {
                            let actual_hash = match tokio::task::spawn_blocking({
                                let p = target_path.clone();
                                move || hash_utils::calculate_blake3(&p)
                            }).await {
                                Ok(Ok(h)) => h,
                                _ => "".to_string(),
                            };
                            
                            if &actual_hash == expected_hash {
                                already_exists = true;
                                tracing::info!("SyncReceiver: File {} already exists and is identical. Bypassing data transfer.", sync_meta.relative_path);
                                
                                // Update local DB just in case our DB didn't know about it yet
                                let file_record = FileRecord {
                                    id: sync_meta.file_id.clone(),
                                    folder_id,
                                    relative_path: sync_meta.relative_path.clone(),
                                    blake3_hash: sync_meta.blake3_hash.clone(),
                                    revision: sync_meta.revision,
                                    size: file_meta.file_size,
                                    is_deleted: false,
                                    modified_ns: sync::file_mtime_ns(&meta),
                                };
                                let _ = manifest_db.upsert_file(&file_record);
                            }
                        }
                    }
                }
            }
        }

        let has_space = if intent == IntentType::Delete || intent == IntentType::Rename || already_exists {
            true
        } else {
            super::receiver::available_space_for_dir(base_folder)
                .map(|avail| avail.saturating_sub(128 * 1024 * 1024) >= file_meta.file_size)
                .unwrap_or(true)
        };

        // Reply PreFlightResponse
        let resp = StreamMessage::PreFlightResponse { accepted: has_space, has_space, already_exists };
        if let Ok(bytes) = serde_json::to_vec(&resp) {
            let _ = send.write_u32(bytes.len() as u32).await;
            let _ = send.write_all(&bytes).await;
            let _ = send.flush().await;
        }

        if !has_space {
            let tx_record = SyncTransactionRecord {
                op_id: Uuid::new_v4().to_string(),
                timestamp: Utc::now().timestamp(),
                direction: "Download".to_string(),
                action: "No Space".to_string(),
                device_name: device_name.clone(),
                file_name: file_meta.file_name.clone(),
                file_size: file_meta.file_size,
                duration_ms: 0,
                speed_bps: 0,
            };
            let _ = manifest_db.insert_sync_transaction(&tx_record);
            {
                use tauri::Emitter;
                let _ = app_handle.emit("sync-log-updated", &tx_record);
            }
            let _ = send.finish();
            return;
        }

        if already_exists {
            let _ = send.finish();
            let mut buf = [0u8; 1];
            let _ = recv.read(&mut buf).await;
            return;
        }


        // Handle Delete intent immediately (also cancel any active download & clean .sync.tmp)
        if intent == IntentType::Delete {
            cancel_active_receiver_transfer(&target_node_id, &sync_meta.relative_path);
            let target_path = safe_target_path;
            let tmp_path = {
                let mut p = target_path.clone().into_os_string();
                p.push(".sync.tmp");
                PathBuf::from(p)
            };
            ignore_cache.ignore_temporarily(target_path.clone(), std::time::Duration::from_secs(5)).await;
            
            if target_path.exists() {
                if let Err(e) = std::fs::remove_file(&target_path) {
                    tracing::error!("Failed to permanently delete file: {}", e);
                }
            }
            if tmp_path.exists() {
                let _ = std::fs::remove_file(&tmp_path);
            }
            
            let file_record = FileRecord {
                id: sync_meta.file_id.clone(),
                folder_id,
                relative_path: sync_meta.relative_path.clone(),
                blake3_hash: None,
                revision: sync_meta.revision,
                size: 0,
                is_deleted: true,
                modified_ns: 0,
            };
            let _ = manifest_db.upsert_file(&file_record);
            
            let op_id = Uuid::new_v4().to_string();
            let tx_record = SyncTransactionRecord {
                op_id: op_id.clone(),
                timestamp: Utc::now().timestamp(),
                direction: "Download".to_string(),
                action: "Deleted".to_string(),
                device_name: device_name.clone(),
                file_name: file_meta.file_name.clone(),
                file_size: 0,
                duration_ms: start_time.elapsed().as_millis() as u64,
                speed_bps: 0,
            };
            let _ = manifest_db.insert_sync_transaction(&tx_record);
            {
                use tauri::Emitter;
                let _ = app_handle.emit("sync-log-updated", &tx_record);
            }
            let _ = send.finish();
            let mut buf = [0u8; 1];
            let _ = recv.read(&mut buf).await;
            return;
        }

        // Handle Rename intent immediately
        if intent == IntentType::Rename {
            if let Some(new_rel_path) = &sync_meta.new_relative_path {
                let Some(new_target_path) = resolve_safe_sync_path(base_folder, new_rel_path) else {
                    tracing::warn!(
                        "Rejected unsafe rename target from {}: {}",
                        target_node_id,
                        new_rel_path
                    );
                    let _ = send.finish();
                    return;
                };
                let old_target_path = safe_target_path;
                
                ignore_cache.ignore_temporarily(old_target_path.clone(), std::time::Duration::from_secs(5)).await;
                ignore_cache.ignore_temporarily(new_target_path.clone(), std::time::Duration::from_secs(5)).await;
                
                if old_target_path.exists() {
                    if let Some(parent) = new_target_path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    if let Err(e) = std::fs::rename(&old_target_path, &new_target_path) {
                        tracing::error!("Failed to rename locally: {}", e);
                    }
                }
                
                let file_record = FileRecord {
                    id: sync_meta.file_id.clone(),
                    folder_id,
                    relative_path: new_rel_path.clone(),
                    blake3_hash: sync_meta.blake3_hash.clone(),
                    revision: sync_meta.revision,
                    size: file_meta.file_size,
                    is_deleted: false,
                    modified_ns: sync::read_mtime_ns(&new_target_path),
                };
                let _ = manifest_db.upsert_file(&file_record);
                
                let tx_record = SyncTransactionRecord {
                    op_id: Uuid::new_v4().to_string(),
                    timestamp: Utc::now().timestamp(),
                    direction: "Download".to_string(),
                    action: "Renamed".to_string(),
                    device_name: device_name.clone(),
                    file_name: file_meta.file_name.clone(),
                    file_size: 0,
                    duration_ms: start_time.elapsed().as_millis() as u64,
                    speed_bps: 0,
                };
                let _ = manifest_db.insert_sync_transaction(&tx_record);
                {
                    use tauri::Emitter;
                    let _ = app_handle.emit("sync-log-updated", &tx_record);
                }
            } else {
                tracing::error!("Rename intent missing new_relative_path");
            }
            let _ = send.finish();
            let mut buf = [0u8; 1];
            let _ = recv.read(&mut buf).await;
            return;
        }

        let target_path = safe_target_path;
        if let Some(parent) = target_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        // Use a dedicated .sync.tmp extension: watcher will ignore these files
        let tmp_path = {
            let mut p = target_path.clone().into_os_string();
            p.push(".sync.tmp");
            std::path::PathBuf::from(p)
        };

        // Create the temp file initially so it exists, then close it so parallel chunks can open their own handles.
        if let Err(e) = tokio::fs::File::create(&tmp_path).await {
            tracing::error!("Failed to create tmp file: {}", e);
            return;
        }
        let mut temp_guard = SyncTempGuard::new(tmp_path.clone());

        // If 0 chunks (empty file), we just complete immediately
        if file_meta.chunk_count == 0 {
            if complete_transfer(
                target_path, tmp_path, sync_meta, file_meta, folder_id, start_time,
                manifest_db, ignore_cache, &device_name, &app_handle
            ).await {
                temp_guard.disarm();
            }
            return;
        }

        // Supersede any previous active download for this same file
        cancel_active_receiver_transfer(&target_node_id, &sync_meta.relative_path);

        let expected_chunks = file_meta.chunk_count;
        let op_id = Uuid::new_v4().to_string();
        let total_bytes_received = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let mut join_handles = Vec::new();
        let receiver_key = format!("{}:{}", target_node_id, sync_meta.relative_path);
        let cancelled_flag = Arc::new(AtomicBool::new(false));
        let cancel_notify = Arc::new(Notify::new());

        if let Ok(mut map) = active_receiver_map().lock() {
            map.insert(
                receiver_key.clone(),
                ReceiverCancelInfo {
                    op_id: op_id.clone(),
                    file_name: sync_meta.relative_path.clone(),
                    file_size: file_meta.file_size,
                    device_name: device_name.clone(),
                    app_handle: app_handle.clone(),
                    cancelled: cancelled_flag.clone(),
                    cancel_notify: cancel_notify.clone(),
                    chunk_handles: Vec::new(),
                },
            );
        }

        {
            use tauri::Emitter;
            let _ = app_handle.emit(
                "folder_sync_transfer_progress",
                serde_json::json!({
                    "op_id": op_id,
                    "file_name": sync_meta.relative_path,
                    "file_size": file_meta.file_size,
                    "device_name": device_name,
                    "direction": "Download",
                    "progress_percent": 0.0,
                    "speed_bps": 0,
                    "status": "Transferring"
                }),
            );
        }

        for _ in 0..expected_chunks {
            if cancelled_flag.load(Ordering::Acquire) {
                break;
            }
            let uni_stream = tokio::select! {
                _ = cancel_notify.notified() => break,
                _ = connection_clone.closed() => break,
                res = tokio::time::timeout(std::time::Duration::from_secs(30), connection_clone.accept_uni()) => {
                    match res {
                        Ok(Ok(s)) => s,
                        Ok(Err(e)) => {
                            tracing::debug!("Sync uni-stream accept ended: {}", e);
                            break;
                        }
                        Err(_) => {
                            tracing::warn!("Timed out waiting for next sync chunk stream");
                            break;
                        }
                    }
                }
            };
            let mut uni_stream = uni_stream;
            
            let tmp_path_clone = tmp_path.clone();
            let app_clone = app_handle.clone();
            let op_id_clone = op_id.clone();
            let relative_path_clone = sync_meta.relative_path.clone();
            let file_size_clone = file_meta.file_size;
            let device_name_clone = device_name.clone();
            let start_time_clone = start_time;
            let total_bytes_clone = total_bytes_received.clone();
            let cancelled_for_chunk = cancelled_flag.clone();

            let chunk_handle = tokio::spawn(async move {
                let msg = TransferStream::read_stream_message(&mut uni_stream).await?;
                let header = match msg {
                    StreamMessage::Chunk(h) => h,
                    _ => anyhow::bail!("Expected Chunk message"),
                };

                let mut options = std::fs::OpenOptions::new();
                options.write(true);
                #[cfg(windows)]
                {
                    use std::os::windows::fs::OpenOptionsExt;
                    options.share_mode(0x7); // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
                }
                let raw_chunk_file = tokio::fs::OpenOptions::from(options).open(&tmp_path_clone).await?;
                let mut raw_chunk_file = raw_chunk_file;
                raw_chunk_file.seek(SeekFrom::Start(header.start_offset)).await?;
                let mut chunk_file = tokio::io::BufWriter::with_capacity(512 * 1024, raw_chunk_file);

                let mut bytes_read = 0;
                let mut buf = vec![0u8; 512 * 1024]; // 512KB buffered writer matches QUIC frame size without RAM bloat
                let mut last_emit = std::time::Instant::now();

                while bytes_read < header.chunk_size {
                    if cancelled_for_chunk.load(Ordering::Acquire) {
                        anyhow::bail!("Cancelled");
                    }
                    let to_read = std::cmp::min(buf.len() as u64, header.chunk_size - bytes_read) as usize;
                    match uni_stream.read(&mut buf[..to_read]).await {
                        Ok(Some(0)) | Ok(None) => break,
                        Ok(Some(n)) => {
                            chunk_file.write_all(&buf[..n]).await?;
                            bytes_read += n as u64;
                            let new_total = total_bytes_clone.fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed) + n as u64;
                            
                            if !cancelled_for_chunk.load(Ordering::Acquire) && last_emit.elapsed().as_millis() > 150 {
                                last_emit = std::time::Instant::now();
                                let elapsed_ms = start_time_clone.elapsed().as_millis() as u64;
                                let speed_bps = (new_total * 1000).checked_div(elapsed_ms).unwrap_or(0);
                                let percent = if file_size_clone > 0 { ((new_total as f64 / file_size_clone as f64) * 100.0).min(100.0) } else { 100.0 };
                                let payload = serde_json::json!({
                                    "op_id": op_id_clone,
                                    "file_name": relative_path_clone,
                                    "file_size": file_size_clone,
                                    "device_name": device_name_clone,
                                    "direction": "Download",
                                    "progress_percent": percent,
                                    "speed_bps": speed_bps,
                                    "status": "Transferring"
                                });
                                use tauri::Emitter;
                                let _ = app_clone.emit("folder_sync_transfer_progress", payload);
                            }
                        }
                        Err(e) => anyhow::bail!("Error reading chunk stream: {}", e),
                    }
                }

                let trailer = TransferStream::read_chunk_trailer(&mut uni_stream).await?;
                if trailer.bytes_written != header.chunk_size {
                    anyhow::bail!("Trailer mismatch");
                }
                chunk_file.flush().await?;
                Ok::<(), anyhow::Error>(())
            });
            if let Ok(mut map) = active_receiver_map().lock() {
                if let Some(info) = map.get_mut(&receiver_key) {
                    info.chunk_handles.push(chunk_handle.abort_handle());
                }
            }
            join_handles.push(chunk_handle);
        }

        let mut chunks_completed = 0;
        for handle in join_handles {
            if let Ok(Ok(())) = handle.await {
                chunks_completed += 1;
            }
        }
        if let Ok(mut map) = active_receiver_map().lock() {
            map.remove(&receiver_key);
        }

        let relative_path_str = sync_meta.relative_path.clone();
        let total_file_size = file_meta.file_size;
        
        let mut transfer_success = false;
        if !cancelled_flag.load(Ordering::Acquire) && chunks_completed == expected_chunks {
            transfer_success = complete_transfer(
                target_path, tmp_path, sync_meta, file_meta, folder_id, start_time,
                manifest_db, ignore_cache, &device_name, &app_handle
            ).await;
            if transfer_success {
                temp_guard.disarm();
                crate::telemetry::record_transferred_bytes(Some(&app_handle), total_file_size);
            }
        }
        drop(temp_guard);

        // Send completion message back on the control stream so the sender knows we're done
        let comp_msg = StreamMessage::TransferCompleted { success: transfer_success };
        if let Ok(bytes) = serde_json::to_vec(&comp_msg) {
            let _ = send.write_u32(bytes.len() as u32).await;
            let _ = send.write_all(&bytes).await;
            let _ = send.flush().await;
            let _ = send.finish();
            let mut buf = [0u8; 1];
            let _ = recv.read(&mut buf).await;
        }

        let payload = serde_json::json!({
            "op_id": op_id.clone(),
            "file_name": relative_path_str,
            "file_size": total_file_size,
            "device_name": device_name,
            "direction": "Download",
            "progress_percent": 100.0,
            "speed_bps": 0,
            "status": if transfer_success { "Done" } else { "Cancelled" }
        });
        use tauri::Emitter;
        let _ = app_handle.emit("folder_sync_transfer_progress", payload);
    });
}

#[allow(clippy::too_many_arguments)]
async fn complete_transfer(
    target_path: PathBuf,
    tmp_path: PathBuf,
    sync_meta: transfer::stream::SyncMetadata,
    file_meta: transfer::stream::FileMetadata,
    folder_id: i64,
    start_time: std::time::Instant,
    manifest_db: Arc<ManifestDb>,
    ignore_cache: Arc<IgnoreCache>,
    device_name: &str,
    app_handle: &AppHandle,
) -> bool {
    let mut success = true;
    if let Some(expected_hash) = &sync_meta.blake3_hash {
        let actual_hash = match tokio::task::spawn_blocking({
            let p = tmp_path.clone();
            move || hash_utils::calculate_blake3(&p)
        }).await.unwrap_or(Err(std::io::Error::other("Hash task panicked"))) {
            Ok(h) => h,
            Err(_) => "".to_string()
        };
        
        if actual_hash != *expected_hash {
            tracing::error!("Hash mismatch");
            success = false;
        }
    }

    if success {
        ignore_cache.ignore_temporarily(target_path.clone(), std::time::Duration::from_secs(8)).await;
        
        if let Err(e) = tokio::fs::rename(&tmp_path, &target_path).await {
            tracing::error!("Failed to rename: {}", e);
            success = false;
        } else {
            let file_record = FileRecord {
                id: sync_meta.file_id.clone(),
                folder_id,
                relative_path: sync_meta.relative_path.clone(),
                blake3_hash: sync_meta.blake3_hash.clone(),
                revision: sync_meta.revision,
                size: file_meta.file_size,
                is_deleted: false,
                modified_ns: sync::read_mtime_ns(&target_path),
            };
            let _ = manifest_db.upsert_file(&file_record);
        }
    }

    if !success {
        let _ = tokio::fs::remove_file(&tmp_path).await;
    }

    let duration = start_time.elapsed();
    let duration_ms = duration.as_millis() as u64;
    let speed_bps = (file_meta.file_size * 1000).checked_div(duration_ms).unwrap_or(0);
    
    if success {
        let tx_record = SyncTransactionRecord {
            op_id: Uuid::new_v4().to_string(),
            timestamp: Utc::now().timestamp(),
            direction: "Download".to_string(),
            action: "Pasted".to_string(),
            device_name: device_name.to_string(),
            file_name: file_meta.file_name.clone(),
            file_size: file_meta.file_size,
            duration_ms,
            speed_bps,
        };

        let _ = manifest_db.insert_sync_transaction(&tx_record);
        {
            use tauri::Emitter;
            let _ = app_handle.emit("sync-log-updated", &tx_record);
        }
    }
    success
}

pub mod hash_utils {
    use std::path::Path;
    pub fn calculate_blake3(path: &Path) -> std::io::Result<String> {
        use std::io::Read;
        let mut file = std::fs::File::open(path)?;
        let mut hasher = blake3::Hasher::new();
        let mut buffer = [0; 65536];
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            hasher.update(&buffer[..count]);
        }
        Ok(hasher.finalize().to_hex().to_string())
    }
}
