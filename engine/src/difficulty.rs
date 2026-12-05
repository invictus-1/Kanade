//! How hard a song is to play, from the things pianists and graded syllabi weigh:
//!
//! - **Speed**: how fast each hand must move (attacks per second), and how fast both
//!   hands are together.
//! - **Stretch**: how wide the hand must open for chords and octaves.
//! - **Leaps**: big jumps that must land quickly (stride bass, hand crossings).
//! - **Chords**: how many notes each hand presses at once.
//! - **Independence**: both hands busy with different rhythms.
//! - **Reading**: accidentals and chromatic writing.
//! - **Stamina**: how long the hands must keep it up.
//!
//! Each aspect gets a 0–1 rating; the overall score (0–10) blends their average with
//! the hardest aspect, because one brutal demand makes a piece hard on its own.
//! It is an estimate from the notes alone: it can't see fingering, voicing or
//! musical demands, and files without real hand parts are split at middle C.

use crate::midi::{Hand, Note};

/// Notes this close together in one hand are played as one chord.
const CHORD_WINDOW: f64 = 0.035;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Difficulty {
    /// 1 (beginner) to 5 (virtuoso).
    pub level: u8,
    /// 0 to 10.
    pub score: f64,
    pub speed: f64,
    pub stretch: f64,
    pub leaps: f64,
    pub chords: f64,
    pub independence: f64,
    pub reading: f64,
    pub stamina: f64,
    /// Fastest sustained attacks per second in one hand (90th percentile over 2 s windows).
    pub hand_speed: f64,
    /// Widest regular chord in semitones (95th percentile).
    pub span: u8,
    /// Quick leaps of 10+ semitones per minute.
    pub leaps_per_minute: f64,
    /// Start of the hardest 4-second passage, in seconds.
    pub hardest_at: f64,
}

#[derive(Clone, Copy)]
struct Onset {
    t: f64,
    lo: u8,
    hi: u8,
    n: u8,
}

impl Onset {
    fn centre(&self) -> f64 {
        (self.lo as f64 + self.hi as f64) / 2.0
    }
    fn span(&self) -> u8 {
        self.hi - self.lo
    }
}

fn onsets(notes: &[&Note]) -> Vec<Onset> {
    let mut out: Vec<Onset> = Vec::new();
    for n in notes {
        match out.last_mut() {
            Some(o) if n.start - o.t < CHORD_WINDOW => {
                o.lo = o.lo.min(n.key);
                o.hi = o.hi.max(n.key);
                // Saturates: "black MIDI" files stack hundreds of notes in one instant.
                o.n = o.n.saturating_add(1);
            }
            _ => out.push(Onset { t: n.start, lo: n.key, hi: n.key, n: 1 }),
        }
    }
    out
}

fn clamp01(x: f64) -> f64 {
    x.clamp(0.0, 1.0)
}

fn ramp(x: f64, from: f64, to: f64) -> f64 {
    clamp01((x - from) / (to - from))
}

fn percentile(mut v: Vec<f64>, p: f64) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.total_cmp(b));
    v[((v.len() - 1) as f64 * p).round() as usize]
}

/// Attacks per second in the `window` seconds starting at each onset.
fn local_rates(o: &[Onset], window: f64) -> Vec<f64> {
    let mut j = 0;
    let mut out = Vec::with_capacity(o.len());
    for i in 0..o.len() {
        while j < o.len() && o[j].t < o[i].t + window {
            j += 1;
        }
        out.push((j - i) as f64 / window);
    }
    out
}

/// A jump the hand can't cover from where it is: the two positions together
/// span more than a hand (about a 10th), and they must follow quickly.
fn is_leap(a: &Onset, b: &Onset) -> bool {
    let reach = a.hi.max(b.hi) - a.lo.min(b.lo);
    reach > 15 && (b.centre() - a.centre()).abs() >= 7.0 && b.t - a.t < 0.3
}

fn is_black(key: u8) -> bool {
    matches!(key % 12, 1 | 3 | 6 | 8 | 10)
}

pub fn analyse(notes: &[Note], duration: f64) -> Difficulty {
    if notes.is_empty() {
        return Difficulty { level: 1, ..Default::default() };
    }
    let duration = duration.max(1.0);
    let hand_notes = |h: Hand| -> Vec<&Note> { notes.iter().filter(|n| n.hand == h).collect() };
    let (left, right) = (onsets(&hand_notes(Hand::Left)), onsets(&hand_notes(Hand::Right)));
    let hands = [&left, &right];
    let total_onsets: usize = hands.iter().map(|o| o.len()).sum();

    // Speed: the fastest hand's sustained rate, plus some credit for the other hand
    // keeping up at the same time, plus raw notes per second for thick fast writing.
    let rate = |o: &Vec<Onset>| percentile(local_rates(o, 2.0), 0.9);
    let (rl, rr) = (rate(&left), rate(&right));
    let hand_speed = rl.max(rr);
    let both = hand_speed + 0.5 * rl.min(rr);
    let all: Vec<&Note> = notes.iter().collect();
    let note_rate = percentile(local_rates(&onsets_by_note(&all), 2.0), 0.9);
    let speed = ramp(both, 3.0, 17.0).max(ramp(note_rate, 5.0, 28.0));

    // Stretch: the 95th-percentile chord width and how often octaves or wider come up.
    // Wider than a 10th can't be one hand's chord: it's two hands in one part or
    // a rolled chord, so it says nothing about stretch.
    let spans: Vec<f64> = hands.iter().flat_map(|o| o.iter().filter(|x| x.n > 1 && x.span() <= 16).map(|x| x.span() as f64)).collect();
    let chord_count = spans.len().max(1) as f64;
    let span = percentile(spans.clone(), 0.95);
    let wide = spans.iter().filter(|&&s| s >= 12.0).count() as f64 / chord_count;
    let stretch = if spans.is_empty() { 0.0 } else { 0.6 * ramp(span, 9.0, 15.0) + 0.4 * ramp(wide, 0.0, 0.5) };

    // Leaps: quick jumps within a hand, per minute.
    let leap_count: usize = hands.iter().map(|o| o.windows(2).filter(|w| is_leap(&w[0], &w[1])).count()).sum();
    let leaps_per_minute = leap_count as f64 / (duration / 60.0);
    let leaps = ramp(leaps_per_minute, 3.0, 80.0);

    // Chords: notes per attack, and how much of the piece is 4+ note chords in one hand.
    let mean_n = notes.len() as f64 / total_onsets.max(1) as f64;
    let thick = hands.iter().flat_map(|o| o.iter()).filter(|x| x.n >= 4).count() as f64 / total_onsets.max(1) as f64;
    let chords = 0.6 * ramp(mean_n, 1.1, 2.6) + 0.4 * ramp(thick, 0.0, 0.3);

    // Independence: one hand strikes while the other is in the middle of its own
    // figure, out of step with it. Hands taking turns or striking together are easy.
    let mut apart = 0usize;
    for (a, b) in [(&right, &left), (&left, &right)] {
        let mut j = 0;
        for x in a.iter() {
            while j < b.len() && b[j].t < x.t - 0.25 {
                j += 1;
            }
            let (mut before, mut after, mut with) = (false, false, false);
            for y in b[j..].iter().take_while(|y| y.t <= x.t + 0.25) {
                let d = y.t - x.t;
                before |= d < -0.04;
                after |= d > 0.04;
                with |= d.abs() <= 0.04;
            }
            if before && after && !with {
                apart += 1;
            }
        }
    }
    let independence = ramp(apart as f64 / total_onsets.max(1) as f64, 0.03, 0.4);

    // Reading: accidentals, and how many of the 12 pitch classes are in real use.
    let black = notes.iter().filter(|n| is_black(n.key)).count() as f64 / notes.len() as f64;
    let mut pcs = [0usize; 12];
    notes.iter().for_each(|n| pcs[(n.key % 12) as usize] += 1);
    let used = pcs.iter().filter(|&&c| c as f64 >= notes.len() as f64 * 0.025).count() as f64;
    let reading = 0.4 * ramp(black, 0.2, 0.6) + 0.6 * ramp(used, 8.0, 12.0);

    // Stamina: total attacks to sustain, on a log scale (300 easy, 4000 a recital piece).
    let stamina = clamp01((total_onsets as f64 / 300.0).ln().max(0.0) / (4000.0f64 / 300.0).ln());

    let parts = [(speed, 0.32), (stretch, 0.15), (leaps, 0.14), (chords, 0.10), (independence, 0.12), (reading, 0.07), (stamina, 0.10)];
    let mean: f64 = parts.iter().map(|(v, w)| v * w).sum::<f64>() / parts.iter().map(|(_, w)| w).sum::<f64>();
    let mut sorted: Vec<f64> = parts.iter().map(|(v, _)| *v).collect();
    sorted.sort_by(|a, b| b.total_cmp(a));
    let peak = (sorted[0] + sorted[1]) / 2.0;
    let score = 10.0 * (0.7 * mean + 0.3 * peak);
    let level = match score {
        // Cut-offs checked against known pieces: Bach's C major Prelude and River Flows
        // in You land at 2, Moonlight Sonata's 3rd movement and Liszt's Erlkönig at 5.
        x if x < 2.5 => 1,
        x if x < 3.7 => 2,
        x if x < 5.1 => 3,
        x if x < 6.6 => 4,
        _ => 5,
    };

    Difficulty {
        level,
        score: (score * 10.0).round() / 10.0,
        speed,
        stretch,
        leaps,
        chords,
        independence,
        reading,
        stamina,
        hand_speed: (hand_speed * 10.0).round() / 10.0,
        span: span as u8,
        leaps_per_minute: leaps_per_minute.round(),
        hardest_at: hardest_passage(&left, &right),
    }
}

fn onsets_by_note(notes: &[&Note]) -> Vec<Onset> {
    notes.iter().map(|n| Onset { t: n.start, lo: n.key, hi: n.key, n: 1 }).collect()
}

/// Running totals over one hand's onsets, so any window's score is a few subtractions.
struct Totals {
    t: Vec<f64>,
    /// notes[i]: notes in onsets 0..i (and the same for `wide`).
    notes: Vec<f64>,
    wide: Vec<f64>,
    /// leaps[i]: leaps between consecutive onsets (j, j+1) with j < i.
    leaps: Vec<f64>,
}

impl Totals {
    fn new(o: &[Onset]) -> Self {
        let mut t = Vec::with_capacity(o.len());
        let (mut notes, mut wide, mut leaps) = (vec![0.0], vec![0.0], vec![0.0]);
        for (i, x) in o.iter().enumerate() {
            t.push(x.t);
            notes.push(notes[i] + x.n as f64);
            wide.push(wide[i] + if x.span() >= 12 { 1.0 } else { 0.0 });
            leaps.push(leaps[i] + if o.get(i + 1).is_some_and(|y| is_leap(x, y)) { 1.0 } else { 0.0 });
        }
        Totals { t, notes, wide, leaps }
    }

    /// The window [from, to): onsets, notes, leaps inside it, wide chords.
    fn score(&self, from: f64, to: f64) -> f64 {
        let lo = self.t.partition_point(|&x| x < from);
        let hi = self.t.partition_point(|&x| x < to);
        if hi <= lo {
            return 0.0;
        }
        let leaps = self.leaps[hi - 1] - self.leaps[lo];
        (hi - lo) as f64 + 0.35 * (self.notes[hi] - self.notes[lo]) + 2.0 * leaps + 0.5 * (self.wide[hi] - self.wide[lo])
    }
}

/// The 4-second window (on a 1-second grid) with the most demanding writing.
/// Each window costs two binary searches, so even very long songs are quick.
fn hardest_passage(left: &[Onset], right: &[Onset]) -> f64 {
    let end = left.iter().chain(right).map(|o| o.t).fold(0.0, f64::max);
    if !end.is_finite() {
        return 0.0;
    }
    let hands = [Totals::new(left), Totals::new(right)];
    let mut best = (f64::MIN, 0.0);
    let mut t = 0.0;
    while t <= end {
        let s: f64 = hands.iter().map(|h| h.score(t, t + 4.0)).sum();
        if s > best.0 {
            best = (s, t);
        }
        t += 1.0;
    }
    best.1
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The original window-by-window version, kept to check the fast one against.
    fn hardest_passage_slow(left: &[Onset], right: &[Onset]) -> f64 {
        let end = left.iter().chain(right).map(|o| o.t).fold(0.0, f64::max);
        let mut best = (f64::MIN, 0.0);
        let mut t = 0.0;
        while t <= end {
            let mut s = 0.0;
            for o in [left, right] {
                let w: Vec<&Onset> = o.iter().filter(|x| x.t >= t && x.t < t + 4.0).collect();
                let notes: f64 = w.iter().map(|x| x.n as f64).sum();
                let leaps = w.windows(2).filter(|p| is_leap(p[0], p[1])).count() as f64;
                let wide = w.iter().filter(|x| x.span() >= 12).count() as f64;
                s += w.len() as f64 + 0.35 * notes + 2.0 * leaps + 0.5 * wide;
            }
            if s > best.0 {
                best = (s, t);
            }
            t += 1.0;
        }
        best.1
    }

    /// Deterministic pseudo-random onsets (xorshift), sorted by time.
    fn hand(seed: u64, count: usize) -> Vec<Onset> {
        let mut x = seed;
        let mut next = move || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x
        };
        let mut t = 0.0;
        (0..count)
            .map(|_| {
                t += (next() % 400) as f64 / 1000.0;
                let lo = 30 + (next() % 50) as u8;
                Onset { t, lo, hi: lo + (next() % 18) as u8, n: 1 + (next() % 5) as u8 }
            })
            .collect()
    }

    #[test]
    fn fast_hardest_passage_matches_the_original() {
        for seed in 1..40u64 {
            let (l, r) = (hand(seed, 300), hand(seed * 7919, 500));
            assert_eq!(hardest_passage(&l, &r), hardest_passage_slow(&l, &r), "seed {seed}");
        }
        assert_eq!(hardest_passage(&[], &[]), hardest_passage_slow(&[], &[]));
    }

    #[test]
    fn huge_chords_dont_overflow() {
        let notes: Vec<Note> = (0..600)
            .map(|i| Note { key: 21 + (i % 88) as u8, start: 1.0, dur: 0.5, velocity: 80, track: 0, channel: 0, hand: if i % 2 == 0 { Hand::Left } else { Hand::Right } })
            .collect();
        let d = analyse(&notes, 1.5);
        assert!(d.score.is_finite());
    }
}
