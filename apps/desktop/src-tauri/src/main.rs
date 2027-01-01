// Lakar desktop: runs `lakard` (bundled Node runtime + the `pnpm deploy` output) as a sidecar,
// shows a local start screen (ui/index.html) until the daemon is ready, then opens the viewer at
// http://127.0.0.1:<port>/app/. The tray icon keeps the daemon running when the window is closed.
#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

mod deeplink;
mod updates;

use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{DownloadEvent, PageLoadEvent};
use tauri::utils::config::{Color, LogicalPosition, WindowConfig};
use tauri::{AppHandle, Manager, RunEvent, Theme, TitleBarStyle, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

/// Default lakard port (same as DEFAULT_LAKARD_PORT in @lakar/schema) so the MCP config stays stable.
const DEFAULT_PORT: u16 = 7466;
/// Marker in the daemon's message when the system has no Chrome/Edge (packages/daemon/src/chromium.ts).
const NO_BROWSER_MARKER: &str = "Chrome atau Edge tidak ditemukan";
const LOG_LINES: usize = 200;
const START_TIMEOUT: Duration = Duration::from_secs(40);
const POOL_TIMEOUT: Duration = Duration::from_secs(25);
const STOP_GRACE: Duration = Duration::from_secs(6);
const DEFAULT_CONFIG: &str = "# lakard config for Lakar desktop (flat TOML: key = value).\n\
# Useful keys here: render_pages, render_timeout_ms, unsplash_key_file, unsplash_app_name.\n\
# port, data_dir, browser_channel, viewer_dir, mcp_entry, and mcp_node are set by the app through env.\n";

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Phase {
    #[default]
    Starting,
    Ready,
    NoBrowser,
    Failed,
}

#[derive(Default)]
struct Inner {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    port: u16,
    phase: Phase,
    message: String,
    log: VecDeque<String>,
    /// Goes up on every start; an old watcher thread stops when its generation is stale.
    generation: u64,
}

#[derive(Default)]
struct DaemonState {
    inner: Arc<Mutex<Inner>>,
    /// A restart is in progress: a second one (tray + Retry, double click) is ignored.
    restarting: Arc<AtomicBool>,
}

#[derive(Serialize)]
struct StatusDto {
    phase: Phase,
    url: String,
    message: String,
    log: Vec<String>,
    #[serde(rename = "logFile")]
    log_file: String,
}

struct Paths {
    node: PathBuf,
    daemon_main: PathBuf,
    mcp_main: PathBuf,
    /// Node runtime for the MCP config, outside the install directory (Windows); `None` → the daemon's runtime.
    mcp_node: Option<PathBuf>,
    viewer_dir: PathBuf,
    data_dir: PathBuf,
    config_file: PathBuf,
    log_file: PathBuf,
    port_file: PathBuf,
}

fn daemon_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

fn resolve_paths(app: &AppHandle) -> Result<Paths, String> {
    let exe = std::env::current_exe().map_err(|e| format!("could not find the app location: {e}"))?;
    let exe_dir = exe.parent().ok_or("could not find the app location")?.to_path_buf();
    // Tauri's externalBin is installed next to the main executable, without the target suffix.
    let node = exe_dir.join(if cfg!(windows) { "lakar-node.exe" } else { "lakar-node" });
    let res = app.path().resource_dir().map_err(|e| format!("could not find the resource folder: {e}"))?;
    let sidecar = dunce::simplified(&res).join("resources").join("sidecar");
    let path = app.path();
    let data_root = path.app_local_data_dir().map_err(|e| format!("could not find the data folder: {e}"))?;
    let config_dir = path.app_config_dir().map_err(|e| format!("could not find the config folder: {e}"))?;
    let log_dir = path.app_log_dir().map_err(|e| format!("could not find the log folder: {e}"))?;
    let state_dir = dunce::simplified(&data_root).to_path_buf();
    let data_dir = state_dir.join("data");
    let config_dir = dunce::simplified(&config_dir).to_path_buf();
    let log_dir = dunce::simplified(&log_dir).to_path_buf();
    let config_file = config_dir.join("config.toml");
    let log_file = log_dir.join("lakard.log");
    for dir in [&data_dir, &config_dir, &log_dir] {
        fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    }
    if !config_file.exists() {
        fs::write(&config_file, DEFAULT_CONFIG).map_err(|e| format!("could not write {}: {e}", config_file.display()))?;
    }
    let mcp_dir = sidecar.join("mcp");
    let version = app.package_info().version.to_string();
    let (node, mcp_main, mcp_node) = if needs_stable_runtime(&exe) {
        let (node, mcp_main) = stable_runtime(&node, &mcp_dir, &state_dir, &version)?;
        (node, mcp_main, None)
    } else {
        // Windows locks a running executable: an MCP config that points at `lakar-node.exe` in the install
        // directory makes the installer fail to overwrite it. If the copy fails → keep using the installed runtime.
        let mcp_node = if cfg!(windows) { mcp_node_copy(&node, &state_dir.join("mcp"), &version).ok() } else { None };
        (node, mcp_dir.join("dist").join("main.js"), mcp_node)
    };
    Ok(Paths {
        node,
        daemon_main: sidecar.join("daemon").join("dist").join("main.js"),
        mcp_main,
        mcp_node,
        viewer_dir: sidecar.join("viewer"),
        data_dir,
        config_file,
        log_file,
        port_file: state_dir.join("port"),
    })
}

/// AppImage (a new `/tmp/.mount_*` mount on every launch) and macOS App Translocation give a path that changes
/// on every launch, so an MCP config copied into a harness breaks once the app is reopened.
fn needs_stable_runtime(exe: &Path) -> bool {
    std::env::var_os("APPIMAGE").is_some() || exe.to_string_lossy().contains("/AppTranslocation/")
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), &to)?;
        }
    }
    Ok(())
}

/// Copy the Node runtime + MCP server to `<app-local-data>/runtime/<version>` (once per version) so the paths in the
/// MCP config stay stable. The daemon also runs with this Node copy, so `process.execPath` is stable too.
fn stable_runtime(node: &Path, mcp_dir: &Path, state_dir: &Path, version: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = state_dir.join("runtime");
    let dir = root.join(version);
    let node_name = node.file_name().ok_or("the Node runtime has no file name")?;
    let stable_node = dir.join(node_name);
    let stable_mcp = dir.join("mcp");
    let complete = dir.join(".complete");
    if !complete.exists() {
        let fail = |e: std::io::Error| format!("could not copy the runtime to {}: {e}", dir.display());
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).map_err(fail)?;
        fs::copy(node, &stable_node).map_err(fail)?;
        copy_dir(mcp_dir, &stable_mcp).map_err(fail)?;
        fs::write(&complete, version).map_err(fail)?;
    }
    // Copies for older versions are no longer used.
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy() != version {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
    Ok((stable_node, stable_mcp.join("dist").join("main.js")))
}

/// Copy the Node runtime to `dir` (stable across versions, outside the install directory) for the MCP config `command`.
/// The copy is refreshed when the app version or the binary size changes. An old copy still run by an agent session
/// (locked on Windows) is renamed to `*.old` and deleted on the next launch; Windows allows renaming a running
/// executable, it only refuses to overwrite or delete it.
fn mcp_node_copy(node: &Path, dir: &Path, version: &str) -> std::io::Result<PathBuf> {
    let name = node.file_name().ok_or_else(|| std::io::Error::other("the Node runtime has no file name"))?;
    let dst = dir.join(name);
    let marker = dir.join("lakar-node.version");
    let stamp = format!("{version} {}", fs::metadata(node)?.len());
    fs::create_dir_all(dir)?;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().ends_with(".old") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    if dst.is_file() && fs::read_to_string(&marker).is_ok_and(|m| m == stamp) {
        return Ok(dst);
    }
    let _ = fs::remove_file(&marker);
    let tmp = dir.join(format!("{}.tmp", name.to_string_lossy()));
    fs::copy(node, &tmp)?;
    if dst.exists() && fs::remove_file(&dst).is_err() {
        let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        fs::rename(&dst, dir.join(format!("{}.{millis}.old", name.to_string_lossy())))?;
    }
    fs::rename(&tmp, &dst)?;
    fs::write(&marker, &stamp)?;
    Ok(dst)
}

fn port_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// 7466 when it is free. When it is taken (e.g. by another lakard): the fallback port used last time (saved in
/// `port_file`, so an MCP config that was already copied stays valid), or a new free port.
fn pick_port(port_file: &Path) -> u16 {
    if port_free(DEFAULT_PORT) {
        return DEFAULT_PORT;
    }
    let saved = fs::read_to_string(port_file).ok().and_then(|s| s.trim().parse::<u16>().ok());
    if let Some(port) = saved.filter(|p| *p != 0 && *p != DEFAULT_PORT && port_free(*p)) {
        return port;
    }
    let port = TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(DEFAULT_PORT);
    let _ = fs::write(port_file, port.to_string());
    port
}

/// Minimal JSON GET to lakard on loopback (no extra HTTP dependency).
fn http_get_json(port: u16, path: &str) -> Option<serde_json::Value> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n").ok()?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let (head, body) = text.split_once("\r\n\r\n")?;
    let status_ok = head.lines().next().is_some_and(|l| l.split_whitespace().nth(1) == Some("200"));
    if !status_ok {
        return None;
    }
    let chunked = head.lines().any(|l| {
        let l = l.to_ascii_lowercase();
        l.starts_with("transfer-encoding:") && l.contains("chunked")
    });
    let body = if chunked { dechunk(body)? } else { body.to_string() };
    serde_json::from_str(&body).ok()
}

fn dechunk(mut body: &str) -> Option<String> {
    let mut out = String::new();
    loop {
        let (size_line, rest) = body.split_once("\r\n")?;
        let size = usize::from_str_radix(size_line.split(';').next()?.trim(), 16).ok()?;
        if size == 0 {
            return Some(out);
        }
        out.push_str(rest.get(..size)?);
        body = rest.get(size + 2..)?;
    }
}

fn push_log(inner: &Arc<Mutex<Inner>>, line: String) {
    let mut g = inner.lock().unwrap();
    if g.log.len() >= LOG_LINES {
        g.log.pop_front();
    }
    g.log.push_back(line);
}

fn pipe_lines<R: Read + Send + 'static>(reader: R, inner: Arc<Mutex<Inner>>, file: Option<Arc<Mutex<File>>>) {
    thread::spawn(move || {
        for line in BufReader::new(reader).lines().map_while(Result::ok) {
            if let Some(f) = &file {
                let _ = writeln!(f.lock().unwrap(), "{line}");
            }
            push_log(&inner, line);
        }
    });
}

fn set_phase(inner: &Arc<Mutex<Inner>>, generation: u64, phase: Phase, message: String) {
    let mut g = inner.lock().unwrap();
    if g.generation == generation {
        g.phase = phase;
        g.message = message;
    }
}

fn open_log(path: &Path) -> Option<Arc<Mutex<File>>> {
    // Simple log: emptied once it is > 5 MB.
    if fs::metadata(path).map(|m| m.len() > 5 * 1024 * 1024).unwrap_or(false) {
        let _ = fs::remove_file(path);
    }
    OpenOptions::new().create(true).append(true).open(path).ok().map(|f| Arc::new(Mutex::new(f)))
}

/// Start lakard. A failure is recorded as the `failed` phase (the start screen shows it).
fn start_daemon(app: &AppHandle) {
    let state = app.state::<DaemonState>();
    let inner = state.inner.clone();
    let generation = {
        let mut g = inner.lock().unwrap();
        g.generation += 1;
        g.phase = Phase::Starting;
        g.message.clear();
        g.log.clear();
        g.generation
    };
    let paths = match resolve_paths(app) {
        Ok(p) => p,
        Err(e) => return set_phase(&inner, generation, Phase::Failed, e),
    };
    let port = pick_port(&paths.port_file);
    // The same port after a restart already has its permission.
    if inner.lock().unwrap().port != port {
        if let Err(e) = app.add_capability(viewer_capability(port)) {
            return set_phase(&inner, generation, Phase::Failed, format!("could not grant the viewer its permissions: {e}"));
        }
    }
    let mut cmd = Command::new(&paths.node);
    cmd.arg(&paths.daemon_main)
        .env("LAKAR_PORT", port.to_string())
        .env("LAKAR_DATA_DIR", &paths.data_dir)
        .env("LAKAR_CONFIG", &paths.config_file)
        .env("LAKAR_BROWSER_CHANNEL", "auto")
        .env("LAKAR_VIEWER_DIR", &paths.viewer_dir)
        .env("LAKAR_MCP_ENTRY", &paths.mcp_main)
        .env("LAKAR_EXIT_ON_STDIN_CLOSE", "1")
        .env_remove("NODE_OPTIONS")
        .env_remove("LAKAR_MCP_NODE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // spec-auth-hardening: retail builds force the production cloud URL. `LAKAR_CLOUD_URL=off` from the
    // user's env must not turn off the sign-in gate. Debug builds still inherit the env (dev).
    #[cfg(not(debug_assertions))]
    cmd.env("LAKAR_CLOUD_URL", "https://api.lakar.dev");
    if let Some(mcp_node) = &paths.mcp_node {
        cmd.env("LAKAR_MCP_NODE", mcp_node);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return set_phase(&inner, generation, Phase::Failed, format!("could not run {}: {e}", paths.node.display()));
        }
    };
    let log_file = open_log(&paths.log_file);
    if let Some(f) = &log_file {
        let _ = writeln!(f.lock().unwrap(), "--- lakar desktop: start lakard at {} ---", daemon_url(port));
    }
    if let Some(out) = child.stdout.take() {
        pipe_lines(out, inner.clone(), log_file.clone());
    }
    if let Some(err) = child.stderr.take() {
        pipe_lines(err, inner.clone(), log_file.clone());
    }
    {
        let mut g = inner.lock().unwrap();
        g.stdin = child.stdin.take();
        g.child = Some(child);
        g.port = port;
    }
    let app = app.clone();
    thread::spawn(move || watch_startup(app, inner, generation, port));
}

/// Phase decision from `pool` in /status: ready, no browser, or (timed out / no pool) open the viewer
/// with a message; `None` = still warming up, keep waiting.
fn classify_pool(pool: &serde_json::Value, timed_out: bool) -> Option<(Phase, String)> {
    let ready = pool["ready"].as_u64().unwrap_or(0);
    let size = pool["size"].as_u64().unwrap_or(0);
    let last_error = pool["lastError"].as_str().unwrap_or("").to_string();
    if size > 0 && ready == size {
        return Some((Phase::Ready, String::new()));
    }
    if last_error.contains(NO_BROWSER_MARKER) {
        return Some((Phase::NoBrowser, last_error));
    }
    if pool.is_null() || timed_out {
        // The viewer is still usable; the render problem shows up on the Connections page.
        return Some((Phase::Ready, last_error));
    }
    None
}

/// Process status of this generation: `Err` = stale generation (stop watching), `Ok(Some)` = the process has exited.
fn child_exit(inner: &Arc<Mutex<Inner>>, generation: u64) -> Result<Option<String>, ()> {
    let mut g = inner.lock().unwrap();
    if g.generation != generation {
        return Err(());
    }
    Ok(g.child.as_mut().and_then(|c| c.try_wait().ok().flatten()).map(|code| code.to_string()))
}

/// Wait for /status to answer, then for the render pool to be ready or report a missing browser; then watch the process.
fn watch_startup(app: AppHandle, inner: Arc<Mutex<Inner>>, generation: u64, port: u16) {
    let deadline = Instant::now() + START_TIMEOUT;
    let mut status = loop {
        thread::sleep(Duration::from_millis(300));
        match child_exit(&inner, generation) {
            Err(()) => return,
            Ok(Some(code)) => return set_phase(&inner, generation, Phase::Failed, format!("lakard stopped while starting ({code})")),
            Ok(None) => {}
        }
        if let Some(json) = http_get_json(port, "/status") {
            if json["ok"] == true {
                break json;
            }
        }
        if Instant::now() > deadline {
            return set_phase(&inner, generation, Phase::Failed, format!("lakard did not answer at {} within {} seconds", daemon_url(port), START_TIMEOUT.as_secs()));
        }
    };
    let deadline = Instant::now() + POOL_TIMEOUT;
    loop {
        if let Some((phase, message)) = classify_pool(&status["data"]["pool"], Instant::now() > deadline) {
            set_phase(&inner, generation, phase, message);
            break;
        }
        thread::sleep(Duration::from_millis(500));
        match child_exit(&inner, generation) {
            Err(()) => return,
            Ok(Some(code)) => return set_phase(&inner, generation, Phase::Failed, format!("lakard stopped while starting ({code})")),
            Ok(None) => {}
        }
        if let Some(json) = http_get_json(port, "/status") {
            status = json;
        }
    }
    supervise(&app, &inner, generation);
}

/// Viewer permissions (`capabilities/viewer-window.json`) for lakard on `port` only. The file uses port `*`; it is added at
/// runtime because other apps on 127.0.0.1 can be shown inside the viewer (spec-app-preview), and on Windows Tauri's
/// scripts are injected into iframes too.
fn viewer_capability(port: u16) -> String {
    include_str!("../capabilities/viewer-window.json").replace("http://127.0.0.1:*", &daemon_url(port))
}

/// Once ready: when lakard stops unexpectedly, show the start screen with a failure message (Restart button).
fn supervise(app: &AppHandle, inner: &Arc<Mutex<Inner>>, generation: u64) {
    loop {
        thread::sleep(Duration::from_secs(1));
        match child_exit(inner, generation) {
            Err(()) => return,
            Ok(None) => {}
            Ok(Some(code)) => {
                set_phase(inner, generation, Phase::Failed, format!("lakard stopped unexpectedly ({code})"));
                if let Some(win) = app.get_webview_window("main") {
                    if let Ok(url) = tauri::Url::parse(splash_url()) {
                        let _ = win.navigate(url);
                    }
                }
                return;
            }
        }
    }
}

/// Stop lakard: close stdin (clean daemon shutdown, LAKAR_EXIT_ON_STDIN_CLOSE), then kill it if it hangs.
fn stop_daemon(app: &AppHandle) {
    let state = app.state::<DaemonState>();
    let (child, stdin) = {
        let mut g = state.inner.lock().unwrap();
        g.generation += 1;
        (g.child.take(), g.stdin.take())
    };
    drop(stdin);
    let Some(mut child) = child else { return };
    let deadline = Instant::now() + STOP_GRACE;
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// URL of the built-in start screen (frontendDist).
fn splash_url() -> &'static str {
    if cfg!(windows) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    }
}

fn restart_daemon_bg(app: &AppHandle) {
    let state = app.state::<DaemonState>();
    if state.restarting.swap(true, Ordering::SeqCst) {
        return;
    }
    {
        // The start screen sees "starting" right away instead of the old failed phase.
        let mut g = state.inner.lock().unwrap();
        g.phase = Phase::Starting;
        g.message.clear();
    }
    let restarting = state.restarting.clone();
    let app = app.clone();
    thread::spawn(move || {
        stop_daemon(&app);
        start_daemon(&app);
        restarting.store(false, Ordering::SeqCst);
        // The start screen waits for the daemon, then opens the viewer again (the port may change).
        if let Some(win) = app.get_webview_window("main") {
            if let Ok(url) = tauri::Url::parse(splash_url()) {
                let _ = win.navigate(url);
            }
        }
    });
}

fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// `lakar://join` invites waiting for the viewer to show in the main window (see deeplink::JoinQueue).
#[derive(Default)]
struct JoinState(Mutex<deeplink::JoinQueue>);

/// Send the main window to the viewer's Join dialog (filled in; the user still presses Join).
fn navigate_join(app: &AppHandle, port: u16, link: &deeplink::JoinLink) {
    let Some(win) = app.get_webview_window("main") else { return };
    if let Ok(url) = tauri::Url::parse(&deeplink::join_url(&daemon_url(port), link)) {
        let _ = win.navigate(url);
    }
}

/// Deep link from the OS (cold start, a second instance through single-instance, or a macOS event). The main window is
/// always shown; a link that fails validation is only logged (without the URL, because the token is a capability).
fn open_deep_link(app: &AppHandle, raw: &str) {
    show_main(app);
    let link = match deeplink::parse_join_link(raw) {
        Ok(link) => link,
        Err(reason) => {
            eprintln!("lakar desktop: deep link ignored ({reason})");
            return;
        }
    };
    let daemon = app.state::<DaemonState>();
    let (port, usable) = {
        let g = daemon.inner.lock().unwrap();
        (g.port, matches!(g.phase, Phase::Ready | Phase::NoBrowser))
    };
    // The viewer is not showing yet (start screen, lakard starting/failed/restarting): queue until it has loaded.
    let now = app.state::<JoinState>().0.lock().unwrap().offer(link, usable);
    if let Some(link) = now {
        navigate_join(app, port, &link);
    }
}

/// Installed builds (NSIS/MSI, deb/rpm, macOS bundle) register the scheme through `plugins.deep-link` in tauri.conf.json.
/// Debug builds and AppImage (no install step) register at runtime, as the plugin recommends.
#[cfg(any(windows, target_os = "linux"))]
fn register_deep_links(app: &AppHandle) {
    let appimage = cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_some();
    if cfg!(debug_assertions) || appimage {
        if let Err(e) = app.deep_link().register_all() {
            eprintln!("lakar desktop: could not register the {}:// scheme: {e}", deeplink::SCHEME);
        }
    }
}

fn setup_deep_links(app: &AppHandle) {
    #[cfg(any(windows, target_os = "linux"))]
    register_deep_links(app);
    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            open_deep_link(&handle, url.as_str());
        }
    });
    // Windows/Linux: a cold start link is in argv and the plugin reads it before the listener above is attached.
    // macOS sends it as an event (RunEvent::Opened) after setup, so the listener catches it.
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            open_deep_link(app, url.as_str());
        }
    }
}

#[tauri::command]
fn daemon_state(app: AppHandle, state: tauri::State<'_, DaemonState>) -> StatusDto {
    let g = state.inner.lock().unwrap();
    let log_file = resolve_log_file(&app);
    StatusDto {
        phase: g.phase,
        url: format!("{}/app/", daemon_url(g.port)),
        message: g.message.clone(),
        log: g.log.iter().rev().take(40).rev().cloned().collect(),
        log_file,
    }
}

fn resolve_log_file(app: &AppHandle) -> String {
    app.path()
        .app_log_dir()
        .map(|d| dunce::simplified(&d).join("lakard.log").display().to_string())
        .unwrap_or_default()
}

#[tauri::command]
fn restart_daemon(app: AppHandle) {
    restart_daemon_bg(&app);
}

/// File name (in the app config directory) that stores the viewer's theme choice for the next launch.
const THEME_FILE: &str = "theme";

/// The viewer's theme choice in Settings → General (`lakar.viewer.theme`: `system | light | dark`).
#[derive(Clone, Copy, Debug, PartialEq)]
enum UiTheme {
    System,
    Light,
    Dark,
}

/// Stored/sent value → choice; anything but the three valid values → `None` (the caller uses `System`).
fn parse_ui_theme(value: &str) -> Option<UiTheme> {
    match value.trim() {
        "system" => Some(UiTheme::System),
        "light" => Some(UiTheme::Light),
        "dark" => Some(UiTheme::Dark),
        _ => None,
    }
}

fn ui_theme_name(theme: UiTheme) -> &'static str {
    match theme {
        UiTheme::System => "system",
        UiTheme::Light => "light",
        UiTheme::Dark => "dark",
    }
}

/// Native window theme. The webview follows it (`prefers-color-scheme` of the start screen and viewer); `None` = follow the OS.
fn native_theme(theme: UiTheme) -> Option<Theme> {
    match theme {
        UiTheme::System => None,
        UiTheme::Light => Some(Theme::Light),
        UiTheme::Dark => Some(Theme::Dark),
    }
}

/// Native background color before the page paints = the start screen's `--bg` (ui/index.html); `System` = platform default.
fn window_background(theme: UiTheme) -> Option<Color> {
    match theme {
        UiTheme::System => None,
        UiTheme::Light => Some(Color(0xfa, 0xfa, 0xfa, 0xff)),
        UiTheme::Dark => Some(Color(0x11, 0x11, 0x13, 0xff)),
    }
}

fn apply_ui_theme(config: &mut WindowConfig, theme: UiTheme) {
    config.theme = native_theme(theme);
    config.background_color = window_background(theme);
}

fn theme_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| dunce::simplified(&d).join(THEME_FILE))
}

/// Saved choice; missing/broken file → `System` (the old behavior: follow the OS).
fn read_ui_theme(path: Option<&Path>) -> UiTheme {
    path.and_then(|p| fs::read_to_string(p).ok()).and_then(|s| parse_ui_theme(&s)).unwrap_or(UiTheme::System)
}

/// Called by the viewer (theme.ts) on start and when the choice changes: save it for the next start screen and
/// apply it to the current window (the start screen after a lakard restart uses the new theme).
#[tauri::command]
async fn set_ui_theme(app: AppHandle, theme: String) -> Result<(), String> {
    let theme = parse_ui_theme(&theme).ok_or_else(|| format!("unknown theme: {theme}"))?;
    let name = ui_theme_name(theme);
    if let Some(path) = theme_file(&app) {
        // The viewer calls this on every load: write only when the content changes.
        if fs::read_to_string(&path).ok().as_deref().map(str::trim) != Some(name) {
            fs::write(&path, name).map_err(|e| format!("could not write {}: {e}", path.display()))?;
        }
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_theme(native_theme(theme));
        let _ = win.set_background_color(window_background(theme));
    }
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Lakar", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "Restart lakard", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Lakar", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &restart, &separator, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Lakar")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "restart" => restart_daemon_bg(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// `dir/name`, or `dir/name (2).ext`, `(3)`, … when it already exists (downloads never overwrite older files).
fn unique_path(dir: &Path, name: &str, exists: impl Fn(&Path) -> bool) -> PathBuf {
    let first = dir.join(name);
    if !exists(&first) {
        return first;
    }
    let file = Path::new(name);
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.to_string());
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut n = 2u32;
    loop {
        let candidate = dir.join(format!("{stem} ({n}){ext}"));
        if !exists(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Download file name from the destination the webview suggests (name from `<a download>`/server); empty → `export.png`.
fn download_name(suggested: &Path) -> String {
    suggested
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "export.png".to_string())
}

/// macOS traffic lights position (top-left edge of the buttons, ±14px tall): vertical center of the viewer title bar (44px).
const TRAFFIC_LIGHTS: LogicalPosition = LogicalPosition { x: 16.0, y: 15.0 };

/// The viewer's custom title bar (tabs + its own window buttons): Windows/Linux drop the native decorations; macOS uses an
/// Overlay title bar without a title so the native traffic lights sit on top of the tab strip.
fn apply_chrome(config: &mut WindowConfig, macos: bool) {
    if macos {
        config.decorations = true;
        config.title_bar_style = TitleBarStyle::Overlay;
        config.hidden_title = true;
        config.traffic_light_position = Some(TRAFFIC_LIGHTS);
    } else {
        config.decorations = false;
    }
}

/// Main window from `tauri.conf.json` (`create: false`) with a download handler: the viewer's Export PNG is saved to the
/// OS Downloads folder and never overwrites an existing file. `apply_chrome` sets the window decorations.
fn build_main_window(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .ok_or("the main window config is missing from tauri.conf.json")?;
    apply_chrome(&mut config, cfg!(target_os = "macos"));
    // Apply the Settings theme before the window is created: the start screen paints with the right color at once.
    apply_ui_theme(&mut config, read_ui_theme(theme_file(app).as_deref()));
    WebviewWindowBuilder::from_config(app, &config)?
        .on_download(|webview, event| {
            if let DownloadEvent::Requested { destination, .. } = event {
                if let Ok(dir) = webview.path().download_dir() {
                    let name = download_name(destination.as_path());
                    *destination = unique_path(&dir, &name, |p| p.exists());
                }
            }
            true
        })
        .on_page_load(|win, payload| {
            // A pending invite opens as soon as the lakard viewer (current port) has loaded.
            let finished = matches!(payload.event(), PageLoadEvent::Finished);
            let app = win.app_handle().clone();
            let port = app.state::<DaemonState>().inner.lock().unwrap().port;
            let ready = app.state::<JoinState>().0.lock().unwrap().page_load(payload.url(), finished, port);
            if let Some(link) = ready {
                // Navigate outside the page load callback (the callback runs on the webview's main thread).
                thread::spawn(move || navigate_join(&app, port, &link));
            }
        })
        .build()?;
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        // A second instance only shows the existing window (one daemon per data dir). The `deep-link` feature
        // passes `lakar://…` from the second instance's argv (Windows/Linux) to the deep-link plugin before this callback.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        // The `lakar://` scheme (plugins.deep-link in tauri.conf.json); must be registered after single-instance.
        .plugin(tauri_plugin_deep_link::init())
        // Automatic updater (latest.json endpoint on the GitHub Release; commands in the updates module).
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Opener: the webview ignores `window.open`, so external URLs (the viewer's OAuth sign-in) open in the
        // system browser through `plugin:opener|open_url` (the `opener:default` permission in viewer-window.json).
        .plugin(tauri_plugin_opener::init())
        // Native OS dialog: the viewer picks the export folder through `plugin:dialog|open`
        // (only `dialog:allow-open` in viewer-window.json; save/message are not granted).
        .plugin(tauri_plugin_dialog::init())
        .manage(DaemonState::default())
        .manage(updates::PendingUpdate::default())
        .manage(JoinState::default())
        .invoke_handler(tauri::generate_handler![
            daemon_state,
            restart_daemon,
            set_ui_theme,
            updates::app_version,
            updates::check_update,
            updates::download_update,
            updates::install_update,
            updates::relaunch_app,
            updates::update_channel,
            updates::set_update_channel
        ])
        .setup(|app| {
            build_main_window(app.handle())?;
            build_tray(app.handle())?;
            start_daemon(app.handle());
            setup_deep_links(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window only hides it; the daemon keeps running (quit from the tray).
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("could not start the Lakar app");

    app.run(|app, event| match event {
        RunEvent::Exit => stop_daemon(app),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unique_path_keeps_free_name() {
        let dir = Path::new("dl");
        assert_eq!(unique_path(dir, "a@2x.png", |_| false), dir.join("a@2x.png"));
    }

    #[test]
    fn unique_path_numbers_taken_names() {
        let dir = Path::new("dl");
        let taken = [dir.join("a@2x.png"), dir.join("a@2x (2).png")];
        assert_eq!(unique_path(dir, "a@2x.png", |p| taken.iter().any(|t| t == p)), dir.join("a@2x (3).png"));
        assert_eq!(unique_path(dir, "README", |p| p == dir.join("README")), dir.join("README (2)"));
    }

    #[test]
    fn chrome_windows_linux_drops_native_decorations() {
        let mut config = WindowConfig::default();
        apply_chrome(&mut config, false);
        assert!(!config.decorations);
        assert_eq!(config.title_bar_style, TitleBarStyle::Visible);
    }

    #[test]
    fn chrome_macos_overlays_traffic_lights() {
        let mut config = WindowConfig::default();
        apply_chrome(&mut config, true);
        assert!(config.decorations);
        assert_eq!(config.title_bar_style, TitleBarStyle::Overlay);
        assert!(config.hidden_title);
        assert_eq!(config.traffic_light_position, Some(TRAFFIC_LIGHTS));
    }

    /// Window permissions used by the viewer title bar (buttons + drag region); nothing more.
    const WINDOW_PERMISSIONS: [&str; 6] = [
        "core:window:allow-minimize",
        "core:window:allow-toggle-maximize",
        "core:window:allow-internal-toggle-maximize",
        "core:window:allow-close",
        "core:window:allow-start-dragging",
        "core:window:allow-is-maximized",
    ];

    #[test]
    fn viewer_capability_is_narrow_remote_loopback() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/viewer-window.json")).unwrap();
        assert_eq!(cap["remote"]["urls"], json!(["http://127.0.0.1:*"]));
        assert_eq!(cap["windows"], json!(["main"]));
        // App commands for the remote page: theme sync + updater + the default URL opener
        // (OAuth sign-in; `window.open` is a no-op in the webview) + setFocus for the first-run gate
        // (focus returns after signing in in the browser, spec-first-run-signin) + the open dialog to
        // pick the export folder natively; not daemon_state/restart_daemon.
        let mut expected: Vec<&str> = WINDOW_PERMISSIONS.to_vec();
        expected.extend([
            "core:window:allow-set-focus",
            "allow-set-ui-theme",
            "allow-app-version",
            "allow-check-update",
            "allow-download-update",
            "allow-install-update",
            "allow-relaunch-app",
            "allow-update-channel",
            "allow-set-update-channel",
            "opener:default",
            "dialog:allow-open",
        ]);
        assert_eq!(cap["permissions"], json!(expected));
    }

    /// An app shown on the canvas (spec-app-preview) can live on 127.0.0.1 with another port: it must not call any
    /// command, and before lakard starts no http page may.
    #[test]
    fn viewer_capability_only_covers_the_daemon_port() {
        use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};
        let app = mock_builder().build(tauri::generate_context!(test = true)).unwrap();
        let win = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let allowed = |url: &str| {
            let res = get_ipc_response(
                &win,
                tauri::webview::InvokeRequest {
                    cmd: "plugin:window|is_maximized".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: url.parse().unwrap(),
                    body: tauri::ipc::InvokeBody::default(),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_string(),
                },
            );
            res.map_err(|e| e.to_string())
        };
        assert!(allowed("http://127.0.0.1:7466/app/").unwrap_err().contains("not allowed"));
        app.add_capability(viewer_capability(7466)).unwrap();
        assert!(allowed("http://127.0.0.1:7466/app/").is_ok());
        for url in ["http://127.0.0.1:3000/", "http://127.0.0.1/app/", "http://localhost:7466/app/"] {
            assert!(allowed(url).unwrap_err().contains("not allowed"), "{url}");
        }
    }

    #[test]
    fn start_screen_capability_has_window_controls() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert!(cap.get("remote").is_none());
        let perms = cap["permissions"].as_array().unwrap();
        // The app's ACL manifest (build.rs) means the start screen commands must be allowed explicitly.
        for p in WINDOW_PERMISSIONS.iter().chain(&["allow-daemon-state", "allow-restart-daemon"]) {
            assert!(perms.contains(&json!(p)), "{p} is missing from default.json");
        }
    }

    #[test]
    fn build_manifest_lists_every_command() {
        let build = include_str!("../build.rs");
        for cmd in ["daemon_state", "restart_daemon", "set_ui_theme", "app_version", "check_update", "download_update", "install_update", "relaunch_app", "update_channel", "set_update_channel"] {
            assert!(build.contains(&format!("\"{cmd}\"")), "{cmd} is missing from the build.rs manifest");
        }
    }

    #[test]
    fn deep_link_scheme_is_configured() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["plugins"]["deep-link"]["desktop"]["schemes"], json!([deeplink::SCHEME]));
    }

    #[test]
    fn ui_theme_parses_only_known_values() {
        assert_eq!(parse_ui_theme("light"), Some(UiTheme::Light));
        assert_eq!(parse_ui_theme("dark\r\n"), Some(UiTheme::Dark));
        assert_eq!(parse_ui_theme("system"), Some(UiTheme::System));
        for v in ["", "Dark", "blue"] {
            assert_eq!(parse_ui_theme(v), None);
        }
        for t in [UiTheme::System, UiTheme::Light, UiTheme::Dark] {
            assert_eq!(parse_ui_theme(ui_theme_name(t)), Some(t));
        }
    }

    #[test]
    fn ui_theme_sets_native_theme_and_background() {
        let mut config = WindowConfig::default();
        apply_ui_theme(&mut config, UiTheme::Dark);
        assert_eq!(config.theme, Some(Theme::Dark));
        assert_eq!(config.background_color, Some(Color(0x11, 0x11, 0x13, 0xff)));
        apply_ui_theme(&mut config, UiTheme::Light);
        assert_eq!(config.theme, Some(Theme::Light));
        assert_eq!(config.background_color, Some(Color(0xfa, 0xfa, 0xfa, 0xff)));
        // System: back to the old behavior (follow the OS, default background).
        apply_ui_theme(&mut config, UiTheme::System);
        assert_eq!(config.theme, None);
        assert_eq!(config.background_color, None);
    }

    #[test]
    fn read_ui_theme_falls_back_to_system() {
        let dir = std::env::temp_dir().join(format!("lakar-theme-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(THEME_FILE);
        assert_eq!(read_ui_theme(None), UiTheme::System);
        assert_eq!(read_ui_theme(Some(&file)), UiTheme::System);
        fs::write(&file, "dark").unwrap();
        assert_eq!(read_ui_theme(Some(&file)), UiTheme::Dark);
        fs::write(&file, "garbage").unwrap();
        assert_eq!(read_ui_theme(Some(&file)), UiTheme::System);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_node_copy_reuses_and_refreshes() {
        let root = std::env::temp_dir().join(format!("lakar-mcp-node-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let node = root.join("lakar-node.exe");
        fs::write(&node, b"node-v1").unwrap();
        let dir = root.join("mcp");
        let dst = mcp_node_copy(&node, &dir, "0.1.4").unwrap();
        assert_eq!(dst, dir.join("lakar-node.exe"));
        assert_eq!(fs::read(&dst).unwrap(), b"node-v1");
        // Same version + size → the old copy is reused (not copied again).
        fs::write(&dst, b"keep-me").unwrap();
        fs::write(&node, b"node-v2").unwrap();
        fs::write(dir.join("lakar-node.version"), format!("0.1.4 {}", b"node-v2".len())).unwrap();
        assert_eq!(fs::read(mcp_node_copy(&node, &dir, "0.1.4").unwrap()).unwrap(), b"keep-me");
        // Version changed → replaced; leftover `*.old` files are cleaned up.
        fs::write(dir.join("lakar-node.exe.1.old"), b"stale").unwrap();
        assert_eq!(fs::read(mcp_node_copy(&node, &dir, "0.1.5").unwrap()).unwrap(), b"node-v2");
        assert!(!dir.join("lakar-node.exe.1.old").exists());
        assert!(!dir.join("lakar-node.exe.tmp").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn download_name_falls_back() {
        assert_eq!(download_name(Path::new("/home/u/Downloads/x-hero@1x.png")), "x-hero@1x.png");
        assert_eq!(download_name(Path::new("")), "export.png");
    }

    #[test]
    fn dechunk_joins_chunks() {
        assert_eq!(dechunk("5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n").as_deref(), Some("hello world"));
    }

    #[test]
    fn dechunk_rejects_truncated_body() {
        assert_eq!(dechunk("a\r\nshort"), None);
    }

    #[test]
    fn pool_ready_when_all_pages_ready() {
        assert_eq!(classify_pool(&json!({"size": 2, "ready": 2}), false), Some((Phase::Ready, String::new())));
    }

    #[test]
    fn pool_no_browser_from_marker() {
        let pool = json!({"size": 2, "ready": 0, "lastError": format!("{NO_BROWSER_MARKER} (tried: Google Chrome, Microsoft Edge)")});
        assert_eq!(classify_pool(&pool, false).map(|(phase, _)| phase), Some(Phase::NoBrowser));
    }

    #[test]
    fn pool_warming_keeps_waiting() {
        assert_eq!(classify_pool(&json!({"size": 2, "ready": 1}), false), None);
    }

    #[test]
    fn pool_timeout_or_missing_opens_viewer() {
        let pool = json!({"size": 2, "ready": 0, "lastError": "Chromium render failed: x"});
        assert_eq!(classify_pool(&pool, true), Some((Phase::Ready, "Chromium render failed: x".to_string())));
        assert_eq!(classify_pool(&serde_json::Value::Null, false), Some((Phase::Ready, String::new())));
    }

    #[test]
    fn pick_port_reuses_saved_fallback_port() {
        let dir = std::env::temp_dir().join(format!("lakar-port-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("port");
        // Hold 7466 when it is free so the fallback path is tested (if another process has it, the result is the same).
        let _hold = TcpListener::bind(("127.0.0.1", DEFAULT_PORT)).ok();
        let first = pick_port(&file);
        assert_ne!(first, DEFAULT_PORT);
        assert_eq!(pick_port(&file), first);
        let _ = fs::remove_dir_all(&dir);
    }
}
