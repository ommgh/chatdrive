//! Linux (WebKitGTK) only: turn on the Storage API / OPFS web features and SharedArrayBuffer,
//! which WebKitGTK 2.54 ships off (macOS WKWebView and Windows WebView2 have them on).
//!
//! The app's local database does NOT use them on desktop: even with these on, WebKitGTK's
//! backend rejects `createSyncAccessHandle()` ("Backend does not support this operation"), which
//! expo-sqlite's web storage needs, so the desktop app uses SQLite in Rust instead (`db.rs`).
//! They stay on so web code that feature-detects `navigator.storage` behaves as in a browser.

use std::ffi::CStr;

use tauri::{Runtime, WebviewWindow};
use webkit2gtk::{SettingsExt, WebViewExt};
use webkit2gtk::glib::translate::ToGlibPtr;
use webkit2gtk_sys as ffi;

/// WebKit feature identifiers (`webkit_feature_get_identifier`) to enable.
const FEATURES: &[&str] = &[
  "StorageAPI",
  "StorageAPIEstimate",
  "FileSystem",
  "AccessHandle",
  "FileSystemWritableStream",
];

/// Must run before WebKit starts (first thing in `main`): JSC reads its options from `JSC_*`
/// environment variables, and the web content processes inherit the environment.
pub fn set_process_env() {
  if std::env::var_os("JSC_useSharedArrayBuffer").is_none() {
    // SAFETY: called at the top of main, before any other thread exists.
    unsafe { std::env::set_var("JSC_useSharedArrayBuffer", "1") };
  }
}

/// Enables [`FEATURES`] on the window's webview, then reloads it so the first document already
/// sees them (the initial load starts before this runs).
pub fn enable_storage_features<R: Runtime>(window: &WebviewWindow<R>) {
  let label = window.label().to_string();
  let result = window.with_webview(move |platform| {
    let webview = platform.inner();
    let Some(settings) = webview.settings() else {
      log::warn!("{label}: webview has no settings; OPFS stays disabled");
      return;
    };
    let settings_ptr: *mut ffi::WebKitSettings = settings.to_glib_none().0;
    let mut enabled = Vec::new();
    // SAFETY: plain WebKitGTK >= 2.42 C API on the main thread; the feature list is owned by
    // WebKit for the process lifetime except for the list we unref.
    unsafe {
      let list = ffi::webkit_settings_get_all_features();
      for i in 0..ffi::webkit_feature_list_get_length(list) {
        let feature = ffi::webkit_feature_list_get(list, i);
        let id = CStr::from_ptr(ffi::webkit_feature_get_identifier(feature)).to_string_lossy();
        if FEATURES.contains(&id.as_ref()) {
          ffi::webkit_settings_set_feature_enabled(settings_ptr, feature, 1);
          enabled.push(id.into_owned());
        }
      }
      ffi::webkit_feature_list_unref(list);
    }
    log::info!("{label}: enabled WebKit features {enabled:?}");
    // Dev builds: print the page's console (and workers') to stdout, since WebKitGTK has no
    // easy devtools here.
    #[cfg(debug_assertions)]
    settings.set_enable_write_console_messages_to_stdout(true);
    webview.reload();
  });
  if let Err(e) = result {
    log::warn!("could not configure the webview: {e}");
  }
}
