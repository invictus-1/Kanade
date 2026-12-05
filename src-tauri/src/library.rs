//! The song library: finds MIDI files under the user's folders, reads their
//! details in parallel, and caches them on disk so later launches are instant.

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

#[derive(Default)]
pub struct Cache {
    entries: HashMap<String, SongInfo>,
    file: Option<PathBuf>,
    loaded: bool,
}

impl Cache {
    pub fn new(file: Option<PathBuf>) -> Self {
        Cache { entries: HashMap::new(), file, loaded: false }
    }

    fn ensure_loaded(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        if let Some(f) = &self.file {
            if let Ok(text) = std::fs::read_to_string(f) {
                if let Ok(list) = serde_json::from_str::<Vec<SongInfo>>(&text) {
                    self.entries = list.into_iter().map(|s| (s.path.clone(), s)).collect();
                }
            }
        }
    }

    fn save(&self) {
        if let Some(f) = &self.file {
            if let Some(dir) = f.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let list: Vec<&SongInfo> = self.entries.values().collect();
            if let Ok(text) = serde_json::to_string(&list) {
                let _ = std::fs::write(f, text);
            }
        }
    }
}

pub fn is_midi(p: &Path) -> bool {
    p.extension().map(|x| matches!(x.to_ascii_lowercase().to_str(), Some("mid" | "midi" | "kar"))).unwrap_or(false)
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 12 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let hidden = p.file_name().map(|n| n.to_string_lossy().starts_with('.')).unwrap_or(false);
        if hidden {
            continue;
        }
        match e.file_type() {
            Ok(t) if t.is_dir() => walk(&p, out, depth + 1),
            Ok(t) if t.is_file() && is_midi(&p) => out.push(p),
            _ => {}
        }
    }
}

fn stamp(p: &Path) -> (u64, u64) {
    std::fs::metadata(p)
        .map(|m| (m.len(), m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0)))
        .unwrap_or((0, 0))
}

fn read_song(path: &Path, root: &Path) -> Result<SongInfo, String> {
    let song = midi::load(path).map_err(|e| e.to_string())?;
    if song.notes.is_empty() {
        return Err("no notes".into());
    }
    let (size, modified) = stamp(path);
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
        size,
        modified,
    })
}

fn relative_folder(path: &Path, root: &Path) -> String {
    path.parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .map(|r| r.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"))
        .unwrap_or_default()
}

pub fn scan(folders: &[String], cache: &mut Cache, force: bool) -> Library {
    let started = Instant::now();
    cache.ensure_loaded();
    let mut roots = Vec::new();
    let mut todo: Vec<(PathBuf, PathBuf)> = Vec::new(); // (file, root)
    let mut songs = Vec::new();
    let mut from_cache = 0;
    let mut seen = std::collections::HashSet::new();
    for f in folders {
        let root = PathBuf::from(f);
        let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| f.clone());
        if !root.is_dir() {
            roots.push(RootInfo { path: f.clone(), name, songs: 0, missing: true });
            continue;
        }
        let mut files = Vec::new();
        walk(&root, &mut files, 0);
        let mut count = 0;
        for file in files {
            let key = file.display().to_string();
            if !seen.insert(key.clone()) {
                continue; // the same file under two library folders
            }
            count += 1;
            let (size, modified) = stamp(&file);
            match cache.entries.get(&key) {
                Some(c) if !force && c.size == size && c.modified == modified => {
                    let mut c = c.clone();
                    c.root = root.display().to_string();
                    c.folder = relative_folder(&file, &root);
                    songs.push(c);
                    from_cache += 1;
                }
                _ => todo.push((file, root.clone())),
            }
        }
        roots.push(RootInfo { path: f.clone(), name, songs: count, missing: false });
    }

    // Read new and changed files on every core.
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(16);
    let chunk = todo.len().div_ceil(threads).max(1);
    let results: Vec<(PathBuf, Result<SongInfo, String>)> = std::thread::scope(|s| {
        let handles: Vec<_> = todo
            .chunks(chunk)
            .map(|part| s.spawn(move || part.iter().map(|(f, r)| (f.clone(), read_song(f, r))).collect::<Vec<_>>()))
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    let mut failed = Vec::new();
    for (file, r) in results {
        match r {
            Ok(info) => {
                cache.entries.insert(info.path.clone(), info.clone());
                songs.push(info);
            }
            Err(e) => failed.push(format!("{}: {}", file.display(), e)),
        }
    }
    if !todo.is_empty() {
        cache.save();
    }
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
    candidates
        .into_iter()
        .filter(|p| p.is_dir())
        .filter_map(|p| {
            let mut files = Vec::new();
            walk(&p, &mut files, 0);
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
}
