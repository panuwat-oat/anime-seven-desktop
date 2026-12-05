//! Native folder picker (tauri-plugin-dialog). The plugin pulls in rfd, whose Common Controls v6 import makes the plain
//! `cargo test` executable fail to load when the manifest is not linked: unit tests get a stub instead.
use std::path::PathBuf;

#[cfg(not(test))]
pub fn init<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_dialog::init()
}

/// Blocks until the user picks a folder (None = cancelled). Call from an async command, never the main thread.
#[cfg(not(test))]
pub fn pick_folder(app: &tauri::AppHandle, start: PathBuf) -> Option<PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog().file().set_directory(start).blocking_pick_folder().and_then(|p| p.into_path().ok())
}

#[cfg(test)]
pub fn pick_folder(_app: &tauri::AppHandle, _start: PathBuf) -> Option<PathBuf> {
    None
}

/// Save dialog; None = cancelled. Same rules as `pick_folder`.
#[cfg(not(test))]
pub fn pick_save(app: &tauri::AppHandle, name: &str, filter_name: &str, ext: &str) -> Option<PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog().file().set_file_name(name).add_filter(filter_name, &[ext]).blocking_save_file().and_then(|p| p.into_path().ok())
}

#[cfg(test)]
pub fn pick_save(_app: &tauri::AppHandle, _name: &str, _filter_name: &str, _ext: &str) -> Option<PathBuf> {
    None
}
