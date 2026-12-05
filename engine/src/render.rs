//! Offline rendering: plays a song through a piano as fast as the CPU allows and
//! writes a 32-bit float WAV. Used to check instruments and, later, for export.

use crate::dsp::Limiter;
use crate::midi::Song;
use crate::sequencer::Sequencer;
use crate::sfizz::{LoadReport, Synth};
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

const BLOCK: usize = 1024;

#[derive(Debug, Clone)]
pub struct RenderStats {
    pub load: LoadReport,
    pub load_seconds: f64,
    pub render_seconds: f64,
    pub audio_seconds: f64,
    pub peak: f32,
    pub rms: f32,
    pub max_voices: usize,
    /// Deepest gain reduction the output limiter applied, in dB.
    pub limited_db: f32,
}

pub struct RenderOptions {
    pub sample_rate: u32,
    pub speed: f64,
    /// Longest time to let notes ring after the song ends.
    pub tail_seconds: f64,
    pub volume_db: f32,
    /// Load samples synchronously (exact output). Off reproduces live streaming,
    /// which shows whether the CPU keeps up in real time.
    pub freewheel: bool,
    /// Render no faster than real time, as the live player does.
    pub paced: bool,
}

impl Default for RenderOptions {
    fn default() -> Self {
        RenderOptions { sample_rate: 48_000, speed: 1.0, tail_seconds: 4.0, volume_db: 0.0, freewheel: true, paced: false }
    }
}

pub fn render_to_wav(sfz: &Path, song: Arc<Song>, out: &Path, opts: &RenderOptions) -> anyhow::Result<RenderStats> {
    let t0 = Instant::now();
    let mut synth = Synth::new(opts.sample_rate as f32, BLOCK);
    if opts.freewheel {
        synth.enable_freewheeling();
    }
    let load = synth.load(sfz)?;
    synth.set_volume_db(opts.volume_db);
    let load_seconds = t0.elapsed().as_secs_f64();

    let spec = hound::WavSpec { channels: 2, sample_rate: opts.sample_rate, bits_per_sample: 32, sample_format: hound::SampleFormat::Float };
    let mut wav = hound::WavWriter::create(out, spec)?;

    let mut limiter = Limiter::new(opts.sample_rate as f32);
    let mut limited_db = 0f32;
    let mut seq = Sequencer::new(opts.sample_rate as f64);
    seq.set_speed(opts.speed);
    seq.set_song(Some(&mut synth), Some(song));
    seq.play(Some(&mut synth));

    let t1 = Instant::now();
    let tail_frames = (opts.tail_seconds * opts.sample_rate as f64) as usize;
    let (mut frames, mut tail, mut peak, mut sum_sq, mut max_voices) = (0usize, 0usize, 0f32, 0f64, 0usize);
    loop {
        seq.process(&mut synth, BLOCK);
        let (l, r) = synth.render(BLOCK);
        limiter.process(l, r);
        limited_db = limited_db.max(limiter.take_reduction_db());
        let (l, r) = (l.to_vec(), r.to_vec());
        max_voices = max_voices.max(synth.active_voices());
        for i in 0..BLOCK {
            wav.write_sample(l[i])?;
            wav.write_sample(r[i])?;
            peak = peak.max(l[i].abs()).max(r[i].abs());
            sum_sq += (l[i] as f64).powi(2) + (r[i] as f64).powi(2);
        }
        frames += BLOCK;
        if opts.paced {
            let due = std::time::Duration::from_secs_f64(frames as f64 / opts.sample_rate as f64);
            if let Some(wait) = due.checked_sub(t1.elapsed()) {
                std::thread::sleep(wait);
            }
        }
        if seq.finished() {
            tail += BLOCK;
            if tail >= tail_frames || (tail > BLOCK * 8 && synth.active_voices() == 0) {
                break;
            }
        }
    }
    wav.finalize()?;
    Ok(RenderStats {
        load,
        load_seconds,
        render_seconds: t1.elapsed().as_secs_f64(),
        audio_seconds: frames as f64 / opts.sample_rate as f64,
        peak,
        rms: (sum_sq / (frames as f64 * 2.0)).sqrt() as f32,
        max_voices,
        limited_db,
    })
}
