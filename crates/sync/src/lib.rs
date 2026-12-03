// sync module

pub mod boot_sweeper;
pub mod watcher;
pub mod manifest;
pub mod manager;
pub mod hash;
pub mod logger;
pub mod queue;
pub mod recovery;

use std::path::Path;
use std::time::UNIX_EPOCH;

/// Returns true if `path` is a temporary, lock, OS metadata, or partial transfer file
/// that must never trigger P2P sync reads, hashes, or transfers (protects SSD & avoids loops).
pub fn is_ignored_sync_file(path: &Path) -> bool {
    for comp in path.components() {
        if let std::path::Component::Normal(os_str) = comp {
            if let Some(seg) = os_str.to_str() {
                if seg.eq_ignore_ascii_case(".sync_trash") || seg.eq_ignore_ascii_case(".git") {
                    return true;
                }
            }
        }
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.contains(".sync.tmp")
        || lower.starts_with("unconfirmed_transfer_")
        || lower.starts_with("unconfirmed.")
        || lower.contains(".unconfirmed.")
        || lower.ends_with(".send2me.secret")
        || lower.starts_with("~$")
        || lower.starts_with(".~lock.")
        || lower.ends_with(".tmp")
        || lower.ends_with(".part")
        || lower.ends_with(".crdownload")
        || lower.ends_with(".swp")
        || lower.ends_with(".swx")
        || lower == "desktop.ini"
        || lower == "thumbs.db"
        || lower == ".ds_store"
        || lower == ".sync_trash"
}

/// Extracts file modification timestamp in nanoseconds since UNIX_EPOCH for O(1) change detection.
pub fn file_mtime_ns(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

/// Convenience helper returning `file_mtime_ns` for a path without failing if metadata is unavailable.
pub fn read_mtime_ns(path: &Path) -> i64 {
    std::fs::metadata(path)
        .map(|m| file_mtime_ns(&m))
        .unwrap_or(0)
}
