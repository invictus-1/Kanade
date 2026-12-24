//! Kanade Setup: an animated, per-user installer (and, run with --uninstall, the uninstaller).
//!
//! The files to install are appended to this exe by `kanade-pack` (see payload.rs).
//! For development, `KANADE_SETUP_SOURCE=<folder>` installs from a staging folder instead,
//! and `KANADE_SETUP_TEST=1` copies files but leaves the registry and shortcuts alone.
//! These test switches work in debug builds, or with `--features test-switches`; the published setup ignores them.
//! The web installer carries the app only and downloads the pianos (see download.rs).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod alt;
mod download;
mod payload;
mod system;
mod webview2;
/// The same as Kanade's own.
#[path = "../../src-tauri/src/words.rs"]
mod words;

use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use words::{put, tr};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub const APP_EXE: &str = "kanade.exe";
pub const UNINSTALLER: &str = "Uninstall Kanade.exe";
/// Lists what was installed, so the uninstaller removes exactly that and nothing else.
const MANIFEST: &str = "kanade-install.json";
/// Kanade's identifier: its settings and caches live in %LOCALAPPDATA%\<this>
/// (and its window size and place in %APPDATA%\<this>).
const APP_ID: &str = "app.kanade.player";
/// The app's own files, which a downloaded piano pack may never replace.
pub const PROTECTED: [&str; 4] = [APP_EXE, UNINSTALLER, MANIFEST, "sfizz.dll"];

enum Origin {
    Packed(u64),
    File(PathBuf),
}

struct Item {
    path: String,
    size: u64,
    origin: Origin,
}

struct Payload {
    version: String,
    /// Bytes of this exe that are the program; the rest is payload.
    exe_size: Option<u64>,
    items: Vec<Item>,
    /// Piano packs downloaded during install (the web installer).
    remote: Vec<payload::Remote>,
}

impl Payload {
    /// Bytes inside this exe.
    fn total(&self) -> u64 {
        self.items.iter().map(|i| i.size).sum()
    }
    /// Bytes on disk once installed.
    fn installed(&self) -> u64 {
        self.total() + self.remote.iter().map(|r| r.installed).sum::<u64>()
    }
    /// Bytes to download.
    fn download(&self) -> u64 {
        self.remote.iter().map(|r| r.size).sum()
    }

    /// `KANADE_SETUP_REMOTE=<pack.json>;<pack.json>` adds downloads to a test run.
    fn test_remote() -> Vec<payload::Remote> {
        test_switch("REMOTE")
            .map(|v| v.split(';').filter(|s| !s.is_empty()).filter_map(|f| serde_json::from_slice(&fs::read(f).ok()?).ok()).collect())
            .unwrap_or_default()
    }

    fn load() -> Option<Payload> {
        if let Some(dir) = test_switch("SOURCE") {
            let root = PathBuf::from(dir);
            let mut items = Vec::new();
            walk(&root, &root, &mut items);
            return Some(Payload { version: env!("CARGO_PKG_VERSION").into(), exe_size: None, items, remote: Self::test_remote() });
        }
        let exe = std::env::current_exe().ok()?;
        let index = payload::read_index(&exe).ok()??;
        Some(Payload {
            version: index.version,
            exe_size: Some(index.exe_size),
            items: index.files.into_iter().map(|e| Item { path: e.path, size: e.size, origin: Origin::Packed(e.offset) }).collect(),
            remote: index.remote,
        })
    }
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<Item>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.path());
    for e in entries {
        let p = e.path();
        if p.is_dir() {
            walk(root, &p, out);
        } else if let Ok(meta) = e.metadata() {
            let rel = p.strip_prefix(root).unwrap().components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
            out.push(Item { path: rel, size: meta.len(), origin: Origin::File(p) });
        }
    }
}

#[derive(Serialize, Deserialize, Default)]
struct Manifest {
    version: String,
    files: Vec<String>,
    desktop: Option<PathBuf>,
    start_menu: Option<PathBuf>,
    /// Downloaded piano packs, so an update can skip the ones already here.
    #[serde(default)]
    packs: Vec<PackRecord>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct PackRecord {
    sha256: String,
    files: Vec<String>,
}

/// The install record, if there is one. A file that is there and can't be read (a scanner or a backup holds it) is an
/// error: taken for none, an update would forget the shortcuts, the old files and the pianos already here.
fn record(dir: &Path) -> std::io::Result<Option<Manifest>> {
    let mut tries = 0;
    loop {
        match fs::read(dir.join(MANIFEST)) {
            Ok(b) => return Ok(serde_json::from_slice(&b).ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) if tries == 10 => return Err(e),
            Err(_) => std::thread::sleep(Duration::from_millis(50)),
        }
        tries += 1;
    }
}

fn read_manifest(dir: &Path) -> Option<Manifest> {
    record(dir).ok().flatten()
}

#[test]
fn a_held_install_record_is_not_a_missing_one() {
    let dir = std::env::temp_dir().join(format!("kanade-record-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    assert!(record(&dir).unwrap().is_none());
    write_manifest(&dir, &Manifest { version: "1".into(), ..Default::default() }).unwrap();
    let held = File::open(dir.join(MANIFEST)).unwrap();
    held.lock().unwrap();
    assert!(record(&dir).is_err());
    // Let go of a moment later, it's read all the same.
    std::thread::scope(|s| {
        s.spawn(move || {
            std::thread::sleep(Duration::from_millis(120));
            drop(held);
        });
        assert_eq!(read_manifest(&dir).unwrap().version, "1");
    });
    fs::remove_dir_all(&dir).unwrap();
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Install,
    Uninstall,
}

struct Setup {
    mode: Mode,
    payload: Option<Payload>,
    test: bool,
    /// Started with `--update` (Kanade's "Update now", Seikatsu): install over the existing copy
    /// with its current choices, without asking. Kanade isn't opened by itself.
    quick: bool,
    /// `--stay` with it (Kanade's own "Update now", since 0.6.1): the finished page waits for a
    /// click, Open Kanade or Close. Without it (Seikatsu waits for the setup) it closes by itself.
    stay: bool,
    busy: AtomicBool,
    /// Files and folders to remove once the uninstaller has exited.
    cleanup: Mutex<Option<(Vec<PathBuf>, Vec<PathBuf>)>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Existing {
    dir: String,
    version: String,
    /// The choices the existing install was made with, so an update keeps them.
    desktop: bool,
    start_menu: bool,
    associate: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupInfo {
    mode: Mode,
    version: String,
    has_payload: bool,
    test: bool,
    /// Update straight away (see `Setup::quick`); only when there is an install to update.
    quick: bool,
    /// The finished page of such an update waits for a click (see `Setup::stay`).
    stay: bool,
    /// Bytes on disk once installed.
    bytes: u64,
    /// Bytes to download (0 for the offline installer).
    download: u64,
    files: usize,
    default_dir: String,
    existing: Option<Existing>,
    /// For the uninstaller: whether Kanade has settings and progress worth keeping.
    has_user_data: bool,
}

fn local_data(app: &AppHandle) -> PathBuf {
    app.path().local_data_dir().unwrap_or_else(|_| std::env::temp_dir())
}

fn uninstall_dir() -> Option<PathBuf> {
    system::existing_install().map(|(d, _)| d).or_else(|| std::env::current_exe().ok()?.parent().map(Path::to_path_buf)).filter(|d| d.join(MANIFEST).is_file())
}

/// Whether the install in `dir` has a shortcut on the desktop and one in the start menu. Without a record that can be
/// read, the folders themselves are asked: an update that took "can't tell" for "none" would take the shortcuts away.
fn shortcuts(dir: &Path, desktop: Option<&Path>, start_menu: Option<&Path>) -> (bool, bool) {
    let there = |folder: Option<&Path>| folder.is_some_and(|f| f.join("Kanade.lnk").is_file());
    read_manifest(dir).map_or_else(|| (there(desktop), there(start_menu)), |m| (m.desktop.is_some(), m.start_menu.is_some()))
}

#[test]
fn an_update_keeps_the_shortcuts_when_the_record_is_shut() {
    let dir = std::env::temp_dir().join(format!("kanade-shortcuts-{}", std::process::id()));
    let (desktop, menu) = (dir.join("desktop"), dir.join("menu"));
    for d in [&desktop, &menu] {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(desktop.join("Kanade.lnk"), "x").unwrap();
    let asked = || shortcuts(&dir, Some(&desktop), Some(&menu));
    write_manifest(&dir, &Manifest { start_menu: Some(menu.join("Kanade.lnk")), ..Default::default() }).unwrap();
    assert_eq!(asked(), (false, true), "what the record says");
    let held = File::open(dir.join(MANIFEST)).unwrap();
    held.lock().unwrap();
    assert_eq!(asked(), (true, false), "what is there");
    drop(held);
    fs::write(dir.join(MANIFEST), "{ damaged").unwrap();
    assert_eq!(asked(), (true, false));
    fs::remove_dir_all(&dir).unwrap();
}

#[tauri::command]
fn setup_info(app: AppHandle, state: State<Setup>) -> SetupInfo {
    let existing = system::existing_install();
    let default_dir = match (&state.mode, &existing) {
        (Mode::Uninstall, _) => uninstall_dir().unwrap_or_default(),
        (_, Some((dir, _))) => dir.clone(),
        _ => local_data(&app).join("Programs").join("Kanade"),
    };
    // Test runs can be pointed at a scratch folder.
    let default_dir = match (state.test, test_switch("AUTO")) {
        (true, Some(d)) if state.mode == Mode::Install && !d.is_empty() => PathBuf::from(d),
        _ => default_dir,
    };
    let payload = state.payload.as_ref();
    SetupInfo {
        mode: state.mode,
        version: payload.map(|p| p.version.clone()).unwrap_or_else(|| env!("CARGO_PKG_VERSION").into()),
        has_payload: payload.is_some(),
        test: state.test,
        bytes: payload.map(Payload::installed).unwrap_or(0),
        download: payload.map(Payload::download).unwrap_or(0),
        files: payload.map(|p| p.items.len()).unwrap_or(0),
        default_dir: default_dir.display().to_string(),
        quick: state.quick && state.mode == Mode::Install && existing.is_some() && payload.is_some(),
        stay: state.stay,
        existing: existing.map(|(dir, version)| {
            let paths = app.path();
            let (desktop, start_menu) = shortcuts(&dir, paths.desktop_dir().ok().as_deref(), start_menu_dir(&app).as_deref());
            Existing { dir: dir.display().to_string(), version, desktop, start_menu, associate: system::is_associated() }
        }),
        has_user_data: local_data(&app).join(APP_ID).is_dir(),
    }
}

/// What an install into a folder takes: an update keeps the pianos that haven't changed.
#[derive(Serialize)]
struct Room {
    free: Option<u64>,
    /// Bytes on disk that are new.
    need: u64,
    download: u64,
}

#[tauri::command]
async fn room(dir: String, state: State<'_, Setup>) -> Result<Room, ()> {
    let dir = Path::new(&dir);
    let (need, download) = state.payload.as_ref().map_or((0, 0), |p| still_needed(p, &kept_packs(dir, read_manifest(dir).as_ref(), p)));
    Ok(Room { free: system::free_space(dir), need, download })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Suggestion {
    path: String,
    name: String,
    songs: usize,
}

fn is_midi(p: &Path) -> bool {
    matches!(p.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref(), Some("mid" | "midi" | "kar"))
}

/// Counts MIDI files under `dir`, a few levels deep, stopping early in huge trees.
fn count_midi(dir: &Path, depth: u32, budget: &mut u32) -> usize {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    let mut n = 0;
    for e in rd.flatten() {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let p = e.path();
        let Ok(t) = e.file_type() else { continue };
        if t.is_dir() {
            let name = e.file_name().to_string_lossy().to_lowercase();
            if depth > 0 && !name.starts_with('.') && name != "node_modules" && name != "appdata" {
                n += count_midi(&p, depth - 1, budget);
            }
        } else if is_midi(&p) {
            n += 1;
        }
    }
    n
}

/// Folders in the usual places that hold MIDI files, for the "Your music" step.
#[tauri::command]
async fn suggest_library(app: AppHandle) -> Vec<Suggestion> {
    let p = app.path();
    let bases: Vec<PathBuf> = [p.document_dir().ok(), p.audio_dir().ok(), p.download_dir().ok(), p.desktop_dir().ok()].into_iter().flatten().collect();
    let mut out: Vec<Suggestion> = Vec::new();
    for base in bases {
        let Ok(rd) = fs::read_dir(&base) else { continue };
        let mut loose = 0;
        for e in rd.flatten() {
            let path = e.path();
            if path.is_dir() {
                let mut budget = 20_000;
                let songs = count_midi(&path, 4, &mut budget);
                if songs > 0 {
                    out.push(Suggestion { name: e.file_name().to_string_lossy().into(), path: path.display().to_string(), songs });
                }
            } else if is_midi(&path) {
                loose += 1;
            }
        }
        if loose > 0 {
            let name = base.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            out.push(Suggestion { name, path: base.display().to_string(), songs: loose });
        }
    }
    // Synthesia users keep their songs in a folder named after it; put those first.
    out.sort_by_key(|s| (!s.path.to_lowercase().contains("synthesia"), std::cmp::Reverse(s.songs)));
    out.truncate(6);
    out
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallOptions {
    dir: String,
    desktop: bool,
    start_menu: bool,
    associate: bool,
    theme: String,
    folders: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    phase: &'static str,
    done: u64,
    total: u64,
    file: String,
}

#[derive(Serialize, Clone)]
struct Finished {
    ok: bool,
    error: Option<String>,
    /// What an uninstall had to leave behind.
    left: Option<String>,
}

fn emit(app: &AppHandle, phase: &'static str, done: u64, total: u64, file: &str) {
    let _ = app.emit("progress", Progress { phase, done, total, file: file.into() });
}

/// The piano in `dir`, if it is the one `remote` would download.
fn kept_pack(dir: &Path, old: &Manifest, remote: &payload::Remote) -> Option<PackRecord> {
    if let Some(p) = old.packs.iter().find(|p| p.sha256 == remote.sha256) {
        return (size_of(dir, &p.files) == Some(remote.installed)).then(|| p.clone());
    }
    // The offline setup notes its files but no packs: it is the same piano if the sizes add up to the byte.
    if !old.packs.is_empty() {
        return None;
    }
    let folder = format!("instruments/{}/", remote.name);
    let files: Vec<String> = old.files.iter().filter(|f| f.starts_with(&folder)).cloned().collect();
    let size = size_of(dir, &files)?;
    (size > 0 && size == remote.installed).then(|| PackRecord { sha256: remote.sha256.clone(), files })
}

/// For each piano to download: the one that is in `dir` already.
fn kept_packs(dir: &Path, old: Option<&Manifest>, payload: &Payload) -> Vec<Option<PackRecord>> {
    payload.remote.iter().map(|r| old.and_then(|o| kept_pack(dir, o, r))).collect()
}

/// The bytes an install writes and downloads without the pianos that stay.
fn still_needed(payload: &Payload, kept: &[Option<PackRecord>]) -> (u64, u64) {
    let stays = |f: fn(&payload::Remote) -> u64| payload.remote.iter().zip(kept).filter(|(_, k)| k.is_some()).map(|(r, _)| f(r)).sum::<u64>();
    (payload.installed() - stays(|r| r.installed), payload.download() - stays(|r| r.size))
}

/// The bytes of these files together, if all are there.
fn size_of(dir: &Path, files: &[String]) -> Option<u64> {
    files.iter().try_fold(0u64, |sum, f| Some(sum + fs::metadata(payload::inside(dir, f)?).ok().filter(|m| m.is_file())?.len()))
}

/// Gigabytes, as the language of now writes them.
fn tenths(bytes: u64) -> String {
    let n = format!("{:.1}", bytes as f64 / 1e9);
    if matches!(words::lang(), words::Lang::De | words::Lang::Es | words::Lang::Ru) { n.replace('.', ",") } else { n }
}

/// Fails if Kanade is running from `dir`: Windows locks a running exe against writing.
fn check_not_running(dir: &Path) -> Result<(), String> {
    let exe = dir.join(APP_EXE);
    if exe.is_file() && fs::OpenOptions::new().write(true).open(&exe).is_err() {
        return Err(tr("Kanade is open. Close it, then try again."));
    }
    Ok(())
}

fn run_install(app: &AppHandle, setup: &Setup, opts: &InstallOptions) -> Result<(), String> {
    let payload = setup.payload.as_ref().ok_or_else(|| tr("This copy of Kanade Setup has nothing to install."))?;
    let dir = PathBuf::from(opts.dir.trim());
    if !dir.is_absolute() {
        return Err(tr("Choose a full folder path, such as C:\\Kanade."));
    }
    fs::create_dir_all(&dir).map_err(|e| put("Couldn't create {folder}: {e}", &[("folder", &dir.display()), ("e", &e)]))?;
    if blocked_component(&dir, &dir.join(MANIFEST)).is_some() {
        return Err(tr("Choose an install folder without links."));
    }
    let local = payload.total();
    // Progress counts bytes copied plus bytes downloaded.
    let total = local + payload.download();
    let old = record(&dir).map_err(|e| put("Couldn't read Kanade's install record: {e}", &[("e", &e)]))?;
    if old.as_ref().is_some_and(|m| first_link(&dir, m).is_some()) || payload.items.iter().any(|item| {
        payload::inside(&dir, &item.path).is_none_or(|p| blocked_component(&dir, &p).is_some())
    }) {
        return Err(tr("The install folder contains a link or an unsafe file name. Nothing was replaced."));
    }
    // An update keeps the pianos that haven't changed, so they need no room either.
    let kept = kept_packs(&dir, old.as_ref(), payload);
    let (needed, _) = still_needed(payload, &kept);
    if let Some(free) = system::free_space(&dir) {
        if free < needed + (64 << 20) {
            return Err(put("There isn't enough space: Kanade needs {needed} GB and the drive has {free} GB free.", &[("needed", &tenths(needed)), ("free", &tenths(free))]));
        }
    }
    // An update started from Kanade waits for it to finish closing.
    let deadline = Instant::now() + Duration::from_secs(if setup.quick { 30 } else { 0 });
    while let Err(e) = check_not_running(&dir) {
        if Instant::now() >= deadline {
            return Err(e);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    // Every name must stay inside the install folder; a damaged payload is refused before anything is written.
    let targets: Vec<PathBuf> = payload
        .items
        .iter()
        .map(|i| payload::inside(&dir, &i.path).ok_or_else(|| put("The installer is damaged ({file} has an unsafe name). Download it again.", &[("file", &i.path)])))
        .collect::<Result<_, _>>()?;

    // Before anything is copied, the install record lists the old files and the new ones,
    // so an update that stops part-way can still be uninstalled completely.
    let mut interim = Manifest {
        version: old.as_ref().map_or_else(|| payload.version.clone(), |o| o.version.clone()),
        files: old.as_ref().map(|o| o.files.clone()).unwrap_or_default(),
        desktop: old.as_ref().and_then(|o| o.desktop.clone()),
        start_menu: old.as_ref().and_then(|o| o.start_menu.clone()),
        packs: old.as_ref().map(|o| o.packs.clone()).unwrap_or_default(),
    };
    add_files(&mut interim.files, payload.items.iter().map(|i| &i.path));
    write_manifest(&dir, &interim)?;

    // 1. Files.
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut packed = File::open(&me).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    let (mut done, mut last) = (0u64, Instant::now() - Duration::from_secs(1));
    for (item, target) in payload.items.iter().zip(&targets) {
        if blocked_component(&dir, target).is_some() { return Err(tr("The install folder changed.")); }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| put("Couldn't create {folder}: {e}", &[("folder", &parent.display()), ("e", &e)]))?;
        }
        replace_file(target, |out| {
            let mut copied = 0u64;
            let mut src: Box<dyn Read> = match &item.origin {
                Origin::Packed(offset) => {
                    packed.seek(SeekFrom::Start(*offset)).map_err(|e| e.to_string())?;
                    Box::new((&mut packed).take(item.size))
                }
                Origin::File(p) => Box::new(File::open(p).map_err(|e| e.to_string())?),
            };
            loop {
                let n = src.read(&mut buf).map_err(|e| put("Couldn't read the installer: {e}", &[("e", &e)]))?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n]).map_err(|e| put("Couldn't write {file}: {e}", &[("file", &target.display()), ("e", &e)]))?;
                copied += n as u64;
                done += n as u64;
                if last.elapsed() >= Duration::from_millis(33) {
                    emit(app, "files", done, total, &item.path);
                    last = Instant::now();
                }
            }
            if copied != item.size {
                return Err(put("The installer is damaged ({file} is incomplete). Download it again.", &[("file", &item.path)]));
            }
            Ok(())
        })?;
    }
    emit(app, "files", done, total, "");

    // 2. Pianos to download; an update keeps packs that haven't changed.
    let mut packs: Vec<PackRecord> = Vec::new();
    for (remote, kept) in payload.remote.iter().zip(kept) {
        if let Some(rec) = kept {
            packs.push(rec);
            done += remote.size;
            emit(app, "download", done, total, "");
            continue;
        }
        let base = done;
        let header = download::install_pack(remote, &dir, |read, file| {
            if last.elapsed() >= Duration::from_millis(33) {
                emit(app, "download", base + read, total, file);
                last = Instant::now();
            }
        })?;
        done = base + remote.size;
        let rec = PackRecord { sha256: remote.sha256.clone(), files: header.files.into_iter().map(|f| f.path).collect() };
        add_files(&mut interim.files, rec.files.iter());
        write_manifest(&dir, &interim)?;
        packs.push(rec);
    }
    emit(app, "files", total, total, "");
    let mut all_files: Vec<String> = payload.items.iter().map(|i| i.path.clone()).collect();
    all_files.extend(packs.iter().flat_map(|p| p.files.iter().cloned()));

    // Files from an older version that this one no longer has (only names inside the folder).
    if let Some(old) = &old {
        let keep: std::collections::HashSet<&str> = all_files.iter().map(String::as_str).collect();
        for f in old.files.iter().filter(|f| !keep.contains(f.as_str())) {
            if let Some(p) = payload::inside(&dir, f).filter(|p| blocked_component(&dir, p).is_none()) {
                let _ = fs::remove_file(p);
            }
        }
    }

    // 2. The uninstaller: this program without its payload.
    emit(app, "finishing", 0, 3, "Uninstall Kanade.exe");
    let mut program = Vec::new();
    File::open(&me).and_then(|f| f.take(payload.exe_size.unwrap_or(u64::MAX)).read_to_end(&mut program)).map_err(|e| e.to_string())?;
    replace_file(&dir.join(UNINSTALLER), |out| out.write_all(&program).map_err(|e| put("Couldn't write the uninstaller: {e}", &[("e", &e)])))?;

    // 3. Shortcuts, registry, first-run settings.
    let paths = app.path();
    let desktop = opts.desktop.then(|| paths.desktop_dir().ok()).flatten().map(|d| d.join("Kanade.lnk"));
    let start_menu = opts.start_menu.then(|| start_menu_dir(app)).flatten().map(|d| d.join("Kanade.lnk"));
    let seed = serde_json::json!({ "theme": opts.theme, "folders": opts.folders });
    if setup.test {
        // Test runs leave the system alone; the seed goes next to the files for inspection.
        fs::write(dir.join("first-run.test.json"), seed.to_string()).ok();
    } else {
        emit(app, "finishing", 1, 3, &tr("Shortcuts"));
        for lnk in [&desktop, &start_menu].into_iter().flatten() {
            system::shortcut(lnk, &dir).map_err(|e| put("Couldn't create the shortcut {file}: {e}", &[("file", &lnk.display()), ("e", &e)]))?;
        }
        // Remove shortcuts the user turned off since the last install.
        if let Some(old) = &old {
            for (was, now) in [(&old.desktop, &desktop), (&old.start_menu, &start_menu)] {
                if let (Some(was), None) = (was, now) {
                    if is_our_shortcut(app, was) {
                        let _ = fs::remove_file(was);
                    }
                }
            }
        }
        emit(app, "finishing", 2, 3, &tr("Registry"));
        system::register(&dir, &payload.version, listed_size(payload, program.len()), opts.associate).map_err(|e| put("Couldn't register Kanade with Windows: {e}", &[("e", &e)]))?;
        let data = local_data(app).join(APP_ID);
        if old.is_none() && fs::create_dir_all(&data).is_ok() {
            let _ = fs::write(data.join("first-run.json"), seed.to_string());
        }
    }
    let manifest = Manifest {
        version: payload.version.clone(),
        files: all_files,
        desktop,
        start_menu,
        packs,
    };
    write_manifest(&dir, &manifest)?;
    emit(app, "finishing", 3, 3, "");
    Ok(())
}

/// What Windows' list shows, in kilobytes: all of Kanade, also the pianos an update kept.
fn listed_size(payload: &Payload, uninstaller: usize) -> u32 {
    ((payload.installed() + uninstaller as u64) / 1024).min(u32::MAX as u64) as u32
}

/// Adds `new` to `files`, skipping names already there.
fn add_files<'a>(files: &mut Vec<String>, new: impl Iterator<Item = &'a String>) {
    let mut have: std::collections::HashSet<String> = files.iter().cloned().collect();
    for f in new {
        if have.insert(f.clone()) {
            files.push(f.clone());
        }
    }
}

/// Writes the install record beside itself and renames it over, so it is never half-written.
fn write_manifest(dir: &Path, manifest: &Manifest) -> Result<(), String> {
    replace_file(&dir.join(MANIFEST), |out| {
        out.write_all(&serde_json::to_vec_pretty(manifest).unwrap())
            .map_err(|e| put("Couldn't write Kanade's install record: {e}", &[("e", &e)]))
    })
}

/// Writes `target` to a fresh neighbouring file and renames it over the old file only once complete, so
/// a failure part-way (a full disk, a pulled drive) never leaves a truncated kanade.exe.
fn replace_file(target: &Path, write: impl FnOnce(&mut File) -> Result<(), String>) -> Result<(), String> {
    let mut name = target.as_os_str().to_owned();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    name.push(format!(".{}-{stamp}.new", std::process::id()));
    let tmp = PathBuf::from(name);
    let mut out = File::create_new(&tmp).map_err(|e| put("Couldn't write {file}: {e}", &[("file", &target.display()), ("e", &e)]))?;
    let written = write(&mut out).and_then(|()| out.sync_all().map_err(|e| e.to_string()));
    drop(out); // Windows won't rename an open file.
    let done = written.and_then(|()| fs::rename(&tmp, target).map_err(|e| put("Couldn't write {file}: {e}", &[("file", &target.display()), ("e", &e)])));
    if done.is_err() {
        let _ = fs::remove_file(&tmp); // a half-written piano or program would stay for good
    }
    done
}

#[test]
fn an_interrupted_copy_preserves_the_original_and_a_foreign_sibling() {
    let root = std::env::temp_dir().join(format!("kanade-copy-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let old = root.join("sample");
    let extra = root.join("sample.new");
    File::create_new(&old).unwrap().write_all(b"old").unwrap();
    File::create_new(&extra).unwrap().write_all(b"extra").unwrap();
    assert!(replace_file(&old, |_| Err("interrupted".into())).is_err());
    assert_eq!(fs::read(old).unwrap(), b"old");
    assert_eq!(fs::read(extra).unwrap(), b"extra");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2, "nothing half-written stays");
    fs::remove_dir_all(&root).unwrap();
}

fn start_menu_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().data_dir().ok().map(|d| d.join(r"Microsoft\Windows\Start Menu\Programs"))
}

fn kanade_link(lnk: &Path) -> bool {
    lnk.file_name().is_some_and(|n| n.eq_ignore_ascii_case("Kanade.lnk"))
}

#[test]
fn only_kanade_shortcuts() {
    assert!(kanade_link(Path::new("Desktop/Kanade.lnk")));
    assert!(!kanade_link(Path::new("Desktop/Other.lnk")));
}

/// Whether `lnk` is a shortcut directly in the Desktop or Start Menu folder, the only places
/// Setup puts them; an install record that names any other file is not acted on.
fn is_our_shortcut(app: &AppHandle, lnk: &Path) -> bool {
    let key = |p: &Path| p.to_string_lossy().trim_end_matches('\\').to_lowercase();
    let folders = [app.path().desktop_dir().ok(), start_menu_dir(app)];
    kanade_link(lnk)
        && lnk.parent().is_some_and(|parent| folders.iter().flatten().any(|f| key(f) == key(parent)))
}

/// Whether every folder from `dir` down to the file is a real one. Anyone can put a link in Kanade's
/// folder, so with an administrator's rights nothing behind one is removed.
fn no_links(dir: &Path, file: &Path) -> bool {
    file.ancestors().skip(1).take_while(|d| d.starts_with(dir)).all(|d| fs::symlink_metadata(d).is_ok_and(|m| m.is_dir()))
}

/// Removes the list of problems from Kanade's data folder: its own three files and the folder, never
/// whatever else is there. Stop at a linked folder even for an ordinary uninstall.
fn forget_problems(data: &Path, admin: bool) {
    let dir = data.join("Problems");
    if !removal_root(&dir) || admin && !no_links(data, &dir.join("problems.txt")) {
        return;
    }
    // Another program may be reading one of them, so this is tried for a moment.
    for wait in [0, 250, 250, 500] {
        std::thread::sleep(Duration::from_millis(wait));
        for f in ["problems.txt", "problems.tmp", "open.txt"] {
            let _ = fs::remove_file(dir.join(f));
        }
        if fs::remove_dir(&dir).is_ok() || !dir.exists() {
            return;
        }
    }
}

/// The install folder, or a folder in it on the way to one of Kanade's files, if it is a link to somewhere else.
fn first_link(dir: &Path, manifest: &Manifest) -> Option<PathBuf> {
    std::iter::once(MANIFEST).chain([APP_EXE, UNINSTALLER]).chain(manifest.files.iter().map(String::as_str))
        .find_map(|name| {
            let Some(p) = payload::inside(dir, name) else { return Some(dir.to_owned()) };
            blocked_component(dir, &p)
        })
}

/// Inspect from the root down, without following a link to inspect its children.
/// Missing files are normal after an interrupted installation.
fn blocked_component(dir: &Path, file: &Path) -> Option<PathBuf> {
    use std::os::windows::fs::MetadataExt;
    let Ok(rel) = file.strip_prefix(dir) else { return Some(dir.to_owned()) };
    let mut part = dir.to_owned();
    for component in std::iter::once(None).chain(rel.iter().map(Some)) {
        if let Some(name) = component { part.push(name); }
        match fs::symlink_metadata(&part) {
            Ok(m) if m.file_attributes() & 0x400 == 0 && (part == file || m.is_dir()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
            _ => return Some(part),
        }
    }
    None
}

#[test]
fn invalid_record_is_blocked_before_registration() {
    let root = std::env::temp_dir().join(format!("kanade-check-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let mut list = Manifest { files: vec!["instruments/piano/note.wav".into()], ..Default::default() };
    assert_eq!(first_link(&root, &list), None);
    let trouble = root.join("instruments");
    File::create_new(&trouble).unwrap();
    assert_eq!(first_link(&root, &list), Some(trouble));
    list.files = vec!["../outside".into()];
    assert!(first_link(&root, &list).is_some());
    fs::remove_dir_all(&root).unwrap();
}

/// Check before changing shortcuts or registration, regardless of elevation.
fn remove_install(dir: &Path, manifest: &Manifest, _admin: bool, system: impl FnOnce(), mut progress: impl FnMut(u64, u64, &str)) -> Result<(), String> {
    if let Some(link) = first_link(dir, manifest) {
        return Err(put("Nothing was removed. Kanade found a link or an unreadable path at {file}. Check the install folder and try again.", &[("file", &link.display())]));
    }

    // Only what the installer put there; anything the user added stays. A name that could
    // reach outside the install folder is skipped, whatever the record says.
    let total = manifest.files.len() as u64;
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut left: Vec<PathBuf> = Vec::new();
    let mut last = Instant::now() - Duration::from_secs(1);
    for (i, f) in manifest.files.iter().enumerate() {
        let Some(p) = payload::inside(dir, f) else { continue };
        if blocked_component(dir, &p).is_some() || !removed(&p) {
            left.push(p);
            continue;
        }
        let mut parent = p.parent();
        while let Some(d) = parent {
            if d == dir {
                break;
            }
            if !dirs.iter().any(|x| x == d) {
                dirs.push(d.to_path_buf());
            }
            parent = d.parent();
        }
        if last.elapsed() >= Duration::from_millis(33) {
            progress(i as u64 + 1, total, f);
            last = Instant::now();
            // Removing is near-instant; a short pause lets the farewell animation breathe.
            std::thread::sleep(Duration::from_millis(4));
        }
    }
    // Another program may be reading one of them, so this is tried for a moment.
    for wait in [250, 500, 1000] {
        if left.is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(wait));
        left.retain(|p| blocked_component(dir, p).is_some() || !removed(p));
    }
    // Kanade stays in Windows' list with its record and uninstaller, so removing it can be tried again.
    if let Some(file) = left.first() {
        return Err(match left.len() - 1 {
            0 => put("Not everything could be removed: {file} is still there. Another program may be using it. Close it, then try again.", &[("file", &file.display())]),
            more => put("Not everything could be removed: {file} is still there, and others with it: {more}. Another program may be using them. Close it, then try again.", &[("file", &file.display()), ("more", &more)]),
        });
    }
    system();
    progress(total, total, "");
    // Deepest first, so parents are empty by the time they're reached.
    dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
    for d in &dirs {
        let _ = fs::remove_dir(d);
    }
    // Staging folders a piano download left when it was ended part-way (not in the record, but the installer's own).
    download::clear_staging(dir, None);
    let _ = fs::remove_file(dir.join(MANIFEST));
    let _ = fs::remove_file(dir.join("first-run.test.json"));
    Ok(())
}

fn removed(file: &Path) -> bool {
    match fs::remove_file(file) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        Ok(()) => true,
    }
}

/// Gives back what had to stay, for the last page.
fn run_uninstall(app: &AppHandle, setup: &Setup, keep_data: bool) -> Result<Option<String>, String> {
    let dir = uninstall_dir().ok_or_else(|| tr("Kanade's install folder wasn't found."))?;
    if !removal_root(&dir) || !setup.test && (!app.path().local_data_dir().is_ok_and(|d| removal_root(&d.join(APP_ID).join("Problems")))
        || !app.path().data_dir().is_ok_and(|d| removal_root(&d.join(APP_ID)))) {
        return Err(tr("The program or data folder is linked or unreadable. Nothing was removed."));
    }
    if blocked_component(&dir, &dir.join(MANIFEST)).is_some() || blocked_component(&dir, &dir.join(APP_EXE)).is_some() {
        return Err(tr("Nothing was removed. Check the link or unreadable path in the install folder."));
    }
    check_not_running(&dir)?;
    let manifest = record(&dir).map_err(|e| put("Couldn't read Kanade's install record: {e}", &[("e", &e)]))?.ok_or_else(|| tr("Kanade's install record is missing, so nothing was removed."))?;
    let me = std::env::current_exe().ok();
    let admin = unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() } != 0;

    let system = || {
        emit(app, "finishing", 0, 2, &tr("Shortcuts"));
        if !setup.test {
            for lnk in [&manifest.desktop, &manifest.start_menu].into_iter().flatten() {
                if is_our_shortcut(app, lnk) {
                    let _ = fs::remove_file(lnk);
                }
            }
            emit(app, "finishing", 1, 2, &tr("Registry"));
            system::unregister();
        }
    };
    remove_install(&dir, &manifest, admin, system, |done, total, f| emit(app, "files", done, total, f))?;
    if !setup.test {
        // The list of problems is no setting worth keeping, and nothing would empty it any more.
        forget_problems(&local_data(app).join(APP_ID), admin);
    }
    let mut left = Vec::new();
    if !keep_data && !setup.test {
        let data = local_data(app).join(APP_ID);
        let _ = fs::remove_dir_all(&data);
        if data.exists() {
            left.push(put("Your settings and progress couldn't all be deleted: they are in {folder}.", &[("folder", &data.display())]));
        }
        // The remembered window size and place (Kanade's config folder is the roaming one).
        if let Ok(roaming) = app.path().data_dir() {
            let _ = fs::remove_dir_all(roaming.join(APP_ID));
        }
    }
    // This exe and the folder go once the window closes.
    let mut files = Vec::new();
    match &me {
        Some(me) if me.starts_with(&dir) => {
            if !system::can_step_aside(me, &std::env::temp_dir()) {
                left.push(put("Only the uninstaller is left in {folder}. You can delete that folder yourself.", &[("folder", &dir.display())]));
            }
            files.push(me.clone());
        }
        _ => {
            let _ = fs::remove_file(dir.join(UNINSTALLER));
        }
    }
    *setup.cleanup.lock().unwrap() = Some((files, vec![dir]));
    Ok((!left.is_empty()).then(|| left.join(" ")))
}

fn start_job(app: AppHandle, job: impl FnOnce(&AppHandle, &Setup) -> Result<Option<String>, String> + Send + 'static) -> Result<(), String> {
    let setup = app.state::<Setup>();
    if setup.busy.swap(true, Ordering::SeqCst) {
        return Err(tr("Setup is already working."));
    }
    std::thread::spawn(move || {
        let setup = app.state::<Setup>();
        let result = job(&app, &setup);
        setup.busy.store(false, Ordering::SeqCst);
        let ok = result.is_ok();
        let (left, error) = result.map_or_else(|e| (None, Some(e)), |left| (left, None));
        let _ = app.emit("finished", Finished { ok, error, left });
    });
    Ok(())
}

#[tauri::command]
fn install(app: AppHandle, options: InstallOptions) -> Result<(), String> {
    start_job(app, move |app, setup| run_install(app, setup, &options).map(|()| None))
}

#[tauri::command]
fn uninstall(app: AppHandle, keep_data: bool) -> Result<(), String> {
    start_job(app, move |app, setup| run_uninstall(app, setup, keep_data))
}

#[tauri::command]
fn launch(dir: String) -> Result<(), String> {
    let dir = PathBuf::from(dir);
    std::process::Command::new(dir.join(APP_EXE)).current_dir(&dir).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn is_busy(state: State<Setup>) -> bool {
    state.busy.load(Ordering::SeqCst)
}

/// A test switch, `KANADE_SETUP_<name>`: read in debug builds and with the `test-switches` feature only.
#[cfg(any(debug_assertions, feature = "test-switches"))]
fn test_switch(name: &str) -> Option<String> {
    std::env::var(format!("KANADE_SETUP_{name}")).ok()
}

/// The published setup has no test switches: whatever is set, it installs what it carries, into the real system.
#[cfg(not(any(debug_assertions, feature = "test-switches")))]
fn test_switch(_name: &str) -> Option<String> {
    None
}

fn setup_test_auto() -> bool {
    test_switch("TEST").is_some_and(|v| v == "1") && test_switch("AUTO").is_some()
}

/// Whether someone chose "Run as administrator". Not where Windows gives every program those rights.
fn raised() -> bool {
    use std::ffi::c_void;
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

/// Whether to stop, and whether to say why: Kanade's folder and shortcuts are this user's, and any program of theirs
/// can change them. An update that asks nothing (Seikatsu's) only ends with 1.
fn refusal(raised: bool, args: &[String]) -> Option<bool> {
    let has = |a: &str| args.iter().any(|b| b.eq_ignore_ascii_case(a));
    raised.then(|| !has("--update") || has("--stay"))
}

/// A new folder in `temp` for the browser of the setup's own window. Takes away what earlier setups left there.
fn browser_folder(temp: &Path) -> PathBuf {
    const NAME: &str = "kanade-setup-webview";
    for old in fs::read_dir(temp).into_iter().flatten().flatten() {
        let name = old.file_name().to_string_lossy().into_owned();
        // One that isn't an hour old can belong to a setup that is open right now.
        let done = || old.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|age| age > Duration::from_secs(3600)));
        if name == NAME || (name.strip_prefix(NAME).and_then(|n| n.strip_prefix('-')).is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit() || b == b'-')) && done()) {
            let _ = forget_folder(&old.path());
        }
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    temp.join(format!("{NAME}-{}-{stamp}", std::process::id()))
}

/// Deletes a folder of the setup's own with everything in it. One that is a link loses only the link.
fn forget_folder(dir: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) if m.is_symlink() => fs::remove_dir(dir),
        Ok(_) => fs::remove_dir_all(dir),
    }
}

fn main() {
    // Setup is usually run from Downloads, where a stray or planted DLL with a system DLL's
    // name would otherwise be loaded ahead of the real one. From here on, DLLs come from
    // System32 only (the /DEPENDENTLOADFLAG in build.rs covers the imports loaded before main).
    unsafe {
        use windows_sys::Win32::System::LibraryLoader::{SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_SYSTEM32};
        SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
    }
    words::set(test_switch("LANGUAGE").map_or_else(words::Lang::from_windows, |l| words::Lang::from_tag(&l)));
    let args: Vec<String> = std::env::args().collect();
    let uninstalling = args.iter().any(|a| a.eq_ignore_ascii_case("--uninstall"));
    if let Some(say) = refusal(raised(), &args) {
        if say {
            webview2::normal_start(&tr("Kanade Setup"));
        }
        std::process::exit(1);
    }
    if !webview2::ensure(&tr("Kanade Setup"), false) {
        std::process::exit(1);
    }
    let setup = Setup {
        mode: if uninstalling { Mode::Uninstall } else { Mode::Install },
        payload: if uninstalling { None } else { Payload::load() },
        test: test_switch("TEST").is_some_and(|v| v == "1"),
        quick: !uninstalling && args.iter().any(|a| a.eq_ignore_ascii_case("--update")),
        stay: args.iter().any(|a| a.eq_ignore_ascii_case("--stay")),
        busy: AtomicBool::new(false),
        cleanup: Mutex::new(None),
    };
    // The setup's own browser data goes to a temporary folder, never the install folder.
    let webview_data = browser_folder(&std::env::temp_dir());
    let own_folder = webview_data.clone();
    system::clear_aside(&std::env::temp_dir());
    // KANADE_SETUP_AUTO (test runs only) clicks through every step by itself.
    let auto = setup_test_auto();
    let title = if uninstalling { tr("Uninstall Kanade") } else { tr("Kanade Setup") };
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(setup)
        .invoke_handler(tauri::generate_handler![setup_info, room, suggest_library, install, uninstall, launch, is_busy])
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "setup", WebviewUrl::App(if auto { "index.html?auto=1".into() } else { "index.html".into() }))
                .title(title)
                .initialization_script(format!("window.__kanadeLanguage = \"{}\";", words::lang().tag()))
                .inner_size(900.0, 560.0)
                .resizable(false)
                .maximizable(false)
                .decorations(false)
                .shadow(true)
                .center()
                .visible(false)
                .background_color(tauri::window::Color(11, 10, 8, 255))
                .data_directory(webview_data)
                .build()?;
            alt::opens_no_menu(&window);
            // The page shows the window once it has painted; this is the fallback.
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(2500));
                let _ = window.show();
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting Kanade Setup");
    app.run(move |handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some((files, dirs)) = handle.state::<Setup>().cleanup.lock().unwrap().take() {
                system::step_aside(&files, &dirs);
            }
            // Its browser needs a moment to let go. What stays is taken away by the next setup.
            for _ in 0..20 {
                if forget_folder(&own_folder).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_run_as_administrator_is_refused_and_a_quiet_update_says_nothing() {
        let args = |a: &[&str]| a.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        assert_eq!(refusal(false, &args(&["setup.exe"])), None);
        assert_eq!(refusal(true, &args(&["setup.exe"])), Some(true));
        assert_eq!(refusal(true, &args(&["Uninstall Kanade.exe", "--uninstall"])), Some(true));
        assert_eq!(refusal(true, &args(&["setup.exe", "--update", "--stay"])), Some(true));
        assert_eq!(refusal(true, &args(&["setup.exe", "--update"])), Some(false));
        // It comes before anything else the setup does.
        let source = include_str!("main.rs");
        let main = &source[source.find("\nfn main() {").unwrap()..];
        assert!(main.find("refusal(raised()").unwrap() < main.find("webview2::ensure").unwrap());
    }

    #[test]
    fn the_setups_browser_folder_leaves_nothing_behind() {
        let temp = std::env::temp_dir().join(format!("kanade-browser-{}", std::process::id()));
        let other = temp.join("theirs");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("keep.txt"), "x").unwrap();
        let old = temp.join("kanade-setup-webview");
        fs::create_dir_all(old.join("Default")).unwrap();
        fs::write(old.join("Default/x"), "x").unwrap();
        let open_now = temp.join("kanade-setup-webview-12-34");
        fs::create_dir_all(&open_now).unwrap();
        fs::create_dir_all(temp.join("kanade-setup-webview-mine")).unwrap();
        let new = browser_folder(&temp);
        assert!(!old.exists() && !new.exists() && new != open_now);
        assert!(open_now.exists() && temp.join("kanade-setup-webview-mine").exists());
        assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&old).arg(&other).output().unwrap().status.success());
        browser_folder(&temp);
        assert!(fs::symlink_metadata(&old).is_err() && other.join("keep.txt").exists(), "only the link goes");
        fs::remove_dir_all(&temp).unwrap();
    }

    /// While a file can't be deleted, Kanade stays in Windows' list with its record, and the next try works.
    #[test]
    fn an_uninstall_that_fails_can_be_repeated() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("kanade-again-{}", std::process::id()));
        fs::create_dir_all(dir.join("instruments/one")).unwrap();
        let files = ["kanade.exe", "instruments/one/a.flac", "gone.dll"].map(String::from).to_vec();
        for f in &files[..2] {
            fs::write(dir.join(f), "x").unwrap();
        }
        let manifest = Manifest { files, ..Default::default() };
        write_manifest(&dir, &manifest).unwrap();
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(dir.join("instruments/one/a.flac")).unwrap();
        let mut off_the_list = false;
        let error = remove_install(&dir, &manifest, false, || off_the_list = true, |_, _, _| {}).unwrap_err();
        assert!(error.contains("a.flac") && !off_the_list && dir.join(MANIFEST).is_file(), "{error}");
        drop(held);
        remove_install(&dir, &manifest, false, || off_the_list = true, |_, _, _| {}).unwrap();
        assert!(off_the_list && !dir.join(MANIFEST).exists() && !dir.join("instruments").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn windows_list_shows_the_whole_size() {
        let piano = payload::Remote { name: "one".into(), title: String::new(), url: String::new(), size: 1, installed: 1 << 30, sha256: "s".into() };
        let app = Item { path: APP_EXE.into(), size: 1 << 20, origin: Origin::Packed(0) };
        let payload = Payload { version: String::new(), exe_size: None, items: vec![app], remote: vec![piano] };
        assert_eq!(listed_size(&payload, 1024), (1 << 20) + 1024 + 1);
    }

    /// A link in place of Kanade's data folder, or of the list's own, leads somewhere else.
    #[test]
    fn removing_the_problems_never_empties_another_folder() {
        let root = std::env::temp_dir().join(format!("kanade-links-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (data, other) = (root.join("data"), root.join("other"));
        let link = |at: &Path, to: &Path| assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(at).arg(to).output().unwrap().status.success());
        let fill = |dir: &Path| {
            fs::create_dir_all(dir.join("Problems")).unwrap();
            for f in ["problems.txt", "open.txt"] {
                fs::write(dir.join("Problems").join(f), "x").unwrap();
            }
        };
        // As it is on every PC: the list goes, the settings stay.
        fill(&data);
        fs::write(data.join("settings.json"), "x").unwrap();
        forget_problems(&data, true);
        assert!(!data.join("Problems").exists() && data.join("settings.json").exists());
        assert!(no_links(&data, &data.join("settings.json")));
        fs::remove_dir_all(&data).unwrap();
        // The data folder is a link: an administrator's rights aren't used behind it.
        fill(&other);
        fs::write(other.join("Problems/theirs.txt"), "x").unwrap();
        link(&data, &other);
        forget_problems(&data, true);
        assert!(other.join("Problems/problems.txt").exists());
        assert!(!no_links(&data, &data.join("a.txt")) && !no_links(&root, &data.join("Problems/a.txt")));
        // The data folder stays untouched in ordinary mode too.
        forget_problems(&data, false);
        assert!(other.join("Problems/problems.txt").exists() && other.join("Problems/theirs.txt").exists());
        // Not keeping the settings takes the link away, not what it leads to.
        fs::remove_dir_all(&data).unwrap();
        assert!(fs::symlink_metadata(&data).is_err() && other.join("Problems/theirs.txt").exists());
        // The list's own folder is a link.
        fill(&other);
        fs::create_dir_all(&data).unwrap();
        link(&data.join("Problems"), &other.join("Problems"));
        forget_problems(&data, true);
        assert!(other.join("Problems/problems.txt").exists());
        fs::remove_dir_all(&data).unwrap();
        assert!(other.join("Problems/theirs.txt").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    /// Run as administrator with a link for the install folder (or a folder in it), the uninstaller used to take
    /// Kanade off Windows' list and its shortcuts, skip every file behind the link, and report success.
    #[test]
    fn a_linked_install_folder_stops_before_anything_is_removed_with_or_without_admin() {
        let root = std::env::temp_dir().join(format!("kanade-uninstall-link-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let link = |at: &Path, to: &Path| assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(at).arg(to).output().unwrap().status.success());
        let files = ["kanade.exe", "instruments/one/x.sfz"];
        let fill = |dir: &Path| {
            fs::create_dir_all(dir.join("instruments/one")).unwrap();
            for f in files {
                fs::write(dir.join(f), "x").unwrap();
            }
            fs::write(dir.join(MANIFEST), "{}").unwrap();
        };
        let manifest = Manifest { version: "0.4.0".into(), files: files.map(String::from).to_vec(), ..Default::default() };
        let all_there = |dir: &Path| files.iter().all(|f| dir.join(f).is_file()) && dir.join(MANIFEST).is_file();
        let uninstall = |dir: &Path, admin: bool| {
            let mut system_touched = false;
            let result = remove_install(dir, &manifest, admin, || system_touched = true, |_, _, _| {});
            (result, system_touched)
        };

        // The install folder is a link (a junction) to another folder.
        let (other, dir) = (root.join("other"), root.join("Kanade"));
        fill(&other);
        link(&dir, &other);
        let (result, system_touched) = uninstall(&dir, true);
        assert!(result.as_ref().is_err_and(|e| e.starts_with("Nothing was removed")), "{result:?}");
        assert!(!system_touched, "the shortcuts and the registry entry must stay");
        assert!(all_there(&other));

        // A folder inside it is a link.
        let (pianos, real) = (root.join("pianos"), root.join("real"));
        fill(&pianos);
        fill(&real);
        fs::remove_dir_all(real.join("instruments")).unwrap();
        link(&real.join("instruments"), &pianos.join("instruments"));
        let (result, system_touched) = uninstall(&real, true);
        assert!(result.is_err() && !system_touched);
        assert!(all_there(&real) && all_there(&pianos));

        // An ordinary uninstall must preserve the same files and registration.
        for folder in [&real, &dir] {
            let (result, system_touched) = uninstall(folder, false);
            assert!(result.is_err() && !system_touched);
            assert!(all_there(folder) && all_there(&pianos) && all_there(&other));
        }

        // An ordinary install, as administrator: removed completely.
        let plain = root.join("plain");
        fill(&plain);
        let (result, system_touched) = uninstall(&plain, true);
        assert!(result.is_ok() && system_touched);
        assert!(!plain.join("kanade.exe").exists() && !plain.join("instruments").exists() && !plain.join(MANIFEST).exists());

        // Taking the links away leaves what they led to.
        fs::remove_dir(&dir).unwrap();
        let _ = fs::remove_dir(real.join("instruments"));
        assert!(all_there(&other));
        fs::remove_dir_all(&root).unwrap();
    }

    /// Only in a release build without the test-switches feature, as the published setup is built:
    /// `cargo test --release -p kanade-setup --bin kanade-setup published`.
    #[cfg(not(any(debug_assertions, feature = "test-switches")))]
    #[test]
    fn the_published_setup_ignores_the_test_switches() {
        for name in ["SOURCE", "TEST", "REMOTE", "AUTO"] {
            std::env::set_var(format!("KANADE_SETUP_{name}"), "1");
            assert!(test_switch(name).is_none(), "{name}");
        }
        assert!(!setup_test_auto());
    }

    #[test]
    fn an_update_keeps_the_pianos_of_an_offline_install() {
        let dir = std::env::temp_dir().join(format!("kanade-kept-{}", std::process::id()));
        fs::create_dir_all(dir.join("instruments/one/a")).unwrap();
        fs::write(dir.join("instruments/one/a/1.flac"), [0; 7]).unwrap();
        fs::write(dir.join("instruments/one/x.sfz"), [0; 5]).unwrap();
        let files = ["kanade.exe", "instruments/one/a/1.flac", "instruments/one/x.sfz"].map(String::from).to_vec();
        let mut old = Manifest { version: "0.2.1".into(), files, desktop: None, start_menu: None, packs: vec![] };
        let remote = |name: &str, installed| payload::Remote { name: name.into(), title: String::new(), url: String::new(), size: installed, installed, sha256: "s".into() };
        assert_eq!(kept_pack(&dir, &old, &remote("one", 12)).unwrap().files.len(), 2);
        assert!(kept_pack(&dir, &old, &remote("one", 13)).is_none(), "another version of it");
        assert!(kept_pack(&dir, &old, &remote("two", 0)).is_none(), "not there");
        old.packs = vec![PackRecord { sha256: "older".into(), files: vec!["instruments/one/x.sfz".into()] }];
        assert!(kept_pack(&dir, &old, &remote("one", 12)).is_none(), "noted as an older pack");
        old.packs[0].sha256 = "s".into();
        assert!(kept_pack(&dir, &old, &remote("one", 5)).is_some());
        let setup = Payload { version: String::new(), exe_size: None, items: vec![], remote: vec![remote("one", 5), remote("two", 9)] };
        assert_eq!(still_needed(&setup, &kept_packs(&dir, Some(&old), &setup)), (9, 9), "only the piano that isn't there");
        assert_eq!(still_needed(&setup, &kept_packs(&dir, None, &setup)), (14, 14), "a first install");
        fs::write(dir.join("instruments/one/x.sfz"), [0; 4]).unwrap();
        assert!(kept_pack(&dir, &old, &remote("one", 5)).is_none(), "a file was cut short");
        fs::remove_file(dir.join("instruments/one/x.sfz")).unwrap();
        assert!(kept_pack(&dir, &old, &remote("one", 5)).is_none(), "a file is gone");
        fs::remove_dir_all(&dir).unwrap();
    }
}

/// Check before closing the app, changing registration or removing any shortcuts.
/// A missing leaf is normal. An unreadable or redirected ancestor is not.
fn removal_root(root: &std::path::Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    removal_chain(root, |p| match std::fs::symlink_metadata(p) {
        Ok(m) => m.is_dir() && m.file_attributes() & 0x400 == 0,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    })
}
fn removal_chain(root: &std::path::Path, check: impl FnMut(&std::path::Path) -> bool) -> bool {
    use std::path::{Component, Prefix};
    root.is_absolute() && matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        && root.file_name().is_some()
        && !root.to_string_lossy().split(['/', '\\']).skip(1).any(|s| s.contains(':') || s.ends_with([' ', '.']))
        && root.ancestors().collect::<Vec<_>>().into_iter().rev().all(check)
}

#[test]
fn both_modes_stop_before_a_linked_root() {
    use std::path::Path;
    let root = Path::new(r"Q:\Sample\Books\Local");
    assert!(removal_chain(root, |_| true));
    for denied in root.ancestors() {
        let mut reached = false;
        assert!(!removal_chain(root, |p| {
            assert!(!reached);
            reached = p == denied;
            !reached
        }));
        assert!(reached);
    }
    for bad in [r"relative", r"Q:\Sample\..\Local", r"Q:\Sample. \Local", r"Q:\", r"\\server\share\App"] {
        assert!(!removal_chain(Path::new(bad), |_| true));
    }
}
