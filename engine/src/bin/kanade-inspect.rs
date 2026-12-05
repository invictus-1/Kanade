//! kanade-inspect <folder or .mid> ...
//!
//! Loads every MIDI file it finds with Kanade's loader and reports what it saw,
//! plus every file that failed. A quick robustness check over a real library.

use std::path::{Path, PathBuf};
use std::time::Instant;

fn collect(p: &Path, out: &mut Vec<PathBuf>) {
    if p.is_dir() {
        if let Ok(rd) = std::fs::read_dir(p) {
            let mut entries: Vec<_> = rd.flatten().map(|e| e.path()).collect();
            entries.sort();
            for e in entries {
                collect(&e, out);
            }
        }
    } else if p.extension().map(|x| matches!(x.to_ascii_lowercase().to_str(), Some("mid" | "midi" | "kar"))).unwrap_or(false) {
        out.push(p.to_path_buf());
    }
}

fn main() {
    let mut files = Vec::new();
    for a in std::env::args().skip(1) {
        collect(Path::new(&a), &mut files);
    }
    let verbose = std::env::var("VERBOSE").is_ok();
    let (mut ok, mut failed, mut empty) = (0, Vec::new(), Vec::new());
    let (mut notes, mut seconds) = (0usize, 0f64);
    let mut slowest = (0f64, PathBuf::new());
    let mut hands = [0usize; 3]; // split by tracks, split at middle C, mixed
    let mut levels = [0usize; 6];
    for f in &files {
        let t = Instant::now();
        match kanade_engine::midi::load(f) {
            Ok(song) => {
                let ms = t.elapsed().as_secs_f64() * 1000.0;
                if ms > slowest.0 {
                    slowest = (ms, f.clone());
                }
                if song.notes.is_empty() {
                    empty.push(f.clone());
                    continue;
                }
                ok += 1;
                notes += song.notes.len();
                seconds += song.duration;
                let left = song.notes.iter().any(|n| n.hand == kanade_engine::Hand::Left && n.key >= 64);
                let right = song.notes.iter().any(|n| n.hand == kanade_engine::Hand::Right && n.key < 56);
                // Hands that cross middle C mean the file's own parts were used.
                hands[if left || right { 0 } else { 1 }] += 1;
                let d = song.difficulty();
                levels[d.level as usize] += 1;
                if std::env::var_os("DIFFICULTY").is_some() {
                    println!(
                        "D	{:.1}	L{}	spd {:.2}	str {:.2}	leap {:.2}	chd {:.2}	ind {:.2}	read {:.2}	stam {:.2}	{}nps/{}st/{}lpm @{:.0}s	{}",
                        d.score, d.level, d.speed, d.stretch, d.leaps, d.chords, d.independence, d.reading, d.stamina,
                        d.hand_speed, d.span, d.leaps_per_minute, d.hardest_at, f.display()
                    );
                } else if verbose || song.subtitle.is_some() {
                    println!("{:>6} notes {:>7.1}s {:>4.0} bpm  L{} ({:.1})  {}  -- {:?}", song.notes.len(), song.duration, song.bpm, d.level, d.score, song.title, song.subtitle);
                }
            }
            Err(e) => failed.push((f.clone(), e.to_string())),
        }
    }
    println!("files: {}  loaded: {}  no notes: {}  failed: {}", files.len(), ok, empty.len(), failed.len());
    println!("total: {} notes, {:.1} hours of music", notes, seconds / 3600.0);
    println!("hands: {} from the file's parts, {} by pitch", hands[0], hands[1]);
    println!("difficulty 1-5: {:?}", &levels[1..]);
    println!("slowest load: {:.1} ms ({})", slowest.0, slowest.1.display());
    for (f, e) in &failed {
        println!("FAILED {}: {}", f.display(), e);
    }
    for f in &empty {
        println!("EMPTY  {}", f.display());
    }
}
