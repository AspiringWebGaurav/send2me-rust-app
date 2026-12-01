use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Queries SMBIOS firmware tables on Windows via kernel32!GetSystemFirmwareTable
#[cfg(target_os = "windows")]
fn get_smbios_raw_bytes() -> Option<Vec<u8>> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemFirmwareTable(
            firmware_table_provider_signature: u32,
            firmware_table_id: u32,
            p_firmware_table_buffer: *mut u8,
            buffer_size: u32,
        ) -> u32;
    }

    unsafe {
        // 'RSMB' in little-endian ASCII: 0x52534D42
        let sig: u32 = 0x52534D42;
        let size = GetSystemFirmwareTable(sig, 0, std::ptr::null_mut(), 0);
        if size == 0 {
            return None;
        }

        let mut buf = vec![0u8; size as usize];
        let bytes_read = GetSystemFirmwareTable(sig, 0, buf.as_mut_ptr(), size);
        if bytes_read == 0 || bytes_read > size {
            return None;
        }
        Some(buf)
    }
}

/// Retrieves Windows MachineGuid from HKLM\SOFTWARE\Microsoft\Cryptography
#[cfg(target_os = "windows")]
fn get_machine_guid() -> Option<String> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let crypto_key = hklm.open_subkey("SOFTWARE\\Microsoft\\Cryptography").ok()?;
    crypto_key.get_value("MachineGuid").ok()
}

/// Computes the persistent Silicon Hardware Fingerprint (Format: S2M-XXXX-XXXX-XXXX-XXXX)
pub fn derive_silicon_hardware_id() -> String {
    let mut hasher = Sha256::new();

    // 1. SMBIOS firmware table (unique silicon identity)
    #[cfg(target_os = "windows")]
    if let Some(smbios) = get_smbios_raw_bytes() {
        hasher.update(&smbios);
    }

    // 2. Windows Registry MachineGuid
    #[cfg(target_os = "windows")]
    if let Some(guid) = get_machine_guid() {
        hasher.update(guid.as_bytes());
    }

    // 3. Architecture & Processor Salt
    let arch = std::env::consts::ARCH;
    let os = std::env::consts::OS;
    let proc_id = std::env::var("PROCESSOR_IDENTIFIER").unwrap_or_default();
    let num_procs = std::env::var("NUMBER_OF_PROCESSORS").unwrap_or_default();
    hasher.update(arch.as_bytes());
    hasher.update(os.as_bytes());
    hasher.update(proc_id.as_bytes());
    hasher.update(num_procs.as_bytes());

    let result = hasher.finalize();
    let hex_hash = format!("{:x}", result);

    let chunk1 = &hex_hash[0..4];
    let chunk2 = &hex_hash[4..8];
    let chunk3 = &hex_hash[8..12];
    let chunk4 = &hex_hash[12..16];

    format!("S2M-{}-{}-{}-{}", chunk1, chunk2, chunk3, chunk4).to_uppercase()
}

/// Resolves application installation / executable directory
pub fn get_app_install_dir() -> Option<PathBuf> {
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(parent) = current_exe.parent() {
            if let Some(name) = parent.file_name().and_then(|n| n.to_str()) {
                if name == "core" || name == "engine" {
                    return parent.parent().map(|p| p.to_path_buf());
                }
            }
            return Some(parent.to_path_buf());
        }
    }
    None
}

fn get_appdata_dir() -> PathBuf {
    let mut path = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
    path.push(format!("send2me{}", suffix));
    let _ = std::fs::create_dir_all(&path);
    path
}

/// Anchor 1 HWID path: $INSTDIR/security/hardware_id.dat
pub fn get_install_hardware_id_path() -> Option<PathBuf> {
    get_app_install_dir().map(|dir| dir.join("security").join("hardware_id.dat"))
}

/// Sidecar HWID path: %LOCALAPPDATA%/com.send2me.app/hardware_id.json
pub fn get_localappdata_hardware_id_path() -> Option<PathBuf> {
    std::env::var("LOCALAPPDATA")
        .ok()
        .map(|local| PathBuf::from(local).join("com.send2me.app").join("hardware_id.json"))
}

/// Shared Machine HWID path: %ALLUSERSPROFILE%/Send2Me/hardware_id.dat (survives uninstalls & dev/release switches)
pub fn get_programdata_hardware_id_path() -> Option<PathBuf> {
    std::env::var("ALLUSERSPROFILE")
        .ok()
        .map(|prog| PathBuf::from(prog).join("Send2Me").join("hardware_id.dat"))
}

/// Anchor 1 Ban file: $INSTDIR/security/hardware_ban.dat
pub fn get_install_ban_file_path() -> Option<PathBuf> {
    get_app_install_dir().map(|dir| dir.join("security").join("hardware_ban.dat"))
}

/// Anchor 2 Ban file: %ALLUSERSPROFILE%/Send2Me/hardware_ban.dat
pub fn get_programdata_ban_file_path() -> Option<PathBuf> {
    std::env::var("ALLUSERSPROFILE")
        .ok()
        .map(|prog| PathBuf::from(prog).join("Send2Me").join("hardware_ban.dat"))
}

/// Anchor 3 Ban file: %LOCALAPPDATA%/com.send2me.app/hardware_ban.dat
pub fn get_appdata_ban_file_path() -> Option<PathBuf> {
    std::env::var("LOCALAPPDATA")
        .ok()
        .map(|local| PathBuf::from(local).join("com.send2me.app").join("hardware_ban.dat"))
}

fn is_valid_silicon_hwid(candidate: &str) -> bool {
    let c = candidate.trim();
    c.starts_with("S2M-") && c.len() == 23
}

/// Resolves or initializes the Silicon Hardware ID identically across terminal dev, installed exe, and reinstalls
pub fn get_or_init_silicon_hardware_id() -> String {
    let legacy_hwid_path = get_appdata_dir().join("hwid.txt");
    let mut is_tampered = false;

    // Detect deliberate tampering in %APPDATA%/send2me/hwid.txt
    if legacy_hwid_path.exists() {
        if let Ok(content) = std::fs::read_to_string(&legacy_hwid_path) {
            let normalized = content.replace('\r', "");
            let parts: Vec<&str> = normalized.trim_end_matches('\n').split('\n').collect();
            if parts.len() == 2 {
                let saved = parts[0].trim();
                let stored_hash = parts[1].trim();
                let computed = blake3::hash(
                    format!("{}{}", saved, obfstr::obfstr!("SEND2ME_HWID_SALT_V1_9X8Y")).as_bytes(),
                )
                .to_hex();
                if computed.to_string() != stored_hash {
                    is_tampered = true;
                }
            } else if parts.len() > 2 {
                is_tampered = true;
            }
        }
    }

    if is_tampered {
        enforce_local_hardware_ban(
            "This is hardware patched. Formatting System and reinstalling App will not bypass this.",
        );
        let _ = std::fs::remove_file(&legacy_hwid_path);
    }

    // 1. Check $INSTDIR/security/hardware_id.dat
    let mut resolved: Option<String> = None;
    if let Some(p) = get_install_hardware_id_path() {
        if let Ok(content) = std::fs::read_to_string(&p) {
            let trimmed = content.trim().to_uppercase();
            if is_valid_silicon_hwid(&trimmed) {
                resolved = Some(trimmed);
            }
        }
    }

    // 2. Check %LOCALAPPDATA%/com.send2me.app/hardware_id.json
    if resolved.is_none() {
        if let Some(sidecar) = get_localappdata_hardware_id_path() {
            if let Ok(content) = std::fs::read_to_string(&sidecar) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                    if let Some(hw) = val.get("hardware_id").and_then(|v| v.as_str()) {
                        let trimmed = hw.trim().to_uppercase();
                        if is_valid_silicon_hwid(&trimmed) {
                            resolved = Some(trimmed);
                        }
                    }
                }
            }
        }
    }

    // 3. Check %ALLUSERSPROFILE%/Send2Me/hardware_id.dat (survives uninstall & dev/installed switches)
    if resolved.is_none() {
        if let Some(prog) = get_programdata_hardware_id_path() {
            if let Ok(content) = std::fs::read_to_string(&prog) {
                let trimmed = content.trim().to_uppercase();
                if is_valid_silicon_hwid(&trimmed) {
                    resolved = Some(trimmed);
                }
            }
        }
    }

    // 4. Derive deterministically from SMBIOS + MachineGuid + CPU/OS
    let hwid = resolved.unwrap_or_else(derive_silicon_hardware_id);

    // 5. Persist consistently to Anchor 1 ($INSTDIR/security/hardware_id.dat)
    if let Some(p) = get_install_hardware_id_path() {
        if let Some(parent) = p.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&p, hwid.as_bytes());
    }

    // 6. Persist consistently to Anchor 2 (%LOCALAPPDATA%/com.send2me.app/hardware_id.json)
    if let Some(sidecar) = get_localappdata_hardware_id_path() {
        let should_write = std::fs::read_to_string(&sidecar)
            .ok()
            .and_then(|c| serde_json::from_str::<serde_json::Value>(&c).ok())
            .and_then(|v| v.get("hardware_id").and_then(|x| x.as_str()).map(|s| s.eq_ignore_ascii_case(&hwid)))
            != Some(true);
        if should_write {
            if let Some(parent) = sidecar.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let payload = json!({
                "hardware_id": &hwid,
                "created_at": std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs()
            });
            let _ = std::fs::write(&sidecar, serde_json::to_string_pretty(&payload).unwrap_or_default());
        }
    }

    // 7. Persist consistently to Anchor 3 (%ALLUSERSPROFILE%/Send2Me/hardware_id.dat)
    if let Some(prog) = get_programdata_hardware_id_path() {
        if let Some(parent) = prog.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&prog, hwid.as_bytes());
    }

    // 8. Sync signed %APPDATA%/send2me/hwid.txt
    let computed_hash = blake3::hash(
        format!("{}{}", hwid, obfstr::obfstr!("SEND2ME_HWID_SALT_V1_9X8Y")).as_bytes(),
    )
    .to_hex();
    let _ = std::fs::write(&legacy_hwid_path, format!("{}\n{}", hwid, computed_hash));

    hwid
}

/// Checks whether this machine is banned across all 3 self-healing NTFS anchors + security.bin
pub fn check_is_hardware_banned() -> bool {
    let mut is_banned = false;
    let mut ban_reason = String::from(
        "This is hardware patched. Formatting System and reinstalling App will not bypass this.",
    );

    if let Some(p) = get_install_ban_file_path() {
        if p.exists() {
            is_banned = true;
            if let Ok(r) = std::fs::read_to_string(&p) {
                if !r.trim().is_empty() {
                    ban_reason = r.trim().to_string();
                }
            }
        }
    }

    if let Some(p) = get_programdata_ban_file_path() {
        if p.exists() {
            is_banned = true;
            if let Ok(r) = std::fs::read_to_string(&p) {
                if !r.trim().is_empty() {
                    ban_reason = r.trim().to_string();
                }
            }
        }
    }

    if let Some(p) = get_appdata_ban_file_path() {
        if p.exists() {
            is_banned = true;
            if let Ok(r) = std::fs::read_to_string(&p) {
                if !r.trim().is_empty() {
                    ban_reason = r.trim().to_string();
                }
            }
        }
    }

    let sec = crate::services::security_service::get_security_state_internal();
    if sec.status.eq_ignore_ascii_case("banned") {
        is_banned = true;
    }

    static SELF_HEALED_THIS_BOOT: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    if is_banned && !SELF_HEALED_THIS_BOOT.swap(true, std::sync::atomic::Ordering::Relaxed) {
        enforce_local_hardware_ban(&ban_reason);
    }

    is_banned
}

pub fn get_hardware_ban_reason() -> Option<String> {
    for path_opt in [
        get_programdata_ban_file_path(),
        get_appdata_ban_file_path(),
        get_install_ban_file_path(),
    ] {
        if let Some(p) = path_opt {
            if let Ok(r) = std::fs::read_to_string(&p) {
                let clean = r.trim();
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
        }
    }
    None
}

/// Enforces the hardware ban locally across all 3 NTFS anchors + AES security.bin
pub fn enforce_local_hardware_ban(reason: &str) {
    let reason_payload = if reason.trim().is_empty() {
        "This is hardware patched. Formatting System and reinstalling App will not bypass this."
    } else {
        reason.trim()
    };

    for path_opt in [
        get_install_ban_file_path(),
        get_programdata_ban_file_path(),
        get_appdata_ban_file_path(),
    ] {
        if let Some(p) = path_opt {
            if let Some(parent) = p.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            #[cfg(target_os = "windows")]
            clear_file_readonly_system(&p);
            let _ = std::fs::write(&p, reason_payload.as_bytes());
            #[cfg(target_os = "windows")]
            set_file_readonly_system(&p);
        }
    }

    let mut sec = crate::services::security_service::get_security_state_internal();
    sec.status = "banned".to_string();
    let _ = crate::services::security_service::save_security_state_internal(&sec);
}

/// Removes all hardware ban markers when an authenticated UNBAN arrives
pub fn lift_local_hardware_ban() {
    for path_opt in [
        get_install_ban_file_path(),
        get_programdata_ban_file_path(),
        get_appdata_ban_file_path(),
    ] {
        if let Some(p) = path_opt {
            #[cfg(target_os = "windows")]
            clear_file_readonly_system(&p);
            let _ = std::fs::remove_file(&p);
        }
    }

    let mut sec = crate::services::security_service::get_security_state_internal();
    sec.status = "active".to_string();
    let _ = crate::services::security_service::save_security_state_internal(&sec);
}

#[cfg(target_os = "windows")]
fn set_file_readonly_system(path: &Path) {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    unsafe {
        windows_sys::Win32::Storage::FileSystem::SetFileAttributesW(
            wide.as_ptr(),
            windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_READONLY
                | windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_SYSTEM
                | windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN,
        );
    }
}

#[cfg(target_os = "windows")]
fn clear_file_readonly_system(path: &Path) {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    unsafe {
        windows_sys::Win32::Storage::FileSystem::SetFileAttributesW(
            wide.as_ptr(),
            windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silicon_hwid_is_deterministic_and_formatted() {
        let a = derive_silicon_hardware_id();
        let b = derive_silicon_hardware_id();
        assert_eq!(a, b);
        assert!(a.starts_with("S2M-"), "expected S2M- prefix, got {}", a);
        assert_eq!(a.len(), 23, "expected S2M-XXXX-XXXX-XXXX-XXXX length, got {}", a);
        println!("DERIVED_SILICON_HWID={}", a);
    }

    #[test]
    fn silicon_ban_anchors_enforce_self_heal_and_lift() {
        // Ensure clean baseline first
        lift_local_hardware_ban();
        let hwid = get_or_init_silicon_hardware_id();
        assert!(hwid.starts_with("S2M-"));

        // Verify HWID anchors exist
        if let Some(p) = get_install_hardware_id_path() {
            assert!(p.exists(), "missing $INSTDIR hardware_id.dat");
        }
        if let Some(p) = get_localappdata_hardware_id_path() {
            assert!(p.exists(), "missing %LOCALAPPDATA% hardware_id.json");
        }
        if let Some(p) = get_programdata_hardware_id_path() {
            assert!(p.exists(), "missing ProgramData hardware_id.dat");
        }

        // Enforce hardware ban across all 3 NTFS anchors + security.bin
        enforce_local_hardware_ban("Test local Silicon ban");
        assert!(check_is_hardware_banned(), "expected machine banned after enforce");
        if let Some(p) = get_programdata_ban_file_path() {
            assert!(p.exists(), "missing ProgramData hardware_ban.dat");
        }
        if let Some(p) = get_appdata_ban_file_path() {
            assert!(p.exists(), "missing LocalAppData hardware_ban.dat");
        }
        if let Some(p) = get_install_ban_file_path() {
            assert!(p.exists(), "missing $INSTDIR hardware_ban.dat");
        }

        // Clean lift back to active
        lift_local_hardware_ban();
        assert!(!check_is_hardware_banned(), "expected machine active after lift");
    }

    #[test]
    fn test_hardware_ban_tamper_and_stress() {
        let base_hwid = derive_silicon_hardware_id();
        assert!(base_hwid.starts_with("S2M-"));
        assert_eq!(base_hwid.len(), 23);

        // 100x determinism stress check
        for _ in 0..100 {
            assert_eq!(derive_silicon_hardware_id(), base_hwid);
        }

        // Enforce ban, then simulate uninstall/wipe by deleting $INSTDIR and LocalAppData markers
        enforce_local_hardware_ban("Adversarial tamper test");
        if let Some(p) = get_install_ban_file_path() {
            let _ = std::fs::remove_file(p);
        }
        if let Some(p) = get_appdata_ban_file_path() {
            let _ = std::fs::remove_file(p);
        }
        assert!(
            check_is_hardware_banned(),
            "ban must persist via ProgramData even if install_dir and LocalAppData are wiped"
        );
        assert_eq!(
            get_hardware_ban_reason().as_deref(),
            Some("Adversarial tamper test")
        );

        // 20x rapid enforce -> check -> lift stress cycles
        for i in 0..20 {
            let reason = format!("Stress cycle {}", i);
            enforce_local_hardware_ban(&reason);
            assert!(check_is_hardware_banned());
            lift_local_hardware_ban();
            assert!(!check_is_hardware_banned());
        }
    }
}
