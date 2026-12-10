use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, RunEvent, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
use url::Url;

const APP_ORIGIN: &str = "https://bots.delynith.com";
const APP_HOME_URL: &str = "https://bots.delynith.com/app";
const APP_HOST: &str = "bots.delynith.com";
const MAIN_LABEL: &str = "main";
const PREVIEW_LABEL: &str = "preview";
const BRIDGE_SCRIPT: &str = include_str!("bridge.js");
const PREVIEW_SCRIPT: &str = include_str!("preview.js");

const ZOOM_MIN: f64 = 0.7;
const ZOOM_MAX: f64 = 1.6;
const ZOOM_STEP: f64 = 0.1;

#[cfg(target_os = "windows")]
const OFFLINE_FALLBACK_URL: &str = "http://tauri.localhost/index.html";
#[cfg(not(target_os = "windows"))]
const OFFLINE_FALLBACK_URL: &str = "tauri://localhost/index.html";
const LOAD_WATCHDOG_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_BRIDGE_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const MAX_CONCURRENT_BRIDGE_DOWNLOADS: usize = 16;

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(1);

struct ActiveDownload {
    file: File,
    temp_path: PathBuf,
    suggested_name: String,
    bytes_written: u64,
}

struct AppState {
    exit_requested: AtomicBool,
    zoom: Mutex<f64>,
    preview_zoom: Mutex<f64>,
    downloads: Mutex<HashMap<String, PathBuf>>,
    active_downloads: Mutex<HashMap<String, ActiveDownload>>,
    preview_token: Mutex<Option<String>>,
    load_generation: AtomicU64,
    target_url: Mutex<String>,
}

fn generate_preview_token() -> String {
    let mut bytes = [0u8; 16];
    let filled = File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .is_ok();
    if !filled {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed) as u128;
        let mixed = now ^ (seq << 64) ^ ((std::process::id() as u128) << 32);
        bytes = mixed.to_le_bytes();
    }
    let mut hex = String::with_capacity(32);
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn is_allowed_in_app_url(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let lower = host.to_ascii_lowercase();
    if lower == "github.com" {
        let path = url.path();
        return path == "/login"
            || path.starts_with("/login/")
            || path == "/session"
            || path.starts_with("/sessions/");
    }
    lower == APP_HOST
        || lower.ends_with(".delynith.com")
        || lower.ends_with(".cloudflareaccess.com")
        || lower == "challenges.cloudflare.com"
        || lower == "accounts.google.com"
        || lower == "appleid.apple.com"
        || lower == "idmsa.apple.com"
        || lower == "login.microsoftonline.com"
        || lower == "login.live.com"
        || lower == "account.live.com"
        || lower.ends_with(".microsoft.com")
        || lower == "auth0.com"
        || lower.ends_with(".auth0.com")
        || lower == "okta.com"
        || lower.ends_with(".okta.com")
        || lower.ends_with(".duosecurity.com")
        || lower.ends_with(".onelogin.com")
}

fn is_http_or_https(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn is_allowed_external_scheme(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto")
}

fn is_offline_fallback_url(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

fn record_target_url(app: &AppHandle, url: &Url) {
    if url.scheme() == "https"
        && url
            .host_str()
            .map(|h| h.eq_ignore_ascii_case(APP_HOST))
            .unwrap_or(false)
    {
        let state = app.state::<AppState>();
        let mut guard = state
            .target_url
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        *guard = url.as_str().to_string();
    }
}

fn current_target_url(app: &AppHandle) -> Url {
    let state = app.state::<AppState>();
    let raw = state
        .target_url
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .clone();
    Url::parse(&raw)
        .ok()
        .filter(is_allowed_in_app_url)
        .unwrap_or_else(|| Url::parse(APP_HOME_URL).expect("valid start URL"))
}

fn cancel_load_watchdog(app: &AppHandle) {
    app.state::<AppState>()
        .load_generation
        .fetch_add(1, Ordering::SeqCst);
}

fn arm_load_watchdog(app: &AppHandle) {
    let generation = app
        .state::<AppState>()
        .load_generation
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(LOAD_WATCHDOG_TIMEOUT);
        let current = app_handle
            .state::<AppState>()
            .load_generation
            .load(Ordering::SeqCst);
        if current != generation {
            return;
        }
        if let Some(window) = app_handle.get_webview_window(MAIN_LABEL) {
            let already_fallback = window
                .url()
                .ok()
                .map(|u| is_offline_fallback_url(&u))
                .unwrap_or(false);
            if !already_fallback {
                if let Ok(fallback) = Url::parse(OFFLINE_FALLBACK_URL) {
                    let _ = window.navigate(fallback);
                }
            }
        }
    });
}

fn assert_trusted_caller(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != MAIN_LABEL {
        return Err("Untrusted window".into());
    }
    let current = window.url().map_err(|err| err.to_string())?;
    let host = current.host_str().unwrap_or("");
    if current.scheme() == "https" && host.eq_ignore_ascii_case(APP_HOST) {
        Ok(())
    } else {
        Err("Untrusted origin".into())
    }
}

fn clear_main_badge(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.set_badge_count(None);
    }
}

fn show_and_focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn handle_download_event(app: &AppHandle, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            cancel_load_watchdog(app);
            if let Ok(downloads_dir) = app.path().download_dir() {
                let _ = std::fs::create_dir_all(&downloads_dir);
                let target = unique_download_path(&downloads_dir, destination);
                *destination = target.clone();
                let state = app.state::<AppState>();
                let mut map = state
                    .downloads
                    .lock()
                    .unwrap_or_else(|err| err.into_inner());
                map.insert(url.to_string(), target);
            }
            true
        }
        DownloadEvent::Finished { url, path, success } => {
            let tracked = {
                let state = app.state::<AppState>();
                let mut map = state
                    .downloads
                    .lock()
                    .unwrap_or_else(|err| err.into_inner());
                map.remove(url.as_str())
            };
            let saved_path = path.or(tracked);
            let file_name = saved_path
                .as_deref()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .unwrap_or("File");
            if success {
                let _ = app
                    .notification()
                    .builder()
                    .title("Download complete")
                    .body(file_name)
                    .show();
            } else {
                let _ = app
                    .notification()
                    .builder()
                    .title("Download failed")
                    .body(file_name)
                    .show();
            }
            true
        }
        _ => true,
    }
}

fn compute_preview_geometry(app: &AppHandle) -> (f64, f64, Option<(f64, f64)>) {
    let default_w = 1040.0;
    let default_h = 740.0;
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return (default_w, default_h, None);
    };
    let scale = main.scale_factor().unwrap_or(1.0).max(0.5);
    let Ok(size) = main.outer_size() else {
        return (default_w, default_h, None);
    };
    let main_w = size.width as f64 / scale;
    let main_h = size.height as f64 / scale;
    let width = (main_w * 0.82).clamp(760.0, 1240.0);
    let height = (main_h * 0.86).clamp(560.0, 920.0);
    let pos = main.outer_position().ok().map(|p| {
        let main_x = p.x as f64 / scale;
        let main_y = p.y as f64 / scale;
        let x = main_x + ((main_w - width) * 0.5);
        let y = main_y + ((main_h - height) * 0.5);
        (x.max(24.0), y.max(48.0))
    });
    (width, height, pos)
}

#[cfg(target_os = "macos")]
fn enable_trackpad_magnification(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        let wk_webview = webview.inner() as *mut objc2::runtime::AnyObject;
        if !wk_webview.is_null() {
            let _: () = objc2::msg_send![wk_webview, setAllowsMagnification: true];
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn enable_trackpad_magnification(_window: &WebviewWindow) {}

#[cfg(target_os = "macos")]
fn reset_trackpad_magnification(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        let wk_webview = webview.inner() as *mut objc2::runtime::AnyObject;
        if !wk_webview.is_null() {
            let _: () = objc2::msg_send![wk_webview, setMagnification: 1.0_f64];
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn reset_trackpad_magnification(_window: &WebviewWindow) {}

fn open_preview_window(app: &AppHandle, target: Url) -> Result<(), String> {
    if !is_http_or_https(&target) {
        return Err("Preview supports only http and https URLs".into());
    }

    let title = target
        .host_str()
        .map(|host| format!("{host} — Atelier Preview"))
        .unwrap_or_else(|| "Atelier Preview".to_string());

    if let Some(existing) = app.get_webview_window(PREVIEW_LABEL) {
        let _ = existing.set_title(&title);
        let _ = existing.navigate(target);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let token = generate_preview_token();
    {
        let state = app.state::<AppState>();
        let mut guard = state
            .preview_token
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        *guard = Some(token.clone());
        let mut zoom_guard = state
            .preview_zoom
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        *zoom_guard = 1.0;
    }
    let init_script = PREVIEW_SCRIPT.replace("__ATELIER_PREVIEW_TOKEN__", &token);

    let (width, height, pos) = compute_preview_geometry(app);
    let app_nav = app.clone();
    let app_new = app.clone();
    let app_dl = app.clone();
    let app_close = app.clone();

    let mut builder = WebviewWindowBuilder::new(app, PREVIEW_LABEL, WebviewUrl::External(target))
        .title(&title)
        .inner_size(width, height)
        .min_inner_size(560.0, 420.0)
        .background_color(Color(0x17, 0x14, 0x11, 0xff))
        .initialization_script(&init_script)
        .on_navigation(move |url| {
            let scheme = url.scheme();
            if matches!(scheme, "http" | "https" | "about" | "data" | "blob") {
                return true;
            }
            if scheme == "mailto" {
                let _ = app_nav.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .on_page_load(|window, payload| {
            let url = payload.url();
            if is_http_or_https(url) {
                if let Some(host) = url.host_str() {
                    let _ = window.set_title(&format!("{host} — Atelier Preview"));
                }
            }
        })
        .on_new_window(move |url, _features| {
            if is_http_or_https(&url) {
                let app_deferred = app_new.clone();
                let target_url = url.clone();
                let _ = app_new.run_on_main_thread(move || {
                    if let Some(preview) = app_deferred.get_webview_window(PREVIEW_LABEL) {
                        if let Some(host) = target_url.host_str() {
                            let _ = preview.set_title(&format!("{host} — Atelier Preview"));
                        }
                        let _ = preview.navigate(target_url);
                    }
                });
            } else if url.scheme() == "mailto" {
                let _ = app_new.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_webview, event| handle_download_event(&app_dl, event));

    if let Some((x, y)) = pos {
        builder = builder.position(x, y);
    } else {
        builder = builder.center();
    }

    let preview = builder.build().map_err(|err| err.to_string())?;
    enable_trackpad_magnification(&preview);
    let _ = preview.set_size(LogicalSize::new(width, height));
    if let Some((x, y)) = pos {
        let _ = preview.set_position(LogicalPosition::new(x, y));
    }

    preview.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let state = app_close.state::<AppState>();
            let mut guard = state
                .preview_token
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            *guard = None;
            let mut zoom_guard = state
                .preview_zoom
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            *zoom_guard = 1.0;
            show_and_focus_main(&app_close);
        }
    });

    let _ = preview.show();
    let _ = preview.set_focus();
    Ok(())
}

fn expand_preview_to_browser(app: &AppHandle) -> Result<(), String> {
    let Some(preview) = app.get_webview_window(PREVIEW_LABEL) else {
        return Ok(());
    };
    let current = preview.url().map_err(|err| err.to_string())?;
    if !is_allowed_external_scheme(&current) {
        return Err("Blocked URL scheme".into());
    }
    app.opener()
        .open_url(current.as_str(), None::<&str>)
        .map_err(|err| err.to_string())?;
    let _ = preview.close();
    Ok(())
}

#[tauri::command]
fn set_badge_count(window: WebviewWindow, count: Option<i64>) -> Result<(), String> {
    assert_trusted_caller(&window)?;
    let clamped = count.filter(|value| *value > 0);
    window.set_badge_count(clamped).map_err(|err| err.to_string())
}

#[tauri::command]
fn show_notification(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    body: String,
) -> Result<(), String> {
    assert_trusted_caller(&window)?;
    let clean_title = if title.trim().is_empty() {
        "Atelier".to_string()
    } else {
        title
    };
    let mut builder = app.notification().builder().title(clean_title);
    if !body.trim().is_empty() {
        builder = builder.body(body);
    }
    builder.show().map_err(|err| err.to_string())
}

#[tauri::command]
fn open_external(app: AppHandle, window: WebviewWindow, url: String) -> Result<(), String> {
    assert_trusted_caller(&window)?;
    let parsed = Url::parse(&url).map_err(|err| err.to_string())?;
    if !is_allowed_external_scheme(&parsed) {
        return Err("Blocked URL scheme".into());
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn open_preview(app: AppHandle, window: WebviewWindow, url: String) -> Result<(), String> {
    assert_trusted_caller(&window)?;
    let parsed = Url::parse(&url).map_err(|err| err.to_string())?;
    if parsed.scheme() == "mailto" {
        return app
            .opener()
            .open_url(parsed.as_str(), None::<&str>)
            .map_err(|err| err.to_string());
    }
    open_preview_window(&app, parsed)
}

#[tauri::command]
fn preview_action(
    app: AppHandle,
    window: WebviewWindow,
    action: String,
    token: String,
) -> Result<(), String> {
    if window.label() != PREVIEW_LABEL {
        return Err("Untrusted window".into());
    }
    let matches_token = {
        let state = app.state::<AppState>();
        let guard = state
            .preview_token
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        guard.as_deref() == Some(token.as_str())
    };
    if !matches_token {
        return Err("Invalid preview token".into());
    }
    match action.as_str() {
        "close" => {
            let _ = window.close();
            show_and_focus_main(&app);
            Ok(())
        }
        "open_browser" => expand_preview_to_browser(&app),
        _ => Err("Unknown preview action".into()),
    }
}

fn sanitize_download_name(raw: &str) -> String {
    let last_segment = raw
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let cleaned: String = last_segment
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | '\0' | ':'))
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "download".to_string()
    } else {
        trimmed.chars().take(200).collect()
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    fn val(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let filtered: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if filtered.is_empty() {
        return Ok(Vec::new());
    }
    if filtered.len() % 4 != 0 {
        return Err("Invalid base64 length".into());
    }
    let mut out = Vec::with_capacity((filtered.len() / 4) * 3);
    for chunk in filtered.chunks_exact(4) {
        let a = val(chunk[0]).ok_or_else(|| "Invalid base64 data".to_string())?;
        let b = val(chunk[1]).ok_or_else(|| "Invalid base64 data".to_string())?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2]).ok_or_else(|| "Invalid base64 data".to_string())?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3]).ok_or_else(|| "Invalid base64 data".to_string())?;
                out.push((c << 6) | d);
            }
        } else if chunk[3] != b'=' {
            return Err("Invalid base64 padding".into());
        }
    }
    Ok(out)
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(value) = u8::from_str_radix(hex_str, 16) {
                    out.push(value);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn filename_from_content_disposition(headers: &str) -> Option<String> {
    let mut result = None;
    for line in headers.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.starts_with("content-disposition:") {
            continue;
        }
        let value = line.split_once(':').map(|(_, v)| v.trim()).unwrap_or("");
        for part in value.split(';').skip(1) {
            let trimmed = part.trim();
            let trimmed_lower = trimmed.to_ascii_lowercase();
            if let Some(rest) = trimmed_lower.strip_prefix("filename*=") {
                let raw_val = &trimmed[trimmed.len() - rest.len()..];
                let unquoted = raw_val.trim().trim_matches('"');
                let encoded = unquoted
                    .split_once("''")
                    .map(|(_, right)| right)
                    .unwrap_or(unquoted);
                let decoded = percent_decode_utf8(encoded);
                if !decoded.trim().is_empty() {
                    return Some(decoded);
                }
            } else if let Some(rest) = trimmed_lower.strip_prefix("filename=") {
                let raw_val = &trimmed[trimmed.len() - rest.len()..];
                let unquoted = raw_val.trim().trim_matches('"');
                if !unquoted.trim().is_empty() {
                    result = Some(unquoted.to_string());
                }
            }
        }
    }
    result
}

fn notify_download_result(app: &AppHandle, file_name: &str, success: bool) {
    let title = if success {
        "Download complete"
    } else {
        "Download failed"
    };
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(file_name)
        .show();
}

#[tauri::command]
fn begin_download(
    app: AppHandle,
    window: WebviewWindow,
    file_name: String,
) -> Result<String, String> {
    assert_trusted_caller(&window)?;
    let downloads_dir = app.path().download_dir().map_err(|err| err.to_string())?;
    std::fs::create_dir_all(&downloads_dir).map_err(|err| err.to_string())?;
    let suggested_name = sanitize_download_name(&file_name);
    let id = generate_preview_token();
    let temp_path = downloads_dir.join(format!(".atelier-download-{id}.part"));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .map_err(|err| err.to_string())?;
    let state = app.state::<AppState>();
    let mut active = state
        .active_downloads
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    if active.len() >= MAX_CONCURRENT_BRIDGE_DOWNLOADS {
        drop(file);
        let _ = std::fs::remove_file(&temp_path);
        return Err("Too many concurrent downloads".into());
    }
    active.insert(
        id.clone(),
        ActiveDownload {
            file,
            temp_path,
            suggested_name,
            bytes_written: 0,
        },
    );
    Ok(id)
}

#[tauri::command]
fn append_download_chunk(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    chunk_base64: String,
) -> Result<(), String> {
    assert_trusted_caller(&window)?;
    let bytes = decode_base64(&chunk_base64)?;
    let state = app.state::<AppState>();
    let mut active = state
        .active_downloads
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let Some(entry) = active.get_mut(&id) else {
        return Err("Unknown download".into());
    };
    let next_total = entry.bytes_written.saturating_add(bytes.len() as u64);
    if next_total > MAX_BRIDGE_DOWNLOAD_BYTES {
        return Err("Download exceeds size limit".into());
    }
    entry
        .file
        .write_all(&bytes)
        .map_err(|err| err.to_string())?;
    entry.bytes_written = next_total;
    Ok(())
}

#[tauri::command]
fn finish_download(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    cancel: bool,
) -> Result<String, String> {
    assert_trusted_caller(&window)?;
    let entry = {
        let state = app.state::<AppState>();
        let mut active = state
            .active_downloads
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        active.remove(&id)
    };
    let Some(mut entry) = entry else {
        return if cancel {
            Ok(String::new())
        } else {
            Err("Unknown download".into())
        };
    };
    let flush_result = entry.file.flush();
    drop(entry.file);
    if cancel || flush_result.is_err() {
        let _ = std::fs::remove_file(&entry.temp_path);
        if let Err(err) = flush_result {
            notify_download_result(&app, &entry.suggested_name, false);
            return Err(err.to_string());
        }
        return Ok(String::new());
    }
    let downloads_dir = app.path().download_dir().map_err(|err| err.to_string())?;
    let _ = std::fs::create_dir_all(&downloads_dir);
    let final_path = unique_download_path(&downloads_dir, Path::new(&entry.suggested_name));
    if let Err(err) = std::fs::rename(&entry.temp_path, &final_path) {
        let _ = std::fs::remove_file(&entry.temp_path);
        notify_download_result(&app, &entry.suggested_name, false);
        return Err(err.to_string());
    }
    let saved_name = final_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&entry.suggested_name)
        .to_string();
    notify_download_result(&app, &saved_name, true);
    Ok(saved_name)
}

#[tauri::command]
fn download_url(
    app: AppHandle,
    window: WebviewWindow,
    url: String,
    file_name: Option<String>,
) -> Result<String, String> {
    assert_trusted_caller(&window)?;
    let parsed = Url::parse(&url).map_err(|err| err.to_string())?;
    if !is_http_or_https(&parsed) {
        return Err("Download supports only http and https URLs".into());
    }
    let downloads_dir = app.path().download_dir().map_err(|err| err.to_string())?;
    std::fs::create_dir_all(&downloads_dir).map_err(|err| err.to_string())?;

    let token = generate_preview_token();
    let temp_path = downloads_dir.join(format!(".atelier-download-{token}.part"));
    let headers_path = downloads_dir.join(format!(".atelier-download-{token}.hdr"));
    let url_fallback = parsed
        .path_segments()
        .and_then(|mut s| s.next_back())
        .filter(|s| !s.is_empty())
        .map(percent_decode_utf8);
    let requested_name = file_name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let app_handle = app.clone();
    let target_url = parsed.to_string();

    std::thread::spawn(move || {
        let status = Command::new("/usr/bin/curl")
            .args([
                "--proto",
                "=http,https",
                "--proto-redir",
                "=http,https",
                "-fsSL",
                "--max-redirs",
                "5",
                "--connect-timeout",
                "20",
                "--dump-header",
            ])
            .arg(&headers_path)
            .arg("--output")
            .arg(&temp_path)
            .arg("--")
            .arg(&target_url)
            .status();

        let header_name = std::fs::read_to_string(&headers_path)
            .ok()
            .and_then(|raw| filename_from_content_disposition(&raw));
        let _ = std::fs::remove_file(&headers_path);

        let suggested = sanitize_download_name(
            requested_name
                .as_deref()
                .or(header_name.as_deref())
                .or(url_fallback.as_deref())
                .unwrap_or("download"),
        );

        let succeeded = matches!(status, Ok(exit) if exit.success());
        if !succeeded {
            let _ = std::fs::remove_file(&temp_path);
            notify_download_result(&app_handle, &suggested, false);
            return;
        }

        let final_path = unique_download_path(&downloads_dir, Path::new(&suggested));
        if std::fs::rename(&temp_path, &final_path).is_err() {
            let _ = std::fs::remove_file(&temp_path);
            notify_download_result(&app_handle, &suggested, false);
            return;
        }

        let saved_name = final_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&suggested);
        notify_download_result(&app_handle, saved_name, true);
    });

    Ok("started".to_string())
}

fn unique_download_path(dir: &Path, suggested: &Path) -> PathBuf {
    let raw_name = suggested
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    let sanitized = sanitize_download_name(raw_name);
    let file_name = sanitized.as_str();
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("download");
    let ext = Path::new(file_name)
        .extension()
        .and_then(|value| value.to_str());
    for index in 1..=999 {
        let numbered = match ext {
            Some(ext) if !ext.is_empty() => format!("{stem} ({index}).{ext}"),
            _ => format!("{stem} ({index})"),
        };
        let next = dir.join(numbered);
        if !next.exists() {
            return next;
        }
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let fallback = match ext {
        Some(ext) if !ext.is_empty() => format!("{stem}-{stamp}.{ext}"),
        _ => format!("{stem}-{stamp}"),
    };
    dir.join(fallback)
}

fn map_deep_link_to_web_url(raw: &Url) -> Option<Url> {
    if !raw.scheme().eq_ignore_ascii_case("atelier") {
        return None;
    }
    let host = raw.host_str().unwrap_or("");
    let path = raw.path().trim_start_matches('/');
    if path
        .split('/')
        .any(|segment| segment == ".." || segment == "%2e%2e" || segment == "%2E%2E")
    {
        return None;
    }
    let query = raw.query().map(|q| format!("?{q}")).unwrap_or_default();
    let fragment = raw.fragment().map(|f| format!("#{f}")).unwrap_or_default();
    let combined = if host.is_empty() {
        if path.is_empty() {
            format!("{APP_HOME_URL}{query}{fragment}")
        } else {
            format!("{APP_ORIGIN}/app/{path}{query}{fragment}")
        }
    } else if host.eq_ignore_ascii_case("app") {
        if path.is_empty() {
            format!("{APP_HOME_URL}{query}{fragment}")
        } else {
            format!("{APP_ORIGIN}/app/{path}{query}{fragment}")
        }
    } else if path.is_empty() {
        format!("{APP_ORIGIN}/app/{host}{query}{fragment}")
    } else {
        format!("{APP_ORIGIN}/app/{host}/{path}{query}{fragment}")
    };
    let parsed = Url::parse(&combined).ok()?;
    let valid_host = parsed
        .host_str()
        .map(|h| h.eq_ignore_ascii_case(APP_HOST))
        .unwrap_or(false);
    let valid_path = parsed.path() == "/app" || parsed.path().starts_with("/app/");
    if parsed.scheme() == "https" && valid_host && valid_path {
        Some(parsed)
    } else {
        None
    }
}

fn apply_zoom(app: &AppHandle, delta: Option<f64>) {
    let state = app.state::<AppState>();
    if let Some(preview) = app.get_webview_window(PREVIEW_LABEL) {
        if preview.is_focused().unwrap_or(false) {
            let next_zoom = {
                let mut guard = state
                    .preview_zoom
                    .lock()
                    .unwrap_or_else(|err| err.into_inner());
                let updated = match delta {
                    Some(step) => (*guard + step).clamp(ZOOM_MIN, ZOOM_MAX),
                    None => 1.0,
                };
                *guard = (updated * 100.0).round() / 100.0;
                *guard
            };
            let _ = preview.set_zoom(next_zoom);
            if delta.is_none() {
                reset_trackpad_magnification(&preview);
            }
            return;
        }
    }
    let next_zoom = {
        let mut guard = state.zoom.lock().unwrap_or_else(|err| err.into_inner());
        let updated = match delta {
            Some(step) => (*guard + step).clamp(ZOOM_MIN, ZOOM_MAX),
            None => 1.0,
        };
        *guard = (updated * 100.0).round() / 100.0;
        *guard
    };
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.set_zoom(next_zoom);
        if delta.is_none() {
            reset_trackpad_magnification(&window);
        }
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let reload_item = MenuItemBuilder::with_id("reload", "Reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let home_item = MenuItemBuilder::with_id("home", "Home")
        .accelerator("CmdOrCtrl+Shift+H")
        .build(app)?;
    let open_browser_item = MenuItemBuilder::with_id("open-in-browser", "Open in Browser")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let zoom_in_item = MenuItemBuilder::with_id("zoom-in", "Zoom In")
        .accelerator("CmdOrCtrl+=")
        .build(app)?;
    let zoom_out_item = MenuItemBuilder::with_id("zoom-out", "Zoom Out")
        .accelerator("CmdOrCtrl+-")
        .build(app)?;
    let zoom_reset_item = MenuItemBuilder::with_id("zoom-reset", "Actual Size")
        .accelerator("CmdOrCtrl+0")
        .build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Quit Atelier")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let app_submenu = SubmenuBuilder::new(app, "Atelier")
        .about(None)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit_item)
        .build()?;

    let edit_submenu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view_submenu = SubmenuBuilder::new(app, "View")
        .item(&reload_item)
        .item(&home_item)
        .item(&open_browser_item)
        .separator()
        .item(&zoom_in_item)
        .item(&zoom_out_item)
        .item(&zoom_reset_item)
        .separator()
        .fullscreen()
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some("Close Window"))?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_submenu, &edit_submenu, &view_submenu, &window_submenu])
        .build()
}

pub fn run() {
    let app = tauri::Builder::default()
        .manage(AppState {
            exit_requested: AtomicBool::new(false),
            zoom: Mutex::new(1.0),
            preview_zoom: Mutex::new(1.0),
            downloads: Mutex::new(HashMap::new()),
            active_downloads: Mutex::new(HashMap::new()),
            preview_token: Mutex::new(None),
            load_generation: AtomicU64::new(0),
            target_url: Mutex::new(APP_HOME_URL.to_string()),
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&[PREVIEW_LABEL])
                .with_state_flags(
                    StateFlags::SIZE
                        | StateFlags::POSITION
                        | StateFlags::MAXIMIZED
                        | StateFlags::FULLSCREEN,
                )
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            set_badge_count,
            show_notification,
            open_external,
            open_preview,
            preview_action,
            begin_download,
            append_download_chunk,
            finish_download,
            download_url
        ])
        .setup(|app| {
            let menu = build_menu(app.handle())?;
            app.set_menu(menu)?;

            let app_handle_notif = app.handle().clone();
            let _ = app.notification().on_action(move |_action| {
                show_and_focus_main(&app_handle_notif);
            });

            let app_handle_nav = app.handle().clone();
            let app_handle_new = app.handle().clone();
            let app_handle_dl = app.handle().clone();
            let app_handle_load = app.handle().clone();

            let initial_deep_link = app
                .deep_link()
                .get_current()
                .ok()
                .flatten()
                .and_then(|urls| urls.into_iter().find_map(|u| map_deep_link_to_web_url(&u)));
            let start_url =
                initial_deep_link.unwrap_or_else(|| Url::parse(APP_HOME_URL).expect("valid start URL"));
            record_target_url(app.handle(), &start_url);

            let window = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::External(start_url))
                .title("Atelier")
                .inner_size(1360.0, 880.0)
                .min_inner_size(900.0, 600.0)
                .center()
                .background_color(Color(0x17, 0x14, 0x11, 0xff))
                .initialization_script(BRIDGE_SCRIPT)
                .on_navigation(move |url| {
                    let scheme = url.scheme();
                    if scheme == "about" || scheme == "data" || scheme == "blob" || scheme == "tauri" {
                        return true;
                    }
                    if url.host_str() == Some("tauri.localhost") {
                        return true;
                    }
                    if is_allowed_in_app_url(url) {
                        record_target_url(&app_handle_nav, url);
                        arm_load_watchdog(&app_handle_nav);
                        if let Some(host) = url.host_str() {
                            if !host.eq_ignore_ascii_case(APP_HOST) {
                                clear_main_badge(&app_handle_nav);
                            }
                        }
                        return true;
                    }
                    if is_http_or_https(url) {
                        let _ = open_preview_window(&app_handle_nav, url.clone());
                    } else if url.scheme() == "mailto" {
                        let _ = app_handle_nav.opener().open_url(url.as_str(), None::<&str>);
                    }
                    false
                })
                .on_page_load(move |window, payload| {
                    if is_offline_fallback_url(payload.url()) {
                        if matches!(payload.event(), PageLoadEvent::Finished) {
                            let target = current_target_url(&app_handle_load);
                            if let Ok(target_json) = serde_json::to_string(target.as_str()) {
                                let script = format!(
                                    "(() => {{\
                                        const target = {target_json};\
                                        const msg = document.querySelector('p');\
                                        if (msg) msg.textContent = 'Unable to reach Atelier. Check your connection and try again.';\
                                        const btn = document.querySelector('button');\
                                        if (btn) {{\
                                            btn.textContent = 'Retry';\
                                            btn.onclick = () => {{ window.location.href = target; }};\
                                        }}\
                                        if (!window.__atelierOfflineRetryBound) {{\
                                            window.__atelierOfflineRetryBound = true;\
                                            window.addEventListener('online', () => {{ window.location.href = target; }});\
                                        }}\
                                    }})();"
                                );
                                let _ = window.eval(&script);
                            }
                        }
                        return;
                    }
                    if payload.url().scheme() == "https" {
                        cancel_load_watchdog(&app_handle_load);
                    }
                })
                .on_new_window(move |url, _features| {
                    let on_auth_host = app_handle_new
                        .get_webview_window(MAIN_LABEL)
                        .and_then(|win| win.url().ok())
                        .and_then(|u| u.host_str().map(|h| !h.eq_ignore_ascii_case(APP_HOST)))
                        .unwrap_or(false);

                    if on_auth_host && is_allowed_in_app_url(&url) {
                        if let Some(main) = app_handle_new.get_webview_window(MAIN_LABEL) {
                            let _ = main.navigate(url);
                        }
                        return NewWindowResponse::Deny;
                    }

                    if is_http_or_https(&url) {
                        let _ = open_preview_window(&app_handle_new, url);
                    } else if url.scheme() == "mailto" {
                        let _ = app_handle_new.opener().open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .on_download(move |_webview, event| handle_download_event(&app_handle_dl, event))
                .build()?;

            enable_trackpad_magnification(&window);
            arm_load_watchdog(app.handle());

            let window_handle = window.clone();
            let app_handle_close = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let state = app_handle_close.state::<AppState>();
                    if !state.exit_requested.load(Ordering::SeqCst) {
                        api.prevent_close();
                        let _ = app_handle_close.save_window_state(
                            StateFlags::SIZE
                                | StateFlags::POSITION
                                | StateFlags::MAXIMIZED
                                | StateFlags::FULLSCREEN,
                        );
                        let _ = window_handle.hide();
                    }
                }
            });

            let app_handle_dl_open = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                show_and_focus_main(&app_handle_dl_open);
                if let Some(first) = event.urls().first() {
                    if let Some(target) = map_deep_link_to_web_url(first) {
                        record_target_url(&app_handle_dl_open, &target);
                        arm_load_watchdog(&app_handle_dl_open);
                        if let Some(main_window) = app_handle_dl_open.get_webview_window(MAIN_LABEL) {
                            let _ = main_window.navigate(target);
                        }
                    }
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "reload" => {
                if let Some(preview) = app.get_webview_window(PREVIEW_LABEL) {
                    if preview.is_focused().unwrap_or(false) {
                        let _ = preview.reload();
                        return;
                    }
                }
                clear_main_badge(app);
                if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                    let on_fallback = window
                        .url()
                        .ok()
                        .map(|u| is_offline_fallback_url(&u))
                        .unwrap_or(false);
                    arm_load_watchdog(app);
                    if on_fallback {
                        let _ = window.navigate(current_target_url(app));
                    } else {
                        let _ = window.reload();
                    }
                }
            }
            "home" => {
                clear_main_badge(app);
                if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                    if let Ok(home) = Url::parse(APP_HOME_URL) {
                        record_target_url(app, &home);
                        arm_load_watchdog(app);
                        let _ = window.navigate(home);
                    }
                }
            }
            "open-in-browser" => {
                if let Some(preview) = app.get_webview_window(PREVIEW_LABEL) {
                    if preview.is_focused().unwrap_or(false) {
                        let _ = expand_preview_to_browser(app);
                        return;
                    }
                }
                let target = app
                    .get_webview_window(MAIN_LABEL)
                    .and_then(|window| window.url().ok())
                    .filter(|url| is_allowed_external_scheme(url))
                    .map(|url| url.to_string())
                    .unwrap_or_else(|| APP_HOME_URL.to_string());
                let _ = app.opener().open_url(target, None::<&str>);
            }
            "zoom-in" => apply_zoom(app, Some(ZOOM_STEP)),
            "zoom-out" => apply_zoom(app, Some(-ZOOM_STEP)),
            "zoom-reset" => apply_zoom(app, None),
            "quit" => {
                app.state::<AppState>()
                    .exit_requested
                    .store(true, Ordering::SeqCst);
                let _ = app.save_window_state(
                    StateFlags::SIZE
                        | StateFlags::POSITION
                        | StateFlags::MAXIMIZED
                        | StateFlags::FULLSCREEN,
                );
                app.exit(0);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Atelier desktop");

    app.run(|app_handle, event| match event {
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                show_and_focus_main(app_handle);
            }
        }
        RunEvent::ExitRequested { .. } => {
            app_handle
                .state::<AppState>()
                .exit_requested
                .store(true, Ordering::SeqCst);
        }
        _ => {}
    });
}
