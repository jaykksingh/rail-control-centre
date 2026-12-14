//! `rcc serve`: the simulation running live behind a small HTTP/1.1 server.
//!
//! Standard library only. One thread steps the simulation against the wall
//! clock; one thread per connection answers requests (one request per
//! connection, then the connection closes). The JSON API is a thin layer: the
//! browser asks, [`rcc_sim::live::LiveSim`] and the interlocking decide.
//! The server also serves the built web viewer from a directory.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rcc_sim::live::LiveSim;
use serde_json::{json, Value};

/// Largest request body accepted, bytes.
const MAX_BODY: usize = 64 * 1024;
/// Longest request line or header line accepted, bytes.
const MAX_LINE: usize = 8 * 1024;
/// Most header lines accepted.
const MAX_HEADERS: usize = 64;
/// How often the simulation is stepped against the wall clock.
const TICK: Duration = Duration::from_millis(40);

// ---- Requests and responses -----------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub method: String,
    /// Path without the query string, percent-decoded.
    pub path: String,
    pub query: HashMap<String, String>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpError {
    pub status: u16,
    pub message: String,
}

impl HttpError {
    fn new(status: u16, message: &str) -> Self {
        HttpError {
            status,
            message: message.to_string(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Response {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
}

impl Response {
    fn json(status: u16, value: &impl serde::Serialize) -> Self {
        Response {
            status,
            content_type: "application/json",
            body: serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec()),
        }
    }

    fn error(status: u16, message: &str) -> Self {
        Response::json(status, &json!({ "ok": false, "error": message }))
    }

    fn text(status: u16, body: &str) -> Self {
        Response {
            status,
            content_type: "text/plain; charset=utf-8",
            body: body.as_bytes().to_vec(),
        }
    }

    fn reason(&self) -> &'static str {
        match self.status {
            200 => "OK",
            204 => "No Content",
            400 => "Bad Request",
            404 => "Not Found",
            405 => "Method Not Allowed",
            408 => "Request Timeout",
            411 => "Length Required",
            413 => "Payload Too Large",
            _ => "Error",
        }
    }

    fn write_to(&self, out: &mut impl Write) -> std::io::Result<()> {
        write!(
            out,
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\n\
             Cache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\n\
             Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
             Access-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n",
            self.status,
            self.reason(),
            self.content_type,
            self.body.len()
        )?;
        out.write_all(&self.body)?;
        out.flush()
    }
}

fn read_line(reader: &mut impl BufRead) -> Result<String, HttpError> {
    let mut line = Vec::new();
    let n = reader
        .by_ref()
        .take(MAX_LINE as u64 + 1)
        .read_until(b'\n', &mut line)
        .map_err(|_| HttpError::new(408, "request timed out"))?;
    if n == 0 {
        return Err(HttpError::new(400, "empty request"));
    }
    if line.len() > MAX_LINE {
        return Err(HttpError::new(400, "header line too long"));
    }
    while matches!(line.last(), Some(b'\n' | b'\r')) {
        line.pop();
    }
    String::from_utf8(line).map_err(|_| HttpError::new(400, "header is not UTF-8"))
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                let hex = s.get(i + 1..i + 3)?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// Reads one HTTP/1.1 request: request line, headers, and a body of the
/// length given by `Content-Length`.
pub fn parse_request(reader: &mut impl BufRead) -> Result<Request, HttpError> {
    let line = read_line(reader)?;
    let mut parts = line.split_whitespace();
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(HttpError::new(400, "malformed request line"));
    };
    if !version.starts_with("HTTP/1.") {
        return Err(HttpError::new(400, "unsupported HTTP version"));
    }
    if !target.starts_with('/') {
        return Err(HttpError::new(400, "request target must start with /"));
    }
    let (raw_path, raw_query) = target.split_once('?').unwrap_or((target, ""));
    let path = percent_decode(raw_path).ok_or_else(|| HttpError::new(400, "bad path encoding"))?;
    let mut query = HashMap::new();
    for pair in raw_query.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let (Some(k), Some(v)) = (percent_decode(k), percent_decode(v)) else {
            return Err(HttpError::new(400, "bad query encoding"));
        };
        query.insert(k, v);
    }

    let mut content_length: Option<usize> = None;
    for n in 0.. {
        let header = read_line(reader)?;
        if header.is_empty() {
            break;
        }
        if n >= MAX_HEADERS {
            return Err(HttpError::new(400, "too many headers"));
        }
        let Some((name, value)) = header.split_once(':') else {
            return Err(HttpError::new(400, "malformed header"));
        };
        if name.trim().eq_ignore_ascii_case("content-length") {
            content_length = Some(
                value
                    .trim()
                    .parse()
                    .map_err(|_| HttpError::new(400, "bad Content-Length"))?,
            );
        }
        if name.trim().eq_ignore_ascii_case("transfer-encoding") {
            return Err(HttpError::new(400, "chunked bodies are not supported"));
        }
    }

    let method = method.to_ascii_uppercase();
    let len = match (content_length, method.as_str()) {
        (Some(n), _) => n,
        (None, "POST") => return Err(HttpError::new(411, "POST needs a Content-Length")),
        (None, _) => 0,
    };
    if len > MAX_BODY {
        return Err(HttpError::new(413, "request body too large"));
    }
    let mut body = vec![0u8; len];
    reader
        .read_exact(&mut body)
        .map_err(|_| HttpError::new(400, "body shorter than Content-Length"))?;
    Ok(Request {
        method,
        path,
        query,
        body,
    })
}

// ---- API ----------------------------------------------------------------------

fn parse_body(req: &Request) -> Result<Value, Response> {
    if req.body.iter().all(u8::is_ascii_whitespace) {
        return Ok(json!({}));
    }
    serde_json::from_slice(&req.body)
        .map_err(|e| Response::error(400, &format!("body is not valid JSON: {e}")))
}

/// First of `names` present in the body as a string.
fn body_str<'a>(body: &'a Value, names: &[&str]) -> Option<&'a str> {
    names
        .iter()
        .find_map(|n| body.get(*n).and_then(Value::as_str))
}

fn body_train(body: &Value) -> Option<u32> {
    let v = body.get("train")?;
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        .and_then(|n| u32::try_from(n).ok())
}

/// Answers an `/api/...` request against the live simulation.
pub fn handle_api(live: &mut LiveSim, req: &Request) -> Response {
    let get = req.method == "GET";
    let post = req.method == "POST";
    if req.method == "OPTIONS" {
        return Response {
            status: 204,
            content_type: "text/plain",
            body: Vec::new(),
        };
    }
    let only = |allowed_get: bool, allowed_post: bool| -> Option<Response> {
        let ok = (allowed_get && get) || (allowed_post && post);
        (!ok).then(|| Response::error(405, "method not allowed"))
    };
    let number =
        |key: &str| -> usize { req.query.get(key).and_then(|v| v.parse().ok()).unwrap_or(0) };
    match req.path.as_str() {
        "/api/state" => only(true, false).unwrap_or_else(|| {
            Response::json(200, &live.state(number("cursor"), number("frames")))
        }),
        "/api/layout" => only(true, false).unwrap_or_else(|| Response::json(200, &live.layout())),
        "/api/route" | "/api/cancel" | "/api/hold" | "/api/release" | "/api/speed"
        | "/api/pause" | "/api/restart" => {
            if let Some(r) = only(false, true) {
                return r;
            }
            let body = match parse_body(req) {
                Ok(b) => b,
                Err(r) => return r,
            };
            operate(live, req.path.as_str(), &body)
        }
        _ => Response::error(404, "no such API call"),
    }
}

fn operate(live: &mut LiveSim, path: &str, body: &Value) -> Response {
    match path {
        "/api/route" | "/api/cancel" => {
            let Some(id) = body_str(body, &["route", "signal_route_id", "id"]) else {
                return Response::error(
                    400,
                    "body needs a \"route\", for example {\"route\":\"S1-LOOP\"}",
                );
            };
            let outcome = if path == "/api/route" {
                live.request_route(id)
            } else {
                live.cancel_route(id)
            };
            Response::json(200, &outcome)
        }
        "/api/hold" | "/api/release" => {
            let Some(train) = body_train(body) else {
                return Response::error(
                    400,
                    "body needs a \"train\" number, for example {\"train\":51182}",
                );
            };
            let outcome = if path == "/api/hold" {
                live.hold_train(train)
            } else {
                live.release_train(train)
            };
            Response::json(200, &outcome)
        }
        "/api/speed" => {
            let wanted = ["multiplier", "speed"]
                .iter()
                .find_map(|k| body.get(*k).and_then(Value::as_f64));
            let Some(wanted) = wanted else {
                return Response::error(
                    400,
                    "body needs a \"multiplier\", for example {\"multiplier\":20}",
                );
            };
            match live.set_speed(wanted) {
                Ok(speed) => Response::json(200, &json!({ "ok": true, "speed": speed })),
                Err(e) => Response::error(400, &e),
            }
        }
        "/api/pause" => {
            let paused = body
                .get("paused")
                .and_then(Value::as_bool)
                .unwrap_or(!live.paused());
            live.set_paused(paused);
            Response::json(200, &json!({ "ok": true, "paused": paused }))
        }
        _ => {
            live.restart();
            Response::json(200, &json!({ "ok": true }))
        }
    }
}

// ---- Static files ---------------------------------------------------------------

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("txt" | "map") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Maps a request path to a file under `root`, refusing anything that could
/// leave it.
pub fn resolve_static(root: &Path, request_path: &str) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for part in request_path.split('/').filter(|p| !p.is_empty()) {
        if part == "." || part == ".." || part.contains(['\\', '\0', ':']) {
            return None;
        }
        path.push(part);
    }
    if request_path.ends_with('/') || path == root {
        path.push("index.html");
    }
    Some(path)
}

fn serve_static(root: &Path, req: &Request) -> Response {
    if req.method != "GET" {
        return Response::error(405, "method not allowed");
    }
    let Some(path) = resolve_static(root, &req.path) else {
        return Response::error(400, "bad path");
    };
    match std::fs::read(&path) {
        Ok(body) => Response {
            status: 200,
            content_type: content_type(&path),
            body,
        },
        Err(_) if req.path == "/" => Response::text(
            404,
            "The web viewer is not built. Run `npm install && npm run build` in web/, \
             then restart `rcc serve` (or pass --web DIR). The API is at /api/state.\n",
        ),
        Err(_) => Response::error(404, "not found"),
    }
}

// ---- Server ---------------------------------------------------------------------

pub struct Config {
    pub port: u16,
    pub seed: u64,
    pub trains: usize,
    /// Simulated seconds per real second at the start.
    pub speed: f64,
    pub web_dir: PathBuf,
}

fn lock(live: &Mutex<LiveSim>) -> MutexGuard<'_, LiveSim> {
    live.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn handle_connection(stream: TcpStream, live: &Mutex<LiveSim>, web_dir: &Path) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut reader = BufReader::new(&stream);
    let response = match parse_request(&mut reader) {
        Ok(req) if req.path.starts_with("/api/") || req.path == "/api" => {
            handle_api(&mut lock(live), &req)
        }
        Ok(req) => serve_static(web_dir, &req),
        Err(e) => Response::error(e.status, &e.message),
    };
    let mut out = &stream;
    let _ = response.write_to(&mut out);
}

/// Runs the server until the process is stopped.
pub fn serve(config: Config) -> Result<(), String> {
    let listener = TcpListener::bind(("127.0.0.1", config.port))
        .map_err(|e| format!("cannot listen on 127.0.0.1:{}: {e}", config.port))?;
    let mut sim = LiveSim::new(config.seed, config.trains);
    sim.set_speed(config.speed)?;
    let live = Arc::new(Mutex::new(sim));

    let ticker = Arc::clone(&live);
    std::thread::spawn(move || {
        let mut last = Instant::now();
        loop {
            std::thread::sleep(TICK);
            let now = Instant::now();
            let wall = now.duration_since(last).as_secs_f64();
            last = now;
            lock(&ticker).advance(wall);
        }
    });

    let built = config.web_dir.join("index.html").exists();
    eprintln!(
        "rcc serve: seed {}, {} trains, {}x real time, http://localhost:{}/{}",
        config.seed,
        config.trains,
        config.speed,
        config.port,
        if built {
            String::new()
        } else {
            format!(
                "  (no web viewer in {}: run `npm run build` in web/)",
                config.web_dir.display()
            )
        }
    );

    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let live = Arc::clone(&live);
        let web_dir = config.web_dir.clone();
        std::thread::spawn(move || handle_connection(stream, &live, &web_dir));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(raw: &str) -> Result<Request, HttpError> {
        parse_request(&mut raw.as_bytes())
    }

    fn call(live: &mut LiveSim, method: &str, path: &str, body: &str) -> (u16, Value) {
        let raw = format!(
            "{method} {path} HTTP/1.1\r\nHost: x\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let res = handle_api(live, &parse(&raw).unwrap());
        (
            res.status,
            serde_json::from_slice(&res.body).unwrap_or(Value::Null),
        )
    }

    #[test]
    fn parses_a_get_with_a_query_string() {
        let r =
            parse("GET /api/state?cursor=12&frames=3 HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
        assert_eq!(r.method, "GET");
        assert_eq!(r.path, "/api/state");
        assert_eq!(r.query["cursor"], "12");
        assert_eq!(r.query["frames"], "3");
        assert!(r.body.is_empty());
    }

    #[test]
    fn parses_a_post_body_by_content_length() {
        let body = r#"{"route":"S1-LOOP"}"#;
        let raw = format!(
            "POST /api/route HTTP/1.1\r\ncontent-length: {}\r\nContent-Type: application/json\r\n\r\n{body}EXTRA",
            body.len()
        );
        let r = parse(&raw).unwrap();
        assert_eq!(r.method, "POST");
        assert_eq!(r.body, body.as_bytes());
    }

    #[test]
    fn decodes_percent_escapes_and_lowercase_methods() {
        let r = parse("get /a%20b?x=1%2B1&flag HTTP/1.0\r\n\r\n").unwrap();
        assert_eq!(r.method, "GET");
        assert_eq!(r.path, "/a b");
        assert_eq!(r.query["x"], "1+1");
        assert_eq!(r.query["flag"], "");
    }

    #[test]
    fn rejects_malformed_requests() {
        let status = |raw: &str| parse(raw).unwrap_err().status;
        assert_eq!(status(""), 400);
        assert_eq!(status("GET\r\n\r\n"), 400);
        assert_eq!(status("GET / HTTP/1.1 extra\r\n\r\n"), 400);
        assert_eq!(status("GET / SPDY/3\r\n\r\n"), 400);
        assert_eq!(status("GET nothing HTTP/1.1\r\n\r\n"), 400);
        assert_eq!(status("GET /%zz HTTP/1.1\r\n\r\n"), 400);
        assert_eq!(status("GET / HTTP/1.1\r\nbad header\r\n\r\n"), 400);
        assert_eq!(status("POST /api/route HTTP/1.1\r\n\r\n"), 411);
        assert_eq!(
            status("POST /api/route HTTP/1.1\r\nContent-Length: 99999999\r\n\r\n"),
            413
        );
        assert_eq!(
            status("POST /x HTTP/1.1\r\nContent-Length: 10\r\n\r\nshort"),
            400
        );
        assert_eq!(
            status("POST /x HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n"),
            400
        );
        let long = format!("GET /{} HTTP/1.1\r\n\r\n", "a".repeat(MAX_LINE));
        assert_eq!(status(&long), 400);
    }

    #[test]
    fn static_paths_cannot_leave_the_web_directory() {
        let root = Path::new("/srv/web");
        assert_eq!(resolve_static(root, "/"), Some(root.join("index.html")));
        assert_eq!(
            resolve_static(root, "/assets/app.js"),
            Some(root.join("assets/app.js"))
        );
        assert_eq!(resolve_static(root, "/../etc/passwd"), None);
        assert_eq!(resolve_static(root, "/a/../../x"), None);
        assert_eq!(resolve_static(root, "/a\\b"), None);
    }

    #[test]
    fn state_and_layout_are_served_as_json() {
        let mut live = LiveSim::new(42, 6);
        let (status, state) = call(&mut live, "GET", "/api/state", "");
        assert_eq!(status, 200);
        assert_eq!(state["mode"], "live");
        assert!(state["frame"]["aspects"].is_array());
        let (_, layout) = call(&mut live, "GET", "/api/layout", "");
        assert_eq!(layout["routes"].as_array().unwrap().len(), 8);
        assert_eq!(call(&mut live, "GET", "/api/nope", "").0, 404);
        assert_eq!(call(&mut live, "POST", "/api/state", "").0, 405);
        assert_eq!(call(&mut live, "GET", "/api/route", "").0, 405);
    }

    #[test]
    fn a_conflicting_manual_route_is_refused_with_a_reason() {
        let mut live = LiveSim::new(42, 6);
        let (status, set) = call(&mut live, "POST", "/api/route", r#"{"route":"S1-LOOP"}"#);
        assert_eq!(status, 200);
        assert_eq!(set["ok"], true);
        assert_eq!(set["decision"], "set");
        assert_eq!(set["points_moved"].as_array().unwrap().len(), 1);

        let (status, refused) = call(
            &mut live,
            "POST",
            "/api/route",
            r#"{"signal_route_id":"S1-MAIN"}"#,
        );
        assert_eq!(status, 200);
        assert_eq!(refused["ok"], false);
        assert_eq!(refused["decision"], "refused");
        let reason = refused["message"].as_str().unwrap();
        assert!(reason.contains("locked by route S1-LOOP"), "{reason}");

        // The refusal is in the log, and the first route is still the only one set.
        let (_, state) = call(&mut live, "GET", "/api/state", "");
        assert_eq!(state["frame"]["station"]["routes"], json!(["S1-LOOP"]));
        let kinds: Vec<&str> = state["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["kind"].as_str())
            .collect();
        assert!(kinds.contains(&"route_set") && kinds.contains(&"route_refused"));

        // Cancelling frees the points, and the other route can then be set.
        let (_, cancelled) = call(&mut live, "POST", "/api/cancel", r#"{"route":"S1-LOOP"}"#);
        assert_eq!(cancelled["decision"], "cancelled");
        let (_, again) = call(&mut live, "POST", "/api/route", r#"{"route":"S1-MAIN"}"#);
        assert_eq!(again["decision"], "set");
        let (_, twice) = call(&mut live, "POST", "/api/cancel", r#"{"route":"S1-LOOP"}"#);
        assert_eq!(twice["ok"], false);
    }

    #[test]
    fn bad_bodies_are_rejected() {
        let mut live = LiveSim::new(42, 6);
        assert_eq!(call(&mut live, "POST", "/api/route", "{").0, 400);
        assert_eq!(call(&mut live, "POST", "/api/route", "{}").0, 400);
        assert_eq!(
            call(&mut live, "POST", "/api/hold", r#"{"train":"x"}"#).0,
            400
        );
        assert_eq!(
            call(&mut live, "POST", "/api/speed", r#"{"multiplier":0}"#).0,
            400
        );
        assert_eq!(call(&mut live, "POST", "/api/speed", "{}").0, 400);
    }

    #[test]
    fn speed_pause_hold_and_release_work_over_the_api() {
        let mut live = LiveSim::new(42, 6);
        let (_, s) = call(&mut live, "POST", "/api/speed", r#"{"multiplier":60}"#);
        assert_eq!(s["speed"], 60.0);
        let (_, p) = call(&mut live, "POST", "/api/pause", "");
        assert_eq!(p["paused"], true);
        let (_, p) = call(&mut live, "POST", "/api/pause", r#"{"paused":false}"#);
        assert_eq!(p["paused"], false);

        // No train is in the section yet, so none can be held.
        let first = live.layout().trains[0].number;
        let (_, h) = call(
            &mut live,
            "POST",
            "/api/hold",
            &format!(r#"{{"train":{first}}}"#),
        );
        assert_eq!(h["ok"], false);
        live.advance(3.0); // 180 s at 60x
        let (_, h) = call(
            &mut live,
            "POST",
            "/api/hold",
            &format!(r#"{{"train":"{first}"}}"#),
        );
        assert_eq!(h["decision"], "held", "{h}");
        live.advance(30.0);
        let (_, state) = call(&mut live, "GET", "/api/state", "");
        assert_eq!(state["frame"]["holds"].as_array().unwrap().len(), 1);
        assert_eq!(state["stats"]["spads"], 0);
        let (_, r) = call(
            &mut live,
            "POST",
            "/api/release",
            &format!(r#"{{"train":{first}}}"#),
        );
        assert_eq!(r["decision"], "released");
    }
}
