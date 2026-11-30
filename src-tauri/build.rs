fn main() {
    // Every app command is listed so it can be granted per window: `cf_report` is called from a remote page (the
    // hidden Cloudflare window) and must not be reachable from anywhere else, and the main window gets the rest.
    const COMMANDS: &[&str] = &[
        "home",
        "series",
        "search",
        "yt_catalog",
        "hd_catalog",
        "video",
        "video_4hd",
        "history_get",
        "history_progress",
        "history_mark_watched",
        "history_set_skip",
        "history_remove",
        "sync_connect",
        "sync_disconnect",
        "sync_pull",
        "sync_state",
        "settings_get",
        "settings_set",
        "update_check",
        "update_install",
        "update_state",
        "app_version",
        "win_pin",
        "win_fullscreen",
        "win_mini",
        "cf_report",
        "debug_log",
        "debug_autotest",
        "debug_exit",
    ];
    let attrs = tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}
