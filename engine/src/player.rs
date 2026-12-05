//! Live playback: owns the audio output stream (WASAPI shared mode through cpal)
//! and the synth that feeds it. All synth calls happen on the audio thread; the
//! rest of the app talks to it through a lock-free command queue.

use crate::dsp::Limiter;
use crate::midi::Song;
use crate::sequencer::{Judgement, Practice, Sequencer};
use crate::sfizz::{LoadReport, Synth};
use anyhow::{anyhow, Context};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// Largest block handed to sfizz; longer device buffers are split.
const BLOCK: usize = 1024;

pub enum Command {
    Synth(Box<Synth>),
    Song(Option<Arc<Song>>),
    Play,
    Pause,
    Seek(f64),
    Speed(f64),
    /// Output gain in decibels.
    Volume(f32),
    /// The player struck a key (mouse, computer keyboard or MIDI keyboard).
    NoteOn(u8, u8),
    NoteOff(u8),
    /// Which hands the player takes, and whether to wait for them.
    Practice(Practice),
    /// Repeat a stretch of the song; `None` stops.
    Loop(Option<(f64, f64)>),
    ResetScore,
    Control(u8, u8),
    /// Silence everything immediately.
    Panic,
}

/// Things the audio thread hands back to be freed elsewhere (only ever dropped).
#[allow(dead_code)]
enum Garbage {
    Synth(Box<Synth>),
    Song(Arc<Song>),
}

#[derive(Default)]
struct Shared {
    position_bits: AtomicU64,
    playing: AtomicBool,
    finished: AtomicBool,
    has_synth: AtomicBool,
    voices: AtomicU32,
    callback_frames: AtomicU32,
    /// Callbacks that took longer than the buffer they filled.
    overruns: AtomicU32,
    waiting: AtomicBool,
    /// perfect, good, wrong, missed, streak, best streak, judgement count
    score: [AtomicU32; 7],
    /// Latest judgement: kind (0 perfect, 1 good, 2 wrong, 3 missed) << 8 | key.
    last: AtomicU32,
}

#[derive(Debug, Clone, Copy)]
pub struct Status {
    pub position: f64,
    pub playing: bool,
    pub finished: bool,
    pub has_synth: bool,
    pub voices: u32,
    pub sample_rate: u32,
    pub buffer_frames: u32,
    pub overruns: u32,
    /// Wait mode is holding for the player.
    pub waiting: bool,
    pub score: ScoreStatus,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ScoreStatus {
    pub perfect: u32,
    pub good: u32,
    pub wrong: u32,
    pub missed: u32,
    pub streak: u32,
    pub best_streak: u32,
    /// Goes up with each judgement, so a new one can be spotted.
    pub count: u32,
    /// 0 perfect, 1 good, 2 wrong, 3 missed.
    pub last_kind: u8,
    pub last_key: u8,
}

pub struct Engine {
    commands: Mutex<rtrb::Producer<Command>>,
    shared: Arc<Shared>,
    sample_rate: u32,
    device_name: String,
    stop: Mutex<Option<mpsc::Sender<()>>>,
}

impl Engine {
    /// Opens the default output device.
    pub fn start() -> anyhow::Result<Engine> {
        let (cmd_tx, cmd_rx) = rtrb::RingBuffer::<Command>::new(1024);
        let (junk_tx, junk_rx) = rtrb::RingBuffer::<Garbage>::new(64);
        let shared = Arc::new(Shared::default());
        let (ready_tx, ready_rx) = mpsc::channel::<anyhow::Result<(u32, String)>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();

        let thread_shared = shared.clone();
        std::thread::Builder::new().name("kanade-audio".into()).spawn(move || {
            match open_stream(cmd_rx, junk_tx, thread_shared) {
                Ok((stream, rate, name)) => {
                    let _ = ready_tx.send(Ok((rate, name)));
                    let _ = stop_rx.recv(); // keep the stream alive until the engine drops
                    drop(stream);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            }
        })?;

        // Frees synths and songs the audio thread has let go of.
        std::thread::Builder::new().name("kanade-janitor".into()).spawn(move || {
            let mut junk_rx = junk_rx;
            loop {
                while let Ok(item) = junk_rx.pop() {
                    drop(item);
                }
                if junk_rx.is_abandoned() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        })?;

        let (sample_rate, device_name) = ready_rx.recv().context("audio thread exited")??;
        Ok(Engine { commands: Mutex::new(cmd_tx), shared, sample_rate, device_name, stop: Mutex::new(Some(stop_tx)) })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn device_name(&self) -> &str {
        &self.device_name
    }

    pub fn send(&self, cmd: Command) -> anyhow::Result<()> {
        self.commands.lock().unwrap().push(cmd).map_err(|_| anyhow!("audio command queue is full"))
    }

    /// Builds and loads a synth on the calling thread (this can take seconds), then
    /// hands it to the audio thread. Playback continues on the old one meanwhile.
    pub fn load_instrument(&self, sfz: &Path) -> anyhow::Result<LoadReport> {
        let mut synth = Box::new(Synth::new(self.sample_rate as f32, BLOCK));
        let report = synth.load(sfz)?;
        self.send(Command::Synth(synth))?;
        Ok(report)
    }

    pub fn status(&self) -> Status {
        let s = &self.shared;
        Status {
            position: f64::from_bits(s.position_bits.load(Ordering::Relaxed)),
            playing: s.playing.load(Ordering::Relaxed),
            finished: s.finished.load(Ordering::Relaxed),
            has_synth: s.has_synth.load(Ordering::Relaxed),
            voices: s.voices.load(Ordering::Relaxed),
            sample_rate: self.sample_rate,
            buffer_frames: s.callback_frames.load(Ordering::Relaxed),
            overruns: s.overruns.load(Ordering::Relaxed),
            waiting: s.waiting.load(Ordering::Relaxed),
            score: {
                let v: Vec<u32> = s.score.iter().map(|a| a.load(Ordering::Relaxed)).collect();
                let last = s.last.load(Ordering::Relaxed);
                ScoreStatus {
                    perfect: v[0], good: v[1], wrong: v[2], missed: v[3], streak: v[4], best_streak: v[5], count: v[6],
                    last_kind: (last >> 8) as u8, last_key: last as u8,
                }
            },
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        if let Some(tx) = self.stop.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }
}

struct AudioState {
    synth: Option<Box<Synth>>,
    seq: Sequencer,
    limiter: Limiter,
    commands: rtrb::Consumer<Command>,
    junk: rtrb::Producer<Garbage>,
    shared: Arc<Shared>,
    volume_db: f32,
    sample_rate: f64,
}

impl AudioState {
    fn handle_commands(&mut self) {
        while let Ok(cmd) = self.commands.pop() {
            match cmd {
                Command::Synth(mut s) => {
                    s.set_volume_db(self.volume_db);
                    if let Some(old) = self.synth.as_mut() {
                        // Let the new piano pick up where the old one was.
                        self.seq.pause(Some(old));
                    }
                    let was_playing = self.seq.playing();
                    if let Some(old) = self.synth.replace(s) {
                        let _ = self.junk.push(Garbage::Synth(old));
                    }
                    if was_playing {
                        self.seq.play(self.synth.as_deref_mut());
                    }
                }
                Command::Song(song) => {
                    if let Some(old) = self.seq.set_song(self.synth.as_deref_mut(), song) {
                        let _ = self.junk.push(Garbage::Song(old));
                    }
                }
                Command::Play => self.seq.play(self.synth.as_deref_mut()),
                Command::Pause => self.seq.pause(self.synth.as_deref_mut()),
                Command::Seek(t) => {
                    if let Some(s) = self.synth.as_deref_mut() {
                        self.seq.seek(s, t);
                    }
                }
                Command::Speed(x) => self.seq.set_speed(x),
                Command::Volume(db) => {
                    self.volume_db = db;
                    if let Some(s) = self.synth.as_deref_mut() {
                        s.set_volume_db(db);
                    }
                }
                Command::NoteOn(k, v) => {
                    if let Some(s) = self.synth.as_deref_mut() {
                        s.note_on(0, k, v);
                    }
                    self.seq.user_note_on(k);
                }
                Command::Practice(p) => self.seq.set_practice(self.synth.as_deref_mut(), p),
                Command::Loop(r) => self.seq.set_loop(r),
                Command::ResetScore => self.seq.reset_score(),
                Command::NoteOff(k) => {
                    if let Some(s) = self.synth.as_deref_mut() {
                        s.note_off(0, k, 0);
                    }
                }
                Command::Control(cc, v) => {
                    if let Some(s) = self.synth.as_deref_mut() {
                        s.cc(0, cc, v);
                    }
                }
                Command::Panic => {
                    if let Some(s) = self.synth.as_deref_mut() {
                        self.seq.pause(Some(s));
                        s.all_sound_off();
                    }
                }
            }
        }
    }

    fn fill(&mut self, out: &mut [f32], channels: usize) {
        let started = Instant::now();
        self.handle_commands();
        let frames = out.len() / channels;
        let mut done = 0;
        while done < frames {
            let n = (frames - done).min(BLOCK);
            let dst = &mut out[done * channels..(done + n) * channels];
            match self.synth.as_deref_mut() {
                Some(synth) => {
                    self.seq.process(synth, n);
                    let (l, r) = synth.render(n);
                    self.limiter.process(l, r);
                    for (i, frame) in dst.chunks_exact_mut(channels).enumerate() {
                        frame[0] = l[i];
                        if channels > 1 {
                            frame[1] = r[i];
                            for extra in &mut frame[2..] {
                                *extra = 0.0;
                            }
                        }
                    }
                }
                None => dst.fill(0.0),
            }
            done += n;
        }
        let s = &self.shared;
        s.position_bits.store(self.seq.position().to_bits(), Ordering::Relaxed);
        s.playing.store(self.seq.playing(), Ordering::Relaxed);
        s.finished.store(self.seq.finished(), Ordering::Relaxed);
        s.has_synth.store(self.synth.is_some(), Ordering::Relaxed);
        s.waiting.store(self.seq.waiting(), Ordering::Relaxed);
        let sc = self.seq.score();
        for (a, v) in s.score.iter().zip([sc.perfect, sc.good, sc.wrong, sc.missed, sc.streak, sc.best_streak, sc.count]) {
            a.store(v, Ordering::Relaxed);
        }
        if let Some((j, key)) = sc.last {
            let kind = match j {
                Judgement::Perfect => 0,
                Judgement::Good => 1,
                Judgement::Wrong => 2,
                Judgement::Missed => 3,
            };
            s.last.store((kind << 8) | key as u32, Ordering::Relaxed);
        }
        s.voices.store(self.synth.as_ref().map(|x| x.active_voices()).unwrap_or(0) as u32, Ordering::Relaxed);
        s.callback_frames.store(frames as u32, Ordering::Relaxed);
        let budget = frames as f64 / self.seq_sample_rate();
        if started.elapsed().as_secs_f64() > budget {
            s.overruns.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn seq_sample_rate(&self) -> f64 {
        self.sample_rate
    }
}

fn open_stream(
    commands: rtrb::Consumer<Command>,
    junk: rtrb::Producer<Garbage>,
    shared: Arc<Shared>,
) -> anyhow::Result<(cpal::Stream, u32, String)> {
    let host = cpal::default_host();
    let device = host.default_output_device().ok_or_else(|| anyhow!("no audio output device"))?;
    let name = device.description().map(|d| d.name().to_string()).unwrap_or_else(|_| "Default output".into());
    let supported = device.default_output_config().map_err(|e| anyhow!("{e}"))?;
    if supported.sample_format() != cpal::SampleFormat::F32 {
        anyhow::bail!("output device wants {:?} samples; only 32-bit float is supported so far", supported.sample_format());
    }
    let config = supported.config();
    let rate = config.sample_rate;
    let channels = config.channels as usize;

    let mut state = AudioState {
        synth: None,
        seq: Sequencer::new(rate as f64),
        limiter: Limiter::new(rate as f32),
        commands,
        junk,
        shared,
        volume_db: 0.0,
        sample_rate: rate as f64,
    };
    let stream = device
        .build_output_stream::<f32, _, _>(
            config,
            move |data: &mut [f32], _info: &cpal::OutputCallbackInfo| state.fill(data, channels),
            |err| eprintln!("kanade audio stream error: {err}"),
            None,
        )
        .map_err(|e| anyhow!("{e}"))?;
    stream.play().map_err(|e| anyhow!("{e}"))?;
    Ok((stream, rate, name))
}
