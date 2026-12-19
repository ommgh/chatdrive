//! Chat Drive desktop: a Tauri shell around the Expo web build, plus tray, global quick-send
//! hotkey, single instance, window state, and saving files to disk.
//! The JS side is apps/app/src/platform/desktop.ts (through `window.__TAURI__`).

mod auth;
mod db;
mod files;
mod shortcut;
mod tray;
#[cfg(target_os = "linux")]
mod webkit;
mod windows;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, Runtime, WebviewWindow, WindowEvent};
use tauri_plugin_window_state::StateFlags;

/// Set once the tray icon exists. Without a tray, closing the main window quits the app instead
/// of hiding it (otherwise there would be no way back).
static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn show_main_window<R: Runtime>(app: AppHandle<R>) {
  windows::show_main(&app);
}

#[tauri::command]
fn show_quick_send<R: Runtime>(app: AppHandle<R>) {
  windows::show_quick_send(&app);
}

#[tauri::command]
fn hide_quick_send<R: Runtime>(app: AppHandle<R>) {
  windows::hide_quick_send(&app);
}

/// Hides the calling window (the main window goes to the tray; quick-send just hides).
#[tauri::command]
fn hide_window<R: Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
  if window.label() == windows::MAIN && !TRAY_AVAILABLE.load(Ordering::Relaxed) {
    return window.minimize().map_err(|e| e.to_string());
  }
  window.hide().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(target_os = "linux")]
  webkit::set_process_env();

  tauri::Builder::default()
    // Must be the first plugin. A second launch (e.g. a compositor binding running
    // `chatdrive --quick-send`) forwards its argv here and exits.
    .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
      windows::handle_args(app, &args);
    }))
    .plugin(
      tauri_plugin_log::Builder::default()
        .level(if cfg!(debug_assertions) { log::LevelFilter::Info } else { log::LevelFilter::Warn })
        .build(),
    )
    .plugin(
      tauri_plugin_window_state::Builder::default()
        // Visibility is ours to decide (tray / --quick-send), not restored from last run.
        .with_state_flags(StateFlags::all() - StateFlags::VISIBLE)
        .with_denylist(&[windows::QUICK_SEND])
        .build(),
    )
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .manage(shortcut::QuickSendShortcut::default())
    .manage(db::LocalDbs::default())
    .invoke_handler(tauri::generate_handler![
      auth::auth_fetch,
      db::db_open,
      db::db_close,
      db::db_exec,
      db::db_run,
      db::db_all,
      files::save_url_to_file,
      files::open_url_with_system,
      files::reveal_in_folder,
      files::open_external,
      shortcut::set_quick_send_shortcut,
      shortcut::get_quick_send_shortcut,
      show_main_window,
      show_quick_send,
      hide_quick_send,
      hide_window,
    ])
    .setup(|app| {
      #[cfg(target_os = "linux")]
      if let Some(main) = app.get_webview_window(windows::MAIN) {
        webkit::enable_storage_features(&main);
      }

      match tray::create(app) {
        Ok(()) => TRAY_AVAILABLE.store(true, Ordering::Relaxed),
        Err(e) => log::warn!("tray icon unavailable, closing the window will quit: {e}"),
      }

      shortcut::set(app.handle(), Some(shortcut::DEFAULT_QUICK_SEND_SHORTCUT));

      // The main window is declared hidden in tauri.conf.json; show it unless this launch only
      // asked for quick send (it still loads in the background so sync keeps running).
      let args: Vec<String> = std::env::args().collect();
      windows::handle_args(app.handle(), &args);
      Ok(())
    })
    .on_window_event(|window, event| {
      if let WindowEvent::CloseRequested { api, .. } = event {
        match window.label() {
          windows::QUICK_SEND => {
            api.prevent_close();
            let _ = window.hide();
          }
          windows::MAIN if TRAY_AVAILABLE.load(Ordering::Relaxed) => {
            api.prevent_close();
            let _ = window.hide();
          }
          _ => {
            // No tray: closing the main window quits.
            window.app_handle().exit(0);
          }
        }
      }
    })
    .run(tauri::generate_context!())
    .expect("error while running Chat Drive");
}
