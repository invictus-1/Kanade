//! Watches the library folders and tells the UI when MIDI files come or go.

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, DebouncedEventBatch, Debouncer};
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
        let app = app.clone();
        let mut debouncer = new_debouncer(Duration::from_millis(900), move |res: DebounceEventResult| {
            let relevant = match res {
                Ok(DebouncedEventBatch::Events(events)) => events.iter().any(|e| {
                    // A MIDI file, or a folder (moved or renamed folders carry MIDI files with them).
                    crate::library::is_midi(&e.path) || e.path.extension().is_none()
                }),
                Ok(_) => true,
                Err(_) => false,
            };
            if relevant {
                let _ = app.emit("library-changed", ());
            }
        })
        .map_err(|e| e.to_string())?;
        let mut n = 0;
        for f in folders {
            let p = Path::new(f);
            if p.is_dir() && debouncer.watcher().watch(p, RecursiveMode::Recursive).is_ok() {
                n += 1;
            }
        }
        *self.current.lock().unwrap() = Some(debouncer);
        Ok(n)
    }
}
