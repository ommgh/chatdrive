//! Global quick-send hotkey.
//!
//! `tauri-plugin-global-shortcut` uses X11 key grabs on Linux. In a Wayland session (Hyprland,
//! Sway, GNOME, KDE) the grab goes to XWayland and only fires while an X11 window has focus, so
//! the hotkey effectively does not work, and the plugin cannot tell us (registration "succeeds").
//! We therefore report `likelyIneffective` on Wayland and document the compositor workaround:
//! bind the key in the compositor to run `chatdrive --quick-send`, which reaches the running
//! instance through tauri-plugin-single-instance. For Hyprland (~/.config/hypr/bindings.conf):
//!
//! ```text
//! bind = CTRL SHIFT, SPACE, exec, chatdrive --quick-send
//! ```

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::windows;

/// Default quick-send hotkey. `CommandOrControl` is Cmd on macOS and Ctrl elsewhere.
pub const DEFAULT_QUICK_SEND_SHORTCUT: &str = "CommandOrControl+Shift+Space";

#[derive(Default)]
pub struct ShortcutStateInner {
  current: Option<(String, Shortcut)>,
  last_error: Option<String>,
}

#[derive(Default)]
pub struct QuickSendShortcut(pub Mutex<ShortcutStateInner>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
  /// The accelerator currently registered, if any.
  pub shortcut: Option<String>,
  pub registered: bool,
  /// Registration error, if the last attempt failed.
  pub error: Option<String>,
  /// True on Linux under Wayland: the X11 grab will rarely fire. Bind the key in the compositor
  /// to `chatdrive --quick-send` instead.
  pub likely_ineffective: bool,
  /// The command a compositor binding should run.
  pub cli_command: String,
}

/// Linux in a Wayland session (where X11 grabs only see XWayland windows).
pub fn is_wayland_session() -> bool {
  cfg!(target_os = "linux")
    && (std::env::var_os("WAYLAND_DISPLAY").is_some()
      || std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v.eq_ignore_ascii_case("wayland")))
}

fn status(inner: &ShortcutStateInner) -> ShortcutStatus {
  ShortcutStatus {
    shortcut: inner.current.as_ref().map(|(s, _)| s.clone()),
    registered: inner.current.is_some(),
    error: inner.last_error.clone(),
    likely_ineffective: is_wayland_session(),
    cli_command: "chatdrive --quick-send".into(),
  }
}

/// Replaces the registered quick-send hotkey. `None` unregisters it. On failure the previous
/// hotkey stays unregistered and the error is returned in the status (not as an Err), so the UI
/// can show it.
pub fn set<R: Runtime>(app: &AppHandle<R>, accelerator: Option<&str>) -> ShortcutStatus {
  let state = app.state::<QuickSendShortcut>();
  let mut inner = state.0.lock().unwrap();
  let gs = app.global_shortcut();

  if let Some((_, old)) = inner.current.take() {
    if let Err(e) = gs.unregister(old) {
      log::warn!("unregistering the quick-send shortcut failed: {e}");
    }
  }
  inner.last_error = None;

  let Some(accel) = accelerator else {
    return status(&inner);
  };

  if cfg!(target_os = "linux") && std::env::var_os("DISPLAY").is_none() {
    let msg = "no X11 display (DISPLAY unset): global shortcuts are unavailable; bind the key in \
               your compositor to `chatdrive --quick-send`"
      .to_string();
    log::warn!("{msg}");
    inner.last_error = Some(msg);
    return status(&inner);
  }

  let parsed: Shortcut = match accel.parse() {
    Ok(s) => s,
    Err(e) => {
      inner.last_error = Some(format!("invalid shortcut {accel:?}: {e}"));
      return status(&inner);
    }
  };

  match gs.on_shortcut(parsed, |app, _shortcut, event| {
    if event.state == ShortcutState::Pressed {
      windows::toggle_quick_send(app);
    }
  }) {
    Ok(()) => {
      inner.current = Some((accel.to_string(), parsed));
      if is_wayland_session() {
        log::warn!(
          "registered global shortcut {accel} through X11, but this is a Wayland session: it will \
           only fire while an XWayland window is focused. Bind it in the compositor instead, e.g. \
           Hyprland: `bind = CTRL SHIFT, SPACE, exec, chatdrive --quick-send`"
        );
      } else {
        log::info!("registered global shortcut {accel}");
      }
    }
    Err(e) => {
      let msg = format!("could not register {accel}: {e}");
      log::warn!("{msg}");
      inner.last_error = Some(msg);
    }
  }
  status(&inner)
}

#[tauri::command]
pub fn set_quick_send_shortcut<R: Runtime>(
  app: AppHandle<R>,
  shortcut: Option<String>,
) -> ShortcutStatus {
  set(&app, shortcut.as_deref())
}

#[tauri::command]
pub fn get_quick_send_shortcut(state: State<'_, QuickSendShortcut>) -> ShortcutStatus {
  status(&state.0.lock().unwrap())
}
