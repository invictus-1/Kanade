//! Kanade's desktop shell: exposes the audio engine to the web UI.

// A release build without `custom-protocol` would load its pages from the dev server
// (http://localhost:1420) instead of the copy built into the exe. `tauri build` and
// tools/make-installer.ps1 turn it on; a bare `cargo build --release` must too.
#[cfg(all(dev, not(debug_assertions)))]
compile_error!("Release builds need the pages built in: use `npx tauri build`, or `cargo build --release --features tauri/custom-protocol`.");

mod library;
mod midi_input;
mod problem_list;
mod problems;
mod watch;
mod words;
#[cfg(test)]
mod words_list;
#[cfg(windows)]
mod update;
#[cfg(windows)]
mod window;
#[cfg(windows)]
mod turn;
#[cfg(not(windows))]
mod phone;
#[cfg(not(windows))]
use phone::{update, window};

use kanade_engine::{midi, Command, Engine, Hand, Practice, Song};
use problem_list::Problem;
use problems::{note, Detail};
use words::{put, tr};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
#[cfg(windows)]
use std::time::Duration;
#[cfg(windows)]
use tauri::Emitter;
use tauri::{Manager, State};

/// A piano Kanade can load. Paths are relative to the instruments folder.
struct InstrumentDef {
    id: &'static str,
    name: &'static str,
    detail: &'static str,
    credit: &'static str,
    sfz: &'static str,
}

/// The phone's: the Accurate-Salamander made smaller (tools/make_phone_piano.py), in the app itself.
#[cfg(not(windows))]
const INSTRUMENTS: &[InstrumentDef] = &[InstrumentDef {
    id: "accurate-salamander",
    name: "Accurate-Salamander",
    detail: "Yamaha C5, remastered and retuned · 8 layers",
    credit: "Accurate-Salamander Project (Chisato Yamauchi), from Salamander Grand by Alexander Holm · CC BY 3.0, made smaller for phones",
    sfz: "piano/piano.sfz",
}];

#[cfg(windows)]
const INSTRUMENTS: &[InstrumentDef] = &[
    InstrumentDef {
        id: "accurate-salamander",
        name: "Accurate-Salamander",
        detail: "Yamaha C5, remastered and retuned · 16 layers",
        credit: "Accurate-Salamander Project (Chisato Yamauchi), from Salamander Grand by Alexander Holm · CC BY 3.0",
        sfz: "accurate-salamander/sfz_daw/Accurate-SalamanderGrandPiano_flat.Recommended.sfz",
    },
    InstrumentDef {
        id: "salamander",
        name: "Salamander Grand",
        detail: "Yamaha C5, original recording · 16 layers",
        credit: "Salamander Grand Piano V3 by Alexander Holm, SFZ by kinwie · CC BY 3.0",
        sfz: "salamander/Salamander Grand Piano V3.sfz",
    },
];

struct AppState {
    engine: Option<Arc<Engine>>,
    engine_error: Option<String>,
    instruments_dir: Option<PathBuf>,
    songs_dir: Option<PathBuf>,
    current_instrument: Mutex<Option<String>>,
    /// Counts the pianos asked for: only the last one counts when two load at once.
    piano_wish: Arc<AtomicU64>,
    library: Arc<Mutex<library::Cache>>,
    midi_in: Mutex<Option<midi_input::MidiIn>>,
    watch: watch::FolderWatch,
    /// The last run ended without closing. Told to the page once.
    crashed: AtomicBool,
}

impl AppState {
    fn engine(&self) -> Result<&Arc<Engine>, String> {
        self.engine.as_ref().ok_or_else(|| self.engine_error.clone().unwrap_or_else(|| tr("Audio output is not available")))
    }
    fn send(&self, cmd: Command) -> Result<(), String> {
        self.engine()?.send(cmd).map_err(|e| {
            note(Problem::SoundBusy, Detail::None);
            e.to_string()
        })
    }
}

#[cfg(windows)]
/// Whether `KANADE_INSTRUMENTS` and `KANADE_SONGS` count: only while developing and in the test build with a name of
/// its own. A released Kanade takes its pianos from beside itself only.
fn may_look_elsewhere(identifier: &str, debug: bool) -> bool {
    debug || identifier == "app.kanade.problemtest"
}

#[cfg(all(test, windows))]
#[test]
fn a_released_kanade_looks_nowhere_else() {
    let released = include_str!("../tauri.conf.json");
    assert!(released.contains(r#""identifier": "app.kanade.player""#) && !may_look_elsewhere("app.kanade.player", false));
    assert!(may_look_elsewhere("app.kanade.problemtest", false) && may_look_elsewhere("app.kanade.player", true));
}

#[cfg(windows)]
/// Looks for a folder next to the executable. Debug builds also try the working directory
/// and walk up a few levels, so they work from `target/debug` during development.
fn find_dir(name: &str, env: &str, elsewhere: bool) -> Option<PathBuf> {
    if let Some(p) = std::env::var(env).ok().filter(|_| elsewhere) {
        let p = PathBuf::from(p);
        if p.is_dir() {
            return Some(p);
        }
    }
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
    // Released copies never look anywhere else: Explorer may start Kanade in the folder of
    // the MIDI file it opens (Downloads, say), and pianos found there would be loaded.
    #[cfg(not(debug_assertions))]
    return exe_dir.map(|d| d.join(name)).filter(|p| p.is_dir());
    #[cfg(debug_assertions)]
    {
        let starts = [exe_dir, std::env::current_dir().ok()];
        starts.into_iter().flatten().find_map(|start| start.ancestors().take(5).map(|a| a.join(name)).find(|p| p.is_dir()))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstrumentDto {
    id: String,
    name: String,
    detail: String,
    credit: String,
    available: bool,
}

#[tauri::command]
fn instruments(state: State<AppState>) -> Vec<InstrumentDto> {
    let list: Vec<_> = INSTRUMENTS
        .iter()
        .map(|d| InstrumentDto {
            id: d.id.into(),
            name: d.name.into(),
            detail: d.detail.into(),
            credit: d.credit.into(),
            // On a phone it is always there: the first start takes it out of the app, and loading waits for that.
            available: cfg!(not(windows)) || state.instruments_dir.as_ref().map(|dir| dir.join(d.sfz).is_file()).unwrap_or(false),
        })
        .collect();
    if !list.iter().any(|i| i.available) {
        note(Problem::PianoMissing, Detail::None);
    }
    list
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadDto {
    id: String,
    regions: usize,
    seconds: f64,
}

#[tauri::command]
async fn load_instrument(state: State<'_, AppState>, id: String) -> Result<Option<LoadDto>, String> {
    let def = INSTRUMENTS.iter().find(|d| d.id == id).ok_or_else(|| tr("Unknown piano"))?;
    let dir = state.instruments_dir.clone().ok_or_else(|| tr("The instruments folder was not found"))?;
    let engine = state.engine()?.clone();
    let path = dir.join(def.sfz);
    #[cfg(not(windows))]
    phone::piano_there(&dir).await.inspect_err(|_| note(Problem::PianoMissing, Detail::None))?;
    if !path.is_file() {
        note(Problem::PianoMissing, Detail::None);
    }
    let started = Instant::now();
    let wish = state.piano_wish.fetch_add(1, Ordering::SeqCst) + 1;
    let latest = state.piano_wish.clone();
    let report = tauri::async_runtime::spawn_blocking(move || engine.load_instrument(&path, || latest.load(Ordering::SeqCst) == wish))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| {
            note(Problem::PianoLoad, number(&e));
            e.to_string()
        })?;
    // Another piano was picked while this one loaded.
    let Some(report) = report else { return Ok(None) };
    *state.current_instrument.lock().unwrap() = Some(id.clone());
    Ok(Some(LoadDto { id, regions: report.regions, seconds: started.elapsed().as_secs_f64() }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteDto {
    /// MIDI key
    k: u8,
    /// start, seconds
    s: f64,
    /// duration, seconds
    d: f64,
    /// velocity
    v: u8,
    /// hand: 0 left, 1 right
    h: u8,
    /// track index
    t: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrackDto {
    index: usize,
    name: String,
    notes: usize,
    hand: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SongDto {
    path: String,
    title: String,
    subtitle: Option<String>,
    difficulty: library::DifficultyInfo,
    duration: f64,
    bpm: f64,
    /// How many notes the song has. `notes` can hold fewer.
    note_count: usize,
    notes: Vec<NoteDto>,
    tracks: Vec<TrackDto>,
    lowest: u8,
    highest: u8,
}

/// The page gets every note of a song with up to this many, and of a bigger one at most as many as it can draw. The
/// sound always has all of them.
const MOST_NOTES: usize = 100_000;
/// The same for the small overview picture in the library.
const MOST_PEEKED: usize = 20_000;

/// Which notes the page gets: every how manieth.
fn thinned(notes: usize, most: usize) -> usize {
    if notes <= MOST_NOTES { 1 } else { notes.div_ceil(most) }
}

#[cfg(test)]
#[test]
fn only_a_huge_song_is_thinned() {
    let sent = |notes: usize, most| (0..notes).step_by(thinned(notes, most)).count();
    assert_eq!((sent(100_000, MOST_PEEKED), sent(100_000, MOST_NOTES), sent(0, MOST_NOTES)), (100_000, 100_000, 0));
    for notes in [100_001, 500_000, 4_000_000] {
        assert!((10_000..=MOST_PEEKED).contains(&sent(notes, MOST_PEEKED)) && (50_000..=MOST_NOTES).contains(&sent(notes, MOST_NOTES)));
    }
    let note = |i: usize| midi::Note { key: 60, start: i as f64, dur: 0.5, velocity: 80, track: 0, channel: 0, hand: Hand::Left };
    let song = Song { title: "t".into(), subtitle: None, duration: 1.0, end: 1.0, events: vec![], notes: (0..150_000).map(note).collect(), tracks: vec![], bpm: 120.0, index: Default::default() };
    let dto = song_dto(Path::new("x"), &song, MOST_PEEKED);
    assert!(dto.notes.len() <= MOST_PEEKED && dto.note_count == 150_000);
}

fn song_dto(path: &Path, song: &Song, most: usize) -> SongDto {
    let hand = |h: Hand| if h == Hand::Left { 0 } else { 1 };
    SongDto {
        path: path.display().to_string(),
        title: song.title.clone(),
        subtitle: song.subtitle.clone(),
        difficulty: song.difficulty().into(),
        duration: song.duration,
        bpm: song.bpm,
        note_count: song.notes.len(),
        notes: song.notes.iter().step_by(thinned(song.notes.len(), most)).map(|n| NoteDto { k: n.key, s: n.start, d: n.dur, v: n.velocity, h: hand(n.hand), t: n.track }).collect(),
        tracks: song
            .tracks
            .iter()
            .filter(|t| t.notes > 0)
            .map(|t| TrackDto {
                index: t.index,
                name: t.name.clone(),
                notes: t.notes,
                hand: t.hand.map(|h| if h == Hand::Left { "left" } else { "right" }),
            })
            .collect(),
        lowest: song.notes.iter().map(|n| n.key).min().unwrap_or(60),
        highest: song.notes.iter().map(|n| n.key).max().unwrap_or(72),
    }
}

/// What an error of the engine may say in the problem log: Windows' number, if it has one.
fn number(e: &anyhow::Error) -> Detail {
    e.downcast_ref::<std::io::Error>().map_or(Detail::None, Detail::from)
}

/// Why a song couldn't be opened, for the page (with all it knows) and for the problem log (without).
fn unreadable(e: anyhow::Error) -> String {
    note(if e.is::<std::io::Error>() { Problem::SongOpen } else { Problem::SongDamaged }, number(&e));
    put("Couldn't read that MIDI file: {reason}", &[("reason", &tr(&e.to_string()))])
}

#[tauri::command]
async fn open_song(state: State<'_, AppState>, path: String) -> Result<SongDto, String> {
    let p = PathBuf::from(&path);
    let song = tauri::async_runtime::spawn_blocking({
        let p = p.clone();
        move || midi::load(&p)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(unreadable)?;
    if song.notes.is_empty() {
        note(Problem::SongEmpty, Detail::None);
        return Err(tr("That MIDI file has no notes to play."));
    }
    let dto = song_dto(&p, &song, MOST_NOTES);
    state.send(Command::Song(Some(Arc::new(song))))?;
    Ok(dto)
}

/// Reads a song for a preview without handing it to the player.
#[tauri::command]
async fn peek_song(path: String) -> Result<SongDto, String> {
    let p = PathBuf::from(&path);
    tauri::async_runtime::spawn_blocking(move || midi::load(&p).map(|s| song_dto(&p, &s, MOST_PEEKED)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(unreadable)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SongFile {
    name: String,
    path: String,
}

#[tauri::command]
fn bundled_songs(state: State<AppState>) -> Vec<SongFile> {
    let Some(dir) = state.songs_dir.as_ref() else { return Vec::new() };
    let mut out: Vec<SongFile> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("mid") || x.eq_ignore_ascii_case("midi")).unwrap_or(false))
        .map(|p| SongFile { name: p.file_stem().unwrap().to_string_lossy().into_owned(), path: p.display().to_string() })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[tauri::command]
async fn scan_library(state: State<'_, AppState>, folders: Vec<String>, force: bool) -> Result<library::Library, String> {
    let cache = state.library.clone();
    tauri::async_runtime::spawn_blocking(move || library::scan(&folders, &mut cache.lock().unwrap(), force))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn suggest_folders(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Vec<library::FolderSuggestion>, String> {
    let p = app.path();
    let mut candidates = Vec::new();
    if let Ok(docs) = p.document_dir() {
        for name in ["Synthesia", "MIDI", "Midi", "MIDI Files", "Piano", "Sheet Music"] {
            candidates.push(docs.join(name));
        }
    }
    if let Ok(music) = p.audio_dir() {
        candidates.push(music.join("MIDI"));
        candidates.push(music);
    }
    if let Ok(home) = p.home_dir() {
        candidates.push(home.join("Downloads").join("MIDI"));
    }
    if let Some(songs) = state.songs_dir.clone() {
        candidates.push(songs);
    }
    tauri::async_runtime::spawn_blocking(move || library::suggest(candidates)).await.map_err(|e| e.to_string())
}

/// Async and on a worker thread: setting up watches on large or network folders can take
/// a while, and a plain command would freeze the window meanwhile.
#[tauri::command]
async fn watch_folders(app: tauri::AppHandle, folders: Vec<String>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().watch.watch(&app, &folders))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn midi_devices(state: State<AppState>) -> Option<midi_input::MidiDevices> {
    state.midi_in.lock().unwrap().as_ref().map(|m| m.devices())
}

/// Async and on a worker thread: opening a MIDI device can block for a while in its driver.
#[tauri::command]
async fn set_midi_input(app: tauri::AppHandle, preferred: Option<String>, enabled: bool) -> Option<midi_input::MidiDevices> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let m = state.midi_in.lock().unwrap().clone()?;
        m.choose(&app, state.engine.as_ref(), preferred, enabled);
        Some(m.devices())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
fn set_practice(state: State<AppState>, left: bool, right: bool, wait: bool) -> Result<(), String> {
    state.send(Command::Practice(Practice { left, right, wait }))
}

#[tauri::command]
fn set_loop(state: State<AppState>, from: Option<f64>, to: Option<f64>) -> Result<(), String> {
    state.send(Command::Loop(from.zip(to)))
}

#[tauri::command]
fn reset_score(state: State<AppState>) -> Result<(), String> {
    state.send(Command::ResetScore)
}

#[tauri::command]
fn play(state: State<AppState>) -> Result<(), String> {
    state.send(Command::Play)
}
#[tauri::command]
fn pause(state: State<AppState>) -> Result<(), String> {
    state.send(Command::Pause)
}
#[tauri::command]
fn seek(state: State<AppState>, seconds: f64) -> Result<(), String> {
    state.send(Command::Seek(seconds))
}
#[tauri::command]
fn set_speed(state: State<AppState>, speed: f64) -> Result<(), String> {
    state.send(Command::Speed(speed))
}
#[tauri::command]
fn set_volume(state: State<AppState>, db: f32) -> Result<(), String> {
    state.send(Command::Volume(db))
}
/// Keys outside MIDI's 0..=127 are ignored and velocity is kept to 1..=127 (0 would be a
/// note-off), so the page can't hand the engine values no keyboard could send.
#[tauri::command]
fn note_on(state: State<AppState>, key: u8, velocity: u8) -> Result<(), String> {
    if key > 127 {
        return Ok(());
    }
    state.send(Command::NoteOn(key, velocity.clamp(1, 127)))
}
#[tauri::command]
fn note_off(state: State<AppState>, key: u8) -> Result<(), String> {
    if key > 127 {
        return Ok(());
    }
    state.send(Command::NoteOff(key))
}
#[tauri::command]
fn control(state: State<AppState>, cc: u8, value: u8) -> Result<(), String> {
    state.send(Command::Control(cc, value))
}
#[tauri::command]
fn panic(state: State<AppState>) -> Result<(), String> {
    state.send(Command::Panic)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusDto {
    position: f64,
    playing: bool,
    finished: bool,
    ready: bool,
    voices: u32,
    sample_rate: u32,
    buffer_frames: u32,
    overruns: u32,
    instrument: Option<String>,
    waiting: bool,
    score: ScoreDto,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScoreDto {
    perfect: u32,
    good: u32,
    wrong: u32,
    missed: u32,
    streak: u32,
    best_streak: u32,
    count: u32,
    /// "perfect" | "good" | "wrong" | "missed"
    last: &'static str,
    last_key: u8,
}

#[tauri::command]
fn status(state: State<AppState>) -> Result<StatusDto, String> {
    let s = state.engine()?.status();
    Ok(StatusDto {
        position: s.position,
        playing: s.playing,
        finished: s.finished,
        ready: s.has_synth,
        voices: s.voices,
        sample_rate: s.sample_rate,
        buffer_frames: s.buffer_frames,
        overruns: s.overruns,
        instrument: state.current_instrument.lock().unwrap().clone(),
        waiting: s.waiting,
        score: ScoreDto {
            perfect: s.score.perfect,
            good: s.score.good,
            wrong: s.score.wrong,
            missed: s.score.missed,
            streak: s.score.streak,
            best_streak: s.score.best_streak,
            count: s.score.count,
            last: ["perfect", "good", "wrong", "missed"][s.score.last_kind.min(3) as usize],
            last_key: s.score.last_key,
        },
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioInfo {
    available: bool,
    device: String,
    sample_rate: u32,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Startup {
    /// Choices made in Kanade Setup (theme, library folders), handed over once.
    first_run: Option<serde_json::Value>,
    /// A MIDI file Kanade was opened with, from Explorer's "Open with".
    open: Option<String>,
    /// Started with `--settings` (the Seikatsu hub does that).
    settings: bool,
    /// The last run ended without closing.
    crashed: bool,
}

/// This copy's arguments. `args()` would panic on a file name that isn't valid text.
fn arguments() -> impl Iterator<Item = String> {
    std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned())
}

fn wants_settings(mut args: impl Iterator<Item = String>) -> bool {
    args.any(|a| a.eq_ignore_ascii_case("--settings"))
}

#[tauri::command]
fn startup(app: tauri::AppHandle, state: State<AppState>) -> Startup {
    // Asked again: the page was reloaded (its way out of a crash). The song it was playing would
    // carry on with nothing on screen to stop it.
    static ASKED: AtomicBool = AtomicBool::new(false);
    if ASKED.swap(true, Ordering::SeqCst) {
        let _ = state.send(Command::Pause);
        return Startup { first_run: None, open: None, settings: false, crashed: false };
    }
    let first_run = app.path().app_local_data_dir().ok().map(|d| d.join("first-run.json")).and_then(|f| {
        let bytes = std::fs::read(&f).ok()?;
        let _ = std::fs::remove_file(&f);
        serde_json::from_slice(&bytes).ok()
    });
    Startup { first_run, open: midi_arg(arguments(), None), settings: wants_settings(arguments()), crashed: state.crashed.swap(false, Ordering::SeqCst) }
}

/// The first argument that is an existing MIDI file; relative ones are taken from `cwd`
/// (another copy's working folder) when given, else from this one's.
fn midi_arg(args: impl Iterator<Item = String>, cwd: Option<&Path>) -> Option<String> {
    args.map(|a| match cwd {
        Some(cwd) if Path::new(&a).is_relative() => cwd.join(a).display().to_string(),
        _ => a,
    })
    .find(|a| {
        let p = Path::new(a);
        library::is_midi(p) && p.is_file()
    })
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn AllowSetForegroundWindow(process: u32) -> i32;
    fn GetMessageTime() -> i32;
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn GetTickCount() -> u32;
}

#[cfg(windows)]
/// The last start that reached this Kanade, and when. One that came after Kanade was asked to close
/// would go with it, so Kanade opens again for it once it has closed.
static AGAIN: Mutex<Option<(u32, Vec<String>, String)>> = Mutex::new(None);

#[cfg(windows)]
/// Whether a start came before the close, and not with it or up to ten minutes after: the clock starts over every
/// 49 days, and a start from weeks ago would look like a later one.
fn came_before(start: u32, close: u32) -> bool {
    start.wrapping_sub(close) >= 600_000
}

#[cfg(windows)]
/// Kanade was asked to close. When it's busy, Windows hands it a later start before this, so what
/// counts is when the close was asked for.
pub fn closing() {
    let asked = unsafe { GetMessageTime() } as u32;
    let mut again = AGAIN.lock().unwrap_or_else(|e| e.into_inner());
    if again.as_ref().is_some_and(|(start, ..)| came_before(*start, asked)) {
        *again = None;
    }
    CLOSING.store(true, Ordering::SeqCst);
}
#[cfg(windows)]
static CLOSING: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
fn keep_start(args: &[String], cwd: &str) {
    let now = unsafe { GetTickCount() };
    *AGAIN.lock().unwrap_or_else(|e| e.into_inner()) = Some((now, args.to_vec(), cwd.to_string()));
}

#[cfg(all(test, windows))]
#[test]
fn a_start_before_the_close_stays_closed() {
    assert!(came_before(100, 101));
    assert!(!came_before(100, 100));
    assert!(!came_before(101, 100));
    assert!(came_before(u32::MAX, 3));
    assert!(!came_before(3, u32::MAX));
    // Open since a month ago.
    assert!(came_before(0, 30 * 24 * 3_600_000));
}

#[cfg(windows)]
/// Takes in what is already on its way, then lets go of "Kanade is running": a later start opens
/// its own Kanade. Not while one is just looking whether Kanade runs.
fn stop_taking_starts(app: &tauri::AppHandle) {
    let _turn = turn::Turn::take(&app.config().identifier);
    turn::take_in();
    tauri_plugin_single_instance::destroy(app);
}

#[cfg(windows)]
fn open_again() {
    // Closing for an update or with Windows isn't the window's close button.
    if !CLOSING.load(Ordering::SeqCst) {
        return;
    }
    let Some((_, args, cwd)) = AGAIN.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
    let Ok(exe) = std::env::current_exe() else { return };
    let mut new = std::process::Command::new(exe);
    new.args(args.into_iter().skip(1));
    if std::path::Path::new(&cwd).is_dir() {
        new.current_dir(cwd);
    }
    if let Ok(child) = new.spawn() {
        unsafe { AllowSetForegroundWindow(child.id()) };
    }
}

#[cfg(windows)]
/// Opening a MIDI file from Explorer while Kanade runs starts a second copy; the
/// single-instance plugin closes it and hands its arguments here. The window comes to the
/// front, and the file reaches the page as if it had been dropped on the window, which the
/// page already knows how to open.
fn second_instance(app: &tauri::AppHandle, args: Vec<String>, cwd: String) {
    keep_start(&args, &cwd);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        if let Ok(h) = main.hwnd() {
            window::unhide(h.0);
        }
        let _ = main.set_focus();
    }
    if wants_settings(args.iter().skip(1).cloned()) {
        let _ = app.emit("open-settings", ());
    }
    if let Some(path) = midi_arg(args.into_iter().skip(1), Some(Path::new(&cwd))) {
        let drop = serde_json::json!({ "paths": [path], "position": { "x": 0, "y": 0 } });
        let _ = app.emit_to(tauri::EventTarget::labeled("main"), "tauri://drag-drop", drop);
    }
}

/// The page says which language it shows: what this half answers comes in the same one.
#[tauri::command]
fn speak(language: &str) {
    words::set(words::Lang::from_tag(language));
}

/// The window as tauri.conf.json (or the phone's own file) describes it.
fn make_window(app: &tauri::App) -> tauri::Result<()> {
    if let Some(main) = app.config().app.windows.iter().find(|w| w.label == "main") {
        let window = tauri::WebviewWindowBuilder::from_config(app.handle(), main)?;
        // Before anything of the page runs. A phone's page knows its language by itself.
        #[cfg(windows)]
        let window = {
            let speaks = words::system(app.config().identifier == "app.kanade.player");
            words::set(speaks);
            window.initialization_script(format!("window.__kanadeLanguage = \"{}\";", speaks.tag()))
        };
        window.build()?;
    }
    Ok(())
}

/// Async and on a worker thread: right after the start, the output may still be opening.
#[tauri::command]
async fn audio_info(state: State<'_, AppState>) -> Result<AudioInfo, String> {
    if let Some(e) = state.engine.clone() {
        tauri::async_runtime::spawn_blocking(move || e.wait_for_output()).await.map_err(|e| e.to_string())?;
    }
    Ok(match state.engine.as_ref().map(|e| (e.device(), e.sample_rate())) {
        Some((Ok(device), sample_rate)) => AudioInfo { available: true, device, sample_rate, error: None },
        Some((Err(error), _)) => {
            // Asked every three seconds: the log makes one entry of it.
            note(Problem::Sound, Detail::None);
            AudioInfo { available: false, device: String::new(), sample_rate: 0, error: Some(error) }
        }
        None => AudioInfo { available: false, device: String::new(), sample_rate: 0, error: state.engine_error.clone() },
    })
}

/// A problem as the page shows it. The texts are the ones in `problem_list.rs`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProblemDto {
    when: String,
    version: String,
    place: &'static str,
    what: &'static str,
    fix: &'static str,
    code: u16,
    detail: String,
    spot: String,
    times: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProblemsDto {
    on: bool,
    list: Vec<ProblemDto>,
    /// Exactly what "Copy report" copies.
    report: String,
}

#[tauri::command]
fn problem_log() -> ProblemsDto {
    // The list first: it reads the file again if that failed before, and so decides what is on.
    let list = problems::list()
        .into_iter()
        .map(|p| ProblemDto { when: p.when, version: p.version, place: p.place, what: p.what, fix: p.fix, code: p.code, detail: p.detail, spot: p.spot, times: p.times })
        .collect();
    ProblemsDto { on: problems::is_on(), list, report: problems::report() }
}

#[tauri::command]
fn clear_problems() -> bool {
    problems::clear()
}

#[tauri::command]
fn record_problems(on: bool) -> bool {
    problems::set_on(on)
}

/// Something failed in the page itself. It can only say where: a line and a column.
#[tauri::command]
fn page_problem(whole: bool, line: u32, column: u32) {
    note(if whole { Problem::Screen } else { Problem::Page }, Detail::Page(line, column));
}

/// On a phone only Kanade's own page may be shown, as whatever is shown can reach the songs and the updates.
/// Pages on GitHub open in the phone's browser.
#[cfg(any(target_os = "android", test))]
fn own_page(url: &tauri::Url) -> bool {
    url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(url.path(), "/" | "/index.html")
        && matches!((url.scheme(), url.host_str()), ("http" | "https", Some("tauri.localhost")) | ("tauri", Some("localhost")))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if window::refuses() {
        std::process::exit(1);
    }
    let context = tauri::generate_context!();
    // Until this copy has handed over or is the running one (turn.rs).
    #[cfg(windows)]
    let turn = turn::Turn::take(&context.config().identifier);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri::plugin::Builder::<tauri::Wry>::new("own-page").on_navigation(|_, url| own_page(url)).build());
    // First, so a second copy hands over and exits before setting anything else up.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(second_instance));
    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            #[cfg(windows)]
            drop(turn);
            // First, so whatever fails from here on is noted.
            let crashed = app.path().app_local_data_dir().is_ok_and(|d| problems::start(&d.join("Problems")));
            // Right after its processes were ended, WebView2 can refuse a window for some seconds.
            #[cfg(windows)]
            window::patiently(Duration::from_secs(30), Duration::from_millis(500), || make_window(app))?;
            // The audio engine starts here, after the single-instance check, so a second
            // copy that is about to hand over never opens the audio device.
            let (engine, engine_error) = match Engine::start() {
                Ok(e) => (Some(Arc::new(e)), None),
                Err(e) => {
                    note(Problem::Sound, Detail::None);
                    (None, Some(e.to_string()))
                }
            };
            #[cfg(windows)]
            std::thread::spawn(|| update::clear_old_updates(&std::env::temp_dir()));
            // The library cache lives with the app's other caches; bump the name when its format changes.
            let cache_dir = app.path().app_cache_dir().ok();
            // The same when songs are read differently: v3 cuts long titles and counts equal notes once.
            for old in ["library-v1.json", "library-v2.json"] {
                if let Some(dir) = &cache_dir {
                    let _ = std::fs::remove_file(dir.join(old));
                }
            }
            let file = cache_dir.map(|d| d.join("library-v3.json"));
            #[cfg(windows)]
            let (instruments_dir, songs_dir) = {
                let elsewhere = may_look_elsewhere(&app.config().identifier, cfg!(debug_assertions));
                (find_dir("instruments", "KANADE_INSTRUMENTS", elsewhere), find_dir("songs", "KANADE_SONGS", elsewhere))
            };
            // The phone's songs, the one that comes with Kanade included, are one folder: the page names it (Files.kt).
            #[cfg(not(windows))]
            let (instruments_dir, songs_dir) = (app.path().app_data_dir().ok().map(|d| d.join("files")), None);
            app.manage(AppState {
                engine,
                engine_error,
                instruments_dir,
                songs_dir,
                current_instrument: Mutex::new(None),
                piano_wish: Arc::default(),
                library: Arc::new(Mutex::new(library::Cache::new(file))),
                midi_in: Mutex::new(None),
                watch: watch::FolderWatch::default(),
                crashed: AtomicBool::new(crashed),
            });
            let state = app.state::<AppState>();
            *state.midi_in.lock().unwrap() = Some(midi_input::MidiIn::start(app.handle().clone(), state.engine.clone()));
            // Only now, with everything there: on Android the page runs beside this, and what it asks before the
            // state is there is refused. It asked for the piano and the songs once, and never got them.
            #[cfg(not(windows))]
            make_window(app)?;
            // The window starts hidden; it's shown once its size and place are back.
            #[cfg(windows)]
            if let Some(main) = app.get_webview_window("main") {
                window::restore(&main);
            }
            Ok(())
        })
        .on_window_event(window::track)
        .manage(window::WindowMemory::default())
        .invoke_handler(tauri::generate_handler![
            instruments,
            load_instrument,
            open_song,
            bundled_songs,
            scan_library,
            peek_song,
            watch_folders,
            midi_devices,
            set_midi_input,
            set_practice,
            set_loop,
            reset_score,
            suggest_folders,
            play,
            pause,
            seek,
            set_speed,
            set_volume,
            note_on,
            note_off,
            control,
            panic,
            status,
            audio_info,
            startup,
            speak,
            problem_log,
            clear_problems,
            record_problems,
            page_problem,
            update::check_update,
            update::install_update,
            update::open_release_page,
            window::window_prefs,
            window::set_remember_window,
            window::set_fullscreen,
            window::set_title_bar
        ])
        .build(context)
        .expect("error while running Kanade")
        .run(|_app, event| {
            // Closing for an update doesn't pass through the window's close button.
            if let tauri::RunEvent::Exit = event {
                // First, while this is still the only copy: a new one would take a sign that's left
                // for a crash.
                #[cfg(windows)]
                window::save(_app);
                problems::finish();
                #[cfg(windows)]
                {
                    stop_taking_starts(_app);
                    open_again();
                }
            }
        });
}

#[cfg(test)]
mod phone_page {
    #[test]
    fn only_the_own_page_is_shown() {
        let own = |s: &str| super::own_page(&tauri::Url::parse(s).unwrap());
        for right in ["http://tauri.localhost/", "https://tauri.localhost/index.html", "http://tauri.localhost/?a=b"] {
            assert!(own(right), "{right}");
        }
        for wrong in ["https://example.org/", "https://tauri.localhost.example.org/", "http://tauri.localhost:1234/", "https://tauri.localhost/else", "https://a@tauri.localhost/", "data:text/html,Hi"] {
            assert!(!own(wrong), "{wrong}");
        }
    }
}
