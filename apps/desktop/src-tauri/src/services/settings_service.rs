use serde::{Deserialize, Serialize};
use tauri::State;
use crate::AppState;

static SYNC_RUNTIME_NOTIFY: std::sync::OnceLock<std::sync::Arc<tokio::sync::Notify>> = std::sync::OnceLock::new();

pub fn get_sync_runtime_notify() -> std::sync::Arc<tokio::sync::Notify> {
    SYNC_RUNTIME_NOTIFY
        .get_or_init(|| std::sync::Arc::new(tokio::sync::Notify::new()))
        .clone()
}

fn default_true() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AppSettings {
    pub theme: String,
    #[serde(rename = "downloadsFolder")]
    pub downloads_folder: String,
    #[serde(rename = "autoAcceptTransfers")]
    pub auto_accept_transfers: bool,
    #[serde(rename = "autoUpdate")]
    pub auto_update: bool,
    #[serde(rename = "autoStart", default = "default_true")]
    pub auto_start: bool,
    #[serde(rename = "animationsEnabled")]
    pub animations_enabled: bool,
    #[serde(rename = "notificationsEnabled")]
    pub notifications_enabled: bool,
    pub language: String,
    #[serde(rename = "startMinimized")]
    pub start_minimized: bool,
    #[serde(rename = "developerMode")]
    pub developer_mode: bool,
    #[serde(rename = "rgbMode")]
    pub rgb_mode: bool,

    // APTE Engine Settings
    #[serde(rename = "maxParallelConnections")]
    pub max_parallel_connections: usize,
    #[serde(rename = "transferEngineMode")]
    pub transfer_engine_mode: String,
    #[serde(rename = "autoConcurrency", default = "default_true")]
    pub auto_concurrency: bool,
    #[serde(rename = "autoResumeTransfers")]
    pub auto_resume_transfers: bool,
    #[serde(rename = "enableFolderSync")]
    pub enable_folder_sync: bool,
    #[serde(rename = "folderSyncInstalled")]
    pub folder_sync_installed: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SystemConcurrencyOption {
    pub mode: String,
    pub label: String,
    pub connections: usize,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SystemConcurrencyProfile {
    pub cpu_cores: usize,
    pub total_ram_mb: u64,
    pub avail_ram_mb: u64,
    pub recommended_connections: usize,
    pub recommended_mode: String,
    pub tier_label: String,
    pub options: Vec<SystemConcurrencyOption>,
}

static SYSTEM_CONCURRENCY_CACHE: std::sync::OnceLock<SystemConcurrencyProfile> =
    std::sync::OnceLock::new();

pub fn detect_system_concurrency_profile() -> SystemConcurrencyProfile {
    SYSTEM_CONCURRENCY_CACHE
        .get_or_init(|| {
            use sysinfo::System;

            let cpu_cores = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4);

            let mut sys = System::new();
            sys.refresh_memory();
            let total_ram_mb = sys.total_memory() / (1024 * 1024);
            let avail_ram_mb = sys.available_memory() / (1024 * 1024);

            let (mut recommended_connections, mut recommended_mode, tier_label, tiers): (
                usize,
                &str,
                &str,
                [(usize, &str); 3],
            ) = if total_ram_mb < 6144 || cpu_cores <= 4 {
                (
                    if cpu_cores >= 4 && total_ram_mb >= 3500 {
                        6
                    } else {
                        4
                    },
                    "balanced",
                    "Eco",
                    [(4, "balanced"), (8, "medium"), (12, "max_throughput")],
                )
            } else if total_ram_mb < 12288 || cpu_cores <= 8 {
                (
                    if cpu_cores >= 8 { 12 } else { 8 },
                    "medium",
                    "Balanced",
                    [(6, "balanced"), (12, "medium"), (16, "max_throughput")],
                )
            } else if total_ram_mb < 24576 || cpu_cores <= 16 {
                (
                    16,
                    "medium",
                    "High",
                    [(8, "balanced"), (16, "medium"), (24, "max_throughput")],
                )
            } else {
                (
                    24,
                    "medium",
                    "Ultra",
                    [(12, "balanced"), (24, "medium"), (32, "max_throughput")],
                )
            };

            if avail_ram_mb > 0 && avail_ram_mb < 1200 && recommended_connections > 6 {
                recommended_connections = 6;
                recommended_mode = "balanced";
            }

            let options = tiers
                .into_iter()
                .map(|(connections, mode)| SystemConcurrencyOption {
                    mode: mode.to_string(),
                    label: format!("{}x", connections),
                    connections,
                })
                .collect();

            SystemConcurrencyProfile {
                cpu_cores,
                total_ram_mb,
                avail_ram_mb,
                recommended_connections,
                recommended_mode: recommended_mode.to_string(),
                tier_label: tier_label.to_string(),
                options,
            }
        })
        .clone()
}

#[tauri::command]
pub fn get_system_concurrency_profile() -> SystemConcurrencyProfile {
    detect_system_concurrency_profile()
}

impl Default for AppSettings {
    fn default() -> Self {
        let profile = detect_system_concurrency_profile();
        Self {
            theme: "system".into(),
            downloads_folder: resolve_default_download_directory()
                .to_string_lossy()
                .into_owned(),
            auto_accept_transfers: false,
            auto_update: true,
            auto_start: true,
            animations_enabled: true,
            notifications_enabled: true,
            language: "en".into(),
            start_minimized: false,
            developer_mode: false,
            rgb_mode: true,
            max_parallel_connections: profile.recommended_connections,
            transfer_engine_mode: profile.recommended_mode,
            auto_concurrency: true,
            auto_resume_transfers: true,
            enable_folder_sync: false,
            folder_sync_installed: false,
        }
    }
}

fn settings_path() -> std::path::PathBuf {
    let mut path = dirs::config_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
    path.push(format!("send2me{}", suffix));
    std::fs::create_dir_all(&path).unwrap_or_default();
    path.push("settings.json");
    path
}

pub fn resolve_default_download_directory() -> std::path::PathBuf {
    if let Some(dl) = dirs::download_dir() {
        let primary = dl.join("Send2Me");
        if std::fs::create_dir_all(&primary).is_ok() {
            return primary;
        }
    }
    if let Some(home) = dirs::home_dir() {
        let primary = home.join("Downloads").join("Send2Me");
        if std::fs::create_dir_all(&primary).is_ok() {
            return primary;
        }
        let fallback = home.join("Send2Me");
        if std::fs::create_dir_all(&fallback).is_ok() {
            return fallback;
        }
    }
    let mut cfg = dirs::config_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    cfg.push("Send2Me");
    cfg.push("Downloads");
    let _ = std::fs::create_dir_all(&cfg);
    cfg
}

pub fn resolve_receive_folder_path(raw: &str) -> std::path::PathBuf {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "~/Downloads" || trimmed == "~\\Downloads" {
        return resolve_default_download_directory();
    }
    let resolved = if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(mut home) = dirs::home_dir() {
            home.push(rest);
            home
        } else {
            std::path::PathBuf::from(trimmed)
        }
    } else {
        std::path::PathBuf::from(trimmed)
    };
    let _ = std::fs::create_dir_all(&resolved);
    resolved
}

pub fn reveal_path_in_os(target: &std::path::Path, select_file: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.creation_flags(0x08000000);
        if select_file && target.is_file() {
            cmd.raw_arg(format!("/select,\"{}\"", target.to_string_lossy()));
        } else {
            let dir = if target.is_file() {
                target.parent().unwrap_or(target)
            } else {
                target
            };
            let _ = std::fs::create_dir_all(dir);
            cmd.arg(dir);
        }
        cmd.spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if select_file && target.is_file() {
            cmd.arg("-R").arg(target);
        } else {
            let dir = if target.is_file() {
                target.parent().unwrap_or(target)
            } else {
                target
            };
            let _ = std::fs::create_dir_all(dir);
            cmd.arg(dir);
        }
        cmd.spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let dir = if target.is_file() {
            target.parent().unwrap_or(target)
        } else {
            target
        };
        let _ = std::fs::create_dir_all(dir);
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

/// Read settings from disk — used only at startup to populate the cache.
pub fn get_settings() -> AppSettings {
    let path = settings_path();
    let profile = detect_system_concurrency_profile();
    if path.exists() {
        if let Ok(data) = std::fs::read_to_string(&path) {
            if let Ok(mut settings) = serde_json::from_str::<AppSettings>(&data) {
                let resolved = resolve_receive_folder_path(&settings.downloads_folder);
                settings.downloads_folder = resolved.to_string_lossy().into_owned();
                if settings.auto_concurrency {
                    settings.max_parallel_connections = profile.recommended_connections;
                    settings.transfer_engine_mode = profile.recommended_mode;
                }
                return settings;
            }
        }
    }
    let defaults = AppSettings::default();
    if let Ok(data) = serde_json::to_string_pretty(&defaults) {
        let _ = std::fs::write(&path, data);
    }
    defaults
}

/// Tauri command: return the in-memory cached settings (no disk read).
#[tauri::command]
pub async fn get_settings_cached(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.cached_settings.read().await.clone())
}

/// Tauri command: write settings to disk and update the in-memory cache.
#[tauri::command]
pub async fn update_settings(settings: AppSettings, state: State<'_, AppState>) -> Result<(), String> {
    let data = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    {
        let current = state.cached_settings.read().await;
        if let Ok(current_data) = serde_json::to_string_pretty(&*current) {
            if current_data == data {
                return Ok(());
            }
        }
    }
    let path = settings_path();
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    crate::autostart::sync_autostart_on_boot(settings.auto_start);
    let prev_sync = state.cached_settings.read().await.enable_folder_sync;
    let new_sync = settings.enable_folder_sync;
    *state.cached_settings.write().await = settings;
    if prev_sync != new_sync {
        get_sync_runtime_notify().notify_waiters();
    }
    Ok(())
}

#[tauri::command]
pub async fn open_receive_folder(path: Option<String>, state: State<'_, AppState>) -> Result<(), String> {
    let raw = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => p.to_string(),
        None => state.cached_settings.read().await.downloads_folder.clone(),
    };
    let dir = resolve_receive_folder_path(&raw);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create folder: {}", e))?;
    reveal_path_in_os(&dir, false)
}

