//! Plays a `Song` into a `Synth` block by block, sample-accurately.
//! Used by the live audio thread and by the offline renderer alike.
//!
//! Practice: the player can take one or both hands. Their notes are muted from
//! playback and judged against what the player strikes. In wait mode the song
//! stops at each of the player's chords until every key of it has been struck.

use crate::midi::{Event, EventKind, Hand, Song};
use crate::sfizz::Synth;
use std::sync::Arc;

/// Striking within this many real seconds of a note is perfect...
const PERFECT: f64 = 0.07;
/// ...within this many still counts as a hit.
const GOOD: f64 = 0.18;
/// In wait mode, how early (real seconds) a key may be struck for the coming chord.
const EARLY: f64 = 0.35;
/// Notes this close together form one chord to wait for.
const CHORD: f64 = 0.04;

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Practice {
    pub left: bool,
    pub right: bool,
    /// Stop at each chord until it is played.
    pub wait: bool,
}

impl Practice {
    fn takes(&self, hand: Hand) -> bool {
        match hand {
            Hand::Left => self.left,
            Hand::Right => self.right,
        }
    }
    fn active(&self) -> bool {
        self.left || self.right
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Judgement {
    Perfect,
    Good,
    /// A key that wasn't asked for.
    Wrong,
    /// A note that went by without being played.
    Missed,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Score {
    pub perfect: u32,
    pub good: u32,
    pub wrong: u32,
    pub missed: u32,
    pub streak: u32,
    pub best_streak: u32,
    /// The latest judgement and its key; `count` goes up with each one.
    pub last: Option<(Judgement, u8)>,
    pub count: u32,
}

impl Score {
    fn record(&mut self, j: Judgement, key: u8) {
        match j {
            Judgement::Perfect => self.perfect += 1,
            Judgement::Good => self.good += 1,
            Judgement::Wrong => self.wrong += 1,
            Judgement::Missed => self.missed += 1,
        }
        if matches!(j, Judgement::Perfect | Judgement::Good) {
            self.streak += 1;
            self.best_streak = self.best_streak.max(self.streak);
        } else {
            self.streak = 0;
        }
        self.last = Some((j, key));
        self.count = self.count.wrapping_add(1);
    }
}

struct Gate {
    time: f64,
    /// Indexes into `expected`.
    notes: Vec<usize>,
}

pub struct Sequencer {
    song: Option<Arc<Song>>,
    /// Next event to dispatch.
    index: usize,
    /// Song position in seconds (song time, so tempo changes don't move it).
    position: f64,
    playing: bool,
    /// Playback rate: 1.0 is the written tempo.
    speed: f64,
    sample_rate: f64,
    /// Keys the song is holding down right now, for clean pauses.
    held: [bool; 128],
    finished: bool,

    practice: Practice,
    /// The player's notes: (start, key), sorted by start.
    expected: Vec<(f64, u8)>,
    matched: Vec<bool>,
    gates: Vec<Gate>,
    gate: usize,
    /// First expected note that could still be missed.
    miss_cursor: usize,
    waiting: bool,
    score: Score,
    looping: Option<(f64, f64)>,
}

impl Sequencer {
    pub fn new(sample_rate: f64) -> Self {
        Sequencer {
            song: None,
            index: 0,
            position: 0.0,
            playing: false,
            speed: 1.0,
            sample_rate,
            held: [false; 128],
            finished: false,
            practice: Practice::default(),
            expected: Vec::new(),
            matched: Vec::new(),
            gates: Vec::new(),
            gate: 0,
            miss_cursor: 0,
            waiting: false,
            score: Score::default(),
            looping: None,
        }
    }

    /// Replaces the song and returns the old one so the caller can drop it off the audio thread.
    pub fn set_song(&mut self, synth: Option<&mut Synth>, song: Option<Arc<Song>>) -> Option<Arc<Song>> {
        if let Some(s) = synth {
            self.release_all(s);
            s.all_sound_off();
        }
        self.held = [false; 128];
        self.index = 0;
        self.position = 0.0;
        self.playing = false;
        self.finished = false;
        self.looping = None;
        let old = std::mem::replace(&mut self.song, song);
        self.rebuild_practice();
        self.score = Score::default();
        old
    }

    pub fn position(&self) -> f64 {
        self.position
    }
    pub fn playing(&self) -> bool {
        self.playing
    }
    pub fn finished(&self) -> bool {
        self.finished
    }
    pub fn speed(&self) -> f64 {
        self.speed
    }
    pub fn waiting(&self) -> bool {
        self.waiting && self.playing
    }
    pub fn score(&self) -> &Score {
        &self.score
    }
    pub fn practice(&self) -> Practice {
        self.practice
    }
    pub fn duration(&self) -> f64 {
        self.song.as_ref().map(|s| s.duration).unwrap_or(0.0)
    }

    pub fn set_speed(&mut self, speed: f64) {
        self.speed = speed.clamp(0.1, 4.0);
    }

    /// Changes which hands the player takes. Clears the score.
    pub fn set_practice(&mut self, synth: Option<&mut Synth>, practice: Practice) {
        if let Some(s) = synth {
            // Notes the song was sounding for a hand the player now takes would hang.
            self.release_all(s);
            if self.playing {
                self.restore_pedals(s, 0);
            }
        }
        self.practice = practice;
        self.rebuild_practice();
        self.score = Score::default();
    }

    pub fn reset_score(&mut self) {
        self.score = Score::default();
    }

    /// Plays [a, b) over and over; `None` stops looping.
    pub fn set_loop(&mut self, range: Option<(f64, f64)>) {
        self.looping = range.filter(|(a, b)| b - a >= 0.25);
    }

    fn rebuild_practice(&mut self) {
        self.expected.clear();
        self.gates.clear();
        if let Some(song) = self.song.as_ref() {
            if self.practice.active() {
                self.expected = song.notes.iter().filter(|n| self.practice.takes(n.hand)).map(|n| (n.start, n.key)).collect();
                for (i, &(t, _)) in self.expected.iter().enumerate() {
                    match self.gates.last_mut() {
                        Some(g) if t - g.time < CHORD => g.notes.push(i),
                        _ => self.gates.push(Gate { time: t, notes: vec![i] }),
                    }
                }
            }
        }
        self.matched = vec![false; self.expected.len()];
        self.sync_practice_cursors();
    }

    /// Points the practice cursors at the current position (after a seek or loop).
    fn sync_practice_cursors(&mut self) {
        let p = self.position;
        self.gate = self.gates.partition_point(|g| g.time < p - 1e-6);
        self.miss_cursor = self.expected.partition_point(|e| e.0 < p - 1e-6);
        for m in &mut self.matched[self.miss_cursor..] {
            *m = false;
        }
        self.waiting = false;
    }

    pub fn play(&mut self, synth: Option<&mut Synth>) {
        if self.song.is_none() {
            return;
        }
        if self.finished {
            if let Some(s) = synth {
                self.seek(s, 0.0);
            } else {
                self.position = 0.0;
                self.index = 0;
                self.sync_practice_cursors();
            }
        } else if let Some(s) = synth {
            // Restore the pedal state a pause released.
            self.restore_pedals(s, 0);
        }
        self.finished = false;
        self.playing = true;
    }

    pub fn pause(&mut self, synth: Option<&mut Synth>) {
        self.playing = false;
        if let Some(s) = synth {
            self.release_all(s);
        }
    }

    pub fn seek(&mut self, synth: &mut Synth, seconds: f64) {
        let Some(song) = self.song.clone() else { return };
        self.release_all(synth);
        synth.all_sound_off();
        // Negative positions give a lead-in: notes fall into view before the first one sounds.
        self.position = seconds.clamp(-10.0, song.duration);
        self.index = song.events.partition_point(|e| e.time < self.position);
        self.finished = false;
        self.sync_practice_cursors();
        if self.playing {
            self.restore_pedals(synth, 0);
        }
    }

    /// The player struck a key. Returns how it was judged, if practice is on.
    pub fn user_note_on(&mut self, key: u8) -> Option<Judgement> {
        if !self.practice.active() || self.song.is_none() {
            return None;
        }
        let p = self.position;
        let j = if self.practice.wait {
            // Any unplayed key of the coming chord, struck close enough to it.
            let found = self.gates.get(self.gate).filter(|g| g.time - p <= EARLY * self.speed).and_then(|g| {
                g.notes.iter().copied().find(|&i| !self.matched[i] && self.expected[i].1 == key).map(|i| (i, g.time))
            });
            match found {
                Some((i, t)) => {
                    self.matched[i] = true;
                    Some(if self.waiting || (t - p).abs() <= PERFECT * self.speed { Judgement::Perfect } else { Judgement::Good })
                }
                None => Some(Judgement::Wrong),
            }
        } else {
            // The nearest unplayed note of this key inside the timing window.
            let win = GOOD * self.speed;
            let lo = self.expected.partition_point(|e| e.0 < p - win);
            let best = self.expected[lo..]
                .iter()
                .enumerate()
                .take_while(|(_, e)| e.0 <= p + win)
                .filter(|(i, e)| e.1 == key && !self.matched[lo + i])
                .min_by(|a, b| (a.1 .0 - p).abs().total_cmp(&(b.1 .0 - p).abs()))
                .map(|(i, e)| (lo + i, e.0));
            match best {
                Some((i, t)) => {
                    self.matched[i] = true;
                    Some(if (t - p).abs() <= PERFECT * self.speed { Judgement::Perfect } else { Judgement::Good })
                }
                None => Some(Judgement::Wrong),
            }
        };
        if let Some(j) = j {
            self.score.record(j, key);
        }
        j
    }

    /// True when every note of the coming chord has been struck.
    fn gate_done(&self) -> bool {
        self.gates.get(self.gate).map(|g| g.notes.iter().all(|&i| self.matched[i])).unwrap_or(true)
    }

    /// Dispatches every event that falls inside the next `frames` frames.
    /// Call before `Synth::render(frames)`.
    pub fn process(&mut self, synth: &mut Synth, frames: usize) {
        if !self.playing {
            return;
        }
        let Some(song) = self.song.clone() else { return };
        if let Some((a, b)) = self.looping {
            if self.position >= b {
                self.seek(synth, a);
            }
        }
        let span = frames as f64 / self.sample_rate * self.speed;
        let mut end = self.position + span;
        if let Some((_, b)) = self.looping {
            if self.position < b {
                end = end.min(b);
            }
        }

        // Wait mode: don't pass a chord the player hasn't played yet.
        if self.practice.wait && self.practice.active() {
            while self.gate < self.gates.len() && self.gates[self.gate].time < end && self.gate_done() {
                self.gate += 1;
            }
            self.waiting = false;
            if let Some(g) = self.gates.get(self.gate) {
                if g.time < end {
                    end = g.time.max(self.position);
                    self.waiting = true;
                }
            }
        }

        let events = &song.events;
        while self.index < events.len() && events[self.index].time < end {
            let ev = events[self.index];
            let offset = ((ev.time - self.position) / self.speed * self.sample_rate).max(0.0) as usize;
            let muted = ev.hand.map(|h| self.practice.takes(h)).unwrap_or(false);
            if !muted {
                Self::dispatch(&mut self.held, synth, offset.min(frames.saturating_sub(1)), ev);
            }
            self.index += 1;
        }
        self.position = end;

        // Notes the player let go by.
        if self.practice.active() && !self.practice.wait {
            let late = GOOD * self.speed;
            while self.miss_cursor < self.expected.len() && self.expected[self.miss_cursor].0 + late < self.position {
                if !self.matched[self.miss_cursor] {
                    let key = self.expected[self.miss_cursor].1;
                    self.score.record(Judgement::Missed, key);
                }
                self.miss_cursor += 1;
            }
        }

        if self.index >= events.len() && self.position >= song.duration && !self.waiting {
            if let Some((a, _)) = self.looping {
                self.seek(synth, a);
            } else {
                self.position = song.duration;
                self.playing = false;
                self.finished = true;
            }
        }
    }

    fn dispatch(held: &mut [bool; 128], synth: &mut Synth, delay: usize, ev: Event) {
        match ev.kind {
            EventKind::NoteOn { key, velocity } => {
                held[key as usize] = true;
                synth.note_on(delay, key, velocity);
            }
            EventKind::NoteOff { key } => {
                held[key as usize] = false;
                synth.note_off(delay, key, 0);
            }
            EventKind::Control { cc, value } => synth.cc(delay, cc, value),
        }
    }

    fn release_all(&mut self, synth: &mut Synth) {
        for k in 0..128u8 {
            if self.held[k as usize] {
                synth.note_off(0, k, 0);
                self.held[k as usize] = false;
            }
        }
        for cc in [64u8, 66, 67] {
            synth.cc(0, cc, 0);
        }
    }

    /// Re-sends the last value of each pedal before the current position.
    fn restore_pedals(&mut self, synth: &mut Synth, delay: usize) {
        let Some(song) = self.song.as_ref() else { return };
        for cc in [64u8, 66, 67] {
            let last = song.events[..self.index].iter().rev().find_map(|e| match e.kind {
                EventKind::Control { cc: c, value } if c == cc => Some(value),
                _ => None,
            });
            if let Some(v) = last {
                synth.cc(delay, cc, v);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::midi::{Note, TrackInfo};

    /// Two right-hand notes at 1 s and 2 s, one left-hand note at 1 s.
    fn song() -> Arc<Song> {
        let n = |key, start, hand| Note { key, start, dur: 0.5, velocity: 80, track: 0, channel: 0, hand };
        let notes = vec![n(48, 1.0, Hand::Left), n(72, 1.0, Hand::Right), n(74, 2.0, Hand::Right)];
        let mut events = Vec::new();
        for x in &notes {
            events.push(Event { time: x.start, kind: EventKind::NoteOn { key: x.key, velocity: 80 }, hand: Some(x.hand) });
            events.push(Event { time: x.start + x.dur, kind: EventKind::NoteOff { key: x.key }, hand: Some(x.hand) });
        }
        events.sort_by(|a, b| a.time.total_cmp(&b.time));
        Arc::new(Song { title: "t".into(), subtitle: None, duration: 2.5, events, notes, tracks: Vec::<TrackInfo>::new(), bpm: 120.0 })
    }

    fn run(seq: &mut Sequencer, synth: &mut Synth, seconds: f64) {
        let blocks = (seconds * 48000.0 / 480.0) as usize;
        for _ in 0..blocks {
            seq.process(synth, 480);
            synth.render(480);
        }
    }

    #[test]
    fn wait_mode_holds_until_the_chord_is_played() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song()));
        seq.set_practice(None, Practice { left: false, right: true, wait: true });
        seq.play(None);
        run(&mut seq, &mut synth, 3.0);
        assert!(seq.waiting(), "should be waiting at the first chord");
        assert!((seq.position() - 1.0).abs() < 1e-9, "held at 1 s, got {}", seq.position());
        assert_eq!(seq.user_note_on(60), Some(Judgement::Wrong));
        assert_eq!(seq.user_note_on(72), Some(Judgement::Perfect));
        run(&mut seq, &mut synth, 0.5);
        assert!(!seq.waiting());
        assert!(seq.position() > 1.4 && seq.position() < 2.0);
        run(&mut seq, &mut synth, 2.0);
        assert!((seq.position() - 2.0).abs() < 1e-9, "held at 2 s");
        seq.user_note_on(74);
        run(&mut seq, &mut synth, 1.0);
        assert!(seq.finished());
        assert_eq!(seq.score().perfect, 2);
        assert_eq!(seq.score().wrong, 1);
    }

    #[test]
    fn play_along_judges_timing_and_misses() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song()));
        seq.set_practice(None, Practice { left: false, right: true, wait: false });
        seq.play(None);
        run(&mut seq, &mut synth, 1.0 + 0.1); // 100 ms late: good
        assert_eq!(seq.user_note_on(72), Some(Judgement::Good));
        run(&mut seq, &mut synth, 1.5); // let the note at 2 s go by
        assert!(seq.finished());
        let s = seq.score();
        assert_eq!((s.perfect, s.good, s.missed, s.wrong), (0, 1, 1, 0));
    }

    #[test]
    fn loop_returns_to_a() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song()));
        seq.set_loop(Some((0.5, 1.5)));
        seq.seek(&mut synth, 0.5);
        seq.play(None);
        run(&mut seq, &mut synth, 1.7);
        assert!(seq.position() >= 0.5 && seq.position() < 1.5, "position {}", seq.position());
        assert!(!seq.finished());
    }
}
