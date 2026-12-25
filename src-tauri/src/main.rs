#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod panel;

use remotemouse_core::host::{Host, Snapshot};
use remotemouse_core::input::{Input, NativeDriver};
use remotemouse_core::server;
use remotemouse_core::store::Store;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

type Shared<'a> = State<'a, Arc<Host>>;

/// Passed by the login item, so that starting up with the computer is silent.
const BACKGROUND: &str = "--background";

#[tauri::command]
fn snapshot(host: Shared) -> Snapshot {
    host.snapshot()
}

#[tauri::command]
fn set_paused(host: Shared, paused: bool) {
    host.set_paused(paused);
}

#[tauri::command]
fn forget_device(host: Shared, id: String) {
    host.forget(&id);
}

#[tauri::command]
fn set_forget_after_days(host: Shared, days: Option<u32>) {
    host.set_forget_after_days(days);
}

#[tauri::command]
fn renew_codes(host: Shared) {
    host.renew_codes();
}

#[tauri::command]
fn set_interface(host: Shared, name: Option<String>) {
    host.set_interface(name);
}

#[tauri::command]
fn autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    }
    .map_err(|e| e.to_string())
}

/// Open the settings page where macOS keeps the permission this app needs.
#[tauri::command]
fn open_permission_settings() {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn();
}

#[tauri::command]
fn hide(app: AppHandle) {
    panel::hide(&app);
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        // Must come first, so that a second launch stops before doing anything.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            panel::show(app, None);
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![BACKGROUND]),
        ))
        .manage(panel::Anchor::default())
        .invoke_handler(tauri::generate_handler![
            snapshot,
            set_paused,
            forget_device,
            set_forget_after_days,
            renew_codes,
            set_interface,
            autostart,
            set_autostart,
            open_permission_settings,
            hide,
            quit
        ])
        .setup(|app| {
            // A menu bar app: no Dock icon, no app switcher entry.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let settings = app
                .path()
                .app_config_dir()
                .ok()
                .map(|dir| dir.join("settings.json"));
            let host = Arc::new(Host::new(
                Input::start(NativeDriver::connect),
                Store::open(settings),
            ));
            app.manage(host.clone());

            tauri::async_runtime::spawn(server::run(host.clone(), server::DEFAULT_PORT));

            let handle = app.handle().clone();
            let mut changes = host.watch();
            tauri::async_runtime::spawn(async move {
                while changes.changed().await.is_ok() {
                    let _ = handle.emit("changed", ());
                }
            });

            build_tray(app.handle())?;

            // Someone who just opened the app is looking for it. Do not make
            // them guess that it lives in the tray.
            if !std::env::args().any(|arg| arg == BACKGROUND) {
                panel::show(app.handle(), None);
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Focused(false) => panel::lost_focus(window.app_handle()),
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                panel::hide(window.app_handle());
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("starting the app");
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    // Linux trays only offer a menu, so everything must be reachable from it.
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "show", "Show RemoteMouse", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let tray =
        TrayIconBuilder::new().icon_templated(tauri::include_image!("icons/tray-template.png"));
    #[cfg(not(target_os = "macos"))]
    let tray = TrayIconBuilder::new().icon(tauri::include_image!("icons/tray.png"));

    tray.tooltip("RemoteMouse")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => panel::show(app, None),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Pressing and releasing are separate events; act on one of them.
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                panel::toggle(tray.app_handle(), rect);
            }
        })
        .build(app)?;
    Ok(())
}
