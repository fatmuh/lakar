// App commands are registered in the ACL manifest: the `allow-<command>` permissions are generated automatically, and
// every command must be allowed explicitly in capabilities/*.json (start screen: daemon_state, restart_daemon; viewer:
// set_ui_theme + the updater commands in updates.rs).
const COMMANDS: &[&str] = &[
    "daemon_state",
    "restart_daemon",
    "set_ui_theme",
    "app_version",
    "check_update",
    "download_update",
    "install_update",
    "relaunch_app",
    "update_channel",
    "set_update_channel",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("could not run tauri-build");
}
