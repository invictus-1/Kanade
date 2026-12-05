//! Kanade's desktop shell: exposes the audio engine to the web UI.

mod library;
mod midi_input;
mod update;
mod window;
mod watch;

use kanade_engine::{midi, Command, Engine, Hand, Practice, Song};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{Manager, State};

/// A piano Kanade can load. Paths are relative to the instruments folder.
struct InstrumentDef {
    id: &'static str,
    name: &'static str,
    detail: &'static str,
    credit: &'static str,
    sfz: &'static str,
}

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
    library: Arc<Mutex<library::Cache>>,
    midi_in: Mutex<Option<midi_input::MidiIn>>,
    watch: watch::FolderWatch,
}

impl AppState {
    fn engine(&self) -> Result<&Arc<Engine>, String> {
        self.engine.as_ref().ok_or_else(|| self.engine_error.clone().unwrap_or_else(|| "Audio output is not available".into()))
    }
    fn send(&self, cmd: Command) -> Result<(), String> {
        self.engine()?.send(cmd).map_err(|e| e.to_string())
    }
}

/// Looks for a folder next to the executable or the working directory, walking up
/// a few levels so it works from `target/debug` during development.
fn find_dir(name: &str, env: &str) -> Option<PathBuf> {
    if let Ok(p) = std::env::var(env) {
        let p = PathBuf::from(p);
        if p.is_dir() {
            return Some(p);
        }
    }
    let starts = [std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)), std::env::current_dir().ok()];
    starts.into_iter().flatten().find_map(|start| start.ancestors().take(5).map(|a| a.join(name)).find(|p| p.is_dir()))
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
    INSTRUMENTS
        .iter()
        .map(|d| InstrumentDto {
            id: d.id.into(),
            name: d.name.into(),
            detail: d.detail.into(),
            credit: d.credit.into(),
            available: state.instruments_dir.as_ref().map(|dir| dir.join(d.sfz).is_file()).unwrap_or(false),
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadDto {
    id: String,
    regions: usize,
    seconds: f64,
}

#[tauri::command]
async fn load_instrument(state: State<'_, AppState>, id: String) -> Result<LoadDto, String> {
    let def = INSTRUMENTS.iter().find(|d| d.id == id).ok_or("Unknown piano")?;
    let dir = state.instruments_dir.clone().ok_or("The instruments folder was not found")?;
    let engine = state.engine()?.clone();
    let path = dir.join(def.sfz);
    let started = Instant::now();
    let report = tauri::async_runtime::spawn_blocking(move || engine.load_instrument(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    *state.current_instrument.lock().unwrap() = Some(id.clone());
    Ok(LoadDto { id, regions: report.regions, seconds: started.elapsed().as_secs_f64() })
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
    notes: Vec<NoteDto>,
    tracks: Vec<TrackDto>,
    lowest: u8,
    highest: u8,
}

fn song_dto(path: &Path, song: &Song) -> SongDto {
    let hand = |h: Hand| if h == Hand::Left { 0 } else { 1 };
    SongDto {
        path: path.display().to_string(),
        title: song.title.clone(),
        subtitle: song.subtitle.clone(),
        difficulty: song.difficulty().into(),
        duration: song.duration,
        bpm: song.bpm,
        notes: song.notes.iter().map(|n| NoteDto { k: n.key, s: n.start, d: n.dur, v: n.velocity, h: hand(n.hand), t: n.track }).collect(),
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

#[tauri::command]
async fn open_song(state: State<'_, AppState>, path: String) -> Result<SongDto, String> {
    let p = PathBuf::from(&path);
    let song = tauri::async_runtime::spawn_blocking({
        let p = p.clone();
        move || midi::load(&p)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("Couldn't read that MIDI file: {e}"))?;
    if song.notes.is_empty() {
        return Err("That MIDI file has no notes to play.".into());
    }
    let dto = song_dto(&p, &song);
    state.send(Command::Song(Some(Arc::new(song))))?;
    Ok(dto)
}

/// Reads a song for a preview without handing it to the player.
#[tauri::command]
async fn peek_song(path: String) -> Result<SongDto, String> {
    let p = PathBuf::from(&path);
    tauri::async_runtime::spawn_blocking(move || midi::load(&p).map(|s| song_dto(&p, &s)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Couldn't read that MIDI file: {e}"))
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
    candidates.dedup();
    tauri::async_runtime::spawn_blocking(move || library::suggest(candidates)).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn watch_folders(app: tauri::AppHandle, state: State<AppState>, folders: Vec<String>) -> Result<usize, String> {
    state.watch.watch(&app, &folders)
}

#[tauri::command]
fn midi_devices(state: State<AppState>) -> Option<midi_input::MidiDevices> {
    state.midi_in.lock().unwrap().as_ref().map(|m| m.devices())
}

#[tauri::command]
fn set_midi_input(app: tauri::AppHandle, state: State<AppState>, preferred: Option<String>, enabled: bool) -> Option<midi_input::MidiDevices> {
    let m = state.midi_in.lock().unwrap().clone()?;
    m.choose(&app, state.engine.as_ref(), preferred, enabled);
    Some(m.devices())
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
#[tauri::command]
fn note_on(state: State<AppState>, key: u8, velocity: u8) -> Result<(), String> {
    state.send(Command::NoteOn(key, velocity))
}
#[tauri::command]
fn note_off(state: State<AppState>, key: u8) -> Result<(), String> {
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
}

#[tauri::command]
fn startup(app: tauri::AppHandle) -> Startup {
    let first_run = app.path().app_local_data_dir().ok().map(|d| d.join("first-run.json")).and_then(|f| {
        let bytes = std::fs::read(&f).ok()?;
        let _ = std::fs::remove_file(&f);
        serde_json::from_slice(&bytes).ok()
    });
    let open = std::env::args().skip(1).find(|a| {
        let p = Path::new(a);
        library::is_midi(p) && p.is_file()
    });
    Startup { first_run, open }
}

#[tauri::command]
fn audio_info(state: State<AppState>) -> AudioInfo {
    match state.engine.as_ref() {
        Some(e) => AudioInfo { available: true, device: e.device_name().into(), sample_rate: e.sample_rate(), error: None },
        None => AudioInfo { available: false, device: String::new(), sample_rate: 0, error: state.engine_error.clone() },
    }
}

pub fn run() {
    let (engine, engine_error) = match Engine::start() {
        Ok(e) => (Some(Arc::new(e)), None),
        Err(e) => (None, Some(e.to_string())),
    };
    let state = AppState {
        engine,
        engine_error,
        instruments_dir: find_dir("instruments", "KANADE_INSTRUMENTS"),
        songs_dir: find_dir("songs", "KANADE_SONGS"),
        current_instrument: Mutex::new(None),
        library: Arc::new(Mutex::new(library::Cache::new(None))),
        midi_in: Mutex::new(None),
        watch: watch::FolderWatch::default(),
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // The library cache lives with the app's other caches; bump the name when its format changes.
            let file = app.path().app_cache_dir().ok().map(|d| d.join("library-v1.json"));
            let state = app.state::<AppState>();
            *state.library.lock().unwrap() = library::Cache::new(file);
            *state.midi_in.lock().unwrap() = Some(midi_input::MidiIn::start(app.handle().clone(), state.engine.clone()));
            // The window starts hidden; it's shown once its size and place are back.
            if let Some(main) = app.get_webview_window("main") {
                window::restore(&main);
            }
            Ok(())
        })
        .on_window_event(window::track)
        .manage(state)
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
            update::check_update,
            update::install_update,
            update::open_release_page,
            window::window_prefs,
            window::set_remember_window,
            window::set_fullscreen
        ])
        .build(tauri::generate_context!())
        .expect("error while running Kanade")
        .run(|app, event| {
            // Closing for an update doesn't pass through the window's close button.
            if let tauri::RunEvent::Exit = event {
                window::save(app);
            }
        });
}
