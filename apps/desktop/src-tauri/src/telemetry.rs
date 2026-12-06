use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

const RTDB_BASE_URL: &str =
    "https://gaurav-portfolio-improved-default-rtdb.asia-southeast1.firebasedatabase.app";
const RTDB_APP_PATH: &str = "ecosystem/apps/send2me";

static LIFETIME_BYTES: AtomicU64 = AtomicU64::new(0);
static FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static HEARTBEAT_STARTED: AtomicBool = AtomicBool::new(false);

fn file_lock() -> &'static Mutex<()> {
    FILE_LOCK.get_or_init(|| Mutex::new(()))
}

fn stats_path() -> PathBuf {
    let mut path = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
    path.push(format!("send2me{}", suffix));
    let _ = std::fs::create_dir_all(&path);
    path.push("lifetime_stats.json");
    path
}

fn read_persisted_bytes() -> u64 {
    let path = stats_path();
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return 0;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return 0;
    };
    val.get("total_bytes")
        .and_then(|v| v.as_u64())
        .unwrap_or(0)
}

fn write_persisted_bytes(total: u64) {
    let _guard = file_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = stats_path();
    let tmp = path.with_extension("json.tmp");
    let payload = serde_json::json!({ "total_bytes": total });
    if let Ok(data) = serde_json::to_string_pretty(&payload) {
        if std::fs::write(&tmp, data).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

/// Initializes the persistent lifetime byte counter on startup, seeding from
/// `history.json` if the persisted counter is lower or not yet created.
pub fn init_lifetime_bytes(history_records: &[transfer::history::HistoryRecord]) {
    let history_sum: u64 = history_records
        .iter()
        .filter(|r| {
            let st = r.status.to_ascii_lowercase();
            st != "failed" && st != "cancelled"
        })
        .fold(0u64, |acc, r| acc.saturating_add(r.file_size));

    let persisted = read_persisted_bytes();
    let initial = persisted.max(history_sum);
    LIFETIME_BYTES.store(initial, Ordering::SeqCst);
    if initial > persisted {
        write_persisted_bytes(initial);
    }
}

pub fn get_lifetime_transferred_bytes() -> u64 {
    LIFETIME_BYTES.load(Ordering::SeqCst)
}

/// Atomically adds `bytes` from any completed transfer (Direct P2P, Folder Sync, or P2P Drive),
/// persists to disk, and notifies the frontend so Firebase RTDB updates immediately.
pub fn record_transferred_bytes(app: Option<&AppHandle>, bytes: u64) {
    if bytes == 0 {
        return;
    }
    let next = LIFETIME_BYTES
        .fetch_add(bytes, Ordering::SeqCst)
        .saturating_add(bytes);
    write_persisted_bytes(next);
    if let Some(handle) = app {
        let _ = handle.emit("lifetime-bytes-updated", next);
    }
}

#[tauri::command]
pub fn cmd_get_lifetime_transferred_bytes() -> u64 {
    get_lifetime_transferred_bytes()
}

fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Spawns a Rust-side background heartbeat every 4 minutes so `last_seen` and
/// `is_connected: true` stay fresh even when the WebView2 window is hidden in the tray.
pub fn spawn_rtdb_heartbeat() {
    if HEARTBEAT_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async {
        let client = match reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(6))
            .build()
        {
            Ok(c) => c,
            Err(_) => return,
        };

        let mut interval = tokio::time::interval(std::time::Duration::from_secs(240));
        // Skip immediate first tick (frontend attestDevice runs on boot).
        interval.tick().await;

        loop {
            interval.tick().await;
            let hwid = crate::hardware::get_or_init_silicon_hardware_id();
            if hwid.trim().is_empty() {
                continue;
            }
            let total_bytes = get_lifetime_transferred_bytes();
            let url = format!("{}/{}/machines/{}.json", RTDB_BASE_URL, RTDB_APP_PATH, hwid);
            let _ = client
                .patch(&url)
                .json(&serde_json::json!({
                    "hwid": hwid,
                    "is_connected": true,
                    "last_seen": now_epoch_ms(),
                    "total_bytes": total_bytes,
                }))
                .send()
                .await;
        }
    });
}

/// Best-effort synchronous offline patch on explicit app quit (`cmd_quit_app`).
pub fn mark_machine_offline_sync() {
    let hwid = crate::hardware::get_or_init_silicon_hardware_id();
    if hwid.trim().is_empty() {
        return;
    }
    let total_bytes = get_lifetime_transferred_bytes();
    let now_ms = now_epoch_ms();
    if let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() {
        rt.block_on(async {
            if let Ok(client) = reqwest::Client::builder()
                .timeout(std::time::Duration::from_millis(1200))
                .build()
            {
                let url = format!("{}/{}/machines/{}.json", RTDB_BASE_URL, RTDB_APP_PATH, hwid);
                let _ = client
                    .patch(&url)
                    .json(&serde_json::json!({
                        "is_connected": false,
                        "last_seen": now_ms,
                        "total_bytes": total_bytes,
                    }))
                    .send()
                    .await;
            }
        });
    }
}
