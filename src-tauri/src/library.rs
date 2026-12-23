//! The song library: finds MIDI files under the user's folders, reads their
//! details in parallel, and caches them on disk so later launches are instant.

use crate::problem_list::Problem;
use crate::problems::{note, Detail};
use kanade_engine::{midi, Hand};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SongInfo {
    pub path: String,
    /// The library folder this song was found under.
    pub root: String,
    /// Folder inside the root, "/"-separated; empty for the root itself.
    pub folder: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub duration: f64,
    pub notes: usize,
    pub bpm: f64,
    pub difficulty: DifficultyInfo,
    pub low: u8,
    pub high: u8,
    /// True when the file's own parts give the hands; false when split at middle C.
    pub hands_from_file: bool,
    pub size: u64,
    pub modified: u64,
}

/// How hard a song is; see `kanade_engine::difficulty`.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DifficultyInfo {
    /// 1 (beginner) to 5 (virtuoso).
    pub level: u8,
    /// 0 to 10.
    pub score: f64,
    pub speed: f64,
    pub stretch: f64,
    pub leaps: f64,
    pub chords: f64,
    pub independence: f64,
    pub reading: f64,
    pub stamina: f64,
    pub hand_speed: f64,
    pub span: u8,
    pub leaps_per_minute: f64,
    pub hardest_at: f64,
}

impl From<kanade_engine::Difficulty> for DifficultyInfo {
    fn from(d: kanade_engine::Difficulty) -> Self {
        let r = |x: f64| (x * 100.0).round() / 100.0;
        DifficultyInfo {
            level: d.level,
            score: d.score,
            speed: r(d.speed),
            stretch: r(d.stretch),
            leaps: r(d.leaps),
            chords: r(d.chords),
            independence: r(d.independence),
            reading: r(d.reading),
            stamina: r(d.stamina),
            hand_speed: d.hand_speed,
            span: d.span,
            leaps_per_minute: d.leaps_per_minute,
            hardest_at: d.hardest_at,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootInfo {
    pub path: String,
    pub name: String,
    pub songs: usize,
    pub missing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub roots: Vec<RootInfo>,
    pub songs: Vec<SongInfo>,
    pub failed: Vec<String>,
    pub milliseconds: u64,
    pub from_cache: usize,
}

/// A file that couldn't be read, remembered (like a song, by size and time) so a broken
/// file isn't read again on every scan, only once it changes.
#[derive(Serialize, Deserialize, Clone)]
struct Failure {
    path: String,
    size: u64,
    modified: u64,
    error: String,
}

/// The cache as stored on disk.
#[derive(Serialize, Deserialize, Default)]
struct CacheFile {
    songs: Vec<SongInfo>,
    #[serde(default)]
    failed: Vec<Failure>,
}

#[derive(Default)]
pub struct Cache {
    /// Both keyed by `key(path)`.
    songs: HashMap<String, SongInfo>,
    failed: HashMap<String, Failure>,
    file: Option<PathBuf>,
    loaded: bool,
    /// Files the last scan actually read (rather than took from the cache).
    parsed: usize,
}

impl Cache {
    pub fn new(file: Option<PathBuf>) -> Self {
        Cache { file, ..Default::default() }
    }

    fn ensure_loaded(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        if let Some(f) = &self.file {
            if let Ok(text) = std::fs::read_to_string(f) {
                if let Ok(c) = serde_json::from_str::<CacheFile>(&text) {
                    self.songs = c.songs.into_iter().map(|s| (key(Path::new(&s.path)), s)).collect();
                    self.failed = c.failed.into_iter().map(|e| (key(Path::new(&e.path)), e)).collect();
                }
            }
        }
    }

    /// Writes a temporary file beside the cache and renames it over, so a crash or a full
    /// disk part-way leaves the old cache rather than a truncated one.
    fn save(&self) {
        let Some(f) = &self.file else { return };
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let c = CacheFile { songs: self.songs.values().cloned().collect(), failed: self.failed.values().cloned().collect() };
        let Ok(text) = serde_json::to_string(&c) else { return };
        let tmp = f.with_extension("json.tmp");
        if let Err(e) = std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, f)) {
            note(Problem::LibrarySave, &e);
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

/// A path as the system compares it: on Windows case and slash direction don't matter, so the same file
/// reached two ways is one song with one cache entry. Display keeps the original path.
fn key(p: &Path) -> String {
    key_on(p, cfg!(windows))
}

/// On a phone "Song.mid" and "song.mid" are two files.
fn key_on(p: &Path, windows: bool) -> String {
    let k = p.to_string_lossy().replace('/', "\\");
    if windows { k.to_lowercase() } else { k }
}

pub fn is_midi(p: &Path) -> bool {
    p.extension().map(|x| matches!(x.to_ascii_lowercase().to_str(), Some("mid" | "midi" | "kar"))).unwrap_or(false)
}

/// A MIDI file, its size and when it changed.
type Found = (PathBuf, u64, u64);

/// Collects MIDI files under `dir`. `budget` is the number of entries still allowed to be
/// looked at, so a walk through an enormous tree stops. Size and date come with the folder's list:
/// asking for them file by file takes long on a network drive.
fn walk(dir: &Path, out: &mut Vec<Found>, depth: usize, budget: &mut usize) {
    if depth > 12 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        if *budget == 0 {
            return;
        }
        *budget -= 1;
        let p = e.path();
        let hidden = p.file_name().map(|n| n.to_string_lossy().starts_with('.')).unwrap_or(false);
        if hidden {
            continue;
        }
        match e.file_type() {
            Ok(t) if t.is_dir() => walk(&p, out, depth + 1, budget),
            Ok(t) if t.is_file() && is_midi(&p) => {
                let (size, modified) = e
                    .metadata()
                    .map(|m| (m.len(), m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0)))
                    .unwrap_or((0, 0));
                out.push((p, size, modified));
            }
            _ => {}
        }
    }
}

/// Why a file couldn't be read. `lasting`: it's the file itself, so it needn't be tried again
/// until it changes. A file another program is still writing, or a drive that let go, isn't.
struct Unread {
    error: String,
    lasting: bool,
}

fn read_song((path, root, _, size, modified): &Todo) -> Result<SongInfo, Unread> {
    let song = midi::load(path).map_err(|e| Unread { error: e.to_string(), lasting: !e.is::<std::io::Error>() })?;
    if song.notes.is_empty() {
        return Err(Unread { error: "no notes".into(), lasting: true });
    }
    let hands_from_file = song.notes.iter().any(|n| (n.hand == Hand::Left && n.key >= 60) || (n.hand == Hand::Right && n.key < 60));
    Ok(SongInfo {
        path: path.display().to_string(),
        root: root.display().to_string(),
        folder: relative_folder(path, root),
        title: song.title.clone(),
        subtitle: song.subtitle.clone(),
        duration: song.duration,
        notes: song.notes.len(),
        bpm: song.bpm,
        difficulty: song.difficulty().into(),
        low: song.notes.iter().map(|n| n.key).min().unwrap_or(60),
        high: song.notes.iter().map(|n| n.key).max().unwrap_or(72),
        hands_from_file,
        size: *size,
        modified: *modified,
    })
}

fn relative_folder(path: &Path, root: &Path) -> String {
    path.parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .map(|r| r.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"))
        .unwrap_or_default()
}

/// A file to read: (file, its library folder, `key(file)`, size, modified).
type Todo = (PathBuf, PathBuf, String, u64, u64);

/// Reads one file; a panic in the MIDI reader is caught here and counts as a failed file,
/// so one bad file can't lose the rest of its thread's share.
fn read_song_safely(file: &Todo) -> Result<SongInfo, Unread> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| read_song(file))).unwrap_or_else(|_| Err(Unread { error: "the file couldn't be read".into(), lasting: true }))
}

pub fn scan(folders: &[String], cache: &mut Cache, force: bool) -> Library {
    let started = Instant::now();
    cache.ensure_loaded();
    let mut roots = Vec::new();
    let mut todo: Vec<Todo> = Vec::new();
    let mut songs = Vec::new();
    let mut failed = Vec::new();
    let mut from_cache = 0;
    let mut seen = std::collections::HashSet::new();
    // Library folders not there right now (an unplugged drive): their cache entries are kept.
    let mut absent: Vec<String> = Vec::new();
    for f in folders {
        let root = PathBuf::from(f);
        let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| f.clone());
        if !root.is_dir() {
            roots.push(RootInfo { path: f.clone(), name, songs: 0, missing: true });
            absent.push(key(&root).trim_end_matches('\\').to_string() + "\\");
            continue;
        }
        let mut files = Vec::new();
        let mut unlimited = usize::MAX;
        walk(&root, &mut files, 0, &mut unlimited);
        let mut count = 0;
        for (file, size, modified) in files {
            let key = key(&file);
            if !seen.insert(key.clone()) {
                continue; // the same file under two library folders
            }
            count += 1;
            if !force {
                if let Some(c) = cache.songs.get(&key).filter(|c| c.size == size && c.modified == modified) {
                    let mut c = c.clone();
                    c.path = file.display().to_string();
                    c.root = root.display().to_string();
                    c.folder = relative_folder(&file, &root);
                    songs.push(c);
                    from_cache += 1;
                    continue;
                }
                if let Some(e) = cache.failed.get(&key).filter(|e| e.size == size && e.modified == modified) {
                    failed.push(format!("{}: {}", file.display(), e.error));
                    continue;
                }
            }
            todo.push((file, root.clone(), key, size, modified));
        }
        roots.push(RootInfo { path: f.clone(), name, songs: count, missing: false });
    }

    // Read new and changed files on every core.
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(16);
    let chunk = todo.len().div_ceil(threads).max(1);
    let results: Vec<(usize, Result<SongInfo, Unread>)> = std::thread::scope(|s| {
        let handles: Vec<_> = todo
            .chunks(chunk)
            .enumerate()
            .map(|(n, part)| s.spawn(move || part.iter().enumerate().map(|(i, file)| (n * chunk + i, read_song_safely(file))).collect::<Vec<_>>()))
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    let unread = results.iter().filter(|(_, r)| r.is_err()).count();
    if unread > 0 {
        note(Problem::LibraryRead, Detail::Files(unread as u32));
    }
    for (i, r) in results {
        let (file, _, key, size, modified) = &todo[i];
        match r {
            Ok(info) => {
                cache.failed.remove(key);
                cache.songs.insert(key.clone(), info.clone());
                songs.push(info);
            }
            Err(e) => {
                failed.push(format!("{}: {}", file.display(), e.error));
                cache.songs.remove(key);
                if e.lasting {
                    cache.failed.insert(key.clone(), Failure { path: file.display().to_string(), size: *size, modified: *modified, error: e.error });
                } else {
                    cache.failed.remove(key);
                }
            }
        }
    }
    // Forget files that are gone (or whose folder left the library), except under absent folders.
    let before = cache.songs.len() + cache.failed.len();
    let keep = |k: &String| seen.contains(k) || absent.iter().any(|a| k.starts_with(a.as_str()));
    cache.songs.retain(|k, _| keep(k));
    cache.failed.retain(|k, _| keep(k));
    // Written only when something changed, not on every scan.
    if !todo.is_empty() || cache.songs.len() + cache.failed.len() != before {
        cache.save();
    }
    cache.parsed = todo.len();
    songs.sort_by(|a, b| a.folder.to_lowercase().cmp(&b.folder.to_lowercase()).then(a.title.to_lowercase().cmp(&b.title.to_lowercase())));
    Library { roots, songs, failed, milliseconds: started.elapsed().as_millis() as u64, from_cache }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSuggestion {
    pub path: String,
    pub name: String,
    pub songs: usize,
}

/// Folders that commonly hold MIDI files and actually contain some.
pub fn suggest(candidates: Vec<PathBuf>) -> Vec<FolderSuggestion> {
    let mut seen = std::collections::HashSet::new();
    candidates
        .into_iter()
        // "MIDI" and "Midi" are one folder on Windows.
        .filter(|p| seen.insert(key(p)) && p.is_dir())
        .filter_map(|p| {
            // Candidates include the whole Music folder: look at no more than this many entries.
            let mut budget = 20_000;
            let mut files = Vec::new();
            walk(&p, &mut files, 0, &mut budget);
            (!files.is_empty()).then(|| FolderSuggestion {
                name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                path: p.display().to_string(),
                songs: files.len(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Scans a real folder twice: the second pass must come entirely from the cache.
    /// Run with KANADE_TEST_LIBRARY=<folder> cargo test -p kanade -- --nocapture
    #[test]
    fn scan_and_cache() {
        let Ok(folder) = std::env::var("KANADE_TEST_LIBRARY") else { return };
        let file = std::env::temp_dir().join("kanade-library-test.json");
        let _ = std::fs::remove_file(&file);
        let mut cache = Cache::new(Some(file.clone()));
        let first = scan(&[folder.clone()], &mut cache, false);
        println!("first: {} songs, {} failed, {} ms, {} cached", first.songs.len(), first.failed.len(), first.milliseconds, first.from_cache);
        let mut fresh = Cache::new(Some(file.clone()));
        let second = scan(&[folder], &mut fresh, false);
        println!("second: {} songs, {} ms, {} cached", second.songs.len(), second.milliseconds, second.from_cache);
        for r in &first.roots {
            println!("root {} ({} songs)", r.name, r.songs);
        }
        let mut folders: Vec<&str> = first.songs.iter().map(|s| s.folder.as_str()).collect();
        folders.dedup();
        println!("{} folders, e.g. {:?}", folders.len(), &folders[..folders.len().min(6)]);
        assert!(first.failed.is_empty());
        assert_eq!(second.from_cache, second.songs.len());
        assert_eq!(first.songs.len(), second.songs.len());
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn capitals_tell_two_songs_apart_only_on_a_phone() {
        let same = |windows| key_on(Path::new("/songs/Song.mid"), windows) == key_on(Path::new("/songs/song.mid"), windows);
        assert!(same(true) && !same(false));
    }

    #[test]
    fn size_and_date_come_with_the_list() {
        let dir = std::env::temp_dir().join(format!("kanade-library-list-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let song = dir.join("song.mid");
        std::fs::write(&song, b"MThd\0\0\0\x06\0\0\0\x01\x01\xE0MTrk\0\0\0\x0D\0\x90\x3C\x50\x83\x60\x80\x3C\0\0\xFF\x2F\0").unwrap();
        let date = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        std::fs::OpenOptions::new().write(true).open(&song).unwrap().set_modified(date).unwrap();
        let mut found = Vec::new();
        walk(&dir, &mut found, 0, &mut 10);
        let read = scan(&[dir.display().to_string()], &mut Cache::new(None), false);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(found, vec![(song, 35, 1_600_000_000)]);
        assert_eq!((read.songs[0].size, read.songs[0].modified), (35, 1_600_000_000));
    }

    #[test]
    #[cfg(windows)]
    fn a_folder_is_suggested_once() {
        let dir = std::env::temp_dir().join(format!("kanade-library-twice-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("MIDI")).unwrap();
        std::fs::write(dir.join("MIDI/song.mid"), b"x").unwrap();
        let found = suggest(vec![dir.join("MIDI"), dir.join("Midi")]);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(found.len(), 1);
    }

    /// A song another program holds open is missing for now, not for good.
    #[test]
    #[cfg(windows)]
    fn busy_files_are_tried_again() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("kanade-library-busy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let song = dir.join("busy.mid");
        std::fs::write(&song, b"MThd\0\0\0\x06\0\0\0\x01\x01\xE0MTrk\0\0\0\x0D\0\x90\x3C\x50\x83\x60\x80\x3C\0\0\xFF\x2F\0").unwrap();
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&song).unwrap();
        let mut cache = Cache::new(None);
        let folder = dir.display().to_string();
        assert_eq!(scan(&[folder.clone()], &mut cache, false).songs.len(), 0);
        drop(held);
        let later = scan(&[folder], &mut cache, false);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!((later.songs.len(), later.failed.len()), (1, 0), "{:?}", later.failed);
    }

    /// A broken file is read once and then remembered until it changes; the same folder
    /// spelt with other case or slashes is the same folder; a deleted file is forgotten.
    #[test]
    fn broken_files_are_remembered() {
        let dir = std::env::temp_dir().join(format!("kanade-library-fail-{}", std::process::id()));
        let file = std::env::temp_dir().join(format!("kanade-library-fail-{}.json", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let broken = dir.join("Broken.MID");
        std::fs::write(&broken, b"this is not a MIDI file").unwrap();
        let folder = dir.display().to_string();

        let mut cache = Cache::new(Some(file.clone()));
        let first = scan(&[folder.clone()], &mut cache, false);
        assert_eq!((first.failed.len(), cache.parsed), (1, 1));

        // A fresh start takes the failure from the saved cache, and has nothing to save.
        let saved = std::fs::metadata(&file).unwrap().modified().unwrap();
        let mut fresh = Cache::new(Some(file.clone()));
        let second = scan(&[folder.clone()], &mut fresh, false);
        assert_eq!((second.failed.len(), fresh.parsed), (1, 0));
        assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), saved);

        let other_spelling = folder.to_uppercase().replace('\\', "/");
        let third = scan(&[other_spelling], &mut fresh, false);
        assert_eq!((third.failed.len(), fresh.parsed), (1, 0));

        scan(&[folder.clone()], &mut fresh, true);
        assert_eq!(fresh.parsed, 1, "a forced rescan reads everything again");

        std::fs::remove_file(&broken).unwrap();
        let gone = scan(&[folder], &mut fresh, false);
        assert!(gone.failed.is_empty() && fresh.failed.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_file(&file);
    }
}
