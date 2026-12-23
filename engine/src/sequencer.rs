//! Plays a `Song` into a `Synth` block by block, sample-accurately.
//! Used by the live audio thread and by the offline renderer alike.
//!
//! Practice: the player can take one or both hands. Their notes are muted from
//! playback and judged against what the player strikes. In wait mode the song
//! stops at each of the player's chords until every key of it has been struck.

use crate::midi::{Event, EventKind, Hand, PracticeNotes, Song, MAX_RING, PEDALS};
use crate::sfizz::Synth;
use std::sync::Arc;

/// Striking within this many real seconds of a note is perfect...
const PERFECT: f64 = 0.07;
/// ...within this many still counts as a hit.
const GOOD: f64 = 0.18;
/// In wait mode, how early (real seconds) a key may be struck for the coming chord.
const EARLY: f64 = 0.35;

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
    /// Which of the song's prepared note sets this choice uses.
    fn set(&self) -> Option<usize> {
        match (self.left, self.right) {
            (true, false) => Some(0),
            (false, true) => Some(1),
            (true, true) => Some(2),
            (false, false) => None,
        }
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
    /// How many of the song's notes hold each key right now: two voices can share one, and it only
    /// goes up when both are done.
    held: [u32; 128],
    /// Notes that began before this place aren't in `held`: a jump or a pause let go of them.
    since: f64,
    /// The song is over, and its pedal still holds the last notes for this many seconds.
    ring: f64,
    finished: bool,

    practice: Practice,
    /// Which of the song's prepared note sets practice uses (see `Practice::set`).
    set: Option<usize>,
    /// One flag per expected note: struck yet? Sized for the whole song when it arrives,
    /// so changing hands never allocates on the audio thread.
    matched: Vec<bool>,
    gate: usize,
    /// First expected note that could still be missed.
    miss_cursor: usize,
    waiting: bool,
    score: Score,
    looping: Option<(f64, f64)>,
    /// Notes at the loop's start that were struck just before the jump back to it.
    ahead: [Option<usize>; 8],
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
            held: [0; 128],
            since: f64::NEG_INFINITY,
            ring: 0.0,
            finished: false,
            practice: Practice::default(),
            set: None,
            matched: Vec::new(),
            gate: 0,
            miss_cursor: 0,
            waiting: false,
            score: Score::default(),
            looping: None,
            ahead: [None; 8],
        }
    }

    /// Replaces the song and returns the old one so the caller can drop it off the audio thread.
    pub fn set_song(&mut self, synth: Option<&mut Synth>, song: Option<Arc<Song>>) -> Option<Arc<Song>> {
        if let Some(s) = synth {
            self.release_all(s);
            s.all_sound_off();
        }
        self.held = [0; 128];
        self.since = f64::NEG_INFINITY;
        self.ring = 0.0;
        self.index = 0;
        self.position = 0.0;
        self.playing = false;
        self.finished = false;
        self.looping = None;
        let old = std::mem::replace(&mut self.song, song);
        // The one allocation a new song needs; playback is stopped while it happens.
        let notes = self.song.as_ref().map(|s| s.notes.len()).unwrap_or(0);
        if self.matched.len() != notes {
            self.matched = vec![false; notes];
        }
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

    /// For a new output device: positions are in seconds, so only the frame maths changes.
    pub fn set_sample_rate(&mut self, sample_rate: f64) {
        self.sample_rate = sample_rate;
    }

    pub fn set_speed(&mut self, speed: f64) {
        self.speed = speed.clamp(0.1, 4.0);
    }

    /// Changes which hands the player takes. Clears the score, if it is a change.
    pub fn set_practice(&mut self, synth: Option<&mut Synth>, practice: Practice) {
        if practice == self.practice {
            return;
        }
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
        self.ahead = [None; 8];
    }

    /// Points practice at the song's prepared notes for the current hands. Never allocates.
    fn rebuild_practice(&mut self) {
        self.set = if self.song.is_some() { self.practice.set() } else { None };
        self.matched.iter_mut().for_each(|m| *m = false);
        self.sync_practice_cursors();
    }

    /// The notes practice is judging (empty when practice is off).
    fn notes(song: Option<&Song>, set: Option<usize>) -> &PracticeNotes {
        static NONE: PracticeNotes = PracticeNotes { expected: Vec::new(), gates: Vec::new() };
        match (song, set) {
            (Some(s), Some(i)) => &s.index.practice[i],
            _ => &NONE,
        }
    }

    /// Points the practice cursors at the current position (after a seek or loop).
    fn sync_practice_cursors(&mut self) {
        let p = self.position;
        let pn = Self::notes(self.song.as_deref(), self.set);
        self.gate = pn.gates.partition_point(|g| g.0 < p - 1e-6);
        self.miss_cursor = pn.expected.partition_point(|e| e.0 < p - 1e-6);
        let end = pn.expected.len().min(self.matched.len());
        for m in &mut self.matched[self.miss_cursor.min(end)..end] {
            *m = false;
        }
        self.waiting = false;
        self.ahead = [None; 8];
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
                self.since = 0.0;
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

    /// Moves to `seconds`, cutting everything that sounds (a jump, so no tails).
    pub fn seek(&mut self, synth: &mut Synth, seconds: f64) {
        self.seek_with(Some(synth), seconds, true);
    }

    /// Moves without a piano loaded yet: the position still changes, ready for when one is.
    pub fn seek_silent(&mut self, seconds: f64) {
        self.seek_with(None, seconds, true);
    }

    /// `cut`: stop every voice at once. A loop's wrap only releases the song's notes,
    /// so their tails ring on naturally instead of clicking off.
    fn seek_with(&mut self, synth: Option<&mut Synth>, seconds: f64, cut: bool) {
        let Some(song) = self.song.clone() else { return };
        // Negative positions give a lead-in: notes fall into view before the first one sounds.
        self.position = seconds.clamp(-10.0, song.duration);
        self.index = song.events.partition_point(|e| e.time < self.position);
        self.since = self.position;
        self.finished = false;
        self.sync_practice_cursors();
        if let Some(synth) = synth {
            self.release_all(synth);
            if cut {
                synth.all_sound_off();
            }
            if self.playing {
                self.restore_pedals(synth, 0);
            }
        }
    }

    /// The player struck a key. Returns how it was judged, if practice is on.
    pub fn user_note_on(&mut self, key: u8) -> Option<Judgement> {
        // Noodling while paused isn't judged.
        if !self.practice.active() || self.song.is_none() || !self.playing {
            return None;
        }
        let p = self.position;
        let song = self.song.clone();
        let pn = Self::notes(song.as_deref(), self.set);
        let j = if self.practice.wait {
            // Any unplayed key of the coming chord, struck close enough to it.
            let found = pn.gates.get(self.gate).filter(|g| g.0 - p <= EARLY * self.speed).and_then(|&(t, first, end)| {
                (first..end).find(|&i| !self.matched[i] && pn.expected[i].1 == key).map(|i| (i, t))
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
            let lo = pn.expected.partition_point(|e| e.0 < p - win);
            let best = pn.expected[lo..]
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
                // Just before a loop jumps back, the note may be one of its first.
                None => match self.struck_ahead(&song, key) {
                    Some(off) => Some(if off <= PERFECT * self.speed { Judgement::Perfect } else { Judgement::Good }),
                    None => Some(Judgement::Wrong),
                },
            }
        };
        if let Some(j) = j {
            self.score.record(j, key);
        }
        j
    }

    /// Takes `key` for a note at the loop's start, if the jump back to it is close enough. How early it was struck.
    fn struck_ahead(&mut self, song: &Option<Arc<Song>>, key: u8) -> Option<f64> {
        let (a, b) = self.looping?;
        let left = b.min(self.duration()) - self.position;
        let pn = Self::notes(song.as_deref(), self.set);
        let lo = pn.expected.partition_point(|e| e.0 < a - 1e-6);
        let (i, off) = pn.expected[lo..]
            .iter()
            .enumerate()
            .map(|(i, e)| (lo + i, e.1, left + e.0 - a))
            .take_while(|n| left >= 0.0 && n.2 <= GOOD * self.speed)
            .find(|n| n.1 == key && !self.ahead.contains(&Some(n.0)))
            .map(|n| (n.0, n.2))?;
        *self.ahead.iter_mut().find(|x| x.is_none())? = Some(i);
        Some(off)
    }

    /// Jumps back to the loop's start.
    fn wrap(&mut self, synth: &mut Synth, a: f64) {
        let ahead = self.ahead;
        self.seek_with(Some(synth), a, false);
        for i in ahead.into_iter().flatten() {
            if let Some(m) = self.matched.get_mut(i) {
                *m = true;
            }
        }
    }

    /// True when every note of the coming chord has been struck.
    fn gate_done(&self, pn: &PracticeNotes) -> bool {
        pn.gates.get(self.gate).map(|&(_, first, end)| self.matched[first..end].iter().all(|&m| m)).unwrap_or(true)
    }

    /// Dispatches every event that falls inside the next `frames` frames.
    /// Call before `Synth::render(frames)`.
    pub fn process(&mut self, synth: &mut Synth, frames: usize) {
        if !self.playing {
            if self.ring > 0.0 {
                self.ring -= frames as f64 / self.sample_rate;
                if self.ring <= 0.0 {
                    self.release_all(synth);
                }
            }
            return;
        }
        let Some(song) = self.song.clone() else { return };
        if let Some((a, b)) = self.looping {
            if self.position >= b {
                self.wrap(synth, a);
            }
        }
        let pn = Self::notes(Some(&song), self.set);
        let span = frames as f64 / self.sample_rate * self.speed;
        let mut end = self.position + span;
        if let Some((_, b)) = self.looping {
            if self.position < b {
                end = end.min(b);
            }
        }

        // Wait mode: don't pass a chord the player hasn't played yet.
        if self.practice.wait && self.practice.active() {
            while self.gate < pn.gates.len() && pn.gates[self.gate].0 < end && self.gate_done(pn) {
                self.gate += 1;
            }
            self.waiting = false;
            if let Some(g) = pn.gates.get(self.gate) {
                if g.0 < end {
                    end = g.0.max(self.position);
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
                Self::dispatch(&mut self.held, self.since, synth, offset.min(frames.saturating_sub(1)), ev);
            }
            self.index += 1;
        }
        self.position = end;

        // Notes the player let go by.
        if self.practice.active() && !self.practice.wait {
            let late = GOOD * self.speed;
            while self.miss_cursor < pn.expected.len() && pn.expected[self.miss_cursor].0 + late < self.position {
                if !self.matched[self.miss_cursor] {
                    let key = pn.expected[self.miss_cursor].1;
                    self.score.record(Judgement::Missed, key);
                }
                self.miss_cursor += 1;
            }
        }

        if self.index >= events.len() && self.position >= song.duration && !self.waiting {
            if let Some((a, _)) = self.looping {
                self.wrap(synth, a);
            } else {
                self.position = song.duration;
                self.playing = false;
                self.finished = true;
                // The last notes can still be played for a moment, but nobody will now.
                if self.practice.active() && !self.practice.wait {
                    for i in self.miss_cursor..pn.expected.len() {
                        if !self.matched[i] {
                            self.score.record(Judgement::Missed, pn.expected[i].1);
                        }
                    }
                    self.miss_cursor = pn.expected.len();
                }
                // The pedal may hold the last notes a little longer. Without an end it would
                // sustain whatever the player plays next.
                let ring = ((song.end - song.duration) / self.speed).min(MAX_RING);
                if ring > 0.0 {
                    self.ring = ring;
                } else {
                    self.release_all(synth);
                }
            }
        }
    }

    fn dispatch(held: &mut [u32; 128], since: f64, synth: &mut Synth, delay: usize, ev: Event) {
        match ev.kind {
            EventKind::NoteOn { key, velocity } => {
                held[key as usize] += 1;
                synth.note_on(delay, key, velocity);
            }
            EventKind::NoteOff { key } => {
                let n = &mut held[key as usize];
                if *n > 0 && ev.began >= since {
                    *n -= 1;
                    if *n == 0 {
                        synth.note_off(delay, key, 0);
                    }
                }
            }
            EventKind::Control { cc, value } => synth.cc(delay, cc, value),
        }
    }

    fn release_all(&mut self, synth: &mut Synth) {
        for k in 0..128u8 {
            if self.held[k as usize] > 0 {
                synth.note_off(0, k, 0);
                self.held[k as usize] = 0;
            }
        }
        self.since = self.position;
        for cc in [64u8, 66, 67] {
            synth.cc(0, cc, 0);
        }
        self.ring = 0.0;
    }

    /// Re-sends the last value of each pedal before the current position
    /// (a binary search in the song's pedal index, not a scan of its events).
    fn restore_pedals(&mut self, synth: &mut Synth, delay: usize) {
        let Some(song) = self.song.as_ref() else { return };
        for (cc, changes) in PEDALS.iter().zip(&song.index.pedals) {
            let n = changes.partition_point(|c| c.0 < self.index);
            if let Some(&(_, v)) = n.checked_sub(1).and_then(|i| changes.get(i)) {
                synth.cc(delay, *cc, v);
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
        song_of(vec![n(48, 1.0, Hand::Left), n(72, 1.0, Hand::Right), n(74, 2.0, Hand::Right)], None)
    }

    /// `pedal`: down from the start, up again at this time.
    fn song_of(notes: Vec<Note>, pedal: Option<f64>) -> Arc<Song> {
        let mut events = Vec::new();
        for x in &notes {
            events.push(Event { time: x.start, began: x.start, kind: EventKind::NoteOn { key: x.key, velocity: 80 }, hand: Some(x.hand) });
            events.push(Event { time: x.start + x.dur, began: x.start, kind: EventKind::NoteOff { key: x.key }, hand: Some(x.hand) });
        }
        if pedal.is_some() {
            events.push(Event { time: 0.0, began: 0.0, kind: EventKind::Control { cc: 64, value: 127 }, hand: None });
        }
        events.sort_by(|a, b| a.time.total_cmp(&b.time));
        let duration = notes.iter().map(|n| n.start + n.dur).fold(0.0, f64::max);
        let mut s = Song { title: "t".into(), subtitle: None, duration, end: pedal.unwrap_or(duration), events, notes, tracks: Vec::<TrackInfo>::new(), bpm: 120.0, index: Default::default() };
        s.prepare();
        Arc::new(s)
    }

    fn note(key: u8, start: f64, dur: f64) -> Note {
        Note { key, start, dur, velocity: 80, track: 0, channel: 0, hand: Hand::Right }
    }

    #[test]
    fn a_key_stays_down_until_both_its_notes_end() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song_of(vec![note(60, 0.0, 4.0), note(60, 1.0, 0.5)], None)));
        seq.play(None);
        run(&mut seq, &mut synth, 2.0);
        assert_eq!(seq.held[60], 1, "the long note still holds it");
        run(&mut seq, &mut synth, 2.1);
        assert!(seq.finished() && seq.held[60] == 0);
    }

    #[test]
    fn a_note_cut_by_a_jump_does_not_end_the_next_one() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song_of(vec![note(60, 0.0, 1.5), note(60, 1.0, 3.0)], None)));
        seq.seek(&mut synth, 0.5);
        seq.play(None);
        run(&mut seq, &mut synth, 1.5);
        assert_eq!(seq.held[60], 1, "only the note that never sounded has ended");
    }

    #[test]
    fn the_pedal_holds_the_last_note_after_the_end() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song_of(vec![note(60, 0.0, 0.5)], Some(3.0))));
        seq.play(None);
        run(&mut seq, &mut synth, 0.6);
        assert!(seq.finished() && !seq.playing() && seq.position() == 0.5);
        run(&mut seq, &mut synth, 2.3);
        assert!(seq.ring > 0.0, "still down at 2.9 s");
        run(&mut seq, &mut synth, 0.2);
        assert!(seq.ring <= 0.0, "up at 3 s");
        // Slowly it takes longer, but never more than 8 s.
        seq.set_speed(0.25);
        seq.seek(&mut synth, 0.4);
        seq.play(None);
        run(&mut seq, &mut synth, 0.5);
        assert!(seq.ring > 7.8 && seq.ring <= 8.0, "{}", seq.ring);
        // A pause lets go of it.
        seq.pause(Some(&mut synth));
        assert_eq!(seq.ring, 0.0);
    }

    #[test]
    fn the_same_hands_again_keep_the_score() {
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(None, Some(song()));
        let right = Practice { left: false, right: true, wait: false };
        seq.set_practice(None, right);
        seq.play(None);
        seq.user_note_on(60);
        seq.set_practice(None, right);
        assert_eq!(seq.score().wrong, 1);
        seq.set_practice(None, Practice::default());
        assert_eq!(seq.score().wrong, 0);
    }

    #[test]
    fn a_short_last_note_left_out_counts_as_missed() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song_of(vec![note(60, 0.0, 0.5), note(62, 0.5, 0.1)], None)));
        seq.set_practice(None, Practice { left: false, right: true, wait: false });
        seq.play(None);
        seq.user_note_on(60);
        run(&mut seq, &mut synth, 1.0);
        assert!(seq.finished());
        assert_eq!((seq.score().perfect, seq.score().missed), (1, 1));
    }

    #[test]
    fn a_loops_first_note_may_be_struck_just_before_it() {
        let mut synth = Synth::new(48000.0, 480);
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(Some(&mut synth), Some(song()));
        seq.set_practice(None, Practice { left: false, right: true, wait: false });
        seq.set_loop(Some((1.0, 1.9)));
        seq.seek(&mut synth, 1.5);
        seq.play(None);
        run(&mut seq, &mut synth, 0.35);
        assert_eq!(seq.user_note_on(72), Some(Judgement::Perfect));
        assert_eq!(seq.user_note_on(72), Some(Judgement::Wrong), "once only");
        run(&mut seq, &mut synth, 0.5);
        assert!(seq.position() > 1.3 && seq.position() < 1.5, "in the next round, {}", seq.position());
        assert_eq!((seq.score().perfect, seq.score().wrong, seq.score().missed), (1, 1, 0));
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
    fn keys_struck_while_paused_are_not_judged() {
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(None, Some(song()));
        seq.set_practice(None, Practice { left: false, right: true, wait: false });
        assert_eq!(seq.user_note_on(72), None);
        assert_eq!(seq.score().count, 0);
    }

    #[test]
    fn seeking_before_a_piano_loads_still_moves() {
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(None, Some(song()));
        seq.seek_silent(1.5);
        assert!((seq.position() - 1.5).abs() < 1e-9);
        seq.seek_silent(99.0);
        assert!((seq.position() - 2.5).abs() < 1e-9, "clamped to the end");
    }

    #[test]
    fn changing_hands_keeps_the_match_buffer() {
        let mut seq = Sequencer::new(48000.0);
        seq.set_song(None, Some(song()));
        let cap = seq.matched.capacity();
        for p in [Practice { left: true, right: false, wait: false }, Practice { left: true, right: true, wait: true }, Practice::default()] {
            seq.set_practice(None, p);
            assert_eq!(seq.matched.capacity(), cap, "no reallocation on the audio thread");
        }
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
