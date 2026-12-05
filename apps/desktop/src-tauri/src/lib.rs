use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
use url::Url;

const APP_ORIGIN: &str = "https://bots.delynith.com";
const APP_HOME_URL: &str = "https://bots.delynith.com/app";
const APP_HOST: &str = "bots.delynith.com";
const BRIDGE_SCRIPT: &str = include_str!("bridge.js");

const ZOOM_MIN: f64 = 0.7;
const ZOOM_MAX: f64 = 1.6;
const ZOOM_STEP: f64 = 0.1;

struct AppState {
    exit_requested: AtomicBool,
    zoom: Mutex<f64>,
}

fn is_allowed_in_app_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == APP_HOST
        || lower.ends_with(".delynith.com")
        || lower.ends_with(".cloudflareaccess.com")
        || lower == "accounts.google.com"
        || lower == "appleid.apple.com"
        || lower == "github.com"
        || lower == "login.microsoftonline.com"
        || lower == "login.live.com"
        || lower == "auth0.com"
        || lower.ends_with(".auth0.com")
        || lower == "okta.com"
        || lower.ends_with(".okta.com")
}

fn is_allowed_external_scheme(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto")
}

fn assert_trusted_caller(window: &WebviewWindow) -> Result<(), String> {
    let current = window.url().map_err(|err| err.to_string())?;
    let host = current.host_str().unwrap_or("");
    if current.scheme() == "https" && host.eq_ignore_ascii_case(APP_HOST) {
        Ok(())
    } else {
        Err("Untrusted origin".into())
    }
}

#[tauri::command]
fn set_badge_count(window: WebviewWindow, count: Option<i64>) -> Result<(), String> {
    assert_trusted_caller(&window)?;
    let clamped = count.filter(|value| *value > 0);
    window.set_badge_count(clamped).map_err(|err| err.to_string())
}

#[tauri::command]
fn show_notification(app: AppHandle, window: WebviewWindow, title: String, body: String) -> Result<(), String> {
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

fn unique_download_path(dir: &Path, suggested: &Path) -> PathBuf {
    let file_name = suggested
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("download");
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
    candidate
}

fn map_deep_link_to_web_url(raw: &Url) -> Option<Url> {
    if !raw.scheme().eq_ignore_ascii_case("atelier") {
        return None;
    }
    let host = raw.host_str().unwrap_or("");
    let path = raw.path().trim_start_matches('/');
    let query = raw.query().map(|q| format!("?{q}")).unwrap_or_default();
    let combined = if host.is_empty() {
        format!("{APP_HOME_URL}{query}")
    } else if host.eq_ignore_ascii_case("app") {
        if path.is_empty() {
            format!("{APP_HOME_URL}{query}")
        } else {
            format!("{APP_ORIGIN}/app/{path}{query}")
        }
    } else if path.is_empty() {
        format!("{APP_ORIGIN}/app/{host}{query}")
    } else {
        format!("{APP_ORIGIN}/app/{host}/{path}{query}")
    };
    Url::parse(&combined).ok()
}

fn show_and_focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn apply_zoom(app: &AppHandle, delta: Option<f64>) {
    let state = app.state::<AppState>();
    let next_zoom = {
        let mut guard = state.zoom.lock().unwrap_or_else(|err| err.into_inner());
        let updated = match delta {
            Some(step) => (*guard + step).clamp(ZOOM_MIN, ZOOM_MAX),
            None => 1.0,
        };
        *guard = (updated * 100.0).round() / 100.0;
        *guard
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_zoom(next_zoom);
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let reload_item = MenuItemBuilder::with_id("reload", "Reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let home_item = MenuItemBuilder::with_id("home", "Home")
        .accelerator("CmdOrCtrl+Shift+H")
        .build(app)?;
    let open_browser_item = MenuItemBuilder::with_id("open-in-browser", "Open in Browser").build(app)?;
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
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            set_badge_count,
            show_notification,
            open_external
        ])
        .setup(|app| {
            let menu = build_menu(app.handle())?;
            app.set_menu(menu)?;

            let app_handle_nav = app.handle().clone();
            let app_handle_new = app.handle().clone();
            let app_handle_dl = app.handle().clone();

            let start_url = Url::parse(APP_HOME_URL).expect("valid start URL");

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start_url))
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
                    if let Some(host) = url.host_str() {
                        if is_allowed_in_app_host(host) || host == "tauri.localhost" {
                            return true;
                        }
                    }
                    if is_allowed_external_scheme(url) {
                        let _ = app_handle_nav.opener().open_url(url.as_str(), None::<&str>);
                    }
                    false
                })
                .on_new_window(move |url, _features| {
                    if is_allowed_external_scheme(&url) {
                        let _ = app_handle_new.opener().open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .on_download(move |_webview, event| {
                    match event {
                        DownloadEvent::Requested { destination, .. } => {
                            if let Ok(downloads_dir) = app_handle_dl.path().download_dir() {
                                *destination = unique_download_path(&downloads_dir, destination);
                            }
                            true
                        }
                        DownloadEvent::Finished { path, success, .. } => {
                            if success {
                                if let Some(saved_path) = path {
                                    if let Some(file_name) = saved_path.file_name().and_then(|n| n.to_str()) {
                                        let _ = app_handle_dl
                                            .notification()
                                            .builder()
                                            .title("Download complete")
                                            .body(file_name)
                                            .show();
                                    }
                                }
                            }
                            true
                        }
                        _ => true,
                    }
                })
                .build()?;

            let window_handle = window.clone();
            let app_handle_close = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let state = app_handle_close.state::<AppState>();
                    if !state.exit_requested.load(Ordering::SeqCst) {
                        api.prevent_close();
                        let _ = app_handle_close.save_window_state(
                            StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN,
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
                        if let Some(main_window) = app_handle_dl_open.get_webview_window("main") {
                            let _ = main_window.navigate(target);
                        }
                    }
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "reload" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.reload();
                }
            }
            "home" => {
                if let Some(window) = app.get_webview_window("main") {
                    if let Ok(home) = Url::parse(APP_HOME_URL) {
                        let _ = window.navigate(home);
                    }
                }
            }
            "open-in-browser" => {
                let target = app
                    .get_webview_window("main")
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
                    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN,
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
