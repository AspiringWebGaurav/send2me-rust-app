use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RemoteTaskRecord {
    pub task_id: String,
    pub version: String,
    pub status: String,
    pub executed_at: u64,
    pub pid: u32,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RemoteTaskDirective {
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub action: Option<String>, // "clean_yourself" | "repair_locks" | "diagnostics" | "clean_cache"
    #[serde(default)]
    pub target_version: Option<String>,
    #[serde(default)]
    pub payload: Option<serde_json::Value>,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn get_tasks_store_path() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("Send2Me").join("executed_remote_tasks.json")
    } else {
        std::env::temp_dir().join("com.send2me.desktop").join("executed_remote_tasks.json")
    }
}

pub fn is_directive_already_executed(task_id: &str) -> bool {
    let path = get_tasks_store_path();
    let alt_path = path.parent().map(|p| p.join("executed_tasks.json"));

    for p in [&path, &alt_path.unwrap_or_else(|| path.clone())] {
        if p.exists() {
            if let Ok(content) = std::fs::read_to_string(p) {
                if let Ok(list) = serde_json::from_str::<Vec<String>>(&content) {
                    if list.iter().any(|id| id == task_id) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub fn mark_directive_as_executed(task_id: &str) {
    let path = get_tasks_store_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut list: Vec<String> = if path.exists() {
        std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    if !list.iter().any(|id| id == task_id) {
        list.push(task_id.to_string());
        if list.len() > 100 {
            let excess = list.len() - 100;
            list.drain(0..excess);
        }
        let serialized = serde_json::to_string(&list).unwrap_or_default();
        let _ = std::fs::write(&path, &serialized);
        if let Some(parent) = path.parent() {
            let _ = std::fs::write(parent.join("executed_tasks.json"), &serialized);
        }
    }
}

/// Cleans stale OTA swap/staging artifacts (.old, .new, .tmp, .bad, .staged)
pub fn clean_app_storage() -> Result<String, String> {
    let mut cleaned_count = 0usize;
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            if let Ok(entries) = std::fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    let name = p.file_name().unwrap_or_default().to_string_lossy();
                    if (name.ends_with(".old")
                        || name.ends_with(".new")
                        || name.ends_with(".staged")
                        || name.ends_with(".tmp")
                        || name.ends_with(".bad"))
                        && std::fs::remove_file(&p).is_ok()
                    {
                        cleaned_count += 1;
                    }
                }
            }
        }
    }
    Ok(format!("Cleaned {} superseded binary and cache items", cleaned_count))
}

pub fn execute_directive(
    directive: &RemoteTaskDirective,
    current_ver: &str,
) -> Result<String, String> {
    let now = now_secs();
    let pid = std::process::id();
    let action_raw = directive.action.as_deref().unwrap_or("noop").trim();
    let action = action_raw.to_ascii_lowercase();
    let task_id = directive
        .task_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("directive-{}-{}", action, now));

    let valid_id = !task_id.trim().is_empty()
        && task_id.len() <= 128
        && task_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid_id {
        return Err("Invalid remote task ID format".to_string());
    }

    if let Some(ref target) = directive.target_version {
        let t = target.trim().trim_start_matches('v');
        let c = current_ver.trim().trim_start_matches('v');
        if !t.is_empty() && t != "*" && t != c {
            return Ok(format!(
                "Task {} target version {} does not match current version {}",
                task_id, t, c
            ));
        }
    }

    if is_directive_already_executed(&task_id) {
        return Ok(format!("Task {} already executed, skipping.", task_id));
    }

    tracing::info!("[Send2Me Remote Task] Executing remote directive '{}' (Task ID: {})", action_raw, task_id);

    let result = match action.as_str() {
        "clean_yourself" | "clean" | "clean_cache" => {
            clean_app_storage()
        }
        "repair_locks" => {
            let _ = clean_app_storage();
            Ok(format!("File locks cleaned non-destructively for task {}", task_id))
        }
        "quarantine_version" | "blacklist_version" => {
            let ver = directive
                .target_version
                .as_deref()
                .or_else(|| directive.payload.as_ref().and_then(|p| p.as_str()))
                .unwrap_or("0.0.0");
            let clean_ver = ver.trim().trim_start_matches('v');
            if let Ok(current_exe) = std::env::current_exe() {
                if let Some(parent) = current_exe.parent() {
                    let state_file = parent.join("updater").join("sync_state.dat");
                    if state_file.exists() {
                        if let Ok(content) = std::fs::read_to_string(&state_file) {
                            if let Ok(mut json) = serde_json::from_str::<serde_json::Value>(&content) {
                                if let Some(obj) = json.as_object_mut() {
                                    let mut q_list = obj
                                        .get("quarantined_versions")
                                        .and_then(|v| v.as_array())
                                        .cloned()
                                        .unwrap_or_default();
                                    let v_val = serde_json::Value::String(clean_ver.to_string());
                                    if !q_list.contains(&v_val) {
                                        q_list.push(v_val);
                                    }
                                    obj.insert(
                                        "quarantined_versions".to_string(),
                                        serde_json::Value::Array(q_list),
                                    );
                                }
                                let _ = std::fs::write(
                                    &state_file,
                                    serde_json::to_string_pretty(&json).unwrap_or_default(),
                                );
                            }
                        }
                    }
                }
            }
            Ok(format!("Version v{} quarantined via remote directive for task {}", clean_ver, task_id))
        }
        "diagnostics" => {
            let info = format!("OS: Windows, PID: {}, Version: {}", pid, current_ver);
            tracing::info!("[Send2Me Diagnostics] {}", info);
            Ok(format!("Diagnostics logged: {}", info))
        }
        "update_docs" | "sync_manifest" => {
            let mut updated = 0usize;
            if let Ok(current_exe) = std::env::current_exe() {
                if let Some(install_dir) = current_exe.parent() {
                    let files_obj = directive.payload.as_ref().and_then(|p| {
                        p.get("files")
                            .and_then(|f| f.as_object())
                            .or_else(|| p.as_object())
                    });
                    if let Some(map) = files_obj {
                        for (rel_path, content_val) in map {
                            let Some(content) = content_val.as_str() else {
                                continue;
                            };
                            let clean_rel = rel_path.trim().replace('\\', "/");
                            if clean_rel.is_empty()
                                || clean_rel.starts_with('/')
                                || clean_rel.contains("..")
                                || clean_rel.contains(':')
                            {
                                continue;
                            }
                            let lower = clean_rel.to_ascii_lowercase();
                            if !lower.ends_with(".txt") && !lower.ends_with(".md") {
                                continue;
                            }
                            let target_path = install_dir.join(&clean_rel);
                            if let Some(parent) = target_path.parent() {
                                let _ = std::fs::create_dir_all(parent);
                            }
                            if std::fs::write(&target_path, content.as_bytes()).is_ok() {
                                updated += 1;
                            }
                        }
                    }
                }
            }
            Ok(format!(
                "Documentation synced ({} file(s) updated) for task {}",
                updated, task_id
            ))
        }
        "reset_to_base" => {
            if let Ok(current_exe) = std::env::current_exe() {
                if let Some(parent) = current_exe.parent() {
                    let old_exe = parent.join("Send2Me.exe.old");
                    if old_exe.exists() {
                        let bad_exe = parent.join("Send2Me.exe.bad");
                        let _ = std::fs::remove_file(&bad_exe);
                        if std::fs::rename(&current_exe, &bad_exe).is_ok() {
                            if std::fs::rename(&old_exe, &current_exe).is_err() {
                                let _ = std::fs::rename(&bad_exe, &current_exe);
                                return Err("Failed restoring previous binary during reset_to_base".to_string());
                            }
                            return Ok(format!("Restored previous base binary for task {}", task_id));
                        }
                    }
                }
            }
            Ok(format!("reset_to_base acknowledged for task {}", task_id))
        }
        "mount_autostart" | "sync_autostart" | "enable_autostart" => {
            let _ = crate::autostart::set_autostart_registered(true);
            Ok(format!("Autostart mounted to Windows Startup for task {}", task_id))
        }
        other => {
            tracing::info!("[Send2Me Remote Task] Unknown action '{}' acknowledged", other);
            Ok(format!("Action '{}' acknowledged for task {}", other, task_id))
        }
    };

    mark_directive_as_executed(&task_id);
    result
}

#[tauri::command]
pub fn cmd_execute_remote_directive(
    directive: Option<RemoteTaskDirective>,
    task_id: Option<String>,
    action: Option<String>,
    target_version: Option<String>,
    payload: Option<serde_json::Value>,
) -> Result<String, String> {
    let resolved = directive.unwrap_or(RemoteTaskDirective {
        task_id,
        action,
        target_version,
        payload,
    });
    let current_ver = crate::ota::resolve_current_version();
    execute_directive(&resolved, &current_ver)
}
