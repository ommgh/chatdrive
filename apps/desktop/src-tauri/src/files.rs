//! Saving blobs to disk as real files, opening them with the system, and opening links.

use std::path::{Path, PathBuf};

use futures_util::StreamExt;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::io::AsyncWriteExt;
use url::Url;

/// Only presigned R2 (https) URLs, or the local API in dev, may be downloaded.
fn check_download_url(raw: &str) -> Result<Url, String> {
  let url = Url::parse(raw).map_err(|e| format!("invalid URL: {e}"))?;
  match url.scheme() {
    "https" => Ok(url),
    "http" if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) => Ok(url),
    _ => Err("only https:// URLs (or http://localhost in dev) can be downloaded".into()),
  }
}

/// Keeps only the last path component and drops characters that are invalid in file names on
/// Windows, macOS or Linux.
fn sanitize_file_name(name: &str) -> String {
  let base = name.rsplit(['/', '\\']).next().unwrap_or("");
  let cleaned: String = base
    .chars()
    .map(|c| match c {
      '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
      c if c.is_control() => '_',
      c => c,
    })
    .collect();
  let cleaned = cleaned.trim().trim_matches('.').to_string();
  if cleaned.is_empty() { "download".into() } else { cleaned }
}

/// Streams `url` into `dest` through a `.part` file next to it, renamed on success.
async fn download_to(url: Url, dest: &Path) -> Result<(), String> {
  let file_name = dest
    .file_name()
    .map(|n| n.to_string_lossy().into_owned())
    .unwrap_or_else(|| "download".into());
  let tmp = dest.with_file_name(format!(".{file_name}.part"));

  let result = async {
    let client = reqwest::Client::builder()
      .user_agent(concat!("ChatDrive-Desktop/", env!("CARGO_PKG_VERSION")))
      .build()
      .map_err(|e| e.to_string())?;
    let response = client
      .get(url)
      .send()
      .await
      .and_then(|r| r.error_for_status())
      .map_err(|e| format!("download failed: {e}"))?;

    let mut file = tokio::fs::File::create(&tmp)
      .await
      .map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
      let chunk = chunk.map_err(|e| format!("download interrupted: {e}"))?;
      file.write_all(&chunk).await.map_err(|e| format!("write failed: {e}"))?;
    }
    file.flush().await.map_err(|e| e.to_string())?;
    file.sync_all().await.map_err(|e| e.to_string())?;
    drop(file);
    tokio::fs::rename(&tmp, dest)
      .await
      .map_err(|e| format!("cannot move file into place: {e}"))
  }
  .await;

  if result.is_err() {
    let _ = tokio::fs::remove_file(&tmp).await;
  }
  result
}

/// Opens a native save dialog (in Downloads, prefilled with `suggested_name`), then streams the
/// download to the chosen path. Returns the path, or `None` if the user cancelled.
#[tauri::command]
pub async fn save_url_to_file<R: Runtime>(
  app: AppHandle<R>,
  url: String,
  suggested_name: String,
) -> Result<Option<String>, String> {
  let url = check_download_url(&url)?;
  let name = sanitize_file_name(&suggested_name);

  let mut dialog = app.dialog().file().set_title("Save file").set_file_name(&name);
  if let Ok(dir) = app.path().download_dir() {
    dialog = dialog.set_directory(dir);
  }
  let (tx, rx) = tokio::sync::oneshot::channel();
  dialog.save_file(move |path| {
    let _ = tx.send(path);
  });
  let Some(chosen) = rx.await.map_err(|_| "save dialog closed unexpectedly".to_string())? else {
    return Ok(None);
  };
  let dest: PathBuf = chosen.into_path().map_err(|e| e.to_string())?;

  download_to(url, &dest).await?;
  log::info!("saved {}", dest.display());
  Ok(Some(dest.to_string_lossy().into_owned()))
}

/// Downloads `url` into the app's cache (`<cache>/open/<name>`) and opens it with the default
/// application. Returns the cached path. For "open" on desktop, where a save dialog is not wanted.
#[tauri::command]
pub async fn open_url_with_system<R: Runtime>(
  app: AppHandle<R>,
  url: String,
  name: String,
) -> Result<String, String> {
  let url = check_download_url(&url)?;
  let dir = app
    .path()
    .app_cache_dir()
    .map_err(|e| e.to_string())?
    .join("open");
  tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
  let dest = dir.join(sanitize_file_name(&name));
  download_to(url, &dest).await?;
  let path = dest.to_string_lossy().into_owned();
  app
    .opener()
    .open_path(&path, None::<&str>)
    .map_err(|e| format!("cannot open {path}: {e}"))?;
  Ok(path)
}

/// Shows a file in the system file manager, selected.
#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
  let p = PathBuf::from(&path);
  if !p.is_absolute() || !p.exists() {
    return Err(format!("not an existing absolute path: {path}"));
  }
  tauri_plugin_opener::reveal_item_in_dir(p).map_err(|e| e.to_string())
}

/// Opens an http(s) or mailto link in the default browser / mail client.
#[tauri::command]
pub fn open_external<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), String> {
  let parsed = Url::parse(&url).map_err(|e| format!("invalid URL: {e}"))?;
  if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
    return Err("only http(s) and mailto links can be opened".into());
  }
  app.opener().open_url(parsed.as_str(), None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names() {
    assert_eq!(sanitize_file_name("../../etc/passwd"), "passwd");
    assert_eq!(sanitize_file_name("a\\b\\c:d?.pdf"), "c_d_.pdf");
    assert_eq!(sanitize_file_name(" .. "), "download");
    assert_eq!(sanitize_file_name("photo.jpg"), "photo.jpg");
  }

  #[test]
  fn urls() {
    assert!(check_download_url("https://x.r2.cloudflarestorage.com/a?sig=1").is_ok());
    assert!(check_download_url("http://localhost:8787/v1/x").is_ok());
    assert!(check_download_url("http://evil.com/x").is_err());
    assert!(check_download_url("file:///etc/passwd").is_err());
  }
}
