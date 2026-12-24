//! Remembers the main window between runs: its size and place when windowed, and whether
//! it was maximised or full screen. The window starts hidden (tauri.conf.json) and is shown
//! once it has been put back, so it never opens small and then jumps.

use serde::{Deserialize, Serialize};
use crate::problem_list::Problem;
use crate::problems;
use std::ffi::c_void;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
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
    pub minimized: bool,
    pub screen: Option<String>,
    pub fullscreen: bool,
    /// The file is there but couldn't be read: this isn't what was remembered, and it's never written over that.
    #[serde(skip)]
    unread: bool,
}

impl Default for Saved {
    fn default() -> Self {
        Saved { remember: true, rect: None, maximized: false, minimized: false, screen: None, fullscreen: false, unread: false }
    }
}

/// The state as the window changes, written to disk when Kanade closes, each time its window is left, and when
/// Windows shuts down.
#[derive(Default)]
pub struct WindowMemory(Mutex<Saved>);

fn file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window.json"))
}

/// What was remembered. A file that can't be read (a scanner or a backup holds it) is an error, not a first start.
fn load(path: &Path) -> std::io::Result<Saved> {
    let mut tries = 0;
    loop {
        match std::fs::read(path) {
            Ok(b) => return Ok(serde_json::from_slice(&b).unwrap_or_default()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Saved::default()),
            Err(e) if tries == 10 => return Err(e),
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(50)),
        }
        tries += 1;
    }
}

/// The state to begin with. What couldn't be read is left alone.
fn start(path: &Path) -> Saved {
    load(path).unwrap_or_else(|_| Saved { unread: true, ..Default::default() })
}

/// The setting. If the file couldn't be read at the start, it's asked again, so only the setting changes in it.
fn choose(path: &Path, s: &mut Saved, remember: bool) -> std::io::Result<()> {
    let again = if s.unread { load(path).map(|was| *s = was) } else { Ok(()) };
    s.remember = remember;
    again
}

fn write<R: Runtime>(app: &AppHandle<R>, s: &Saved) {
    if let Some(f) = file(app) {
        if let Err(e) = keep(&f, s) {
            problems::note(Problem::SettingsSave, &e);
        }
    }
}

/// Only if it is another state than the file has. Beside it first, and onto the disk: Windows may end Kanade in
/// the middle, or the power may go.
fn keep(path: &Path, s: &Saved) -> std::io::Result<()> {
    if s.unread {
        return Ok(());
    }
    let json = serde_json::to_vec_pretty(s)?;
    if std::fs::read(path).is_ok_and(|was| was == json) {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let new = path.with_extension("json.new");
    let put = || {
        let mut f = std::fs::File::create(&new)?;
        f.write_all(&json)?;
        f.sync_all()
    };
    put().and_then(|()| std::fs::rename(&new, path)).inspect_err(|_| {
        let _ = std::fs::remove_file(&new);
    })
}

fn on_screen(r: &Rect, monitors: &[(i32, i32, u32, u32)]) -> bool {
    r.width > 0 && r.height > 0 && monitors.iter().any(|&(x, y, w, h)| {
        r.x >= x && r.y >= y && i64::from(r.x) + i64::from(r.width) <= i64::from(x) + i64::from(w)
            && i64::from(r.y) + i64::from(r.height) <= i64::from(y) + i64::from(h)
    })
}

fn fit(r: Option<Rect>, area: (i32, i32, u32, u32), scale: f64, frame: (u32, u32)) -> Rect {
    let (x, y, w, h) = area;
    let span = |old: Option<u32>, default: f64, min: f64, limit: u32| {
        old.unwrap_or((default * scale) as u32).max((min * scale).ceil() as u32).min(limit.max(1))
    };
    let width = span(r.map(|r| r.width), 1320., 960., w.saturating_sub(frame.0));
    let height = span(r.map(|r| r.height), 860., 620., h.saturating_sub(frame.1));
    let pos = |start: i32, room: u32, old: Option<i32>| {
        let last = start.saturating_add_unsigned(room);
        old.map_or(start.saturating_add_unsigned(room / 2), |p| p.clamp(start, last))
    };
    Rect { width, height, x: pos(x, w.saturating_sub(width).saturating_sub(frame.0), r.map(|p| p.x)),
        y: pos(y, h.saturating_sub(height).saturating_sub(frame.1), r.map(|p| p.y)) }
}

/// The title bar's colour now: red, green, blue. It starts as the window's background (tauri.conf.json).
static TITLE_BAR: Mutex<[u8; 3]> = Mutex::new([0x0b, 0x0a, 0x08]);

#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(hwnd: *mut c_void, attribute: u32, value: *const c_void, size: u32) -> i32;
}

/// Gives Windows' title bar its colour, with light or dark text to suit. Windows 10 only knows light and dark.
fn paint_title_bar(hwnd: *mut c_void) {
    const USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const CAPTION_COLOR: u32 = 35;
    let [r, g, b] = *TITLE_BAR.lock().unwrap();
    let dark = 299 * r as u32 + 587 * g as u32 + 114 * b as u32 <= 127_500;
    for (attribute, value) in [(USE_IMMERSIVE_DARK_MODE, dark as u32), (CAPTION_COLOR, u32::from_le_bytes([r, g, b, 0]))] {
        unsafe { DwmSetWindowAttribute(hwnd, attribute, (&raw const value).cast(), 4) };
    }
}

#[link(name = "comctl32")]
extern "system" {
    fn SetWindowSubclass(hwnd: *mut c_void, proc: SubclassProc, id: usize, data: usize) -> i32;
    fn DefSubclassProc(hwnd: *mut c_void, msg: u32, w: usize, l: isize) -> isize;
}
/// Another program can hide the window behind Tauri's back. Tauri still counts it as shown then, and its show() does
/// nothing.
pub fn unhide(window: *mut c_void) {
    #[link(name = "user32")]
    extern "system" {
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn ShowWindow(hwnd: *mut c_void, how: i32) -> i32;
    }
    unsafe {
        if IsWindowVisible(window) == 0 {
            ShowWindow(window, 5);
        }
    }
}

/// Tries again until it works or the time is up, and then gives the last error.
pub fn patiently<T, E>(most: std::time::Duration, pause: std::time::Duration, mut attempt: impl FnMut() -> Result<T, E>) -> Result<T, E> {
    let start = std::time::Instant::now();
    loop {
        match attempt() {
            Err(_) if start.elapsed() < most => std::thread::sleep(pause),
            r => return r,
        }
    }
}

type SubclassProc = unsafe extern "system" fn(*mut c_void, u32, usize, isize, usize, usize) -> isize;

/// Writes the window's place when Windows shuts down.
static AT_SHUTDOWN: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

#[link(name = "user32")]
extern "system" {
    fn IsZoomed(hwnd: *mut c_void) -> i32;
}

/// Asks Windows itself: when a window is maximised, the window library first says that it moved and only then notes
/// that it is maximised. Asked in between, it would give the whole screen as the window's own size.
fn maximized<R: Runtime>(window: &Window<R>) -> bool {
    window.hwnd().map_or_else(|_| window.is_maximized().unwrap_or(false), |h| unsafe { IsZoomed(h.0) != 0 })
}

/// Any change in Windows' settings puts its own light or dark back, mostly without an event. This
/// repaints right after. Call on the main thread. Also keeps Alt from opening the window's hidden menu.
fn keep_title_bar(hwnd: *mut c_void) {
    unsafe extern "system" fn after(hwnd: *mut c_void, msg: u32, w: usize, l: isize, _: usize, _: usize) -> isize {
        const WM_SETTINGCHANGE: u32 = 0x1a;
        const WM_ENDSESSION: u32 = 0x16;
        const WM_SYSCOMMAND: u32 = 0x112;
        const SC_KEYMENU: usize = 0xF100;
        // Windows is signing out or shutting down, and ends Kanade without its usual way out.
        if msg == WM_ENDSESSION && w != 0 {
            if let Some(save) = AT_SHUTDOWN.get() {
                save();
            }
            problems::finish();
        }
        // Alt or F10 alone would open a menu nobody sees: the page then waits for it, and the next key is lost.
        // Alt+Space, which has the space with it, still opens the one to move the window with.
        if msg == WM_SYSCOMMAND && w & 0xFFF0 == SC_KEYMENU && l == 0 {
            return 0;
        }
        let done = DefSubclassProc(hwnd, msg, w, l);
        if msg == WM_SETTINGCHANGE {
            paint_title_bar(hwnd);
        }
        done
    }
    unsafe { SetWindowSubclass(hwnd, after, 1, 0) };
}

#[tauri::command]
pub fn set_title_bar(window: WebviewWindow, colour: [u8; 3]) {
    *TITLE_BAR.lock().unwrap() = colour;
    if let Ok(hwnd) = window.hwnd() {
        paint_title_bar(hwnd.0);
    }
}

/// Puts the window back the way it was left, then shows it.
pub fn restore<R: Runtime>(window: &WebviewWindow<R>) {
    if let Ok(hwnd) = window.hwnd() {
        paint_title_bar(hwnd.0);
        keep_title_bar(hwnd.0);
    }
    let app = window.app_handle();
    let saved = file(app).map(|f| start(&f)).unwrap_or_default();
    *app.state::<WindowMemory>().0.lock().unwrap() = saved.clone();
    let own = app.clone();
    let _ = AT_SHUTDOWN.set(Box::new(move || save(&own)));
    if saved.remember {
        let area = |m: &tauri::Monitor| {
            let a = m.work_area();
            (a.position.x, a.position.y, a.size.width, a.size.height)
        };
        let monitors = window.available_monitors().unwrap_or_default();
        let found = monitors.iter().find(|m| {
            saved.screen.as_ref().is_none_or(|name| m.name() == Some(name))
                && saved.rect.is_some_and(|r| on_screen(&r, &[area(m)]))
        });
        let primary = window.primary_monitor().ok().flatten();
        if let Some(m) = found.or(primary.as_ref()) {
            let frame = window.outer_size().ok().zip(window.inner_size().ok())
                .map(|(a, b)| (a.width.saturating_sub(b.width), a.height.saturating_sub(b.height)))
                .unwrap_or((16, 40));
            let a = area(m);
            let mut r = fit(saved.rect, a, m.scale_factor(), frame);
            if found.is_none() {
                r.x = a.0.saturating_add_unsigned(a.2.saturating_sub(r.width).saturating_sub(frame.0) / 2);
                r.y = a.1.saturating_add_unsigned(a.3.saturating_sub(r.height).saturating_sub(frame.1) / 2);
            }
            let constrained = (a.2.saturating_sub(frame.0) as f64) < 960. * m.scale_factor()
                || (a.3.saturating_sub(frame.1) as f64) < 620. * m.scale_factor();
            if constrained {
                let _ = window.set_min_size(Some(PhysicalSize::new(r.width, r.height)));
            }
            {
                let mem = app.state::<WindowMemory>();
                let mut state = mem.0.lock().unwrap();
                state.screen = m.name().cloned();
                state.rect = Some(r);
            }
            let _ = window.set_position(PhysicalPosition::new(r.x, r.y));
            let _ = window.set_size(PhysicalSize::new(r.width, r.height));
        }
        if saved.fullscreen {
            let _ = window.set_fullscreen(true);
        } else if saved.maximized {
            let _ = window.maximize();
        }
    }
    // Quit while minimised, Kanade still opens on screen: it is always started by hand, never with Windows
    // (the suite's rule). It comes back maximised or full screen if it was before it was minimised.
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
    s.minimized = false;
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
            if !window.is_visible().unwrap_or(false) { return; }
            if window.is_minimized().unwrap_or(false) {
                window.state::<WindowMemory>().0.lock().unwrap().minimized = true;
                return;
            }
            if !maximized(window) && !window.is_fullscreen().unwrap_or(false) {
                if let Ok(Some(m)) = window.current_monitor() {
                    window.state::<WindowMemory>().0.lock().unwrap().screen = m.name().cloned();
                }
            }
            note(
                window.app_handle(),
                maximized(window),
                window.is_fullscreen().unwrap_or(false),
                window.outer_position().ok().zip(window.inner_size().ok()),
            );
        }
        WindowEvent::CloseRequested { .. } => {
            crate::closing();
            if window.is_minimized().unwrap_or(false) {
                window.state::<WindowMemory>().0.lock().unwrap().minimized = true;
            }
            save(window.app_handle());
        }
        WindowEvent::Destroyed | WindowEvent::Focused(false) => save(window.app_handle()),
        _ => {}
    }
}

/// Writes what the window looks like now.
pub fn save<R: Runtime>(app: &AppHandle<R>) {
    let s = app.state::<WindowMemory>().0.lock().unwrap().clone();
    write(app, &s);
}

/// Whether someone chose "Run as administrator". Not where Windows gives every program those rights.
fn raised() -> bool {
    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(process: *mut c_void, access: u32, token: *mut *mut c_void) -> i32;
        fn GetTokenInformation(token: *mut c_void, what: i32, into: *mut c_void, room: u32, size: *mut u32) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(h: *mut c_void) -> i32;
    }
    const TOKEN_QUERY: u32 = 8;
    const TOKEN_ELEVATION_TYPE: i32 = 18;
    const FULL: i32 = 2;
    let (mut token, mut kind, mut size) = (std::ptr::null_mut(), 0i32, 0);
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return true;
        }
        let asked = GetTokenInformation(token, TOKEN_ELEVATION_TYPE, (&raw mut kind).cast(), 4, &mut size);
        CloseHandle(token);
        asked == 0 || kind == FULL
    }
}

/// Kanade's files belong to this user, and any program of theirs can change them: nothing here may run with an
/// administrator's rights. Says so and gives back whether to stop.
pub fn refuses() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(owner: *mut c_void, text: *const u16, title: *const u16, kind: u32) -> i32;
    }
    if !raised() {
        return false;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    // Before there is a window, so in the language of Windows.
    crate::words::set(crate::words::Lang::from_windows());
    let text = wide(&crate::words::tr("Close this window and open Kanade normally, without Run as administrator. This also applies to setup and removal."));
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), wide("Kanade").as_ptr(), 0x40) };
    true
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
    if let Some(f) = file(&app) {
        if let Err(e) = choose(&f, &mut app.state::<WindowMemory>().0.lock().unwrap(), remember) {
            problems::note(Problem::SettingsSave, &e);
        }
    }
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
        assert!(s.remember && s.maximized && !s.minimized && s.screen.is_none() && s.rect.is_none());
        let s: Saved = serde_json::from_str(r#"{"minimized":true,"maximized":true}"#).unwrap();
        assert!(s.maximized && s.minimized);
    }

    #[test]
    fn the_window_is_written_only_when_it_changed_and_leaves_nothing_behind() {
        let dir = std::env::temp_dir().join(format!("kanade-window-{}", std::process::id()));
        let path = dir.join("window.json");
        let mut state = Saved { rect: Some(Rect { x: 10, y: 20, width: 1320, height: 860 }), ..Default::default() };
        keep(&path, &state).unwrap();
        let back = || serde_json::from_slice::<Saved>(&std::fs::read(&path).unwrap()).unwrap().rect;
        assert_eq!(back(), state.rect);
        // Write-protected: the same state isn't written again, another one fails and leaves no file of its own.
        let protect = |on: bool| {
            let mut m = std::fs::metadata(&path).unwrap().permissions();
            m.set_readonly(on);
            std::fs::set_permissions(&path, m).unwrap();
        };
        protect(true);
        keep(&path, &state).unwrap();
        state.rect = Some(Rect { x: 30, y: 20, width: 1320, height: 860 });
        assert!(keep(&path, &state).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        protect(false);
        keep(&path, &state).unwrap();
        assert_eq!(back(), state.rect);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_can_not_be_read_is_not_written_over() {
        let dir = std::env::temp_dir().join(format!("kanade-window-held-{}", std::process::id()));
        let path = dir.join("window.json");
        assert!(!load(&path).unwrap().unread, "a first start");
        let rect = Some(Rect { x: 10, y: 20, width: 1320, height: 860 });
        keep(&path, &Saved { remember: false, rect, ..Default::default() }).unwrap();
        let was = std::fs::read(&path).unwrap();
        let held = std::fs::File::open(&path).unwrap();
        held.lock().unwrap();
        let mut state = start(&path);
        assert!(state.unread);
        assert!(choose(&path, &mut state, true).is_err() && state.unread);
        drop(held);
        // Readable again: the window's place of this start still isn't what was remembered.
        keep(&path, &state).unwrap();
        assert!(std::fs::read(&path).unwrap() == was);
        // A choice in Settings changes only itself.
        choose(&path, &mut state, true).unwrap();
        keep(&path, &state).unwrap();
        let now = load(&path).unwrap();
        assert!(now.remember && now.rect == rect);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn fit_on_left_screen() {
        let area = (-1920, 0, 1920, 1040);
        let bad = Rect { x: i32::MAX, y: 6, width: u32::MAX, height: 2 };
        assert!(!on_screen(&bad, &[area]));
        let r = fit(Some(bad), area, 1.5, (20, 60));
        assert_eq!((r.x, r.width, r.height), (-1920, 1900, 930));
        assert!(on_screen(&r, &[area]));
    }
}
