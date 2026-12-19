//! The two windows: `main` (declared in tauri.conf.json) and `quick-send` (created on demand).

use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const MAIN: &str = "main";
pub const QUICK_SEND: &str = "quick-send";

/// Route of the quick-send screen in the Expo app. In dev this resolves to
/// http://localhost:8081/quick-send; in a build to tauri://localhost/quick-send, which Tauri's
/// asset resolver serves as index.html (no `quick-send.html` exists with `web.output: "single"`),
/// and Expo Router then renders the route from `location.pathname`.
const QUICK_SEND_ROUTE: &str = "quick-send";

/// Emitted to the quick-send window every time it is shown (payload: null), so the UI can reset
/// and focus the composer.
pub const EVENT_QUICK_SEND_OPENED: &str = "quick-send-opened";

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
  if let Some(w) = app.get_webview_window(MAIN) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
  }
}

pub fn toggle_main<R: Runtime>(app: &AppHandle<R>) {
  if let Some(w) = app.get_webview_window(MAIN) {
    let visible = w.is_visible().unwrap_or(false);
    let focused = w.is_focused().unwrap_or(false);
    if visible && focused {
      let _ = w.hide();
    } else {
      show_main(app);
    }
  }
}

fn build_quick_send<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
  let window = WebviewWindowBuilder::new(app, QUICK_SEND, WebviewUrl::App(QUICK_SEND_ROUTE.into()))
    .title("Quick send")
    .inner_size(480.0, 360.0)
    // A fixed-size window: tiling compositors (Hyprland, Sway) float it instead of tiling it.
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .visible(false)
    .focused(true)
    // Let HTML5 drag-and-drop (with File objects) reach the page.
    .disable_drag_drop_handler()
    .build()?;
  #[cfg(target_os = "linux")]
  crate::webkit::enable_storage_features(&window);
  Ok(window)
}

/// Shows (creating it the first time) and focuses the quick-send window.
pub fn show_quick_send<R: Runtime>(app: &AppHandle<R>) {
  let window = match app.get_webview_window(QUICK_SEND) {
    Some(w) => w,
    None => match build_quick_send(app) {
      Ok(w) => w,
      Err(e) => {
        log::error!("could not create the quick-send window: {e}");
        return;
      }
    },
  };
  let _ = window.center();
  let _ = window.show();
  let _ = window.unminimize();
  let _ = window.set_focus();
  let _ = window.emit_to(QUICK_SEND, EVENT_QUICK_SEND_OPENED, ());
}

pub fn hide_quick_send<R: Runtime>(app: &AppHandle<R>) {
  if let Some(w) = app.get_webview_window(QUICK_SEND) {
    let _ = w.hide();
  }
}

pub fn toggle_quick_send<R: Runtime>(app: &AppHandle<R>) {
  match app.get_webview_window(QUICK_SEND) {
    Some(w) if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) => {
      let _ = w.hide();
    }
    _ => show_quick_send(app),
  }
}

/// Handles the command line of a (first or second) launch: `--quick-send` opens the quick-send
/// window, anything else brings the main window forward.
pub fn handle_args<R: Runtime>(app: &AppHandle<R>, args: &[String]) {
  if args.iter().any(|a| a == "--quick-send") {
    show_quick_send(app);
  } else {
    show_main(app);
  }
}
