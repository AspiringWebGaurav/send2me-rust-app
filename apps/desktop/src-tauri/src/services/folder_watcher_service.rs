use std::sync::Arc;
use tauri::AppHandle;
use sync::watcher::{FolderWatcher, IgnoreCache, SyncEvent};
use sync::manager::SyncManager;
use sync::manifest::ManifestDb;

pub fn spawn(
    _app: AppHandle,
    sync_manager: Arc<tokio::sync::RwLock<SyncManager>>,
    manifest_db: Arc<ManifestDb>,
    ignore_cache: Arc<IgnoreCache>,
    cached_settings: Arc<tokio::sync::RwLock<crate::services::settings_service::AppSettings>>,
) {
    tauri::async_runtime::spawn(async move {
        let mut watcher = match FolderWatcher::new(ignore_cache.clone()) {
            Ok(w) => w,
            Err(e) => {
                tracing::error!("Failed to initialize FolderWatcher: {:?}", e);
                return;
            }
        };

        let mut bonded_folders: Vec<String> = Vec::new();
        let sync_notify = crate::services::settings_service::get_sync_runtime_notify();

        let sync_watches = |watcher: &mut FolderWatcher,
                            bonded_folders: &mut Vec<String>,
                            current_folders: Vec<String>,
                            enabled: bool| {
            let target_folders = if enabled { current_folders } else { Vec::new() };

            // Unwatch removed/disabled folders
            bonded_folders.retain(|path| {
                if !target_folders.contains(path) {
                    let _ = watcher.unwatch(std::path::Path::new(path));
                    false
                } else {
                    true
                }
            });

            // Sweep & watch newly enabled/added folders
            for folder_path_str in target_folders {
                if !bonded_folders.contains(&folder_path_str) {
                    bonded_folders.push(folder_path_str.clone());
                    let folder_path = std::path::Path::new(&folder_path_str);
                    crate::services::network_health_monitor::ensure_sync_folder_exists(folder_path);
                    let db_clone = manifest_db.clone();
                    let path_clone = folder_path.to_path_buf();
                    tokio::task::spawn_blocking(move || {
                        if let Err(e) = sync::boot_sweeper::BootSweeper::perform_sweep(&path_clone, db_clone) {
                            tracing::error!("Boot sweep failed for {}: {}", path_clone.display(), e);
                        }
                    });
                    if let Err(e) = watcher.watch(folder_path) {
                        tracing::error!("Failed to watch path {}: {:?}", folder_path_str, e);
                    } else {
                        tracing::info!("Started watching sync folder: {}", folder_path_str);
                    }
                }
            }
        };

        // Initial check: active whenever folder sync is enabled or at least one device is bonded (0 CPU/SSD load if neither)
        {
            let sync_setting = cached_settings.read().await.enable_folder_sync;
            let manager = sync_manager.read().await;
            let enabled = sync_setting || !manager.bonded_devices.is_empty();
            let initial_folders: Vec<String> = manager
                .bonded_devices
                .iter()
                .flat_map(|d| d.sync_folders.iter().map(|f| f.path.clone()))
                .collect();
            sync_watches(&mut watcher, &mut bonded_folders, initial_folders, enabled);
        }

        let bond_notify = {
            let manager = sync_manager.read().await;
            manager.get_bond_notify()
        };

        loop {
            tokio::select! {
                _ = sync_notify.notified() => {
                    let sync_setting = cached_settings.read().await.enable_folder_sync;
                    let manager = sync_manager.read().await;
                    let enabled = sync_setting || !manager.bonded_devices.is_empty();
                    let current_folders: Vec<String> = manager
                        .bonded_devices
                        .iter()
                        .flat_map(|d| d.sync_folders.iter().map(|f| f.path.clone()))
                        .collect();
                    sync_watches(&mut watcher, &mut bonded_folders, current_folders, enabled);
                }
                _ = bond_notify.notified() => {
                    let sync_setting = cached_settings.read().await.enable_folder_sync;
                    let manager = sync_manager.read().await;
                    let enabled = sync_setting || !manager.bonded_devices.is_empty();
                    let current_folders: Vec<String> = manager
                        .bonded_devices
                        .iter()
                        .flat_map(|d| d.sync_folders.iter().map(|f| f.path.clone()))
                        .collect();
                    sync_watches(&mut watcher, &mut bonded_folders, current_folders, enabled);
                }
                Some(event) = watcher.event_receiver.recv() => {
                    let (absolute_path, event_type, new_abs_path) = match &event {
                        SyncEvent::Created(path) => (path.clone(), "created", None),
                        SyncEvent::Modified(path) => (path.clone(), "modified", None),
                        SyncEvent::Deleted(path) => (path.clone(), "deleted", None),
                        SyncEvent::Renamed(old, new) => (old.clone(), "renamed", Some(new.clone())),
                    };

                    if sync::is_ignored_sync_file(&absolute_path)
                        || new_abs_path.as_ref().is_some_and(|p| sync::is_ignored_sync_file(p))
                    {
                        continue;
                    }

                    let bonded_folders = bonded_folders.clone();
                    tokio::task::spawn_blocking(move || {

                        // Find matching folder
                        let mut matched_folder = None;
                        for folder in &bonded_folders {
                            if absolute_path.starts_with(folder) {
                                matched_folder = Some(folder.clone());
                                break;
                            }
                        }
                        
                        let folder_base = match matched_folder {
                            Some(f) => f,
                            None => return, // Not in a watched folder somehow
                        };

                        let relative_path = match absolute_path.strip_prefix(&folder_base) {
                            Ok(p) => p.to_string_lossy().replace('\\', "/"),
                            Err(_) => return,
                        };

                        if relative_path.is_empty() {
                            tracing::warn!("Root folder event detected, ignoring to prevent self-deletion or infinite loops");
                            // Re-ensure the folder exists with correct icons if it was deleted
                            if event_type == "deleted" {
                                crate::services::network_health_monitor::ensure_sync_folder_exists(std::path::Path::new(&folder_base));
                            }
                            return;
                        }

                        if let Some(tx) = crate::services::sync_state_manager::get_event_sender() {
                            let event = crate::services::sync_state_manager::FileEvent::LocalChange {
                                folder_base,
                                absolute_path: absolute_path.clone(),
                                event_type: event_type.to_string(),
                                new_abs_path: new_abs_path.clone(),
                            };
                            if let Err(e) = tx.try_send(event) {
                                tracing::error!("Failed to route event to SyncStateManager: {}", e);
                            }
                        } else {
                            tracing::error!("SyncStateManager not initialized!");
                        }
                    });
                }
            }
        }
    });
}
