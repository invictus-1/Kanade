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

impl FolderWatch {
    /// Replaces whatever was being watched.
    pub fn watch(&self, app: &AppHandle, folders: &[String]) -> Result<usize, String> {
        // Held throughout: this runs off the main thread, and two calls mustn't interleave.
        let mut current = self.current.lock().unwrap();
        let app = app.clone();
        let mut debouncer = new_debouncer(Duration::from_millis(900), move |res: DebounceEventResult| {
            let relevant = match res {
                Ok(DebouncedEventBatch::Events(events)) => events.iter().any(|e| {
                    // A MIDI file, or a folder (moved or renamed folders carry MIDI files with them).
                    crate::library::is_midi(&e.path) || e.path.extension().is_none()
                }),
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
