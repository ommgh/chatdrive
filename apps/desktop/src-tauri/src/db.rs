//! The app's local SQLite database on desktop, behind the `LocalDb` interface of
//! `@chatdrive/core` (apps/app/src/lib/db/local-db.ts calls these commands).
//!
//! Why: the web build's expo-sqlite keeps its database in OPFS through
//! `FileSystemSyncAccessHandle`, and WebKitGTK's backend doesn't implement that
//! (`createSyncAccessHandle()` → "NotSupportedError: Backend does not support this operation").
//! Real SQLite here also brings FTS5 (rusqlite's bundled build), which the web wasm lacks.
//!
//! One connection per (window, database): each window runs its own sync engine with its own
//! transactions (BEGIN/COMMIT from JS), so windows must not share a connection. WAL and a busy
//! timeout let the main and quick-send windows use the same file side by side.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection};
use serde::Serialize;
use serde_json::{Map, Number, Value};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

#[derive(Default, Clone)]
pub struct LocalDbs(Arc<Mutex<HashMap<(String, String), Arc<Mutex<Connection>>>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
  changes: u64,
  last_insert_row_id: i64,
}

fn db_path<R: Runtime>(app: &AppHandle<R>, name: &str) -> Result<PathBuf, String> {
  let valid = !name.is_empty()
    && name.len() <= 128
    && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    && !name.starts_with('.');
  if !valid {
    return Err(format!("invalid database name: {name:?}"));
  }
  let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("databases");
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join(name))
}

fn connection(dbs: &LocalDbs, window: &str, name: &str) -> Result<Arc<Mutex<Connection>>, String> {
  dbs
    .0
    .lock()
    .map_err(|_| "database registry poisoned".to_string())?
    .get(&(window.to_string(), name.to_string()))
    .cloned()
    .ok_or_else(|| format!("database {name:?} is not open"))
}

fn to_sql(v: &Value) -> Result<SqlValue, String> {
  Ok(match v {
    Value::Null => SqlValue::Null,
    Value::Bool(b) => SqlValue::Integer(i64::from(*b)),
    Value::Number(n) => match n.as_i64() {
      Some(i) => SqlValue::Integer(i),
      None => SqlValue::Real(n.as_f64().ok_or("number out of range")?),
    },
    Value::String(s) => SqlValue::Text(s.clone()),
    // Uint8Array params arrive as an array of bytes.
    Value::Array(a) => SqlValue::Blob(
      a.iter()
        .map(|b| b.as_u64().filter(|b| *b <= 255).map(|b| b as u8).ok_or("blob params must be bytes"))
        .collect::<Result<_, _>>()?,
    ),
    Value::Object(_) => return Err("objects can't be bound as SQL parameters".into()),
  })
}

fn from_sql(v: ValueRef<'_>) -> Value {
  match v {
    ValueRef::Null => Value::Null,
    ValueRef::Integer(i) => Value::Number(i.into()),
    ValueRef::Real(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
    ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
    ValueRef::Blob(b) => Value::Array(b.iter().map(|x| Value::Number((*x).into())).collect()),
  }
}

/// Runs `f` on the window's connection off the async runtime's worker threads.
async fn with_conn<T: Send + 'static>(
  dbs: &LocalDbs,
  window: &str,
  name: &str,
  f: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
  let conn = connection(dbs, window, name)?;
  tauri::async_runtime::spawn_blocking(move || {
    let conn = conn.lock().map_err(|_| "database connection poisoned".to_string())?;
    f(&conn)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn db_open<R: Runtime>(app: AppHandle<R>, window: WebviewWindow<R>, dbs: State<'_, LocalDbs>, name: String) -> Result<(), String> {
  let key = (window.label().to_string(), name.clone());
  if dbs.0.lock().map_err(|_| "database registry poisoned")?.contains_key(&key) {
    return Ok(());
  }
  let path = db_path(&app, &name)?;
  let conn = tauri::async_runtime::spawn_blocking(move || -> Result<Connection, String> {
    let conn = Connection::open(&path).map_err(|e| e.to_string())?;
    conn
      .execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;")
      .map_err(|e| e.to_string())?;
    Ok(conn)
  })
  .await
  .map_err(|e| e.to_string())??;
  dbs.0.lock().map_err(|_| "database registry poisoned")?.entry(key).or_insert_with(|| Arc::new(Mutex::new(conn)));
  Ok(())
}

#[tauri::command]
pub async fn db_close<R: Runtime>(window: WebviewWindow<R>, dbs: State<'_, LocalDbs>, name: String) -> Result<(), String> {
  dbs.0.lock().map_err(|_| "database registry poisoned")?.remove(&(window.label().to_string(), name));
  Ok(())
}

#[tauri::command]
pub async fn db_exec<R: Runtime>(window: WebviewWindow<R>, dbs: State<'_, LocalDbs>, name: String, sql: String) -> Result<(), String> {
  with_conn(&dbs, window.label(), &name, move |c| c.execute_batch(&sql).map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn db_run<R: Runtime>(
  window: WebviewWindow<R>,
  dbs: State<'_, LocalDbs>,
  name: String,
  sql: String,
  params: Vec<Value>,
) -> Result<RunResult, String> {
  with_conn(&dbs, window.label(), &name, move |c| {
    let params = params.iter().map(to_sql).collect::<Result<Vec<_>, _>>()?;
    let changes = c.prepare_cached(&sql).and_then(|mut s| s.execute(params_from_iter(params))).map_err(|e| e.to_string())?;
    Ok(RunResult { changes: changes as u64, last_insert_row_id: c.last_insert_rowid() })
  })
  .await
}

#[tauri::command]
pub async fn db_all<R: Runtime>(
  window: WebviewWindow<R>,
  dbs: State<'_, LocalDbs>,
  name: String,
  sql: String,
  params: Vec<Value>,
) -> Result<Vec<Map<String, Value>>, String> {
  with_conn(&dbs, window.label(), &name, move |c| {
    let params = params.iter().map(to_sql).collect::<Result<Vec<_>, _>>()?;
    let mut stmt = c.prepare_cached(&sql).map_err(|e| e.to_string())?;
    let names: Vec<String> = stmt.column_names().map(|s| s.to_string()).collect();
    let mut rows = stmt.query(params_from_iter(params)).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
      let mut obj = Map::with_capacity(names.len());
      for (i, n) in names.iter().enumerate() {
        obj.insert(n.clone(), from_sql(row.get_ref(i).map_err(|e| e.to_string())?));
      }
      out.push(obj);
    }
    Ok(out)
  })
  .await
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn values_round_trip_and_fts5_is_available() {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE t (a, b, c, d); CREATE VIRTUAL TABLE f USING fts5(x);").unwrap();
    let params: Vec<SqlValue> = [Value::from(1), Value::from(2.5), Value::from("hi"), Value::Null].iter().map(|v| to_sql(v).unwrap()).collect();
    c.execute("INSERT INTO t VALUES (?, ?, ?, ?)", params_from_iter(params)).unwrap();
    let row: Vec<Value> = c.query_row("SELECT a, b, c, d FROM t", [], |r| Ok((0..4).map(|i| from_sql(r.get_ref(i).unwrap())).collect())).unwrap();
    assert_eq!(row, vec![Value::from(1), Value::from(2.5), Value::from("hi"), Value::Null]);
    let json: String = c.query_row("SELECT json_object('k', 1)", [], |r| r.get(0)).unwrap();
    assert_eq!(json, r#"{"k":1}"#);
  }

  #[test]
  fn rejects_bad_params() {
    assert!(to_sql(&serde_json::json!({ "a": 1 })).is_err());
    assert!(to_sql(&serde_json::json!([300])).is_err());
  }
}
