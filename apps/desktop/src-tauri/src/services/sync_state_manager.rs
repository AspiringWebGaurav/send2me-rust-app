use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio::time::{sleep, Duration, Instant};
use tracing::{info, warn, error, debug};
use uuid::Uuid;
use chrono::Utc;
use sync::manifest::{ManifestDb, FileRecord, QueueRecord};
use tauri::AppHandle;

#[derive(Debug, Clone)]
pub enum FileEvent {
    LocalChange {
        folder_base: String,
        absolute_path: PathBuf,
        event_type: String, // "created", "modified", "deleted", "renamed"
        new_abs_path: Option<PathBuf>,
    },
}

pub struct SyncStateManager {
    db: Arc<ManifestDb>,
    app_handle: AppHandle,
}

struct PendingEvent {
    event: FileEvent,
    last_updated: Instant,
}

// Global sender
static EVENT_SENDER: std::sync::OnceLock<mpsc::Sender<FileEvent>> = std::sync::OnceLock::new();
static LOCKED_RETRY_COUNTS: std::sync::OnceLock<std::sync::Mutex<HashMap<PathBuf, u8>>> = std::sync::OnceLock::new();

fn locked_retry_map() -> &'static std::sync::Mutex<HashMap<PathBuf, u8>> {
    LOCKED_RETRY_COUNTS.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

pub fn get_event_sender() -> Option<mpsc::Sender<FileEvent>> {
    EVENT_SENDER.get().cloned()
}

pub fn start_sync_state_manager(db: Arc<ManifestDb>, app_handle: AppHandle) {
    let (tx, mut rx) = mpsc::channel::<FileEvent>(10000); // Buffer for huge bursts
    let _ = EVENT_SENDER.set(tx);

    tauri::async_runtime::spawn(async move {
        let mut pending_events: HashMap<String, PendingEvent> = HashMap::new();
        let manager = SyncStateManager { db, app_handle };

        info!("Sync State Manager started. Listening for file events...");

        loop {
            let debounce_fut = async {
                if pending_events.is_empty() {
                    // Event-driven: zero wakeups / zero CPU when idle
                    std::future::pending::<()>().await;
                } else {
                    sleep(Duration::from_millis(500)).await;
                }
            };

            tokio::select! {
                Some(event) = rx.recv() => {
                    let (key, is_delete_ev) = match &event {
                        FileEvent::LocalChange { absolute_path, event_type, .. } => {
                            (absolute_path.to_string_lossy().into_owned(), event_type == "deleted")
                        }
                    };
                    if is_delete_ev {
                        // Bypass 2s debounce on Delete so in-flight transfers abort & sync Delete immediately
                        pending_events.remove(&key);
                        manager.process_event(event).await;
                    } else {
                        // Debounce Create/Modify/Rename: update the last_updated time
                        pending_events.insert(key, PendingEvent {
                            event,
                            last_updated: Instant::now(),
                        });
                    }
                }
                _ = debounce_fut => {
                    // Check for events that have been quiet for > 2 seconds (Windows Copy Completion)
                    let now = Instant::now();
                    let mut to_process = Vec::new();
                    
                    for (key, pending) in pending_events.iter() {
                        if now.duration_since(pending.last_updated) > Duration::from_secs(2) {
                            to_process.push(key.clone());
                        }
                    }

                    for key in to_process {
                        if let Some(pending) = pending_events.remove(&key) {
                            manager.process_event(pending.event).await;
                        }
                    }
                }
            }
        }
    });
}

impl SyncStateManager {
    async fn process_event(&self, event: FileEvent) {
        let db = self.db.clone();
        let app_clone = self.app_handle.clone();
        
        tokio::task::spawn_blocking(move || {
            match event {
                FileEvent::LocalChange { folder_base, absolute_path, event_type, new_abs_path } => {
                    let intent_str = match event_type.as_str() {
                        "created" => "Create",
                        "modified" => "Modify",
                        "deleted" => "Delete",
                        "renamed" => "Rename",
                        _ => return,
                    };

                    let relative_path = match absolute_path.strip_prefix(&folder_base) {
                        Ok(p) => p.to_string_lossy().replace('\\', "/"),
                        Err(_) => return,
                    };

                    if relative_path.is_empty() {
                        if event_type == "deleted" {
                            crate::services::network_health_monitor::ensure_sync_folder_exists(std::path::Path::new(&folder_base));
                        }
                        return;
                    }

                    let new_relative_path = new_abs_path.as_ref().and_then(|p| {
                        p.strip_prefix(&folder_base).ok().map(|rp| rp.to_string_lossy().replace('\\', "/"))
                    });

                    // We are now safely debounced. We can access DB sequentially for this file.
                    let folder_id = match db.upsert_folder(&folder_base, "bonded") {
                        Ok(id) => id,
                        Err(e) => {
                            error!("Failed to upsert folder in DB: {}", e);
                            return;
                        }
                    };

                    let existing_file = db.get_file_by_path(folder_id, &relative_path).ok().flatten();
                    
                    let file_id = existing_file.as_ref().map(|f| f.id.clone()).unwrap_or_else(|| Uuid::new_v4().to_string());
                    let revision = existing_file.as_ref().map(|f| f.revision + 1).unwrap_or(1);

                    let mut blake3_hash = None;
                    let mut size = 0;
                    let mut mtime_ns = 0;
                    
                    if intent_str == "Create" || intent_str == "Modify" {
                        if sync::is_ignored_sync_file(&absolute_path) {
                            return;
                        }
                        let Ok(metadata) = std::fs::metadata(&absolute_path) else {
                            return;
                        };
                        if metadata.is_dir() {
                            return;
                        }
                        // Check if file is still locked by OS (e.g. still copying). Schedule bounded event-driven re-check.
                        if let Err(e) = std::fs::File::open(&absolute_path) {
                            let attempt = {
                                let mut map = locked_retry_map().lock().unwrap_or_else(|e| e.into_inner());
                                let c = map.entry(absolute_path.clone()).or_insert(0);
                                *c += 1;
                                *c
                            };
                            if attempt <= 5 {
                                warn!("File {} is locked (attempt {}/5): {}. Re-checking in 2s.", absolute_path.display(), attempt, e);
                                let retry_ev = FileEvent::LocalChange {
                                    folder_base: folder_base.clone(),
                                    absolute_path: absolute_path.clone(),
                                    event_type: event_type.clone(),
                                    new_abs_path: new_abs_path.clone(),
                                };
                                tauri::async_runtime::spawn(async move {
                                    sleep(Duration::from_secs(2)).await;
                                    if let Some(tx) = get_event_sender() {
                                        let _ = tx.try_send(retry_ev);
                                    }
                                });
                            } else {
                                let mut map = locked_retry_map().lock().unwrap_or_else(|e| e.into_inner());
                                map.remove(&absolute_path);
                                warn!("File {} stayed locked after 5 checks; waiting for next OS event.", absolute_path.display());
                            }
                            return;
                        }
                        if let Ok(mut map) = locked_retry_map().lock() {
                            map.remove(&absolute_path);
                        }

                        size = metadata.len();
                        mtime_ns = sync::file_mtime_ns(&metadata);

                        // Zero-SSD-Wear Fast Path: skip hashing & DB write when (size, modified_ns) matches existing manifest
                        if let Some(existing) = &existing_file {
                            if !existing.is_deleted
                                && existing.size == size
                                && existing.modified_ns != 0
                                && existing.modified_ns == mtime_ns
                                && existing.blake3_hash.is_some()
                            {
                                debug!("File {} metadata unchanged ({}B, {}ns), skipping SSD read", relative_path, size, mtime_ns);
                                return;
                            }
                        }

                        if let Ok(hash) = calculate_blake3(&absolute_path) {
                            blake3_hash = Some(hash);
                        }
                        
                        // Prevent Sync Echo (identical hash)
                        if let Some(existing) = &existing_file {
                            if !existing.is_deleted && existing.size == size && existing.blake3_hash == blake3_hash {
                                debug!("File {} hash identical to DB, ignoring event to prevent echo", relative_path);
                                if existing.modified_ns != mtime_ns {
                                    let updated = FileRecord { modified_ns: mtime_ns, ..existing.clone() };
                                    let _ = db.upsert_file(&updated);
                                }
                                return;
                            }
                        }
                    } else if intent_str == "Delete" {
                        if let Some(existing) = &existing_file {
                            if existing.is_deleted {
                                return;
                            }
                        }
                    } else if intent_str == "Rename" {
                        if let Some(ref np) = new_abs_path {
                            mtime_ns = sync::read_mtime_ns(np);
                            if let Ok(m) = std::fs::metadata(np) {
                                size = m.len();
                            }
                        }
                        blake3_hash = existing_file.as_ref().and_then(|f| f.blake3_hash.clone());
                    }

                    // Upsert FileRecord
                    let file_record = FileRecord {
                        id: file_id.clone(),
                        folder_id,
                        relative_path: new_relative_path.clone().unwrap_or_else(|| relative_path.clone()),
                        blake3_hash,
                        revision,
                        size,
                        is_deleted: intent_str == "Delete",
                        modified_ns: mtime_ns,
                    };
                    
                    if let Err(e) = db.upsert_file(&file_record) {
                        error!("CRITICAL FATAL: Failed to upsert file {}: {}", file_id, e);
                        return;
                    }

                    let intent_str = if event_type == "renamed" {
                        format!("Rename:{}", relative_path)
                    } else {
                        intent_str.to_string()
                    };

                    // Abort any currently running sync transfers for this file to prevent UI hang / wasted bandwidth
                    crate::services::sync_queue_service::cancel_sync_transfer_for_file(&file_id);
                    
                    // Clear old intents from the queue so we don't duplicate work or resurrect deleted files
                    let _ = db.delete_intents_for_file(&file_id);

                    // Enqueue Intent
                    let queue_record = QueueRecord {
                        op_id: Uuid::new_v4().to_string(),
                        intent: intent_str.clone(),
                        file_id: file_id.clone(),
                        target_device_id: None,
                        status: "Pending".to_string(),
                        retry_count: 0,
                        next_retry_at: Utc::now().timestamp(),
                    };
                    
                    if let Err(e) = db.enqueue_intent(&queue_record) {
                        error!("CRITICAL FATAL: Failed to enqueue intent for {}: {}", file_id, e);
                        return;
                    }
                    
                    info!("Successfully processed and enqueued {} intent for file {}", intent_str, file_id);
                    
                    // Emit UI event
                    #[derive(Clone, serde::Serialize)]
                    struct WatcherEventPayload {
                        event_type: String,
                        path: String,
                        new_path: Option<String>,
                    }
                    
                    let payload = WatcherEventPayload {
                        event_type: event_type.to_string(),
                        path: absolute_path.to_string_lossy().into_owned(),
                        new_path: new_abs_path.map(|p| p.to_string_lossy().into_owned()),
                    };
                    
                    use tauri::Emitter;
                    let _ = app_clone.emit("folder-sync-event", &payload);
                }
            }
        });
    }
}

fn calculate_blake3(path: &Path) -> std::io::Result<String> {
    use std::io::Read;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0x7);
    }
    let mut file = options.open(path)?;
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
