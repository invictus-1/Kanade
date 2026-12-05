//! kanade-render <instrument.sfz> <song.mid> <out.wav> [--speed 1.0] [--rate 48000]
//!
//! Renders a MIDI file through an SFZ piano with Kanade's own engine.

use kanade_engine::render::{render_to_wav, RenderOptions};
use std::path::PathBuf;
use std::sync::Arc;

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let mut pos = Vec::new();
    let mut opts = RenderOptions::default();
    while let Some(a) = args.next() {
        match a.as_str() {
            "--speed" => opts.speed = args.next().unwrap_or_default().parse()?,
            "--rate" => opts.sample_rate = args.next().unwrap_or_default().parse()?,
            "--live" => opts.freewheel = false,
            "--paced" => {
                opts.freewheel = false;
                opts.paced = true;
            }
            "--volume" => opts.volume_db = args.next().unwrap_or_default().parse()?,
            _ => pos.push(PathBuf::from(a)),
        }
    }
    let [sfz, mid, out] = pos.as_slice() else {
        anyhow::bail!("usage: kanade-render <instrument.sfz> <song.mid> <out.wav> [--speed 1.0] [--rate 48000] [--volume 0] [--live] [--paced]");
    };
    let song = kanade_engine::midi::load(mid)?;
    println!(
        "song: {:?}  {:.1}s  {} notes  {} events  {:.0} bpm  tracks: {}",
        song.title,
        song.duration,
        song.notes.len(),
        song.events.len(),
        song.bpm,
        song.tracks.iter().map(|t| format!("{}[{} notes, {:?}]", t.name, t.notes, t.hand)).collect::<Vec<_>>().join(", ")
    );
    let stats = render_to_wav(sfz, Arc::new(song), out, &opts)?;
    println!(
        "piano: {} regions, loaded in {:.2}s{}",
        stats.load.regions,
        stats.load_seconds,
        if stats.load.unknown_opcodes.is_empty() { String::new() } else { format!(", unknown opcodes: {}", stats.load.unknown_opcodes.join(" ")) }
    );
    println!(
        "render: {:.1}s of audio in {:.2}s ({:.0}x real time)  peak {:.3} ({:.1} dBFS)  rms {:.4}  max voices {}  limiter {:.1} dB",
        stats.audio_seconds,
        stats.render_seconds,
        stats.audio_seconds / stats.render_seconds.max(1e-9),
        stats.peak,
        20.0 * stats.peak.max(1e-9).log10(),
        stats.rms,
        stats.max_voices,
        stats.limited_db
    );
    println!("wrote {}", out.display());
    Ok(())
}
