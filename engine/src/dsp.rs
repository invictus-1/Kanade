//! Output safety: a transparent peak limiter so dense passages never clip.
//!
//! It does nothing until a peak would cross the ceiling. Then it lowers the gain
//! within one millisecond (a short look-ahead delay hides that from the ear) and
//! lets it recover over about a quarter of a second.

pub struct Limiter {
    ceiling: f32,
    gain: f32,
    release: f32,
    delay_l: Vec<f32>,
    delay_r: Vec<f32>,
    pos: usize,
    /// Running peak over the look-ahead window, recomputed lazily.
    window_peak: f32,
    window_age: usize,
    /// Lowest gain applied since the last `take_reduction`, for metering.
    min_gain: f32,
}

impl Limiter {
    pub fn new(sample_rate: f32) -> Self {
        let lookahead = ((sample_rate * 0.0015) as usize).max(1);
        Limiter {
            ceiling: 0.966, // -0.3 dBFS
            gain: 1.0,
            release: (-1.0 / (0.25 * sample_rate)).exp(),
            delay_l: vec![0.0; lookahead],
            delay_r: vec![0.0; lookahead],
            pos: 0,
            window_peak: 0.0,
            window_age: 0,
            min_gain: 1.0,
        }
    }

    /// Processes a block in place.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        let n = self.delay_l.len();
        for i in 0..left.len() {
            let (l, r) = (left[i], right[i]);
            let peak = l.abs().max(r.abs());
            // The window peak only needs exact recomputation when the old maximum leaves it.
            if peak >= self.window_peak {
                self.window_peak = peak;
                self.window_age = 0;
            } else {
                self.window_age += 1;
                if self.window_age >= n {
                    self.window_peak = self.delay_l.iter().chain(self.delay_r.iter()).fold(peak, |m, x| m.max(x.abs()));
                    self.window_age = 0;
                }
            }
            let target = if self.window_peak > self.ceiling { self.ceiling / self.window_peak } else { 1.0 };
            self.gain = if target < self.gain { target } else { target + (self.gain - target) * self.release };
            self.min_gain = self.min_gain.min(self.gain);

            let (dl, dr) = (self.delay_l[self.pos], self.delay_r[self.pos]);
            self.delay_l[self.pos] = l;
            self.delay_r[self.pos] = r;
            self.pos = (self.pos + 1) % n;
            left[i] = (dl * self.gain).clamp(-1.0, 1.0);
            right[i] = (dr * self.gain).clamp(-1.0, 1.0);
        }
    }

    /// Deepest gain reduction in dB since the last call (0 when untouched).
    pub fn take_reduction_db(&mut self) -> f32 {
        let g = std::mem::replace(&mut self.min_gain, 1.0);
        -20.0 * g.max(1e-6).log10()
    }
}
