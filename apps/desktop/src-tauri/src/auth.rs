//! `auth_fetch`: HTTP requests to Neon Auth made from Rust instead of the webview.
//!
//! Inside the shell the page's origin is `tauri://localhost`, which Neon Auth can't trust, and
//! WebKit may drop its third-party session cookie. The JS side (apps/app/src/lib/auth/neon-auth.ts
//! through apps/app/src/lib/desktop.ts) therefore keeps the session cookie itself and sends it as
//! a `Cookie` header through this command, like the native app does.
//!
//! - No cookie jar and no default `Origin`: only the headers the caller passes are sent.
//! - Restricted to the Neon Auth host over https, and redirects are not followed, so the command
//!   can't be used as a general proxy from the webview.

use std::collections::HashMap;
use std::time::Duration;

use reqwest::Method;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, SET_COOKIE};
use serde::Serialize;
use url::Url;

/// The only host `auth_fetch` talks to (Neon Auth for the `chatdrive` Neon project).
const AUTH_HOST: &str = "ep-hidden-flower-bi0byz60.neonauth.c-5.ap-southeast-1.aws.neon.tech";

/// Headers the HTTP client manages itself; a caller-supplied value is ignored.
const SKIPPED_HEADERS: &[&str] = &["host", "content-length", "connection", "transfer-encoding"];

#[derive(Debug, Serialize, PartialEq)]
#[serde(untagged)]
pub enum HeaderOut {
  One(String),
  Many(Vec<String>),
}

#[derive(Debug, Serialize)]
pub struct AuthFetchResponse {
  status: u16,
  /// Lower-case names. `set-cookie` is always a list (one entry per header line); other repeated
  /// headers are joined with ", ".
  headers: HashMap<String, HeaderOut>,
  body: String,
}

fn check_auth_url(raw: &str) -> Result<Url, String> {
  let url = Url::parse(raw).map_err(|e| format!("invalid URL: {e}"))?;
  if url.scheme() != "https" || url.host_str() != Some(AUTH_HOST) || url.port().is_some() {
    return Err(format!("auth_fetch only reaches https://{AUTH_HOST}"));
  }
  if !url.username().is_empty() || url.password().is_some() {
    return Err("credentials in the URL are not allowed".into());
  }
  Ok(url)
}

fn parse_method(raw: &str) -> Result<Method, String> {
  match raw.to_ascii_uppercase().as_str() {
    "GET" => Ok(Method::GET),
    "POST" => Ok(Method::POST),
    "PUT" => Ok(Method::PUT),
    "PATCH" => Ok(Method::PATCH),
    "DELETE" => Ok(Method::DELETE),
    other => Err(format!("unsupported method: {other}")),
  }
}

fn build_headers(input: &HashMap<String, String>) -> Result<HeaderMap, String> {
  let mut out = HeaderMap::new();
  for (name, value) in input {
    let lower = name.to_ascii_lowercase();
    if SKIPPED_HEADERS.contains(&lower.as_str()) {
      continue;
    }
    let name = HeaderName::from_bytes(lower.as_bytes()).map_err(|_| format!("invalid header name: {name}"))?;
    let value = HeaderValue::from_str(value).map_err(|_| format!("invalid value for header {name}"))?;
    out.insert(name, value);
  }
  Ok(out)
}

fn collect_headers(headers: &HeaderMap) -> HashMap<String, HeaderOut> {
  let mut out: HashMap<String, HeaderOut> = HashMap::new();
  for name in headers.keys() {
    let values: Vec<String> = headers
      .get_all(name)
      .iter()
      .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
      .collect();
    let entry = if name == SET_COOKIE { HeaderOut::Many(values) } else { HeaderOut::One(values.join(", ")) };
    out.insert(name.as_str().to_string(), entry);
  }
  out
}

#[tauri::command]
pub async fn auth_fetch(
  url: String,
  method: String,
  headers: Option<HashMap<String, String>>,
  body: Option<String>,
) -> Result<AuthFetchResponse, String> {
  let url = check_auth_url(&url)?;
  let method = parse_method(&method)?;
  let headers = build_headers(&headers.unwrap_or_default())?;

  let client = reqwest::Client::builder()
    .user_agent(concat!("ChatDrive-Desktop/", env!("CARGO_PKG_VERSION")))
    .redirect(reqwest::redirect::Policy::none())
    .timeout(Duration::from_secs(30))
    .build()
    .map_err(|e| e.to_string())?;

  let mut request = client.request(method, url).headers(headers);
  if let Some(body) = body {
    request = request.body(body);
  }
  let response = request.send().await.map_err(|e| format!("request failed: {e}"))?;
  let status = response.status().as_u16();
  let headers = collect_headers(response.headers());
  let body = response.text().await.map_err(|e| format!("reading the response failed: {e}"))?;
  Ok(AuthFetchResponse { status, headers, body })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_the_auth_host() {
    assert!(check_auth_url(&format!("https://{AUTH_HOST}/neondb/auth/token")).is_ok());
    assert!(check_auth_url(&format!("http://{AUTH_HOST}/neondb/auth/token")).is_err());
    assert!(check_auth_url(&format!("https://{AUTH_HOST}:8443/x")).is_err());
    assert!(check_auth_url(&format!("https://{AUTH_HOST}.evil.com/x")).is_err());
    assert!(check_auth_url(&format!("https://user:pw@{AUTH_HOST}/x")).is_err());
    assert!(check_auth_url("https://example.com/x").is_err());
  }

  #[test]
  fn set_cookie_is_a_list() {
    let mut h = HeaderMap::new();
    h.append(SET_COOKIE, HeaderValue::from_static("a=1; Path=/"));
    h.append(SET_COOKIE, HeaderValue::from_static("b=2; Path=/"));
    h.insert("content-type", HeaderValue::from_static("application/json"));
    let out = collect_headers(&h);
    assert_eq!(out["set-cookie"], HeaderOut::Many(vec!["a=1; Path=/".into(), "b=2; Path=/".into()]));
    assert_eq!(out["content-type"], HeaderOut::One("application/json".into()));
  }

  #[test]
  fn skips_managed_headers() {
    let mut input = HashMap::new();
    input.insert("Host".to_string(), "evil.com".to_string());
    input.insert("Cookie".to_string(), "x=1".to_string());
    let h = build_headers(&input).unwrap();
    assert!(h.get("host").is_none());
    assert_eq!(h.get("cookie").unwrap(), "x=1");
  }
}
