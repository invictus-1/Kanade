//! Live playback: owns the audio output stream (WASAPI shared mode through cpal)
//! and the synth that feeds it. All synth calls happen on the audio thread; the
//! rest of the app talks to it through a lock-free command queue.
//!
//! The output follows Windows' default device: when it changes (headphones plugged in or
//! out) or the stream dies (a USB interface unplugged), the stream is reopened on the
//! current default and playback carries on from where it was. Without any device the engine
//! still runs, silently, until one turns up.
//!
//! After a minute of silence the stream is paused: an open one keeps the PC from going to
//! sleep. The next command starts it again. On Android it is closed instead, see [`RESTS_CLOSED`].

use crate::dsp::Limiter;
use crate::midi::Song;
use crate::sequencer::{Judgement, Practice, Sequencer};
use crate::sfizz::{LoadReport, Synth};
use anyhow::anyhow;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, TryLockError};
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
    /// The output's sample rate, which can change with the device.
    sample_rate: AtomicU32,
    /// Set by the stream's error callback: the device has gone away.
    stream_lost: AtomicBool,
    /// Milliseconds since anything sounded, played or was asked for.
    idle_ms: AtomicU32,
    /// No stream is running, so `send` has to wake the device thread.
    asleep: AtomicBool,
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
    output: Arc<Mutex<Output>>,
    /// Wakes the device thread. Dropped with the engine, which ends that thread.
    wake: mpsc::Sender<()>,
    /// Closed once the first output is open, or it is clear that there is none.
    ready: Mutex<mpsc::Receiver<()>>,
}

/// What the engine plays on, or why it can't.
#[derive(Default)]
struct Output {
    name: String,
    error: Option<String>,
}

/// How often the audio thread checks that its device is still the one to use.
const DEVICE_CHECK: Duration = Duration::from_secs(1);
/// Silence for this long pauses the stream.
const IDLE_MS: u32 = if RESTS_CLOSED { 20_000 } else { 60_000 };
/// All apps share Android's quick way to the speaker. A paused stream left there for a while can jam it: after
/// that no app's stream starts, until each has closed its own (Galaxy S23 Ultra, Android 17).
const RESTS_CLOSED: bool = cfg!(target_os = "android");

impl Engine {
    /// Opens the default output device, or waits for one. Doesn't wait here for it to open: with a
    /// Bluetooth output that is asleep, that can take seconds.
    pub fn start() -> anyhow::Result<Engine> {
        Engine::start_with(open_stream)
    }

    fn start_with<S: StreamTrait + 'static>(
        open_stream: impl Fn(&Arc<Mutex<AudioState>>, &Arc<Shared>) -> anyhow::Result<(S, String, String)> + Send + 'static,
    ) -> anyhow::Result<Engine> {
        let (cmd_tx, cmd_rx) = rtrb::RingBuffer::<Command>::new(1024);
        let (junk_tx, junk_rx) = rtrb::RingBuffer::<Garbage>::new(256);
        let shared = Arc::new(Shared::default());
        let (ready_tx, ready_rx) = mpsc::channel::<()>();
        let (wake, woken) = mpsc::channel::<()>();

        let output = Arc::new(Mutex::new(Output::default()));
        let (thread_shared, thread_output) = (shared.clone(), output.clone());

        // Frees synths and songs the audio thread has let go of. Sleeps until there are some.
        let janitor = std::thread::Builder::new().name("kanade-janitor".into()).spawn(move || {
            let mut junk_rx = junk_rx;
            loop {
                while let Ok(item) = junk_rx.pop() {
                    drop(item);
                }
                if junk_rx.is_abandoned() {
                    break;
                }
                std::thread::park_timeout(Duration::from_secs(60));
            }
        })?;
        let janitor = janitor.thread().clone();

        std::thread::Builder::new().name("kanade-audio".into()).spawn(move || {
            // The state outlives any one stream, so it can move to the next device.
            let state = Arc::new(Mutex::new(AudioState::new(cmd_rx, junk_tx, janitor.clone(), thread_shared.clone())));
            // The second try only matters on Android, where it goes another way.
            let open = || match open_stream(&state, &thread_shared).or_else(|e| if RESTS_CLOSED { open_stream(&state, &thread_shared) } else { Err(e) }) {
                Ok((stream, id, name)) => {
                    thread_shared.idle_ms.store(0, Ordering::Relaxed);
                    thread_shared.asleep.store(false, Ordering::SeqCst);
                    *thread_output.lock().unwrap() = Output { name, error: None };
                    Some((stream, id))
                }
                // Nothing to play on (yet): tried again at the next check.
                Err(e) => {
                    *thread_output.lock().unwrap() = Output { name: String::new(), error: Some(e.to_string()) };
                    None
                }
            };
            let mut current = open();
            // Closed because nothing sounds, not because there is nothing to play on.
            let mut resting = false;
            if current.is_none() {
                thread_shared.asleep.store(true, Ordering::SeqCst);
            }
            drop(ready_tx);
            // Keep the stream alive until the engine drops, moving it when the device changes.
            loop {
                match woken.recv_timeout(DEVICE_CHECK) {
                    Ok(()) => {
                        if let Some((stream, _)) = &current {
                            thread_shared.idle_ms.store(0, Ordering::Relaxed);
                            if stream.play().is_err() {
                                thread_shared.stream_lost.store(true, Ordering::Relaxed);
                            }
                            continue;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) if resting => continue,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                resting = false;
                let lost = thread_shared.stream_lost.load(Ordering::Relaxed) || current.is_none();
                let default = cpal::default_host().default_output_device().map(|d| device_id(&d));
                let moved = matches!((&default, &current), (Some(d), Some((_, id))) if d != id);
                if lost || (moved && default.is_some()) {
                    // Close the old stream first: some drivers allow only one at a time.
                    drop(current.take());
                    current = open();
                }
                match &current {
                    None => {
                        // No stream to take the commands: do it here, so the queue never fills
                        // and everything is in place once there is a device.
                        thread_shared.asleep.store(true, Ordering::SeqCst);
                        let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                        st.handle_commands();
                        st.publish();
                    }
                    Some((stream, _)) if thread_shared.idle_ms.load(Ordering::Relaxed) >= IDLE_MS && !thread_shared.asleep.load(Ordering::SeqCst) => {
                        // `asleep` first, then a look at the queue: a command that comes in
                        // between either sees `asleep` and wakes us, or is found here.
                        thread_shared.asleep.store(true, Ordering::SeqCst);
                        let _ = stream.pause();
                        let waiting = !state.lock().unwrap_or_else(|p| p.into_inner()).commands.is_empty();
                        if waiting && thread_shared.asleep.swap(false, Ordering::SeqCst) {
                            thread_shared.idle_ms.store(0, Ordering::Relaxed);
                            let _ = stream.play();
                        } else if RESTS_CLOSED {
                            // A command from here on finds `asleep` and wakes this thread, which opens a new one.
                            drop(current.take());
                            resting = true;
                            #[cfg(target_os = "android")]
                            crate::quick_path::allow(true);
                        }
                    }
                    Some(_) => {}
                }
            }
            drop(current);
            drop(state);
            janitor.unpark();
        })?;

        Ok(Engine { commands: Mutex::new(cmd_tx), shared, output, wake, ready: Mutex::new(ready_rx) })
    }

    /// Waits until the first output is open, or it is clear that there is none.
    pub fn wait_for_output(&self) {
        let _ = self.ready.lock().unwrap().recv();
    }

    /// The current output's rate; it can change when the output moves to another device.
    pub fn sample_rate(&self) -> u32 {
        self.shared.sample_rate.load(Ordering::Relaxed)
    }

    /// The output device in use now, or why there is none.
    pub fn device(&self) -> Result<String, String> {
        let o = self.output.lock().unwrap();
        o.error.clone().map_or_else(|| Ok(o.name.clone()), Err)
    }

    /// The stream is paused (after a minute of silence), or there is no device.
    pub fn asleep(&self) -> bool {
        self.shared.asleep.load(Ordering::SeqCst)
    }

    pub fn send(&self, cmd: Command) -> anyhow::Result<()> {
        self.commands.lock().unwrap().push(cmd).map_err(|_| anyhow!("audio command queue is full"))?;
        if self.shared.asleep.swap(false, Ordering::SeqCst) {
            let _ = self.wake.send(());
        }
        Ok(())
    }

    /// Builds and loads a synth on the calling thread (this can take seconds), then
    /// hands it to the audio thread. Playback continues on the old one meanwhile.
    /// `wanted` is asked once it has loaded: `false` (another piano was picked meanwhile)
    /// drops it, and `None` comes back.
    pub fn load_instrument(&self, sfz: &Path, wanted: impl FnOnce() -> bool) -> anyhow::Result<Option<LoadReport>> {
        self.wait_for_output();
        let mut synth = Box::new(Synth::new(self.sample_rate().max(8_000) as f32, BLOCK));
        let report = synth.load(sfz)?;
        if !wanted() {
            return Ok(None);
        }
        self.send(Command::Synth(synth))?;
        Ok(Some(report))
    }

    pub fn status(&self) -> Status {
        let s = &self.shared;
        Status {
            position: f64::from_bits(s.position_bits.load(Ordering::Relaxed)),
            playing: s.playing.load(Ordering::Relaxed),
            finished: s.finished.load(Ordering::Relaxed),
            has_synth: s.has_synth.load(Ordering::Relaxed),
            voices: s.voices.load(Ordering::Relaxed),
            sample_rate: self.sample_rate(),
            buffer_frames: s.callback_frames.load(Ordering::Relaxed),
            overruns: s.overruns.load(Ordering::Relaxed),
            waiting: s.waiting.load(Ordering::Relaxed),
            score: {
                let v: [u32; 7] = std::array::from_fn(|i| s.score[i].load(Ordering::Relaxed));
                let last = s.last.load(Ordering::Relaxed);
                ScoreStatus {
                    perfect: v[0], good: v[1], wrong: v[2], missed: v[3], streak: v[4], best_streak: v[5], count: v[6],
                    last_kind: (last >> 8) as u8, last_key: last as u8,
                }
            },
        }
    }
}

struct AudioState {
    synth: Option<Box<Synth>>,
    seq: Sequencer,
    limiter: Limiter,
    commands: rtrb::Consumer<Command>,
    junk: rtrb::Producer<Garbage>,
    /// Garbage the queue had no room for: kept and handed over later, because
    /// dropping a synth here would free its samples on the audio thread.
    pending: Option<Garbage>,
    /// The thread that frees them, to be woken.
    janitor: std::thread::Thread,
    shared: Arc<Shared>,
    volume_db: f32,
    sample_rate: f64,
    /// Frames since anything sounded, played or was asked for.
    idle: u64,
}

impl AudioState {
    fn new(commands: rtrb::Consumer<Command>, junk: rtrb::Producer<Garbage>, janitor: std::thread::Thread, shared: Arc<Shared>) -> Self {
        // The real rate arrives with the first stream (`set_sample_rate`).
        AudioState {
            synth: None,
            seq: Sequencer::new(48_000.0),
            limiter: Limiter::new(48_000.0),
            commands,
            junk,
            pending: None,
            janitor,
            shared,
            volume_db: 0.0,
            sample_rate: 48_000.0,
            idle: 0,
        }
    }

    /// Called between streams (none is running), so the synth may rebuild its filters.
    fn set_sample_rate(&mut self, rate: f64) {
        if rate != self.sample_rate {
            self.sample_rate = rate;
            self.seq.set_sample_rate(rate);
            self.limiter = Limiter::new(rate as f32);
        }
        if let Some(s) = self.synth.as_deref_mut() {
            s.set_sample_rate(rate as f32);
        }
    }

    /// Hands `item` to the janitor thread to be freed.
    fn discard(&mut self, item: Garbage) {
        if let Some(waiting) = self.pending.take() {
            if let Err(rtrb::PushError::Full(back)) = self.junk.push(waiting) {
                self.pending = Some(back);
            }
        }
        match self.junk.push(item) {
            Ok(()) => {}
            // Only if the janitor has fallen hundreds of items behind; holding two is enough.
            Err(rtrb::PushError::Full(back)) if self.pending.is_none() => self.pending = Some(back),
            Err(rtrb::PushError::Full(back)) => drop(back),
        }
        self.janitor.unpark();
    }

    fn handle_commands(&mut self) {
        if let Some(waiting) = self.pending.take() {
            if let Err(rtrb::PushError::Full(back)) = self.junk.push(waiting) {
                self.pending = Some(back);
            }
        }
        while let Ok(cmd) = self.commands.pop() {
            self.idle = 0;
            match cmd {
                Command::Synth(mut s) => {
                    // Built just before the output moved to a device with another rate (rare).
                    s.set_sample_rate(self.sample_rate as f32);
                    s.set_volume_db(self.volume_db);
                    let was_playing = self.seq.playing();
                    if let Some(old) = self.synth.as_mut() {
                        // Let the new piano pick up where the old one was.
                        self.seq.pause(Some(old));
                    }
                    if let Some(old) = self.synth.replace(s) {
                        self.discard(Garbage::Synth(old));
                    }
                    if was_playing {
                        self.seq.play(self.synth.as_deref_mut());
                    }
                }
                Command::Song(song) => {
                    if let Some(old) = self.seq.set_song(self.synth.as_deref_mut(), song) {
                        self.discard(Garbage::Song(old));
                    }
                }
                Command::Play => self.seq.play(self.synth.as_deref_mut()),
                Command::Pause => self.seq.pause(self.synth.as_deref_mut()),
                Command::Seek(t) => match self.synth.as_deref_mut() {
                    Some(s) => self.seq.seek(s, t),
                    // Before a piano has loaded: still move, so play starts where asked.
                    None => self.seq.seek_silent(t),
                },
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
        #[cfg(target_os = "android")]
        crate::fast_cores::ask();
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
        self.publish();
        let s = &self.shared;
        self.idle = if self.seq.playing() || s.voices.load(Ordering::Relaxed) > 0 { 0 } else { self.idle + frames as u64 };
        s.idle_ms.store((self.idle as f64 * 1000.0 / self.sample_rate) as u32, Ordering::Relaxed);
        s.callback_frames.store(frames as u32, Ordering::Relaxed);
        let budget = frames as f64 / self.sample_rate;
        if started.elapsed().as_secs_f64() > budget {
            s.overruns.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Tells the rest of the app how things stand.
    fn publish(&self) {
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
    }
}

fn device_label(device: &cpal::Device) -> String {
    device.description().map(|d| d.name().to_string()).unwrap_or_else(|_| "Default output".into())
}

/// Tells devices apart: two can share a name.
fn device_id(device: &cpal::Device) -> String {
    device.id().map(|id| format!("{id:?}")).unwrap_or_else(|_| device_label(device))
}

/// Opens Windows' default output and plays `state` through it. Gives the device's id and name.
fn open_stream(state: &Arc<Mutex<AudioState>>, shared: &Arc<Shared>) -> anyhow::Result<(cpal::Stream, String, String)> {
    #[cfg(target_os = "android")]
    crate::fast_cores::look();
    let host = cpal::default_host();
    let device = host.default_output_device().ok_or_else(|| anyhow!("no audio output device"))?;
    let (id, name) = (device_id(&device), device_label(&device));
    let supported = device.default_output_config().map_err(|e| anyhow!("{e}"))?;
    if supported.sample_format() != cpal::SampleFormat::F32 {
        anyhow::bail!("output device wants {:?} samples; only 32-bit float is supported so far", supported.sample_format());
    }
    let config = supported.config();
    let rate = config.sample_rate;
    let channels = config.channels as usize;

    state.lock().unwrap_or_else(|p| p.into_inner()).set_sample_rate(rate as f64);
    shared.sample_rate.store(rate, Ordering::Relaxed);
    shared.stream_lost.store(false, Ordering::Relaxed);
    let (cb_state, err_shared) = (state.clone(), shared.clone());
    let stream = device
        .build_output_stream::<f32, _, _>(
            config,
            // The lock is only ever held elsewhere while no stream runs, so this never waits;
            // if it ever can't have it, a block of silence beats blocking the audio thread.
            move |data: &mut [f32], _info: &cpal::OutputCallbackInfo| match cb_state.try_lock() {
                Ok(mut st) => st.fill(data, channels),
                Err(TryLockError::WouldBlock) => data.fill(0.0),
                Err(TryLockError::Poisoned(p)) => p.into_inner().fill(data, channels),
            },
            move |err| {
                // A late block, or no priority boost: the stream itself carries on.
                if !matches!(err.kind(), cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied) {
                    err_shared.stream_lost.store(true, Ordering::Relaxed);
                }
            },
            None,
        )
        .map_err(|e| anyhow!("{e}"))?;
    if let Err(e) = stream.play() {
        // Jammed (see `RESTS_CLOSED`), maybe by another app: the next try takes the ordinary way.
        #[cfg(target_os = "android")]
        crate::quick_path::allow(false);
        return Err(anyhow!("{e}"));
    }
    Ok((stream, id, name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song() -> Arc<Song> {
        // One note of 0.5 s at 120 beats a minute.
        let mut f = b"MThd\x00\x00\x00\x06\x00\x00\x00\x01\x01\xE0MTrk\x00\x00\x00\x0D".to_vec();
        f.extend_from_slice(&[0, 0x90, 60, 80, 0x83, 0x60, 0x80, 60, 0, 0, 0xFF, 0x2F, 0]);
        Arc::new(crate::midi::parse(&f, "x").unwrap())
    }

    #[test]
    fn a_song_plays_on_when_the_piano_changes() {
        let (mut commands, rx) = rtrb::RingBuffer::new(16);
        let (junk, _freed) = rtrb::RingBuffer::new(16);
        let mut state = AudioState::new(rx, junk, std::thread::current(), Arc::new(Shared::default()));
        let piano = || Command::Synth(Box::new(Synth::new(48_000.0, BLOCK)));
        for c in [piano(), Command::Song(Some(song())), Command::Play, piano()] {
            assert!(commands.push(c).is_ok());
        }
        state.handle_commands();
        assert!(state.seq.playing());
        for c in [Command::Pause, piano()] {
            assert!(commands.push(c).is_ok());
        }
        state.handle_commands();
        assert!(!state.seq.playing(), "a paused song stays paused");
    }

    /// No test opens a real output: this one takes a while and then says that there is none.
    fn without_output(takes: Duration) -> Engine {
        Engine::start_with(move |_, _| -> anyhow::Result<(cpal::Stream, String, String)> {
            std::thread::sleep(takes);
            Err(anyhow!("no output in a test"))
        })
        .unwrap()
    }

    #[test]
    fn starting_does_not_wait_for_a_slow_output() {
        let started = Instant::now();
        let engine = without_output(Duration::from_millis(500));
        assert!(started.elapsed() < Duration::from_millis(250), "took {:?}", started.elapsed());
        engine.wait_for_output();
        assert!(started.elapsed() >= Duration::from_millis(450) && engine.device().is_err());
        engine.wait_for_output(); // and once more, at once
    }

    #[test]
    fn a_song_let_go_of_is_freed_soon() {
        let engine = without_output(Duration::ZERO);
        engine.wait_for_output();
        let song = song();
        let gone = Arc::downgrade(&song);
        engine.send(Command::Song(Some(song))).unwrap();
        engine.send(Command::Song(None)).unwrap();
        let started = Instant::now();
        while gone.upgrade().is_some() && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(gone.upgrade().is_none(), "the thread that frees it still sleeps");
    }
}
