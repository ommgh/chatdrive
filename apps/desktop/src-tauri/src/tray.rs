//! Tray icon: Show Chat Drive, Quick send, Quit. A left click toggles the main window where the
//! platform reports clicks (Windows, macOS). On Linux (libayatana-appindicator) clicks always open
//! the menu, so "Show Chat Drive" is the way back.

use tauri::{
  App, Runtime,
  menu::{Menu, MenuItem, PredefinedMenuItem},
  tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::windows;

pub fn create<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
  let show = MenuItem::with_id(app, "show", "Show Chat Drive", true, None::<&str>)?;
  let quick = MenuItem::with_id(app, "quick-send", "Quick send", true, None::<&str>)?;
  let sep = PredefinedMenuItem::separator(app)?;
  let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
  let menu = Menu::with_items(app, &[&show, &quick, &sep, &quit])?;

  let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;

  TrayIconBuilder::with_id("main")
    .icon(icon)
    .tooltip("Chat Drive")
    .menu(&menu)
    .show_menu_on_left_click(false)
    .on_menu_event(|app, event| match event.id.as_ref() {
      "show" => windows::show_main(app),
      "quick-send" => windows::show_quick_send(app),
      "quit" => app.exit(0),
      _ => {}
    })
    .on_tray_icon_event(|tray, event| {
      if let TrayIconEvent::Click {
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        ..
      } = event
      {
        windows::toggle_main(tray.app_handle());
      }
    })
    .build(app)?;
  Ok(())
}
