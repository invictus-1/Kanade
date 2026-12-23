//! Watches the library folders and tells the UI when MIDI files come or go.

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, DebouncedEventBatch, Debouncer};
use crate::problem_list::Problem;
use crate::problems::{note, Detail};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub struct FolderWatch {
    current: Mutex<Option<Debouncer<RecommendedWatcher>>>,
}

/// A MIDI file, a folder (moved or renamed folders carry MIDI files with them), or something that is gone and may
/// have been one. Other programs' files don't count.
fn relevant(path: &Path) -> bool {
    crate::library::is_midi(path) || path.is_dir() || !path.exists()
}

#[test]
fn folders_count_whatever_their_name() {
    let dir = std::env::temp_dir().join(format!("kanade-watch-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("Op. 10")).unwrap();
    std::fs::write(dir.join("lock"), "x").unwrap();
    let counts = |name: &str| relevant(&dir.join(name));
    let all = [counts("Op. 10"), counts("Vol. 2, moved away"), counts("a.MID"), counts("lock")];
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(all, [true, true, true, false]);
}

impl FolderWatch {
    /// Replaces whatever was being watched.
    pub fn watch(&self, app: &AppHandle, folders: &[String]) -> Result<usize, String> {
        // Held throughout: this runs off the main thread, and two calls mustn't interleave.
        let mut current = self.current.lock().unwrap();
        let app = app.clone();
        let mut debouncer = new_debouncer(Duration::from_millis(900), move |res: DebounceEventResult| {
            let relevant = match res {
                Ok(DebouncedEventBatch::Events(events)) => events.iter().any(|e| relevant(&e.path)),
                Ok(_) => true,
                // Errors include the watcher losing events (a full buffer after a big copy):
                // a rescan is the only way to catch up, so they count as a change too.
                Err(_) => true,
            };
            if relevant {
                let _ = app.emit("library-changed", ());
            }
        })
        .map_err(|e| {
            note(Problem::LibraryWatch, Detail::None);
            e.to_string()
        })?;
        let mut n = 0;
        for f in folders {
            let p = Path::new(f);
            if !p.is_dir() {
                continue;
            }
            match debouncer.watcher().watch(p, RecursiveMode::Recursive) {
                Ok(()) => n += 1,
                Err(_) => note(Problem::LibraryWatch, Detail::None),
            }
        }
        *current = Some(debouncer);
        Ok(n)
    }
}
