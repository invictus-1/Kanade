//! Kanade's audio engine.
//!
//! - [`sfizz`]: the SFZ sampler (sfizz, BSD-2) that plays the pianos.
//! - [`midi`]: Standard MIDI File loading.
//! - [`sequencer`]: sample-accurate playback of a song into a synth.
//! - [`player`]: live output through the default audio device.
//! - [`render`]: offline rendering to WAV, for checks and exports.

pub mod difficulty;
pub mod dsp;
#[cfg(target_os = "android")]
mod fast_cores;
#[cfg(target_os = "android")]
mod quick_path;
pub mod midi;
pub mod player;
pub mod render;
pub mod sequencer;
pub mod sfizz;

pub use difficulty::Difficulty;
pub use midi::{Hand, Note, Song};
pub use player::{Command, Engine, ScoreStatus, Status};
pub use sequencer::{Judgement, Practice};
pub use sfizz::{LoadReport, Synth};
