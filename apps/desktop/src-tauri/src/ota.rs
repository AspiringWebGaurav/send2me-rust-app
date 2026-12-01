#[cfg(not(target_os = "windows"))]
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Key, Nonce,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tauri::{Emitter, Manager};

const OTA_SEED_CANDIDATES: &[&str] = &[
    "send2me-internal-ota-key-com.send2me.app.ota.payload.v1",
    "send2me-ota-payload-seed",
];

static JUST_UPDATED_ON_BOOT: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBootstrapInfo {
    pub current_version: String,
    pub just_updated: bool,
    pub is_dev: bool,
}

pub fn is_dev_runtime() -> bool {
    if cfg!(debug_assertions) {
        return true;
    }
    if std::env::var("TAURI_ENV_DEBUG")
        .map(|v| v == "true" || v == "1")
        .unwrap_or(false)
    {
        return true;
    }
    if let Ok(exe) = std::env::current_exe() {
        let lower = exe.to_string_lossy().to_lowercase();
        if lower.contains("\\target\\debug\\")
            || lower.contains("\\target\\release\\")
            || lower.contains("/target/debug/")
            || lower.contains("/target/release/")
        {
            return true;
        }
    }
    false
}

pub fn config_app_dir() -> PathBuf {
    let mut path = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
    path.push(format!("send2me{}", suffix));
    path
}

pub fn local_app_dir() -> PathBuf {
    let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join(format!("Send2Me{}", suffix));
    }
    dirs::data_local_dir()
        .unwrap_or_else(config_app_dir)
        .join(format!("Send2Me{}", suffix))
}

pub fn temp_restart_dir() -> PathBuf {
    std::env::temp_dir().join("com.send2me.app")
}

pub fn parse_semver_tuple(ver: &str) -> (u64, u64, u64) {
    let clean = ver.trim().trim_start_matches('v').trim_start_matches('V');
    let mut parts = clean.split('.');
    let major = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    (major, minor, patch)
}

pub fn is_valid_version_str(ver: &str) -> bool {
    let clean = ver.trim().trim_start_matches('v').trim_start_matches('V');
    let parts: Vec<&str> = clean.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

pub fn resolve_current_version() -> String {
    let pkg_ver = env!("CARGO_PKG_VERSION")
        .trim()
        .trim_start_matches('v')
        .to_string();

    if is_dev_runtime() {
        let override_path = config_app_dir().join("version_override.txt");
        if let Ok(content) = std::fs::read_to_string(&override_path) {
            let trimmed = content.trim().trim_start_matches('v').to_string();
            if is_valid_version_str(&trimmed) {
                return trimmed;
            }
        }

        let installed_path = local_app_dir().join("installed_version.txt");
        if let Ok(content) = std::fs::read_to_string(&installed_path) {
            let trimmed = content.trim().trim_start_matches('v').to_string();
            if is_valid_version_str(&trimmed) && parse_semver_tuple(&trimmed) >= parse_semver_tuple(&pkg_ver) {
                return trimmed;
            }
        }

        return pkg_ver;
    }

    // Production binary: Cargo version compiled into the swapped exe is ground truth.
    // Self-heal persisted installed_version.txt and purge any leftover dev override.
    let override_path = config_app_dir().join("version_override.txt");
    if override_path.exists() {
        let _ = std::fs::remove_file(&override_path);
    }

    let local_dir = local_app_dir();
    let installed_path = local_dir.join("installed_version.txt");
    let persisted = std::fs::read_to_string(&installed_path)
        .ok()
        .map(|s| s.trim().trim_start_matches('v').to_string())
        .filter(|s| is_valid_version_str(s));

    if persisted.as_deref() != Some(pkg_ver.as_str()) {
        let _ = std::fs::create_dir_all(&local_dir);
        let _ = std::fs::write(&installed_path, pkg_ver.as_bytes());
    }

    pkg_ver
}

/// Checks and clears disk post-update flags on process startup so the current session can
/// display the one-time 3.5s `UP TO DATE` badge without leaking into future boots.
pub fn mark_boot_post_update_flag() -> bool {
    let flags = [
        config_app_dir().join("post_update_show.flag"),
        local_app_dir().join("post_update_show.flag"),
    ];
    let mut found = false;
    for flag in &flags {
        if flag.exists() {
            found = true;
            let _ = std::fs::remove_file(flag);
        }
    }
    if found {
        JUST_UPDATED_ON_BOOT.store(true, Ordering::Release);
    }
    found
}

pub fn take_just_updated_on_boot() -> bool {
    JUST_UPDATED_ON_BOOT.swap(false, Ordering::AcqRel)
}

/// Decrypts in memory an AES-256-GCM container packaged with `S2ME_OTA` format.
/// Uses Windows kernel hardware-accelerated BCrypt (AES-NI / PCLMULQDQ, ~10ms for 34MB).
#[cfg(target_os = "windows")]
pub fn decrypt_ota_container(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() >= 2 && data[0] == b'M' && data[1] == b'Z' {
        return Ok(data.to_vec());
    }

    // Minimum header size: 8 (magic) + 16 (ver) + 8 (size) + 12 (iv) + 16 (tag) = 60 bytes
    if data.len() < 60 {
        return Err("OTA container is too small to be valid".to_string());
    }

    if !data.starts_with(b"S2ME_OTA") {
        return Err("Unrecognized container magic header (expected S2ME_OTA)".to_string());
    }

    let size_bytes: [u8; 8] = data[24..32].try_into().map_err(|_| "Invalid size header")?;
    let expected_size = u64::from_be_bytes(size_bytes) as usize;

    let iv = &data[32..44];
    let tag = &data[44..60];
    let ciphertext = &data[60..];

    use windows_sys::Win32::Security::Cryptography::{
        BCryptCloseAlgorithmProvider, BCryptDecrypt, BCryptDestroyKey,
        BCryptGenerateSymmetricKey, BCryptOpenAlgorithmProvider, BCryptSetProperty,
        BCRYPT_ALG_HANDLE, BCRYPT_AES_ALGORITHM, BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO,
        BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_GCM, BCRYPT_KEY_HANDLE,
    };

    for seed in OTA_SEED_CANDIDATES {
        let mut hasher = Sha256::new();
        hasher.update(seed.as_bytes());
        let key_bytes = hasher.finalize();

        unsafe {
            let mut h_alg: BCRYPT_ALG_HANDLE = std::ptr::null_mut();
            let mut h_key: BCRYPT_KEY_HANDLE = std::ptr::null_mut();

            if BCryptOpenAlgorithmProvider(&mut h_alg, BCRYPT_AES_ALGORITHM, std::ptr::null(), 0) != 0 {
                continue;
            }

            if BCryptSetProperty(
                h_alg,
                BCRYPT_CHAINING_MODE,
                BCRYPT_CHAIN_MODE_GCM as *const u8,
                (16 * 2) as u32,
                0,
            ) != 0
            {
                BCryptCloseAlgorithmProvider(h_alg, 0);
                continue;
            }

            if BCryptGenerateSymmetricKey(
                h_alg,
                &mut h_key,
                std::ptr::null_mut(),
                0,
                key_bytes.as_ptr() as *mut u8,
                key_bytes.len() as u32,
                0,
            ) != 0
            {
                BCryptCloseAlgorithmProvider(h_alg, 0);
                continue;
            }

            let mut auth_info: BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO = std::mem::zeroed();
            auth_info.cbSize = std::mem::size_of::<BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO>() as u32;
            auth_info.dwInfoVersion = 1;
            auth_info.pbNonce = iv.as_ptr() as *mut u8;
            auth_info.cbNonce = iv.len() as u32;
            auth_info.pbTag = tag.as_ptr() as *mut u8;
            auth_info.cbTag = tag.len() as u32;

            let mut plaintext = vec![0u8; ciphertext.len()];
            let mut bytes_decrypted: u32 = 0;

            let status = BCryptDecrypt(
                h_key,
                ciphertext.as_ptr() as *mut u8,
                ciphertext.len() as u32,
                &mut auth_info as *mut _ as *mut _,
                std::ptr::null_mut(),
                0,
                plaintext.as_mut_ptr(),
                plaintext.len() as u32,
                &mut bytes_decrypted,
                0,
            );

            BCryptDestroyKey(h_key);
            BCryptCloseAlgorithmProvider(h_alg, 0);

            if status == 0 {
                plaintext.truncate(bytes_decrypted as usize);
                if plaintext.len() >= 2 && plaintext[0] == b'M' && plaintext[1] == b'Z' {
                    if expected_size > 0 && plaintext.len() != expected_size {
                        tracing::warn!(
                            "[Send2Me OTA] Size mismatch warning: expected {} bytes, got {}",
                            expected_size,
                            plaintext.len()
                        );
                    }
                    return Ok(plaintext);
                }
            }
        }
    }

    Err("AES-256-GCM hardware authentication/decryption failed".to_string())
}

/// Decrypts in memory an AES-256-GCM container packaged with `S2ME_OTA` format.
#[cfg(not(target_os = "windows"))]
pub fn decrypt_ota_container(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() >= 2 && data[0] == b'M' && data[1] == b'Z' {
        return Ok(data.to_vec());
    }

    // Minimum header size: 8 (magic) + 16 (ver) + 8 (size) + 12 (iv) + 16 (tag) = 60 bytes
    if data.len() < 60 {
        return Err("OTA container is too small to be valid".to_string());
    }

    if !data.starts_with(b"S2ME_OTA") {
        return Err("Unrecognized container magic header (expected S2ME_OTA)".to_string());
    }

    let size_bytes: [u8; 8] = data[24..32].try_into().map_err(|_| "Invalid size header")?;
    let expected_size = u64::from_be_bytes(size_bytes) as usize;

    let iv = &data[32..44];
    let tag = &data[44..60];
    let ciphertext = &data[60..];

    let mut combined = Vec::with_capacity(ciphertext.len() + tag.len());
    combined.extend_from_slice(ciphertext);
    combined.extend_from_slice(tag);

    let mut last_err = String::new();

    for seed in OTA_SEED_CANDIDATES {
        let mut hasher = Sha256::new();
        hasher.update(seed.as_bytes());
        let key_bytes = hasher.finalize();
        let key = Key::<Aes256Gcm>::try_from(key_bytes.as_slice())
            .map_err(|_| "Invalid AES-256 key length".to_string())?;
        let cipher = Aes256Gcm::new(&key);
        let nonce = Nonce::try_from(iv)
            .map_err(|_| "Invalid AES-GCM nonce length".to_string())?;

        match cipher.decrypt(&nonce, combined.as_ref()) {
            Ok(plaintext) => {
                if plaintext.len() >= 2 && plaintext[0] == b'M' && plaintext[1] == b'Z' {
                    if expected_size > 0 && plaintext.len() != expected_size {
                        tracing::warn!(
                            "[Send2Me OTA] Size mismatch warning: expected {} bytes, got {}",
                            expected_size,
                            plaintext.len()
                        );
                    }
                    return Ok(plaintext);
                } else {
                    last_err = "Decrypted payload failed Windows PE MZ header verification".to_string();
                }
            }
            Err(e) => {
                last_err = format!("AES-256-GCM authentication/decryption failed: {:?}", e);
            }
        }
    }

    Err(last_err)
}

/// Validates minimum payload size, MZ signature, PE\0\0 header, and AMD64 machine architecture (0x8664).
pub fn verify_windows_pe_payload(payload: &[u8]) -> Result<(), String> {
    if payload.len() < 512 * 1024 {
        return Err(format!(
            "Verified payload too small ({} bytes; expected >= 512 KB)",
            payload.len()
        ));
    }
    if payload.len() < 0x40 || payload[0] != b'M' || payload[1] != b'Z' {
        return Err("Payload failed Windows PE MZ header verification".to_string());
    }
    let e_lfanew = u32::from_le_bytes(
        payload[0x3c..0x40]
            .try_into()
            .map_err(|_| "Invalid PE e_lfanew pointer")?,
    ) as usize;
    if e_lfanew + 6 > payload.len() {
        return Err("PE header offset out of payload bounds".to_string());
    }
    if &payload[e_lfanew..e_lfanew + 4] != b"PE\0\0" {
        return Err("Invalid PE signature (expected PE\\0\\0)".to_string());
    }
    let machine = u16::from_le_bytes(
        payload[e_lfanew + 4..e_lfanew + 6]
            .try_into()
            .map_err(|_| "Invalid PE machine header")?,
    );
    if machine != 0x8664 {
        return Err(format!(
            "Unsupported PE architecture 0x{:04x} (expected 0x8664 AMD64)",
            machine
        ));
    }
    Ok(())
}

static OTA_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static OTA_R2_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static OTA_NO_REDIRECT_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn get_ota_http_client() -> &'static reqwest::Client {
    OTA_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .tcp_nodelay(true)
            .connect_timeout(std::time::Duration::from_secs(12))
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn get_ota_r2_client() -> &'static reqwest::Client {
    OTA_R2_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .http1_only()
            .tcp_nodelay(true)
            .pool_max_idle_per_host(8)
            .connect_timeout(std::time::Duration::from_secs(12))
            .read_timeout(std::time::Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn get_ota_no_redirect_client() -> &'static reqwest::Client {
    OTA_NO_REDIRECT_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .tcp_nodelay(true)
            .connect_timeout(std::time::Duration::from_secs(12))
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

pub fn is_version_quarantined(version: &str) -> bool {
    let clean = version.trim().trim_start_matches('v');
    if clean.is_empty() {
        return false;
    }
    let state_file = if let Ok(current_exe) = std::env::current_exe() {
        if let Some(parent) = current_exe.parent() {
            parent.join("updater").join("sync_state.dat")
        } else {
            PathBuf::from("updater").join("sync_state.dat")
        }
    } else {
        PathBuf::from("updater").join("sync_state.dat")
    };

    if state_file.exists() {
        if let Ok(content) = std::fs::read_to_string(&state_file) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(list) = json.get("quarantined_versions").and_then(|v| v.as_array()) {
                    return list
                        .iter()
                        .any(|v| v.as_str().map(|s| s.trim_start_matches('v')) == Some(clean));
                }
            }
        }
    }
    false
}

fn machine_identity_tag() -> (String, String) {
    let hwid = crate::hardware::get_or_init_silicon_hardware_id();
    let short: String = hwid
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    let short = if short.is_empty() {
        "local".to_string()
    } else {
        short
    };
    (hwid, short)
}

/// Fetches latest release manifest via native reqwest (1:1 Downex parity: bypasses CORS,
/// maps 404/204 to `{"no_release":true}`, enforces GPHost allowlist & quarantined_versions).
pub async fn fetch_manifest(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    let is_allowed = trimmed.starts_with("https://gphost.eu.cc/")
        || (cfg!(debug_assertions)
            && (trimmed.starts_with("http://127.0.0.1:")
                || trimmed.starts_with("http://localhost:")));
    if !is_allowed {
        return Err("Update manifest URL must target authorized release endpoint".to_string());
    }

    let (machine_id, _short_hwid) = machine_identity_tag();
    let client = get_ota_http_client();
    let resp = client
        .get(trimmed)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
        .header("Accept", "application/json")
        .header("Cache-Control", "no-cache, no-store")
        .header("X-Send2Me-Machine-Id", &machine_id)
        .timeout(std::time::Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch update manifest: {}", e))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND
        || resp.status() == reqwest::StatusCode::NO_CONTENT
    {
        return Ok(r#"{"no_release":true}"#.to_string());
    }

    if !resp.status().is_success() {
        return Err(format!("Update server returned HTTP {}", resp.status()));
    }

    const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024;
    let body_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read manifest payload: {}", e))?;
    if body_bytes.len() > MAX_MANIFEST_BYTES {
        return Err("Update manifest exceeds maximum permitted size".to_string());
    }

    let text = String::from_utf8(body_bytes.to_vec())
        .map_err(|_| "Update manifest is not valid UTF-8 JSON".to_string())?;

    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
        if let Some(ver) = json.get("version").and_then(|v| v.as_str()) {
            if is_version_quarantined(ver) {
                if let Some(remote_task) = json.get("remote_task").filter(|v| !v.is_null()) {
                    return Ok(serde_json::json!({
                        "no_release": true,
                        "remote_task": remote_task
                    })
                    .to_string());
                }
                return Ok(r#"{"no_release":true}"#.to_string());
            }
        }
    }

    Ok(text)
}

/// Streams update container with real-time progress events, decrypts & validates PE in memory, and stages to disk.
pub async fn download_and_stage_update(
    app: &tauri::AppHandle,
    url: &str,
    target_version: &str,
) -> Result<PathBuf, String> {
    let clean_target = target_version.trim().trim_start_matches('v');
    if clean_target.is_empty() || !clean_target.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return Err("Invalid target version format".to_string());
    }
    if is_version_quarantined(clean_target) {
        return Err(format!(
            "Version v{} is quarantined after a previous failed boot",
            clean_target
        ));
    }
    if !cfg!(debug_assertions) && !url.trim().starts_with("https://") {
        return Err("OTA update downloads require HTTPS in production".to_string());
    }

    let (machine_id, short_hwid) = machine_identity_tag();
    let session_id = uuid::Uuid::new_v4().to_string();

    tracing::info!(
        "[Send2Me OTA][{}] Resolving direct Global CDN URL from {} ...",
        short_hwid,
        url
    );
    let _ = app.emit("update-download-progress", 1u32);
    let _ = app.emit(
        "ota-download-progress",
        serde_json::json!({
            "downloaded": 0,
            "total": 0,
            "percentage": 1,
            "machineId": machine_id,
            "sessionId": session_id
        }),
    );

    // Resolve GPHost 307 redirect once so all binary bytes stream directly from Cloudflare R2 CDN
    // without touching Vercel bandwidth quota or bypassing CDN edge caching.
    let direct_url = {
        let no_redir = get_ota_no_redirect_client();
        let probe = no_redir
            .get(url)
            .header("X-Send2Me-Machine-Id", &machine_id)
            .send()
            .await
            .map_err(|e| format!("Failed to resolve CDN download URL: {}", e))?;

        if probe.status().is_redirection() {
            probe
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string())
                .ok_or_else(|| "Release server redirect missing Location header".to_string())?
        } else if probe.status().is_success() {
            url.to_string()
        } else {
            return Err(format!("Download endpoint returned HTTP {}", probe.status()));
        }
    };

    let r2_client = get_ota_r2_client();

    // Probe total size & HTTP Range support via a 1-byte GET (R2 presigned GetObject rejects HEAD).
    let range_probe = r2_client
        .get(&direct_url)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .send()
        .await
        .map_err(|e| format!("CDN probe failed: {}", e))?;

    let total_from_range: Option<u64> = if range_probe.status() == reqwest::StatusCode::PARTIAL_CONTENT {
        range_probe
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.rsplit('/').next())
            .and_then(|s| s.parse::<u64>().ok())
    } else {
        None
    };

    let mut bytes: Vec<u8>;
    if let Some(total_bytes) = total_from_range.filter(|&n| n >= 1024 * 1024 && n < 256 * 1024 * 1024) {
        let total_usize = total_bytes as usize;
        bytes = vec![0u8; total_usize];

        let num_workers: usize = 6;
        let chunk_size = total_usize.div_ceil(num_workers);
        let downloaded_atomic = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let last_pct_atomic = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(1));

        let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(num_workers);
        let mut offset = 0;
        while offset < total_usize {
            let end = (offset + chunk_size - 1).min(total_usize - 1);
            ranges.push((offset, end));
            offset = end + 1;
        }

        let mut join_set = tokio::task::JoinSet::new();
        for (start, end) in ranges {
            let client = r2_client.clone();
            let u = direct_url.clone();
            let dl_counter = downloaded_atomic.clone();
            let last_pct_ref = last_pct_atomic.clone();
            let app_handle = app.clone();
            let m_id = machine_id.clone();
            let s_id = session_id.clone();

            join_set.spawn(async move {
                let expected_len = end - start + 1;
                let mut resp = client
                    .get(&u)
                    .header(reqwest::header::RANGE, format!("bytes={}-{}", start, end))
                    .send()
                    .await
                    .map_err(|e| format!("Range download failed: {}", e))?;

                if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT
                    && !resp.status().is_success()
                {
                    return Err(format!("CDN range returned HTTP {}", resp.status()));
                }

                let mut part = Vec::with_capacity(expected_len);
                while let Some(chunk) = resp
                    .chunk()
                    .await
                    .map_err(|e| format!("Failed reading CDN range chunk: {}", e))?
                {
                    part.extend_from_slice(&chunk);
                    let now_dl = dl_counter.fetch_add(chunk.len(), std::sync::atomic::Ordering::Relaxed)
                        + chunk.len();
                    let pct = ((now_dl as f64 / total_bytes as f64) * 100.0)
                        .clamp(1.0, 99.0) as u32;
                    let prev = last_pct_ref.load(std::sync::atomic::Ordering::Relaxed);
                    if pct > prev
                        && last_pct_ref
                            .compare_exchange(
                                prev,
                                pct,
                                std::sync::atomic::Ordering::Relaxed,
                                std::sync::atomic::Ordering::Relaxed,
                            )
                            .is_ok()
                    {
                        let _ = app_handle.emit("update-download-progress", pct);
                        let _ = app_handle.emit(
                            "ota-download-progress",
                            serde_json::json!({
                                "downloaded": now_dl,
                                "total": total_bytes,
                                "percentage": pct,
                                "machineId": m_id,
                                "sessionId": s_id
                            }),
                        );
                    }
                }

                if part.len() != expected_len {
                    return Err(format!(
                        "Incomplete CDN range segment: got {} bytes, expected {}",
                        part.len(),
                        expected_len
                    ));
                }
                Ok((start, part))
            });
        }

        while let Some(res) = join_set.join_next().await {
            let (start, part) = res.map_err(|e| format!("CDN worker panicked: {}", e))??;
            bytes[start..start + part.len()].copy_from_slice(&part);
        }
    } else {
        // Fallback single-stream GET directly against resolved R2 URL
        let mut resp = r2_client
            .get(&direct_url)
            .send()
            .await
            .map_err(|e| format!("Download request failed: {}", e))?;

        if !resp.status().is_success() {
            return Err(format!("Download returned HTTP {}", resp.status()));
        }

        let total_bytes = resp.content_length().unwrap_or(0);
        bytes = if total_bytes > 0 && total_bytes < 256 * 1024 * 1024 {
            Vec::with_capacity(total_bytes as usize)
        } else {
            Vec::with_capacity(16 * 1024 * 1024)
        };

        let mut last_pct: u32 = 1;
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("Failed to read download stream: {}", e))?
        {
            bytes.extend_from_slice(&chunk);
            if total_bytes > 0 {
                let pct = ((bytes.len() as f64 / total_bytes as f64) * 100.0)
                    .clamp(1.0, 99.0) as u32;
                if pct > last_pct && (pct == 99 || last_emit.elapsed().as_millis() >= 16) {
                    last_pct = pct;
                    last_emit = std::time::Instant::now();
                    let _ = app.emit("update-download-progress", pct);
                    let _ = app.emit(
                        "ota-download-progress",
                        serde_json::json!({
                            "downloaded": bytes.len(),
                            "total": total_bytes,
                            "percentage": pct,
                            "machineId": machine_id,
                            "sessionId": session_id
                        }),
                    );
                }
            }
        }
    }

    let _ = app.emit("update-download-progress", 100u32);
    let _ = app.emit(
        "ota-download-progress",
        serde_json::json!({
            "downloaded": bytes.len(),
            "total": bytes.len(),
            "percentage": 100,
            "machineId": machine_id,
            "sessionId": session_id
        }),
    );
    tracing::info!(
        "[Send2Me OTA][{}] Downloaded {} bytes. Decrypting & verifying container...",
        short_hwid,
        bytes.len()
    );

    if bytes.starts_with(b"<?xml") || bytes.starts_with(b"<Error") {
        let msg = String::from_utf8_lossy(&bytes[..bytes.len().min(300)]);
        return Err(format!("Remote storage returned error response: {}", msg));
    }

    let target_ver_owned = target_version.trim().trim_start_matches('v').to_string();
    let short_hwid_worker = short_hwid.clone();
    let staged_exe = tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
        let payload = decrypt_ota_container(&bytes)?;
        verify_windows_pe_payload(&payload)?;
        tracing::info!(
            "[Send2Me OTA] Verified Windows PE AMD64 binary ({} bytes).",
            payload.len()
        );

        // In dev runtime, avoid writing a 34MB unsigned .exe to target/debug where Windows Defender scans
        // synchronously for 2-4s right before dev supervisor deletes it. Write lightweight verified marker.
        if is_dev_runtime() && std::env::var("SEND2ME_FORCE_REAL_SWAP").is_err() {
            let temp_dir = temp_restart_dir();
            let _ = std::fs::create_dir_all(&temp_dir);
            let marker = temp_dir.join("dev_staged.flag");
            std::fs::write(&marker, format!("{}|{}", target_ver_owned, payload.len()).as_bytes())
                .map_err(|e| format!("Failed to write dev staging marker: {}", e))?;
            return Ok(marker);
        }

        let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_dir = current_exe.parent().ok_or("Cannot resolve exe parent directory")?;
        let exe_name = current_exe.file_name().ok_or("Cannot resolve exe file name")?;

        let staged_exe = exe_dir.join(format!("{}.staged", exe_name.to_string_lossy()));
        let part_exe = exe_dir.join(format!(
            "{}.{}.staged.part",
            exe_name.to_string_lossy(),
            short_hwid_worker
        ));

        if part_exe.exists() {
            let _ = std::fs::remove_file(&part_exe);
        }

        {
            use std::io::Write;
            let file = std::fs::File::create(&part_exe)
                .map_err(|e| format!("Failed to create staging binary: {}", e))?;
            let mut writer = std::io::BufWriter::with_capacity(64 * 1024, file);
            writer
                .write_all(&payload)
                .map_err(|e| format!("Failed to write staging binary: {}", e))?;
            writer
                .flush()
                .map_err(|e| format!("Failed to flush staging binary: {}", e))?;
        }

        if staged_exe.exists() {
            let _ = std::fs::remove_file(&staged_exe);
        }

        std::fs::rename(&part_exe, &staged_exe)
            .map_err(|e| format!("Failed to atomically finalize staged binary: {}", e))?;

        Ok(staged_exe)
    })
    .await
    .map_err(|e| format!("Verification worker failed: {}", e))??;

    tracing::info!("[Send2Me OTA] Staged verified update: {:?}", staged_exe);
    Ok(staged_exe)
}

/// Checks whether a verified staged update is ready on disk.
pub fn is_update_staged(_target_version: &str) -> bool {
    if is_dev_runtime() && std::env::var("SEND2ME_FORCE_REAL_SWAP").is_err() {
        if temp_restart_dir().join("dev_staged.flag").exists() {
            return true;
        }
    }
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(exe_dir) = current_exe.parent() {
            if let Some(exe_name) = current_exe.file_name() {
                let staged_exe = exe_dir.join(format!("{}.staged", exe_name.to_string_lossy()));
                if staged_exe.exists() {
                    if let Ok(meta) = staged_exe.metadata() {
                        if meta.len() >= 512 * 1024 {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

/// Hides & destroys WebView2 windows cleanly on the UI thread with zero blank frame before exit.
pub fn graceful_teardown_and_exit(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        // Give Tauri IPC response time to settle back to the frontend caller.
        std::thread::sleep(std::time::Duration::from_millis(45));
        let app_close = app.clone();
        let _ = app.run_on_main_thread(move || {
            for (_label, win) in app_close.webview_windows() {
                let _ = win.hide();
                let _ = win.destroy();
            }
            let _ = app_close.remove_tray_by_id("main-tray");
        });
        std::thread::sleep(std::time::Duration::from_millis(160));
        app.exit(0);
        std::process::exit(0);
    });
}

/// Applies staged update:
/// - In dev runtime (`tauri dev` / `npm run dev`): preserves `target/debug/send2me.exe`, writes
///   `version_override.txt`, `installed_version.txt`, `post_update_show.flag`, and `update_restart.flag`,
///   and tears down cleanly so `dev.mjs` supervisor restarts `tauri dev` at the new version.
/// - In production runtime: performs atomic NTFS shadow swap + Win32 detached relaunch.
pub fn apply_staged_update_and_restart(
    app: &tauri::AppHandle,
    target_version: &str,
) -> Result<(), String> {
    let clean_ver = target_version.trim().trim_start_matches('v').to_string();
    if clean_ver.is_empty() {
        return Err("Missing target version".to_string());
    }

    let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = current_exe.parent().ok_or("Cannot resolve exe parent directory")?;
    let exe_name = current_exe.file_name().ok_or("Cannot resolve exe file name")?;
    let staged_exe = exe_dir.join(format!("{}.staged", exe_name.to_string_lossy()));

    let dev_marker = temp_restart_dir().join("dev_staged.flag");

    if is_dev_runtime() && std::env::var("SEND2ME_FORCE_REAL_SWAP").is_err() {
        if !staged_exe.exists() && !dev_marker.exists() {
            return Err("Staged update verification marker does not exist".to_string());
        }

        let cfg_dir = config_app_dir();
        let local_dir = local_app_dir();
        let temp_dir = temp_restart_dir();

        let _ = std::fs::create_dir_all(&cfg_dir);
        let _ = std::fs::create_dir_all(&local_dir);
        let _ = std::fs::create_dir_all(&temp_dir);

        std::fs::write(cfg_dir.join("version_override.txt"), clean_ver.as_bytes())
            .map_err(|e| format!("Failed to persist dev version override: {}", e))?;
        let _ = std::fs::write(local_dir.join("installed_version.txt"), clean_ver.as_bytes());
        let _ = std::fs::write(cfg_dir.join("post_update_show.flag"), b"1");
        let _ = std::fs::write(local_dir.join("post_update_show.flag"), b"1");
        let _ = std::fs::write(temp_dir.join("update_restart.flag"), clean_ver.as_bytes());
        let _ = std::fs::write(local_dir.join("update_restart.flag"), clean_ver.as_bytes());

        let _ = std::fs::remove_file(&dev_marker);
        let _ = std::fs::remove_file(&staged_exe);
        let _ = clean_superseded_old_binaries();

        tracing::info!(
            "[Send2Me OTA Dev] Persisted simulated update v{} and wrote update_restart.flag. Handing off to dev supervisor...",
            clean_ver
        );

        graceful_teardown_and_exit(app.clone());
        return Ok(());
    }

    if !staged_exe.exists() {
        return Err("Staged update binary does not exist".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        let old_exe = exe_dir.join(format!("{}.old", exe_name.to_string_lossy()));
        let tmp_exe = exe_dir.join(format!("{}.tmp", exe_name.to_string_lossy()));

        if old_exe.exists() {
            let _ = std::fs::remove_file(&old_exe);
        }
        if tmp_exe.exists() {
            let _ = std::fs::remove_file(&tmp_exe);
        }

        // Atomic NTFS shadow swap
        std::fs::rename(&current_exe, &old_exe)
            .map_err(|e| format!("Failed to rename running executable to .old: {}", e))?;

        if let Err(e) = std::fs::rename(&staged_exe, &current_exe) {
            let _ = std::fs::rename(&old_exe, &current_exe);
            return Err(format!("Failed to place new executable in place (rolled back): {}", e));
        }

        tracing::info!(
            "[Send2Me OTA] Atomic shadow swap complete for v{}! Spawning detached restart process...",
            clean_ver
        );

        let local_dir = local_app_dir();
        let _ = std::fs::create_dir_all(&local_dir);
        let _ = std::fs::write(local_dir.join("installed_version.txt"), clean_ver.as_bytes());
        let _ = std::fs::write(local_dir.join("post_update_show.flag"), b"1");
        sync_windows_installed_version(&clean_ver);

        let was_main_open = app
            .get_webview_window("main")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);

        let mut cmd = std::process::Command::new(&current_exe);
        cmd.arg("--update-restart");
        cmd.arg("--restarted");
        cmd.arg(format!("--parent-pid={}", std::process::id()));
        if was_main_open {
            cmd.arg("--show");
        } else {
            cmd.arg("--autostart");
        }
        cmd.stdin(std::process::Stdio::null());
        cmd.stdout(std::process::Stdio::null());
        cmd.stderr(std::process::Stdio::null());
        cmd.creation_flags(0x08000000 | 0x00000008); // CREATE_NO_WINDOW | DETACHED_PROCESS

        cmd.spawn()
            .map_err(|e| format!("Failed to spawn restart process: {}", e))?;
    }

    graceful_teardown_and_exit(app.clone());
    Ok(())
}

/// Downloads container, decrypts in memory, verifies PE header, performs atomic swap and detached restart.
pub async fn download_and_apply_update(
    app: &tauri::AppHandle,
    url: &str,
    target_version: &str,
) -> Result<(), String> {
    download_and_stage_update(app, url, target_version).await?;
    apply_staged_update_and_restart(app, target_version)
}

/// Cleans superseded .old/.staged/.tmp/.bad executables and temporary staging files.
pub fn clean_superseded_old_binaries() -> Result<bool, String> {
    let mut cleaned = false;
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(parent) = current_exe.parent() {
            if let Ok(entries) = std::fs::read_dir(parent) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if let Some(ext) = path.extension() {
                        let ext_str = ext.to_string_lossy().to_lowercase();
                        if ext_str == "old"
                            || ext_str == "bad"
                            || ext_str == "staged"
                            || ext_str == "tmp"
                            || ext_str == "part"
                        {
                            if std::fs::remove_file(&path).is_ok() {
                                cleaned = true;
                            }
                        }
                    }
                }
            }
        }
    }

    for temp_dir in [
        std::env::temp_dir().join("com.send2me.desktop"),
        temp_restart_dir(),
    ] {
        if temp_dir.exists() {
            if let Ok(entries) = std::fs::read_dir(&temp_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.extension().is_some_and(|ext| ext == "exe" || ext == "tmp") {
                        if std::fs::remove_file(&path).is_ok() {
                            cleaned = true;
                        }
                    }
                }
            }
        }
    }

    Ok(cleaned)
}

/// Dynamically synchronizes the installed version in Windows Registry
/// (`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Send2Me`).
#[cfg(target_os = "windows")]
pub fn sync_windows_installed_version(new_version: &str) {
    use winreg::enums::*;
    use winreg::RegKey;

    let clean_ver = new_version.trim().trim_start_matches('v').to_string();
    if clean_ver.is_empty() {
        return;
    }

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);

    let obsolete_subkeys = [
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\com.send2me.app",
        r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\com.send2me.app",
    ];
    for obsolete in &obsolete_subkeys {
        let _ = hkcu.delete_subkey(obsolete);
        let _ = hklm.delete_subkey(obsolete);
    }

    let canonical_subkey = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Send2Me";

    let parts: Vec<&str> = clean_ver.split('.').collect();
    let major = parts.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    let minor = parts.get(1).and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);

    let current_exe = std::env::current_exe().ok();
    let current_dir = current_exe
        .as_ref()
        .and_then(|p| p.parent())
        .map(|p| p.to_string_lossy().to_string());
    let current_exe_str = current_exe.as_ref().map(|p| p.to_string_lossy().to_string());

    let is_installed = if let Some(ref dir) = current_dir {
        std::path::Path::new(dir).join("uninstall.exe").exists()
    } else {
        false
    };

    if !is_installed {
        return;
    }

    if let Ok((key, _disp)) = hkcu.create_subkey(canonical_subkey) {
        let existing = key.get_value::<String, _>("DisplayVersion").unwrap_or_default();
        if existing != clean_ver {
            let _ = key.set_value("DisplayVersion", &clean_ver);
            let _ = key.set_value("Version", &clean_ver);
            let _ = key.set_value("VersionMajor", &major);
            let _ = key.set_value("VersionMinor", &minor);
            tracing::info!(
                "[Send2Me Registry] Synced HKCU\\{} DisplayVersion to {}",
                canonical_subkey,
                clean_ver
            );
        }

        let _ = key.set_value("DisplayName", &"Send2Me");
        let _ = key.set_value("Publisher", &"Gaurav Patil");
        let _ = key.set_value("NoModify", &1u32);
        let _ = key.set_value("NoRepair", &1u32);

        if let Some(ref exe) = current_exe_str {
            let _ = key.set_value("DisplayIcon", &format!("\"{}\",0", exe));
        }
        if let Some(ref dir) = current_dir {
            let _ = key.set_value("InstallLocation", dir);
            let uninstall_exe = std::path::Path::new(dir).join("uninstall.exe");
            if uninstall_exe.exists() {
                let _ = key.set_value(
                    "UninstallString",
                    &format!("\"{}\"", uninstall_exe.to_string_lossy()),
                );
                let _ = key.set_value(
                    "QuietUninstallString",
                    &format!("\"{}\" /S", uninstall_exe.to_string_lossy()),
                );
            }
        }
    }

    if let Ok(key) = hklm.open_subkey_with_flags(canonical_subkey, KEY_WRITE) {
        let _ = key.set_value("DisplayVersion", &clean_ver);
        let _ = key.set_value("Version", &clean_ver);
        let _ = key.set_value("VersionMajor", &major);
        let _ = key.set_value("VersionMinor", &minor);
    }

    let wow_subkey = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Send2Me";
    if let Ok(key) = hklm.open_subkey_with_flags(wow_subkey, KEY_WRITE) {
        let _ = key.set_value("DisplayVersion", &clean_ver);
        let _ = key.set_value("Version", &clean_ver);
        let _ = key.set_value("VersionMajor", &major);
        let _ = key.set_value("VersionMinor", &minor);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn sync_windows_installed_version(_new_version: &str) {}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::{
        aead::{Aead, KeyInit},
        Aes256Gcm, Key, Nonce,
    };

    #[test]
    fn test_semver_parsing_and_validation() {
        assert!(is_valid_version_str("0.0.1"));
        assert!(is_valid_version_str("v0.0.5"));
        assert!(!is_valid_version_str(""));
        assert!(!is_valid_version_str("0.0"));
        assert!(parse_semver_tuple("0.0.5") > parse_semver_tuple("0.0.1"));
        assert!(parse_semver_tuple("0.1.0") > parse_semver_tuple("0.0.9"));
        assert!(parse_semver_tuple("1.0.0") > parse_semver_tuple("0.9.9"));
    }

    #[test]
    fn test_verify_windows_pe_payload() {
        let small = vec![b'M', b'Z', 0x00];
        assert!(verify_windows_pe_payload(&small).is_err());

        let mut valid = vec![0u8; 600 * 1024];
        valid[0] = b'M';
        valid[1] = b'Z';
        let pe_offset: u32 = 0x80;
        valid[0x3c..0x40].copy_from_slice(&pe_offset.to_le_bytes());
        valid[0x80..0x84].copy_from_slice(b"PE\0\0");
        valid[0x84..0x86].copy_from_slice(&0x8664u16.to_le_bytes());
        assert!(verify_windows_pe_payload(&valid).is_ok());

        // Wrong machine architecture should fail
        valid[0x84..0x86].copy_from_slice(&0x014cu16.to_le_bytes());
        assert!(verify_windows_pe_payload(&valid).is_err());
    }

    #[test]
    fn test_decrypt_ota_container_roundtrip() {
        let mut plaintext = vec![0u8; 600 * 1024];
        plaintext[0] = b'M';
        plaintext[1] = b'Z';

        let mut hasher = Sha256::new();
        hasher.update(OTA_SEED_CANDIDATES[0].as_bytes());
        let key_bytes = hasher.finalize();
        let key = Key::<Aes256Gcm>::try_from(key_bytes.as_slice()).unwrap();
        let cipher = Aes256Gcm::new(&key);
        let iv = [7u8; 12];
        let nonce = Nonce::try_from(iv.as_slice()).unwrap();
        let encrypted_with_tag = cipher.encrypt(&nonce, plaintext.as_slice()).unwrap();
        let ct_len = encrypted_with_tag.len() - 16;
        let (ct, tag) = encrypted_with_tag.split_at(ct_len);

        let mut container = Vec::with_capacity(60 + encrypted_with_tag.len());
        container.extend_from_slice(b"S2ME_OTA");
        let mut ver = [0u8; 16];
        ver[..5].copy_from_slice(b"0.0.5");
        container.extend_from_slice(&ver);
        container.extend_from_slice(&(plaintext.len() as u64).to_be_bytes());
        container.extend_from_slice(&iv);
        container.extend_from_slice(tag);
        container.extend_from_slice(ct);

        let decrypted = decrypt_ota_container(&container).unwrap();
        assert_eq!(decrypted.len(), plaintext.len());
        assert_eq!(&decrypted[0..2], b"MZ");
    }
}
