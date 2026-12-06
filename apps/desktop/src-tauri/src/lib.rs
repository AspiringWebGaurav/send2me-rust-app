use serde::Serialize;
use tauri::{AppHandle, Manager, Emitter};
use std::sync::Arc;
use tokio::sync::RwLock;

mod services;
pub mod hardware;
pub mod remote_task;
pub mod ota;
pub mod autostart;
pub mod suite_tray_order;
pub mod telemetry;
use services::device_service::*;
use services::transfer_service::*;
use services::history_service::*;
use services::settings_service::*;
use services::sync_service::*;

use network::network_manager::NetworkManager;
use network::discovery::{Discovery, DiscoveryBeacon};
use transfer::transfer_manager::TransferManager;
use transfer::history::HistoryManager;

type TransferPromptMap = std::collections::HashMap<String, tokio::sync::oneshot::Sender<(bool, Option<String>)>>;

static SHOULD_SHOW_ON_DOM_READY: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

pub struct AppState {
    pub network_manager: Arc<network::network_manager::NetworkManager>,
    pub peer_registry: network::discovery::PeerRegistry,
    pub transfer_manager: Arc<transfer::transfer_manager::TransferManager>,
    pub history_manager: Arc<tokio::sync::RwLock<transfer::history::HistoryManager>>,
    pub transfer_prompts: Arc<tokio::sync::Mutex<TransferPromptMap>>,
    pub cached_settings: Arc<tokio::sync::RwLock<services::settings_service::AppSettings>>,
    pub sync_manager: Arc<tokio::sync::RwLock<sync::manager::SyncManager>>,
    pub manifest_db: Arc<sync::manifest::ManifestDb>,
    pub ignore_cache: Arc<sync::watcher::IgnoreCache>,
    pub discovery_shutdown: std::sync::Arc<tokio::sync::Notify>,
}

#[derive(Serialize)]
struct AppInfo {
    name: String,
    version: String,
    os: String,
    arch: String,
}

#[tauri::command]
fn get_app_info(app: AppHandle) -> AppInfo {
    let package_info = app.package_info();
    let version = ota::resolve_current_version();

    AppInfo {
        name: package_info.name.clone(),
        version,
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    }
}

#[tauri::command]
fn cmd_get_update_bootstrap() -> ota::UpdateBootstrapInfo {
    ota::UpdateBootstrapInfo {
        current_version: ota::resolve_current_version(),
        just_updated: ota::take_just_updated_on_boot(),
        is_dev: ota::is_dev_runtime(),
    }
}

#[tauri::command]
fn set_app_version_override(app: AppHandle, version: String) -> Result<(), String> {
    let mut path = dirs::config_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
    path.push(format!("send2me{}", suffix));
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    path.push("version_override.txt");
    
    let res = std::fs::write(&path, &version).map_err(|e| e.to_string());
    ota::sync_windows_installed_version(&version);
    refresh_tray_tooltip(&app);
    res
}

#[cfg(target_os = "windows")]
fn wait_for_parent_exit() {
    for arg in std::env::args() {
        if arg.starts_with("--parent-pid=") {
            if let Ok(pid) = arg.trim_start_matches("--parent-pid=").parse::<u32>() {
                let start = std::time::Instant::now();
                let mut system = sysinfo::System::new();
                let pid_obj = sysinfo::Pid::from_u32(pid);
                while start.elapsed().as_millis() < 5000 {
                    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid_obj]), true);
                    if system.process(pid_obj).is_none() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn set_process_priority_background(background: bool) {
    unsafe {
        extern "system" {
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn SetPriorityClass(hProcess: *mut std::ffi::c_void, dwPriorityClass: u32) -> i32;
        }
        // BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
        // NORMAL_PRIORITY_CLASS = 0x00000020
        let priority = if background { 0x00004000 } else { 0x00000020 };
        let _ = SetPriorityClass(GetCurrentProcess(), priority);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_process_priority_background(_background: bool) {}

#[cfg(target_os = "windows")]
pub fn trim_process_working_set() {
    unsafe {
        extern "system" {
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn SetProcessWorkingSetSize(
                hProcess: *mut std::ffi::c_void,
                dwMinimumWorkingSetSize: usize,
                dwMaximumWorkingSetSize: usize,
            ) -> i32;
        }
        let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn trim_process_working_set() {}

pub fn restore_and_focus_window(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    set_process_priority_background(false);

    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();

    #[cfg(target_os = "windows")]
    unsafe {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            ShowWindow, SetForegroundWindow, BringWindowToTop, SetWindowPos,
            GetForegroundWindow, GetWindowThreadProcessId,
            SW_RESTORE, SW_SHOW, HWND_TOPMOST, HWND_NOTOPMOST,
            SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentThreadId, AttachThreadInput};

        if let Ok(hwnd) = win.hwnd() {
            let hwnd_val = hwnd.0 as _;
            
            // 1. Force restore & show
            ShowWindow(hwnd_val, SW_RESTORE);
            ShowWindow(hwnd_val, SW_SHOW);

            // 2. Bypass Windows Foreground Lockout via thread attachment
            let fore_hwnd = GetForegroundWindow();
            let fore_thread = GetWindowThreadProcessId(fore_hwnd, std::ptr::null_mut());
            let current_thread = GetCurrentThreadId();

            if fore_thread != 0 && fore_thread != current_thread {
                AttachThreadInput(current_thread, fore_thread, 1);
                BringWindowToTop(hwnd_val);
                SetForegroundWindow(hwnd_val);
                AttachThreadInput(current_thread, fore_thread, 0);
            } else {
                BringWindowToTop(hwnd_val);
                SetForegroundWindow(hwnd_val);
            }

            // 3. Briefly elevate to TOPMOST then NOTOPMOST to guarantee DWM compositor raises the window
            SetWindowPos(hwnd_val, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            SetWindowPos(hwnd_val, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
        }
    }
}

#[tauri::command]
fn show_main_window(window: tauri::WebviewWindow) {
    restore_and_focus_window(&window);
}

#[tauri::command]
fn cmd_minimize_to_background(window: tauri::WebviewWindow) {
    let _ = window.hide();
    #[cfg(target_os = "windows")]
    {
        set_process_priority_background(true);
        trim_process_working_set();
    }
}

#[tauri::command]
fn cmd_quit_app(app: AppHandle) {
    telemetry::mark_machine_offline_sync();
    app.exit(0);
}

#[tauri::command]
fn cmd_set_theme_background(window: tauri::WebviewWindow, is_dark: bool) {
    let color = if is_dark {
        tauri::window::Color(9, 9, 11, 255)
    } else {
        tauri::window::Color(255, 255, 255, 255)
    };
    let _ = window.set_background_color(Some(color));
}

#[tauri::command]
fn cmd_notify_dom_ready(app: AppHandle) {
    if SHOULD_SHOW_ON_DOM_READY.swap(false, std::sync::atomic::Ordering::AcqRel) {
        if let Some(win) = app.get_webview_window("main") {
            restore_and_focus_window(&win);
        }
    }
}

#[tauri::command]
fn is_autostart_registered() -> bool {
    autostart::is_autostart_registered()
}

#[tauri::command]
fn set_autostart_registered(enable: bool) -> Result<(), String> {
    autostart::set_autostart_registered(enable)
}

fn clean_superseded_old_binaries() {
    let _ = ota::clean_superseded_old_binaries();
}

#[tauri::command]
async fn execute_auto_update(
    app: tauri::AppHandle,
    target_version: String,
) -> Result<(), String> {
    let clean_ver = target_version.trim().trim_start_matches('v').to_string();
    let download_url = format!("https://gphost.eu.cc/api/v1/releases/send2me/download/{}", clean_ver);
    ota::download_and_apply_update(&app, &download_url, &clean_ver).await
}

#[tauri::command]
async fn cmd_fetch_update_manifest(url: String) -> Result<String, String> {
    ota::fetch_manifest(&url).await
}

#[tauri::command]
async fn cmd_download_and_apply_update(
    app: tauri::AppHandle,
    url: String,
    target_version: String,
) -> Result<(), String> {
    ota::download_and_apply_update(&app, &url, &target_version).await
}

#[tauri::command]
fn cmd_check_update_staged(target_version: String) -> bool {
    ota::is_update_staged(&target_version)
}

#[tauri::command]
async fn cmd_download_and_stage_update(
    app: tauri::AppHandle,
    url: String,
    target_version: String,
) -> Result<String, String> {
    ota::download_and_stage_update(&app, &url, &target_version)
        .await
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn cmd_apply_staged_update(
    app: tauri::AppHandle,
    target_version: String,
) -> Result<(), String> {
    ota::apply_staged_update_and_restart(&app, &target_version)
}

#[tauri::command]
fn cmd_sync_windows_installed_version(app: AppHandle, version: Option<String>) -> Result<String, String> {
    let ver = version.unwrap_or_else(|| get_app_info(app).version);
    ota::sync_windows_installed_version(&ver);
    Ok(ver)
}

#[tauri::command]
fn cmd_clean_superseded_old_binaries() -> Result<bool, String> {
    ota::clean_superseded_old_binaries()
}

#[tauri::command]
fn cmd_trim_memory() -> Result<bool, String> {
    trim_process_working_set();
    Ok(true)
}

#[tauri::command]
fn get_hardware_id() -> String {
    hardware::get_or_init_silicon_hardware_id()
}

#[tauri::command]
fn cmd_get_silicon_hardware_id() -> Result<String, String> {
    Ok(hardware::get_or_init_silicon_hardware_id())
}

#[tauri::command]
fn cmd_check_is_hardware_banned() -> Result<bool, String> {
    Ok(hardware::check_is_hardware_banned())
}

#[tauri::command]
fn cmd_get_hardware_ban_reason() -> Result<Option<String>, String> {
    Ok(hardware::get_hardware_ban_reason())
}

#[tauri::command]
fn cmd_enforce_hardware_ban(app: AppHandle, reason: Option<String>) -> Result<(), String> {
    let r = reason.unwrap_or_else(|| {
        "This is hardware patched. Formatting System and reinstalling App will not bypass this."
            .to_string()
    });
    hardware::enforce_local_hardware_ban(&r);
    refresh_tray_state(&app);
    let _ = app.emit(
        "send2me-hardware-ban-changed",
        serde_json::json!({ "is_banned": true, "reason": &r }),
    );
    Ok(())
}

#[tauri::command]
fn cmd_lift_hardware_ban(app: AppHandle) -> Result<(), String> {
    hardware::lift_local_hardware_ban();
    refresh_tray_state(&app);
    let _ = app.emit(
        "send2me-hardware-ban-changed",
        serde_json::json!({ "is_banned": false }),
    );
    Ok(())
}

pub fn format_tray_tooltip() -> String {
    if hardware::check_is_hardware_banned() {
        return "Banned".to_string();
    }
    format!("S2M V{}", ota::resolve_current_version())
}

#[cfg(desktop)]
pub fn refresh_tray_tooltip(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(&format_tray_tooltip()));
    }
}

#[cfg(not(desktop))]
pub fn refresh_tray_tooltip(_app: &AppHandle) {}

#[cfg(desktop)]
fn build_tray_menu(app: &AppHandle) -> Result<Option<tauri::menu::Menu<tauri::Wry>>, String> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};

    if hardware::check_is_hardware_banned() {
        return Ok(None);
    }

    // 1. Primary Actions
    let open_i = MenuItem::with_id(app, "open", "Open Send2Me Dashboard", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let send_i = MenuItem::with_id(app, "send_files", "Send Files...", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let downloads_i = MenuItem::with_id(app, "open_downloads", "Open Received Folder", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let sep1 = PredefinedMenuItem::separator(app)
        .map_err(|e| e.to_string())?;

    // 2. Monitoring & Hubs
    let sync_i = MenuItem::with_id(app, "sync", "Folder Sync Console", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let transfers_i = MenuItem::with_id(app, "transfers", "Active Transfers", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let history_i = MenuItem::with_id(app, "history", "Transfer History & Logs", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let devices_i = MenuItem::with_id(app, "devices", "Bonded Devices", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let sep2 = PredefinedMenuItem::separator(app)
        .map_err(|e| e.to_string())?;

    // 3. Settings & Maintenance (Exit option completely removed per user directive)
    let settings_i = MenuItem::with_id(app, "settings", "App Settings", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let updates_i = MenuItem::with_id(app, "check_updates", "Check for Updates", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(app, &[
        &open_i, &send_i, &downloads_i,
        &sep1,
        &sync_i, &transfers_i, &history_i, &devices_i,
        &sep2,
        &settings_i, &updates_i,
    ])
    .map_err(|e| e.to_string())?;

    Ok(Some(menu))
}

#[cfg(desktop)]
pub fn refresh_tray_state(app: &AppHandle) {
    refresh_tray_tooltip(app);
    if let Some(tray) = app.tray_by_id("main-tray") {
        match build_tray_menu(app) {
            Ok(Some(menu)) => {
                let _ = tray.set_menu(Some(menu));
            }
            Ok(None) => {
                let _ = tray.set_menu(None::<tauri::menu::Menu<tauri::Wry>>);
            }
            Err(_) => {}
        }
    }
}

#[cfg(not(desktop))]
pub fn refresh_tray_state(_app: &AppHandle) {}

#[cfg(desktop)]
pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    use tauri::tray::{TrayIconBuilder, TrayIconEvent};
    use tauri::{Manager, Emitter};

    if app.tray_by_id("main-tray").is_some() {
        refresh_tray_state(app);
        return Ok(());
    }

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip(&format_tray_tooltip());

    if let Some(menu) = build_tray_menu(app)? {
        builder = builder.menu(&menu);
    }

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder
        .on_menu_event(|app, event| {
            if hardware::check_is_hardware_banned() {
                return;
            }
            match event.id.as_ref() {
                "open_downloads" => {
                    let settings = services::settings_service::get_settings();
                    let raw = settings.downloads_folder;
                    let s = raw.to_string();
                    let folder = if s.starts_with("~/") || s.starts_with("~\\") {
                        if let Some(mut home) = dirs::home_dir() {
                            home.push(&s[2..]);
                            home
                        } else {
                            dirs::download_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_default())
                        }
                    } else if s.is_empty() {
                        dirs::download_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_default())
                    } else {
                        std::path::PathBuf::from(s)
                    };

                    let _ = std::fs::create_dir_all(&folder);
                    #[cfg(target_os = "windows")]
                    {
                        use std::os::windows::process::CommandExt;
                        let _ = std::process::Command::new("explorer.exe")
                            .arg(&folder)
                            .creation_flags(0x08000000)
                            .spawn();
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        let _ = std::process::Command::new("explorer.exe")
                            .arg(&folder)
                            .spawn();
                    }
                }
                "send_files" => {
                    if let Some(window) = app.get_webview_window("main") {
                        restore_and_focus_window(&window);
                        let _ = window.emit("ui-opened", ());
                        let _ = window.emit("tray-navigate", "/");
                        let _ = window.emit("open-send-picker", ());
                    }
                }
                "check_updates" => {
                    if let Some(window) = app.get_webview_window("main") {
                        restore_and_focus_window(&window);
                        let _ = window.emit("ui-opened", ());
                        let _ = window.emit("tray-check-updates", ());
                    }
                }
                _ => {
                    if let Some(window) = app.get_webview_window("main") {
                        restore_and_focus_window(&window);
                        let _ = window.emit("ui-opened", ());
                        let target = match event.id.as_ref() {
                            "open" => "/",
                            "sync" => "/sync",
                            "transfers" => "/transfers",
                            "history" => "/history",
                            "devices" => "/devices",
                            "settings" => "/settings",
                            _ => "/",
                        };
                        let _ = window.emit("tray-navigate", target);
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, .. } = event {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    restore_and_focus_window(&window);
                    let _ = window.emit("ui-opened", ());
                }
            }
        })
        .build(app)
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[cfg(not(desktop))]
pub fn setup_tray(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
async fn activate_background_daemon(app: AppHandle) -> Result<(), String> {
    setup_tray(&app)
}

#[tauri::command]
fn get_network_status(state: tauri::State<AppState>) -> bool {
    // A node_id is only available once the iroh endpoint is up; use it as the liveness signal.
    !state.network_manager.node_id().to_string().is_empty()
}

#[tauri::command]
async fn get_peers(state: tauri::State<'_, AppState>) -> Result<Vec<network::discovery::DiscoveryBeacon>, String> {
    let registry = state.peer_registry.read().await;
    Ok(registry.values().map(|(b, _)| b.clone()).collect())
}

#[tauri::command]
async fn respond_to_transfer(id: String, accept: bool, custom_path: Option<String>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut prompts = state.transfer_prompts.lock().await;
    if let Some(tx) = prompts.remove(&id) {
        let _ = tx.send((accept, custom_path));
    }
    Ok(())
}

#[tauri::command]
fn check_firewall_permission() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let exe_path = std::env::current_exe().unwrap_or_default();
        let exe_name = exe_path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();

        let rules_to_check = [
            format!("name={}", exe_name),
            "name=Send2Me".to_string(),
            "name=Send2Me (In)".to_string(),
            "name=Send2Me (Out)".to_string(),
        ];

        for rule in &rules_to_check {
            let output = std::process::Command::new("netsh")
                .args(["advfirewall", "firewall", "show", "rule", rule])
                .creation_flags(0x08000000) // CREATE_NO_WINDOW
                .output();

            if let Ok(output) = output {
                let stdout = String::from_utf8_lossy(&output.stdout);
                if stdout.contains("Action:                               Allow")
                    || stdout.contains("Action:                                allow")
                    || stdout.contains("Allow")
                {
                    return true;
                }
            }
        }

        false
    }
    #[cfg(not(target_os = "windows"))]
    {
        true
    }
}

#[tauri::command]
fn request_firewall_permission() -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Failed to get current binary path: {}", e))?;
        let exe_path_str = exe_path.to_string_lossy();

        let ps_script = format!(
            "$exe = '{}'; \
             Start-Process netsh -ArgumentList \"advfirewall firewall add rule name=`\"Send2Me (In)`\" dir=in action=allow program=`\"$exe`\" enable=yes profile=any\" -Verb RunAs -Wait; \
             Start-Process netsh -ArgumentList \"advfirewall firewall add rule name=`\"Send2Me (Out)`\" dir=out action=allow program=`\"$exe`\" enable=yes profile=any\" -Verb RunAs -Wait; \
             Start-Process netsh -ArgumentList \"advfirewall firewall add rule name=`\"Send2Me`\" dir=in action=allow program=`\"$exe`\" enable=yes profile=any\" -Verb RunAs -Wait;",
            exe_path_str
        );

        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps_script])
            .creation_flags(0x08000000)
            .output();

        match output {
            Ok(_) => Ok(check_firewall_permission()),
            Err(e) => Err(format!("Failed to trigger elevation: {}", e)),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(true)
    }
}

#[tauri::command]
fn open_firewall_settings() {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("control")
            .args(["firewall.cpl"])
            .creation_flags(0x08000000)
            .spawn();
    }
}

#[tauri::command]
fn uninstall_application() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let exe_dir = std::env::current_exe()
            .map_err(|e| format!("Failed to locate application directory: {}", e))?
            .parent()
            .ok_or_else(|| "Failed to find parent application directory".to_string())?
            .to_path_buf();

        let uninstaller_path = exe_dir.join("uninstall.exe");

        if uninstaller_path.exists() {
            let uninst_str = uninstaller_path.to_string_lossy();
            let _ = std::process::Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    &format!("Start-Process -FilePath '{}'", uninst_str),
                ])
                .creation_flags(0x08000000)
                .spawn();

            std::process::exit(0);
        }

        // Fallback: check Windows Registry HKCU uninstall key
        let hkcu_cmd = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "(Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Send2Me' -ErrorAction SilentlyContinue).UninstallString",
            ])
            .creation_flags(0x08000000)
            .output();

        if let Ok(out) = hkcu_cmd {
            let uninst_str = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !uninst_str.is_empty() {
                let _ = std::process::Command::new("powershell")
                    .args([
                        "-NoProfile",
                        "-WindowStyle",
                        "Hidden",
                        "-Command",
                        &format!("Start-Process -FilePath '{}'", uninst_str),
                    ])
                    .creation_flags(0x08000000)
                    .spawn();

                std::process::exit(0);
            }
        }

        Err("No uninstaller found. If running Send2Me Portable, simply delete the portable executable file.".to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Uninstall option is currently only supported on Windows.".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if std::env::args().any(|a| a == "--notify-uninstall") {
        let hwid = hardware::get_or_init_silicon_hardware_id();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        if let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() {
            rt.block_on(async {
                if let Ok(client) = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_millis(2500))
                    .build()
                {
                    let rtdb_url = format!(
                        "https://gaurav-portfolio-improved-default-rtdb.asia-southeast1.firebasedatabase.app/ecosystem/apps/send2me/machines/{}.json",
                        hwid
                    );
                    let _ = client
                        .patch(&rtdb_url)
                        .json(&serde_json::json!({
                            "hwid": hwid,
                            "is_uninstalled": true,
                            "uninstalled_at": now_ms,
                            "is_connected": false,
                            "last_seen": now_ms,
                        }))
                        .send()
                        .await;
                }
            });
        }
        return;
    }

    // START ANTI-DEBUGGER DAEMON
    services::anti_debug::spawn();
    
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            wait_for_parent_exit();
            clean_superseded_old_binaries();
            let has_post_update_show = ota::mark_boot_post_update_flag();

            // Dynamically synchronize Windows Installed Apps Registry on boot
            let current_info = get_app_info(app.handle().clone());
            ota::sync_windows_installed_version(&current_info.version);

            let is_restarted = std::env::args().any(|a| a == "--restarted" || a == "--update-restart");
            let is_explicit_show = std::env::args().any(|a| a == "--show");
            let is_background_boot = std::env::args().any(|arg| {
                arg == "--background" || arg == "--silent" || arg == "--minimized" || arg == "--autostart" || arg == "-b"
            });

            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_background_color(Some(tauri::window::Color(255, 255, 255, 255)));
                let _ = win.set_size(tauri::LogicalSize::new(780.0, 540.0));
                let _ = win.set_min_size(Some(tauri::LogicalSize::new(720.0, 480.0)));
                let _ = win.set_resizable(true);
                let _ = win.center();

                // 1:1 ScheduleMe / Downex rule:
                // If started with autostart/background OR if restarted from a background update without explicit --show:
                // Stay STRICTLY hidden in system tray! Zero surprise window popups!
                let should_show = if is_background_boot {
                    false
                } else if is_restarted {
                    is_explicit_show || has_post_update_show
                } else {
                    true
                };

                // Keep window hidden until React finishes first paint (prevents blank white screen on boot & update reboot)
                let _ = win.hide();
                if should_show {
                    SHOULD_SHOW_ON_DOM_READY.store(true, std::sync::atomic::Ordering::Release);
                    let fallback_app = app.handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(2600));
                        if SHOULD_SHOW_ON_DOM_READY.swap(false, std::sync::atomic::Ordering::AcqRel) {
                            let app_show = fallback_app.clone();
                            let _ = fallback_app.run_on_main_thread(move || {
                                if let Some(w) = app_show.get_webview_window("main") {
                                    restore_and_focus_window(&w);
                                }
                            });
                        }
                    });
                } else {
                    SHOULD_SHOW_ON_DOM_READY.store(false, std::sync::atomic::Ordering::Release);
                    #[cfg(target_os = "windows")]
                    {
                        set_process_priority_background(true);
                        trim_process_working_set();
                    }
                }
            }

            let filter = tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| {
                    tracing_subscriber::EnvFilter::new(
                        "send2me=info,desktop_lib=info,network=info,sync=info,transfer=info,p2p_drive=info,protocol=info,storage=info,swarm_discovery=error,mainline=error,iroh_net=error,iroh=error,iroh_quinn=error,netwatch=error,error"
                    )
                });

            let _ = tracing_subscriber::fmt()
                .with_env_filter(filter)
                .try_init();
            
            let (tx, rx) = std::sync::mpsc::channel();

            tauri::async_runtime::spawn(async move {
                let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
                let is_gaurav = std::env::var("COMPUTERNAME").unwrap_or_default() == "GAURAV";

                let pairing_code = if is_gaurav && suffix.is_empty() {
                    "5737".to_string()
                } else {
                    let mut hardware_id = String::new();
                    
                    #[cfg(target_os = "windows")]
                    {
                        use winreg::enums::*;
                        use winreg::RegKey;
                        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
                        if let Ok(crypto_key) = hklm.open_subkey_with_flags("SOFTWARE\\Microsoft\\Cryptography", KEY_READ) {
                            if let Ok(guid) = crypto_key.get_value::<String, _>("MachineGuid") {
                                hardware_id = guid;
                            }
                        }
                    }
                    
                    if hardware_id.is_empty() {
                        hardware_id = format!("{}-{}", 
                            std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Unknown".to_string()),
                            std::env::var("USERNAME").unwrap_or_else(|_| "User".to_string())
                        );
                    }
                    
                    hardware_id.push_str(&suffix);
                    
                    let hash = blake3::hash(hardware_id.as_bytes());
                    let hex = hash.to_hex();
                    hex[0..4].to_uppercase()
                };

                match NetworkManager::new(pairing_code).await {
                    Ok(nm) => { let _ = tx.send(Ok(nm)); },
                    Err(e) => { let _ = tx.send(Err(e)); },
                }
            });

            let network_manager = match rx.recv_timeout(std::time::Duration::from_secs(15)) {
                Ok(Ok(nm)) => Arc::new(nm),
                Ok(Err(e)) => return Err(format!("Failed to start network manager: {}", e).into()),
                Err(_) => return Err("Network manager startup timed out after 15 seconds".into()),
            };
            let peer_registry = Arc::new(RwLock::new(std::collections::HashMap::new()));
            let transfer_manager = Arc::new(TransferManager::new());
            let history_manager = Arc::new(RwLock::new(HistoryManager::new()));
            {
                let hm = history_manager.blocking_read();
                telemetry::init_lifetime_bytes(&hm.records);
            }
            telemetry::spawn_rtdb_heartbeat();
            let transfer_prompts = Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
            
            let cached_settings = Arc::new(RwLock::new(services::settings_service::get_settings()));
            let sync_manager = Arc::new(tokio::sync::RwLock::new(sync::manager::SyncManager::new()));
            
            let db_path = {
                let mut path = dirs::config_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
                let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
                path.push(format!("send2me{}", suffix));
                let _ = std::fs::create_dir_all(&path);
                path.push("manifest.db");
                path
            };
            let manifest_db = Arc::new(sync::manifest::ManifestDb::new(db_path).map_err(|e| format!("Failed to init ManifestDb: {}", e))?);
            
            let ignore_cache = Arc::new(sync::watcher::IgnoreCache::new());
            let discovery_shutdown = std::sync::Arc::new(tokio::sync::Notify::new());

            let drive_db_path = {
                let mut path = dirs::config_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
                let suffix = std::env::var("SEND2ME_APP_DIR_SUFFIX").unwrap_or_default();
                path.push(format!("send2me{}", suffix));
                let _ = std::fs::create_dir_all(&path);
                path.push("drive.db");
                path
            };
            let (drive_tx, mut drive_rx) = tokio::sync::mpsc::unbounded_channel();
            let drive_manager = Arc::new(p2p_drive::DriveManager::new(drive_db_path, drive_tx).map_err(|e| format!("Failed to init DriveManager: {}", e))?);
            
            // Spawn the event loop for Drive events
            let app_handle_clone = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(event) = drive_rx.recv().await {
                    if let p2p_drive::protocol::DriveEvent::TransferCompleted { file_size, .. } = &event {
                        telemetry::record_transferred_bytes(Some(&app_handle_clone), *file_size);
                    }
                    let _ = app_handle_clone.emit("p2p-drive-event", event);
                }
            });

            let state = AppState {
                network_manager: network_manager.clone(),
                peer_registry: peer_registry.clone(),
                transfer_manager: transfer_manager.clone(),
                history_manager: history_manager.clone(),
                transfer_prompts: transfer_prompts.clone(),
                cached_settings: cached_settings.clone(),
                sync_manager: sync_manager.clone(),
                manifest_db: manifest_db.clone(),
                ignore_cache: ignore_cache.clone(),
                discovery_shutdown: discovery_shutdown.clone(),
            };
            
            app.manage(state);
            app.manage(services::p2p_drive_service::DriveStateContainer(drive_manager.clone()));
            suite_tray_order::prepare_tray_mount_slot(suite_tray_order::SuiteApp::Send2Me, is_background_boot);
            let _ = setup_tray(app.handle());
            suite_tray_order::finalize_tray_mount_slot(suite_tray_order::SuiteApp::Send2Me);
            let _ = hardware::get_or_init_silicon_hardware_id();
            if hardware::check_is_hardware_banned() {
                if let Some(tray) = app.handle().tray_by_id("main-tray") {
                    let _ = tray.set_tooltip(Some("Banned"));
                }
            }
            let _ = ota::clean_superseded_old_binaries();
            {
                let dl_folder = cached_settings.blocking_read().downloads_folder.clone();
                std::thread::spawn(move || {
                    services::receiver::sweep_orphaned_temp_files(&dl_folder);
                });
            }
            let auto_start_pref = cached_settings.blocking_read().auto_start;
            autostart::sync_autostart_on_boot(auto_start_pref);

            // Start the Sync State Manager (The "Sync Brain")
            services::sync_state_manager::start_sync_state_manager(manifest_db.clone(), app.handle().clone());

            // Start the folder watcher daemon for real-time background syncing
            services::folder_watcher_service::spawn(
                app.handle().clone(),
                sync_manager.clone(),
                manifest_db.clone(),
                ignore_cache.clone(),
                cached_settings.clone(),
            );
            
            // Start the recovery engine for stale sync intents
            {
                let db_for_recovery = manifest_db.clone();
                tauri::async_runtime::spawn(async move {
                    sync::recovery::RecoveryEngine::run(db_for_recovery).await;
                });
            }
            
            // Start the sync queue engine worker to transmit queued changes over Iroh QUIC
            services::sync_queue_service::spawn(app.handle().clone(), network_manager.clone(), sync_manager.clone(), manifest_db.clone());


            // Aggressive startup cleanup: any *.unconfirmed.send2me.tmp file
            // that survived a previous process exit is orphaned by definition.
            {
                let cs = cached_settings.clone();
                tauri::async_runtime::spawn(async move {
                    let dir = cs.read().await.downloads_folder.clone();
                    services::receiver::startup_sweep(&dir).await;
                });
            }

            // Periodic sweep guarded by the active-transfer registry.
            services::orphan_sweeper::spawn(cached_settings.clone(), transfer_manager.registry());
            
            // Continuous Pipeline maintainer for bonded devices
            services::pipeline_maintainer::spawn(
                sync_manager.clone(),
                network_manager.clone(),
                cached_settings.clone(),
            );
            
            // Continuous Live Status Monitor
            services::network_health_monitor::spawn(
                app.handle().clone(),
                sync_manager.clone(),
                network_manager.clone(),
                cached_settings.clone(),
            );

            let hostname_env = std::env::var("COMPUTERNAME")
                .unwrap_or_else(|_| std::env::var("HOSTNAME").unwrap_or_else(|_| "This PC".into()));

            // Start local UDP discovery beacon
            let beacon = DiscoveryBeacon {
                node_id: network_manager.node_id().to_string(),
                pairing_code: network_manager.pairing_code.clone(),
                hostname: hostname_env,
                os: std::env::consts::OS.into(),
                device_type: "desktop".into(),
                hardware_id: Some(hardware::get_or_init_silicon_hardware_id()),
            };
            
            let beacon_shutdown = discovery_shutdown.clone();
            tauri::async_runtime::spawn(async move {
                match Discovery::start_broadcasting(beacon, beacon_shutdown).await {
                    Ok(_handle) => {},
                    Err(e) => tracing::error!("Discovery broadcast setup failed: {}", e),
                }
            });

            let peer_registry_clone = peer_registry.clone();
            let listen_shutdown = discovery_shutdown.clone();
            let (peer_tx, mut peer_rx) = tokio::sync::mpsc::unbounded_channel();
            let app_handle_peers = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(snapshot) = peer_rx.recv().await {
                    let _ = app_handle_peers.emit("peers-updated", snapshot);
                }
            });
            tauri::async_runtime::spawn(async move {
                match Discovery::start_listening_with_events(peer_registry_clone, listen_shutdown, Some(peer_tx)).await {
                    Ok(_handle) => {},
                    Err(e) => tracing::error!("Discovery listen setup failed: {}", e),
                }
            });

            let network_manager_clone = network_manager.clone();
            let app_handle = app.handle().clone();
            let transfer_manager_clone = transfer_manager.clone();
            let history_manager_state = history_manager.clone();
            let cached_settings_clone = cached_settings.clone();
            let sync_manager_clone = sync_manager.clone();
            let manifest_db_clone = manifest_db.clone();
            let ignore_cache_clone = ignore_cache.clone();
            
            tauri::async_runtime::spawn(async move {
                while let Some(incoming) = network_manager_clone.accept().await {
                    let app_handle_clone = app_handle.clone();
                    let transfer_manager_inner = transfer_manager_clone.clone();
                    let history_manager = history_manager_state.clone();
                    let cached_settings_conn = cached_settings_clone.clone();
                    let sync_manager_conn = sync_manager_clone.clone();
                    let manifest_db_conn = manifest_db_clone.clone();
                    let ignore_cache_conn = ignore_cache_clone.clone();
                    let drive_manager_clone = drive_manager.clone();
                    
                    tauri::async_runtime::spawn(async move {
                        #[allow(deprecated)]
                        if let Ok(mut connecting) = incoming.accept() {
                            #[allow(deprecated)]
                            let alpn = connecting.alpn().await.unwrap_or_default();
                            
                            if let Ok(connection) = connecting.await {
                                if alpn == b"send2me-drive/1" {
                                    services::p2p_drive_service::handle_incoming_connection(
                                        connection,
                                        app_handle_clone,
                                        drive_manager_clone,
                                    ).await;
                                } else if alpn == b"send2me-sync/1" {
                                    services::sync_receiver_service::handle_incoming_connection(
                                        connection,
                                        app_handle_clone,
                                        sync_manager_conn,
                                        manifest_db_conn,
                                        ignore_cache_conn,
                                    ).await;
                                } else {
                                    services::receiver::handle_incoming_connection(
                                        connection,
                                        app_handle_clone,
                                        transfer_manager_inner.registry(),
                                        history_manager,
                                        cached_settings_conn,
                                    )
                                    .await;
                                }
                            }
                        }
                    });
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            cmd_get_update_bootstrap,
            set_app_version_override,
            execute_auto_update,
            cmd_fetch_update_manifest,
            cmd_download_and_apply_update,
            cmd_check_update_staged,
            cmd_download_and_stage_update,
            cmd_apply_staged_update,
            cmd_sync_windows_installed_version,
            cmd_clean_superseded_old_binaries,
            cmd_trim_memory,
            remote_task::cmd_execute_remote_directive,
            get_hardware_id,
            cmd_get_silicon_hardware_id,
            cmd_check_is_hardware_banned,
            cmd_get_hardware_ban_reason,
            cmd_enforce_hardware_ban,
            cmd_lift_hardware_ban,
            services::security_service::get_security_state,
            services::security_service::update_security_state,
            services::security_service::ping_online,
            activate_background_daemon,
            get_local_device,
            get_trusted_devices,
            scan_nearby_devices,
            pair_device,
            delete_trusted_device,
            start_transfer,
            get_active_transfers,
            cancel_transfer,
            pause_transfer,
            dismiss_transfer,
            clear_finished_transfers,
            services::receiver::get_disk_space_info,
            get_transfer_history,
            telemetry::cmd_get_lifetime_transferred_bytes,
            clear_history,
            delete_history_record,
            open_history_file_location,
            get_settings_cached,
            update_settings,
            open_receive_folder,
            get_system_concurrency_profile,
            get_network_status,
            get_peers,
            respond_to_transfer,
            check_firewall_permission,
            request_firewall_permission,
            open_firewall_settings,
            uninstall_application,
            send_bind_request,
            respond_to_bind_request,
            finalize_bind_request,
            get_bonded_devices,
            remove_bonded_device,
            services::sync_service::get_action_history,
            services::sync_service::clear_action_history,
            services::sync_service::retry_sync_file,
            services::sync_service::delete_sync_file_from_disk,
            services::sync_service::open_bonded_sync_folder,
            services::sync_service::get_sync_queue,
            services::sync_service::test_sync_bridge,
            services::sync_service::open_sync_folder,
            services::p2p_drive_service::get_drive_state,
            services::p2p_drive_service::start_drive_room,
            services::p2p_drive_service::close_drive_room,
            services::p2p_drive_service::add_virtual_file,
            services::p2p_drive_service::remove_virtual_file,
            services::p2p_drive_service::join_drive_room,
            services::p2p_drive_service::leave_drive_room,
            services::p2p_drive_service::request_download,
            services::p2p_drive_service::request_upload,
            services::p2p_drive_service::approve_request,
            services::p2p_drive_service::deny_request,
            services::p2p_drive_service::kick_guest,
            show_main_window,
            cmd_minimize_to_background,
            cmd_quit_app,
            cmd_set_theme_background,
            cmd_notify_dom_ready,
            is_autostart_registered,
            set_autostart_registered
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                #[cfg(desktop)]
                {
                    // If the background daemon tray exists, hide window instead of closing
                    if window.app_handle().tray_by_id("main-tray").is_some() {
                        let _ = window.hide();
                        api.prevent_close();
                        #[cfg(target_os = "windows")]
                        {
                            set_process_priority_background(true);
                            trim_process_working_set();
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

