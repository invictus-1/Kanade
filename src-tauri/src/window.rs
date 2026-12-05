//! Remembers the main window between runs: its size and place when windowed, and whether
//! it was maximised or full screen. The window starts hidden (tauri.conf.json) and is shown
//! once it has been put back, so it never opens small and then jumps.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow, Window, WindowEvent};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Saved {
    /// The player's choice in Settings; off means every start uses the default size.
    pub remember: bool,
    /// The last windowed size and place (kept while maximised or full screen, for coming back).
    pub rect: Option<Rect>,
    pub maximized: bool,
    pub fullscreen: bool,
}

impl Default for Saved {
    fn default() -> Self {
        Saved { remember: true, rect: None, maximized: false, fullscreen: false }
    }
}

/// The state as the window changes, written to disk when Kanade closes.
#[derive(Default)]
pub struct WindowMemory(Mutex<Saved>);

fn file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window.json"))
}

fn load<R: Runtime>(app: &AppHandle<R>) -> Saved {
    file(app).and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write<R: Runtime>(app: &AppHandle<R>, s: &Saved) {
    if let Some(f) = file(app) {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(f, serde_json::to_vec_pretty(s).unwrap_or_default());
    }
}

/// Whether enough of `r` (its title bar) is on one of the monitors now connected.
fn on_screen(r: &Rect, monitors: &[(i32, i32, u32, u32)]) -> bool {
    let (tx, ty) = (r.x + (r.width as i32).min(200) / 2, r.y + 16);
    monitors.iter().any(|&(x, y, w, h)| tx >= x && tx < x + w as i32 && ty >= y && ty < y + h as i32)
}

/// Puts the window back the way it was left, then shows it.
pub fn restore<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle();
    let saved = load(app);
    *app.state::<WindowMemory>().0.lock().unwrap() = saved.clone();
    if saved.remember {
        let monitors: Vec<_> = window
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| (m.position().x, m.position().y, m.size().width, m.size().height))
            .collect();
        if let Some(r) = saved.rect.filter(|r| r.width >= 400 && r.height >= 300) {
            let _ = window.set_size(PhysicalSize::new(r.width, r.height));
            if on_screen(&r, &monitors) {
                let _ = window.set_position(PhysicalPosition::new(r.x, r.y));
            } else {
                // Its monitor is gone: keep the size, centre it on this one.
                let _ = window.center();
            }
        }
        if saved.fullscreen {
            let _ = window.set_fullscreen(true);
        } else if saved.maximized {
            let _ = window.maximize();
        }
    }
    let _ = window.show();
    let _ = window.set_focus();
    // Note where it really ended up (centred, say), since moves before showing aren't tracked.
    note(
        app,
        window.is_maximized().unwrap_or(false),
        window.is_fullscreen().unwrap_or(false),
        window.outer_position().ok().zip(window.inner_size().ok()),
    );
}

fn note<R: Runtime>(app: &AppHandle<R>, maximized: bool, fullscreen: bool, place: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>) {
    let mem = app.state::<WindowMemory>();
    let mut s = mem.0.lock().unwrap();
    s.maximized = maximized;
    s.fullscreen = fullscreen;
    // The windowed size and place are kept while maximised or full screen, for coming back.
    if let (false, false, Some((p, size))) = (maximized, fullscreen, place) {
        s.rect = Some(Rect { x: p.x, y: p.y, width: size.width, height: size.height });
    }
}

/// Follows the main window's moves and resizes.
pub fn track<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            // Minimised windows report a far-off place; skip them.
            if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
                return;
            }
            note(
                window.app_handle(),
                window.is_maximized().unwrap_or(false),
                window.is_fullscreen().unwrap_or(false),
                window.outer_position().ok().zip(window.inner_size().ok()),
            );
        }
        WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => save(window.app_handle()),
        _ => {}
    }
}

/// Writes what the window looks like now.
pub fn save<R: Runtime>(app: &AppHandle<R>) {
    let s = app.state::<WindowMemory>().0.lock().unwrap().clone();
    write(app, &s);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowPrefs {
    remember: bool,
    fullscreen: bool,
}

#[tauri::command]
pub fn window_prefs(window: WebviewWindow) -> WindowPrefs {
    let remember = window.app_handle().state::<WindowMemory>().0.lock().unwrap().remember;
    WindowPrefs { remember, fullscreen: window.is_fullscreen().unwrap_or(false) }
}

#[tauri::command]
pub fn set_remember_window(app: AppHandle, remember: bool) {
    app.state::<WindowMemory>().0.lock().unwrap().remember = remember;
    save(&app);
}

/// Full screen on or off; returns the new state.
#[tauri::command]
pub fn set_fullscreen(window: WebviewWindow, on: Option<bool>) -> bool {
    let on = on.unwrap_or_else(|| !window.is_fullscreen().unwrap_or(false));
    let _ = window.set_fullscreen(on);
    let mem = window.app_handle().state::<WindowMemory>();
    mem.0.lock().unwrap().fullscreen = on;
    on
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_screen_windows_are_caught() {
        let monitors = [(0, 0, 1920, 1080), (1920, 0, 2560, 1440)];
        assert!(on_screen(&Rect { x: 100, y: 100, width: 1320, height: 860 }, &monitors));
        assert!(on_screen(&Rect { x: 2000, y: 50, width: 1320, height: 860 }, &monitors));
        assert!(!on_screen(&Rect { x: 5000, y: 50, width: 1320, height: 860 }, &monitors));
        assert!(!on_screen(&Rect { x: 100, y: -500, width: 1320, height: 860 }, &monitors));
    }

    #[test]
    fn old_or_partial_files_still_load() {
        let s: Saved = serde_json::from_str(r#"{"maximized":true}"#).unwrap();
        assert!(s.remember && s.maximized && s.rect.is_none());
    }
}
