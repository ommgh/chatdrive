fn main() {
  // Declaring the app's commands generates `allow-<command>` permissions, and makes every
  // command opt-in per capability (capabilities/default.json) instead of allowed by default.
  tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
    tauri_build::AppManifest::new().commands(&[
      "auth_fetch",
      "db_open",
      "db_close",
      "db_exec",
      "db_run",
      "db_all",
      "save_url_to_file",
      "open_url_with_system",
      "reveal_in_folder",
      "open_external",
      "set_quick_send_shortcut",
      "get_quick_send_shortcut",
      "show_main_window",
      "show_quick_send",
      "hide_quick_send",
      "hide_window",
    ]),
  ))
  .expect("failed to run tauri-build");
}
