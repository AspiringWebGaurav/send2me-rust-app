use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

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

/// Extracts strictly immutable SMBIOS identity tables (Type 1 System Info minus Wake-up Type,
/// Type 2 Baseboard, Type 3 System Enclosure) so volatile battery/sensor/event-log/OEM tables
/// never mutate the device fingerprint across reboots or power transitions.
#[cfg(target_os = "windows")]
fn extract_immutable_smbios_identity(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    if raw.len() <= 8 {
        return out;
    }
    let table = &raw[8..];
    let mut i = 0usize;
    while i + 3 < table.len() {
        let struct_type = table[i];
        let struct_len = table[i + 1] as usize;
        if struct_len < 4 || i + struct_len > table.len() {
            break;
        }
        let mut str_end = i + struct_len;
        while str_end + 1 < table.len() && !(table[str_end] == 0 && table[str_end + 1] == 0) {
            str_end += 1;
        }
        let next_i = if str_end + 1 < table.len() {
            str_end + 2
        } else {
            table.len()
        };
        if struct_type == 127 {
            break;
        }
        if struct_type == 1 || struct_type == 2 || struct_type == 3 {
            out.push(struct_type);
            if struct_type == 1 && struct_len >= 0x19 {
                out.extend_from_slice(&table[i + 4..i + 0x18]);
                if struct_len > 0x19 {
                    out.extend_from_slice(&table[i + 0x19..i + struct_len]);
                }
            } else {
                out.extend_from_slice(&table[i + 4..i + struct_len]);
            }
            if next_i > i + struct_len {
                out.extend_from_slice(&table[i + struct_len..next_i]);
            }
        }
        i = next_i;
    }
    out
}

/// Computes the persistent Silicon Hardware Fingerprint (Format: S2M-XXXX-XXXX-XXXX-XXXX)
pub fn derive_silicon_hardware_id() -> String {
    let mut hasher = Sha256::new();

    // 1. Immutable SMBIOS firmware tables (falls back to raw SMBIOS only if parser finds none)
    #[cfg(target_os = "windows")]
    if let Some(smbios) = get_smbios_raw_bytes() {
        let immutable = extract_immutable_smbios_identity(&smbios);
        if !immutable.is_empty() {
            hasher.update(&immutable);
        } else {
            hasher.update(&smbios);
        }
    }

    // 2. Windows Registry MachineGuid
    #[cfg(target_os = "windows")]
    if let Some(guid) = get_machine_guid() {
        hasher.update(guid.as_bytes());
    }

    // 3. Static Compile-Time Target Identity (no mutable shell env vars)
    let arch = std::env::consts::ARCH;
    let os = std::env::consts::OS;
    hasher.update(arch.as_bytes());
    hasher.update(os.as_bytes());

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

const REG_IDENTITY_SUBKEY: &str = r"Software\Send2Me\DeviceIdentity";

fn is_valid_canonical_hwid(candidate: &str) -> bool {
    let trimmed = candidate.trim();
    if trimmed.len() != 23 || !trimmed.starts_with("S2M-") {
        return false;
    }
    let parts: Vec<&str> = trimmed.split('-').collect();
    parts.len() == 5
        && parts[0] == "S2M"
        && parts[1..]
            .iter()
            .all(|seg| seg.len() == 4 && seg.chars().all(|c| c.is_ascii_hexdigit()))
}

fn compute_identity_seal(hwid: &str, machine_guid: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(hwid.trim().to_uppercase().as_bytes());
    hasher.update(b"|");
    hasher.update(machine_guid.trim().as_bytes());
    hasher.update(b"|SEND2ME_IDENTITY_ANCHOR_V1");
    format!("{:x}", hasher.finalize())
}

#[cfg(target_os = "windows")]
fn read_registry_anchored_hwid(machine_guid: &str) -> Option<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu.open_subkey(REG_IDENTITY_SUBKEY).ok()?;
    let hwid: String = key.get_value("HardwareId").ok()?;
    let saved_guid: String = key.get_value("MachineGuid").ok()?;
    let seal: String = key.get_value("AnchorSeal").ok()?;

    let clean_hwid = hwid.trim().to_uppercase();
    if !is_valid_canonical_hwid(&clean_hwid) {
        return None;
    }
    if !machine_guid.is_empty() && saved_guid.trim() != machine_guid.trim() {
        return None;
    }
    if seal == compute_identity_seal(&clean_hwid, machine_guid) {
        Some(clean_hwid)
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
fn read_registry_anchored_hwid(_machine_guid: &str) -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn write_registry_anchored_hwid(hwid: &str, machine_guid: &str) {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok((key, _)) = hkcu.create_subkey(REG_IDENTITY_SUBKEY) {
        let clean = hwid.trim().to_uppercase();
        let seal = compute_identity_seal(&clean, machine_guid);
        let _ = key.set_value("HardwareId", &clean);
        let _ = key.set_value("MachineGuid", &machine_guid);
        let _ = key.set_value("AnchorSeal", &seal);
    }
}

#[cfg(not(target_os = "windows"))]
fn write_registry_anchored_hwid(_hwid: &str, _machine_guid: &str) {}

fn resolve_or_anchor_hwid() -> String {
    static CACHED_HWID: OnceLock<String> = OnceLock::new();
    if let Some(cached) = CACHED_HWID.get() {
        return cached.clone();
    }

    #[cfg(target_os = "windows")]
    let machine_guid = get_machine_guid().unwrap_or_default();
    #[cfg(not(target_os = "windows"))]
    let machine_guid = String::new();

    let hwid = if let Some(anchored) = read_registry_anchored_hwid(&machine_guid) {
        anchored
    } else if let Some(pd) = get_programdata_hardware_id_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|s| s.trim().to_uppercase())
        .filter(|s| is_valid_canonical_hwid(s))
    {
        pd
    } else if let Some(ad) = get_localappdata_hardware_id_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.get("hardware_id").and_then(|x| x.as_str()).map(|s| s.trim().to_uppercase()))
        .filter(|s| is_valid_canonical_hwid(s))
    {
        ad
    } else if let Some(inst) = get_install_hardware_id_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|s| s.trim().to_uppercase())
        .filter(|s| is_valid_canonical_hwid(s))
    {
        inst
    } else {
        derive_silicon_hardware_id()
    };

    write_registry_anchored_hwid(&hwid, &machine_guid);
    let _ = CACHED_HWID.set(hwid.clone());
    hwid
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

    let hwid = resolve_or_anchor_hwid();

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

const REG_BAN_SUBKEY: &str = r"Software\Send2Me\SystemIntegrity";

fn compute_registry_ban_token(hwid: &str) -> String {
    blake3::hash(format!("{}|BANNED|{}", hwid, obfstr::obfstr!("SEND2ME_REG_BAN_V1")).as_bytes())
        .to_hex()
        .to_string()
}

#[cfg(target_os = "windows")]
fn read_registry_ban() -> Option<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu.open_subkey(REG_BAN_SUBKEY).ok()?;
    let state: String = key.get_value("State").ok()?;
    let expected = compute_registry_ban_token(&resolve_or_anchor_hwid());
    if state == expected {
        let reason: String = key
            .get_value("Reason")
            .unwrap_or_else(|_| {
                "This is hardware patched. Formatting System and reinstalling App will not bypass this."
                    .to_string()
            });
        Some(reason)
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
fn read_registry_ban() -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn write_registry_ban(reason: &str) {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok((key, _)) = hkcu.create_subkey(REG_BAN_SUBKEY) {
        let token = compute_registry_ban_token(&resolve_or_anchor_hwid());
        let _ = key.set_value("State", &token);
        let _ = key.set_value("Reason", &reason);
    }
}

#[cfg(not(target_os = "windows"))]
fn write_registry_ban(_reason: &str) {}

#[cfg(target_os = "windows")]
fn clear_registry_ban() {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let _ = hkcu.delete_subkey_all(REG_BAN_SUBKEY);
}

#[cfg(not(target_os = "windows"))]
fn clear_registry_ban() {}

/// Checks whether this machine is banned across all 3 self-healing NTFS anchors, Windows Registry, and security.bin
pub fn check_is_hardware_banned() -> bool {
    let mut is_banned = false;
    let mut any_missing = false;
    let mut ban_reason = String::from(
        "This is hardware patched. Formatting System and reinstalling App will not bypass this.",
    );

    for path_opt in [
        get_install_ban_file_path(),
        get_programdata_ban_file_path(),
        get_appdata_ban_file_path(),
    ] {
        if let Some(p) = path_opt {
            if p.exists() {
                is_banned = true;
                if let Ok(r) = std::fs::read_to_string(&p) {
                    if !r.trim().is_empty() {
                        ban_reason = r.trim().to_string();
                    }
                }
            } else {
                any_missing = true;
            }
        }
    }

    if let Some(reg_reason) = read_registry_ban() {
        is_banned = true;
        if !reg_reason.trim().is_empty() {
            ban_reason = reg_reason.trim().to_string();
        }
    } else {
        any_missing = true;
    }

    let sec = crate::services::security_service::get_security_state_internal();
    if sec.status.eq_ignore_ascii_case("banned") {
        is_banned = true;
    } else {
        any_missing = true;
    }

    if is_banned && any_missing {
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
    read_registry_ban()
}

/// Enforces the hardware ban locally across all 3 NTFS anchors, Windows Registry, and AES security.bin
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

    write_registry_ban(reason_payload);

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

    clear_registry_ban();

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

        // Verify Registry-only survival + self-healing when all file anchors are wiped
        enforce_local_hardware_ban("Registry survival test");
        for p in [
            get_install_ban_file_path(),
            get_programdata_ban_file_path(),
            get_appdata_ban_file_path(),
        ]
        .into_iter()
        .flatten()
        {
            clear_file_readonly_system(&p);
            let _ = std::fs::remove_file(&p);
        }
        assert!(
            check_is_hardware_banned(),
            "ban must survive via Windows Registry even if all file anchors are deleted"
        );
        if let Some(p) = get_programdata_ban_file_path() {
            assert!(p.exists(), "deleted file anchors must self-heal from Registry");
        }
        lift_local_hardware_ban();
        assert!(!check_is_hardware_banned());
    }
}
