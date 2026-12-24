//! What a phone does its own way: the window's place and the title bar don't exist there, updates are in
//! Updater.kt, and the piano comes out of the app on the first start (Files.kt).

use crate::words::tr;
use std::path::Path;
use std::time::Duration;

/// Waits until Files.kt has taken the piano out of the app: a few seconds, once per version of the piano.
pub async fn piano_there(files: &Path) -> Result<(), String> {
    let (ready, full) = (files.join("piano/ready"), files.join("piano-full"));
    for _ in 0..1200 {
        if ready.is_file() {
            return Ok(());
        }
        if full.is_file() {
            return Err(tr("There isn't enough room on this phone for the piano. Free about 150 MB, then open Kanade again."));
        }
        let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(100))).await;
    }
    Err(tr("The piano didn't come out of the app. Open Kanade again."))
}

/// The same commands as on Windows, so the page can ask without knowing where it runs.
pub mod window {
    use serde::Serialize;

    #[derive(Default)]
    pub struct WindowMemory;

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct WindowPrefs {
        remember: bool,
        fullscreen: bool,
    }

    pub fn track<R: tauri::Runtime>(_: &tauri::Window<R>, _: &tauri::WindowEvent) {}

    #[tauri::command]
    pub fn window_prefs() -> WindowPrefs {
        WindowPrefs { remember: false, fullscreen: true }
    }
    #[tauri::command]
    pub fn set_remember_window() {}
    #[tauri::command]
    pub fn set_fullscreen() -> bool {
        true
    }
    #[tauri::command]
    pub fn set_title_bar() {}
}

/// The page asks Updater.kt instead.
pub mod update {
    const ELSEWHERE: &str = "The phone app updates itself another way.";

    #[tauri::command]
    pub fn check_update() -> Result<(), String> {
        Err(ELSEWHERE.into())
    }
    #[tauri::command]
    pub fn install_update() -> Result<(), String> {
        Err(ELSEWHERE.into())
    }
    #[tauri::command]
    pub fn open_release_page() -> Result<(), String> {
        Err(ELSEWHERE.into())
    }
}
