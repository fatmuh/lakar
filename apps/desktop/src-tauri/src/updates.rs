// Automatic app updater (tauri-plugin-updater): static `latest.json` endpoint on the fatmuh/lakar GitHub Release.
// The viewer (remote origin http://127.0.0.1) calls the commands here through `__TAURI__.core.invoke` (the
// `set_ui_theme` pattern), not the updater's JS plugin, so it does not rely on injecting plugin JS into a remote origin.
// `PendingUpdate` keeps the `Update` from the last check together with the downloaded bytes: the "Restart now" banner
// installs without downloading again; the manual "Download and install" path downloads + installs in one call (progress
// through a Channel). A `std::sync::Mutex` guard is not Send, so `Update` is cloned out of the lock before an await.
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager, Url};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

/// Update channel per installation (Settings → Updates). Stable uses the endpoint from
/// `tauri.conf.json` as usual; Nightly swaps the endpoint on each check.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum UpdateChannel {
    Stable,
    Nightly,
}

/// `latest.json` endpoint of the nightly channel. Nightly releases use a unique `nightly-<ts>` tag
/// (immutable releases do not allow a rolling tag), so CI keeps the static feed on the
/// `nightly-feed` branch, served by raw.githubusercontent.com.
const NIGHTLY_ENDPOINT: &str =
    "https://raw.githubusercontent.com/fatmuh/lakar/nightly-feed/latest.json";

/// Plain text file in app_config_dir (the `theme` pattern) holding `stable`/`nightly`; created only when
/// the user chooses explicitly. Without the file, the channel is derived from the running version.
const CHANNEL_FILE: &str = "update-channel";

/// Stored/sent value → channel; anything but the two valid values → `None` (a broken file counts as missing).
fn parse_channel(value: &str) -> Option<UpdateChannel> {
    match value.trim() {
        "stable" => Some(UpdateChannel::Stable),
        "nightly" => Some(UpdateChannel::Nightly),
        _ => None,
    }
}

fn channel_name(channel: UpdateChannel) -> &'static str {
    match channel {
        UpdateChannel::Stable => "stable",
        UpdateChannel::Nightly => "nightly",
    }
}

/// Effective channel + whether it came from the saved file. Order: valid file → the running version's
/// pre-release starts with `nightly` (whoever installed a nightly chose nightly) → stable.
fn effective_channel(saved: Option<&str>, version: &str) -> (UpdateChannel, bool) {
    if let Some(channel) = saved.and_then(parse_channel) {
        return (channel, true);
    }
    let prerelease = version.split('-').nth(1).unwrap_or("");
    if prerelease.starts_with("nightly") {
        (UpdateChannel::Nightly, false)
    } else {
        (UpdateChannel::Stable, false)
    }
}

fn channel_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| dunce::simplified(&d).join(CHANNEL_FILE))
}

/// Raw content of the channel file; missing/unreadable file → `None` (the derived default is used).
fn saved_channel(app: &AppHandle) -> Option<String> {
    channel_file(app).and_then(|p| fs::read_to_string(p).ok())
}

/// Channel info for the UI (camelCase): `saved` = an explicit saved choice, not derived from the version.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateChannelInfo {
    pub channel: String,
    pub saved: bool,
}

/// Current effective channel (saved, or derived from the running version).
#[tauri::command]
pub fn update_channel(app: AppHandle) -> UpdateChannelInfo {
    let version = app.package_info().version.to_string();
    let (channel, saved) = effective_channel(saved_channel(&app).as_deref(), &version);
    UpdateChannelInfo { channel: channel_name(channel).to_string(), saved }
}

/// Save the channel choice and drop the pending update (its bytes go too; the download can be repeated).
/// The generation is raised so a check in progress drops its stale result.
#[tauri::command]
pub fn set_update_channel(app: AppHandle, pending: tauri::State<'_, PendingUpdate>, channel: String) -> Result<UpdateChannelInfo, String> {
    let channel = parse_channel(&channel).ok_or_else(|| format!("unknown channel: {channel}"))?;
    let name = channel_name(channel);
    if let Some(path) = channel_file(&app) {
        // Write only when the content changes (the set_ui_theme pattern).
        if fs::read_to_string(&path).ok().as_deref().map(str::trim) != Some(name) {
            fs::write(&path, name).map_err(|e| format!("could not write {}: {e}", path.display()))?;
        }
    }
    pending.clear_and_bump();
    Ok(UpdateChannelInfo { channel: name.to_string(), saved: true })
}

/// Update metadata for the UI (camelCase serialization, like the other command fields).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    /// The channel that found this update; another channel's `latest.json` may have a different version.
    pub channel: String,
}

impl UpdateMetadata {
    fn new(update: &Update, channel: UpdateChannel) -> Self {
        Self {
            version: update.version.clone(),
            current_version: update.current_version.clone(),
            notes: update.body.clone(),
            // Release date from the raw latest.json (RFC3339): `Update::date` uses a `time` type
            // that is not a direct dependency of the app.
            pub_date: update.raw_json.get("pub_date").and_then(|v| v.as_str()).map(str::to_owned),
            channel: channel_name(channel).to_string(),
        }
    }
}

/// Download progress events for `tauri::ipc::Channel`; same shape as the updater JS plugin's DownloadEvent:
/// `{event:"started",data:{contentLength}}`, `{event:"progress",data:{chunkLength}}`, `{event:"finished"}`.
#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum DownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started { content_length: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Progress { chunk_length: usize },
    Finished,
}

/// The update from the last check + the downloaded bytes (when `download_update` has fetched them).
/// `channel` is recorded so the download metadata reports the same channel as its check.
#[derive(Clone)]
struct Pending {
    update: Update,
    channel: UpdateChannel,
    bytes: Option<Vec<u8>>,
}

/// App state: `Mutex<Option<Pending>>` (empty until `check_update` first finds an
/// update) + a `generation` that goes up on every `set_update_channel` to drop stale check results.
#[derive(Default)]
pub struct PendingUpdate {
    pending: Mutex<Option<Pending>>,
    generation: AtomicU64,
}

impl PendingUpdate {
    /// Copy of the current `Pending` (the guard is released before an await).
    fn pending(&self) -> Option<Pending> {
        self.pending.lock().unwrap().clone()
    }

    fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Change the channel: drop the pending update (update + bytes) and raise the generation, so a check
    /// running on the old channel drops its result (CHANNEL_CHANGED).
    fn clear_and_bump(&self) {
        *self.pending.lock().unwrap() = None;
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    /// Store the latest check result (a new update never has bytes yet).
    fn set_update(&self, update: Option<Update>, channel: UpdateChannel) {
        *self.pending.lock().unwrap() = update.map(|update| Pending { update, channel, bytes: None });
    }

    /// Attach the downloaded bytes, only when the same update is still pending.
    fn set_bytes(&self, update: &Update, bytes: Vec<u8>) {
        let mut g = self.pending.lock().unwrap();
        if let Some(p) = g.as_mut() {
            if p.update.version == update.version {
                p.bytes = Some(bytes);
            }
        }
    }
}

/// Forward the plugin's download progress to the Channel: `started` once on the first chunk (content_length from the
/// header), `progress` per chunk, `finished` at the end.
fn send_started(on_progress: &Channel<DownloadEvent>, content_length: Option<u64>) {
    let _ = on_progress.send(DownloadEvent::Started { content_length });
}

fn send_progress(on_progress: &Channel<DownloadEvent>, chunk_length: usize) {
    let _ = on_progress.send(DownloadEvent::Progress { chunk_length });
}

fn send_finished(on_progress: &Channel<DownloadEvent>) {
    let _ = on_progress.send(DownloadEvent::Finished);
}

const NO_UPDATE: &str = "no update is pending; run check_update first";

/// The running app version (used by Settings → Updates and the "Updated to Lakar x.y" banner).
#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Endpoint 404/non-2xx or invalid JSON → `RELEASE_NOT_FOUND: <detail>` (not "up to date",
/// so the viewer can tell that a channel is empty). Other errors are passed through as usual.
fn update_check_error(e: UpdaterError) -> String {
    match e {
        UpdaterError::ReleaseNotFound => "RELEASE_NOT_FOUND: no release found at the update endpoint".to_string(),
        other => other.to_string(),
    }
}

/// Check for an update on the effective channel's endpoint: stable → `app.updater()` (config in tauri.conf.json,
/// same as before), nightly → `updater_builder` with the `nightly/latest.json` endpoint
/// (pubkey/installMode still come from the config). `Some` → the update is stored as pending.
/// When the channel changes during a check, the result is dropped and `CHANNEL_CHANGED` is returned
/// (the viewer has already started a new check on the new channel, so this error is not shown).
#[tauri::command]
pub async fn check_update(app: AppHandle, pending: tauri::State<'_, PendingUpdate>) -> Result<Option<UpdateMetadata>, String> {
    let generation = pending.generation();
    let version = app.package_info().version.to_string();
    let (channel, _) = effective_channel(saved_channel(&app).as_deref(), &version);
    let updater = match channel {
        UpdateChannel::Stable => app.updater().map_err(|e| e.to_string())?,
        UpdateChannel::Nightly => app
            .updater_builder()
            .endpoints(vec![Url::parse(NIGHTLY_ENDPOINT).map_err(|e| e.to_string())?])
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?,
    };
    let update = updater.check().await.map_err(update_check_error)?;
    if pending.generation() != generation {
        return Err(format!("CHANNEL_CHANGED: update channel changed while checking (channel is now {})", channel_name(channel)));
    }
    let metadata = update.as_ref().map(|u| UpdateMetadata::new(u, channel));
    pending.set_update(update, channel);
    Ok(metadata)
}

/// Download the pending update (without installing): the bytes are kept so "Restart now" does not download again.
#[tauri::command]
pub async fn download_update(pending: tauri::State<'_, PendingUpdate>, on_progress: Channel<DownloadEvent>) -> Result<UpdateMetadata, String> {
    let p = pending.pending().ok_or(NO_UPDATE)?;
    let mut started = false;
    let bytes = p
        .update
        .download(
            |chunk_length, content_length| {
                if !started {
                    started = true;
                    send_started(&on_progress, content_length);
                }
                send_progress(&on_progress, chunk_length);
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    send_finished(&on_progress);
    pending.set_bytes(&p.update, bytes);
    Ok(UpdateMetadata::new(&p.update, p.channel))
}

/// Install the pending update: bytes already downloaded are used directly ("Restart now" banner), otherwise
/// download + install in one step with progress through a Channel ("Download and install" button).
#[tauri::command]
pub async fn install_update(pending: tauri::State<'_, PendingUpdate>, on_progress: Channel<DownloadEvent>) -> Result<(), String> {
    let p = pending.pending().ok_or(NO_UPDATE)?;
    if let Some(bytes) = p.bytes {
        // Windows: install exits on its own once the updater's installer has been launched.
        p.update.install(bytes).map_err(|e| e.to_string())
    } else {
        let mut started = false;
        p.update
            .download_and_install(
                |chunk_length, content_length| {
                    if !started {
                        started = true;
                        send_started(&on_progress, content_length);
                    }
                    send_progress(&on_progress, chunk_length);
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())?;
        send_finished(&on_progress);
        Ok(())
    }
}

/// Restart the app (macOS/Linux: runs the version just installed). On Windows install exits on its own
/// and the installer restarts the app, so this command never gets to run there.
#[tauri::command]
pub fn relaunch_app(app: AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_parses_only_known_values() {
        assert_eq!(parse_channel("stable"), Some(UpdateChannel::Stable));
        assert_eq!(parse_channel("nightly\r\n"), Some(UpdateChannel::Nightly));
        for v in ["", "Nightly", "beta", "stable nightly"] {
            assert_eq!(parse_channel(v), None);
        }
        for c in [UpdateChannel::Stable, UpdateChannel::Nightly] {
            assert_eq!(parse_channel(channel_name(c)), Some(c));
        }
    }

    #[test]
    fn effective_channel_saved_file_wins() {
        // An explicit choice beats the running version (E11: saved nightly + stable installer).
        assert_eq!(effective_channel(Some("nightly"), "0.1.8"), (UpdateChannel::Nightly, true));
        assert_eq!(effective_channel(Some("stable\n"), "0.1.9-nightly.202611251800"), (UpdateChannel::Stable, true));
    }

    #[test]
    fn effective_channel_derives_from_running_version() {
        assert_eq!(effective_channel(None, "0.1.9-nightly.202611251800"), (UpdateChannel::Nightly, false));
        assert_eq!(effective_channel(None, "0.1.8"), (UpdateChannel::Stable, false));
        // Old nightly (embedded version 0.1.0 without a suffix) → derived stable.
        assert_eq!(effective_channel(None, "0.1.0"), (UpdateChannel::Stable, false));
    }

    #[test]
    fn effective_channel_ignores_broken_saved_value() {
        assert_eq!(effective_channel(Some("beta"), "0.1.9-nightly.202611251800"), (UpdateChannel::Nightly, false));
        assert_eq!(effective_channel(Some("beta"), "0.1.8"), (UpdateChannel::Stable, false));
    }
}
