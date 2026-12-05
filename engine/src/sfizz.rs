//! Thin, safe wrapper over the sfizz C API (third_party/sfizz/src/sfizz.h).
//!
//! A `Synth` is not thread-safe: every call must come from one thread at a time.
//! It is `Send`, so it can be built and loaded on a worker thread and then
//! handed to the audio thread.

use std::ffi::{c_char, c_float, c_int, c_uint, c_void, CStr, CString};
use std::path::Path;

#[repr(C)]
struct SfizzSynth {
    _private: [u8; 0],
}

#[link(name = "sfizz")]
extern "C" {
    fn sfizz_create_synth() -> *mut SfizzSynth;
    fn sfizz_free(synth: *mut SfizzSynth);
    fn sfizz_load_file(synth: *mut SfizzSynth, path: *const c_char) -> bool;
    fn sfizz_set_samples_per_block(synth: *mut SfizzSynth, samples_per_block: c_int);
    fn sfizz_set_sample_rate(synth: *mut SfizzSynth, sample_rate: c_float);
    fn sfizz_send_note_on(synth: *mut SfizzSynth, delay: c_int, note: c_int, velocity: c_int);
    fn sfizz_send_note_off(synth: *mut SfizzSynth, delay: c_int, note: c_int, velocity: c_int);
    fn sfizz_send_cc(synth: *mut SfizzSynth, delay: c_int, cc: c_int, value: c_int);
    fn sfizz_render_block(synth: *mut SfizzSynth, channels: *mut *mut f32, num_channels: c_int, num_frames: c_int);
    fn sfizz_set_volume(synth: *mut SfizzSynth, volume_db: c_float);
    fn sfizz_get_num_regions(synth: *mut SfizzSynth) -> c_int;
    fn sfizz_get_num_active_voices(synth: *mut SfizzSynth) -> c_int;
    fn sfizz_set_num_voices(synth: *mut SfizzSynth, num_voices: c_int);
    fn sfizz_all_sound_off(synth: *mut SfizzSynth);
    fn sfizz_enable_freewheeling(synth: *mut SfizzSynth);
    fn sfizz_set_preload_size(synth: *mut SfizzSynth, preload_size: c_uint);
    fn sfizz_get_unknown_opcodes(synth: *mut SfizzSynth) -> *mut c_char;
    fn sfizz_free_memory(ptr: *mut c_void);
}

pub struct Synth {
    ptr: *mut SfizzSynth,
    block: usize,
    sample_rate: f32,
    left: Vec<f32>,
    right: Vec<f32>,
}

// The sfizz synth owns its own background loader threads; the handle itself may
// move between threads as long as only one uses it at a time.
unsafe impl Send for Synth {}

#[derive(Debug, Clone)]
pub struct LoadReport {
    pub regions: usize,
    pub unknown_opcodes: Vec<String>,
}

impl Synth {
    /// `block` is the largest number of frames that will ever be passed to `render`.
    pub fn new(sample_rate: f32, block: usize) -> Self {
        let ptr = unsafe { sfizz_create_synth() };
        assert!(!ptr.is_null(), "sfizz_create_synth returned null");
        unsafe {
            sfizz_set_sample_rate(ptr, sample_rate);
            sfizz_set_samples_per_block(ptr, block as c_int);
            sfizz_set_num_voices(ptr, 256);
        }
        Synth { ptr, block, sample_rate, left: vec![0.0; block], right: vec![0.0; block] }
    }

    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }

    /// For a new output device. sfizz rebuilds its filters, so never call this mid-callback.
    pub fn set_sample_rate(&mut self, sample_rate: f32) {
        if sample_rate != self.sample_rate {
            unsafe { sfizz_set_sample_rate(self.ptr, sample_rate) }
            self.sample_rate = sample_rate;
        }
    }

    pub fn block(&self) -> usize {
        self.block
    }

    /// Offline rendering: sfizz reads samples synchronously instead of streaming them,
    /// so nothing is ever dropped for being late. Never use this on a live audio thread.
    pub fn enable_freewheeling(&mut self) {
        unsafe { sfizz_enable_freewheeling(self.ptr) }
    }

    /// Frames of each sample held in memory; the rest streams from disk.
    pub fn set_preload_size(&mut self, frames: u32) {
        unsafe { sfizz_set_preload_size(self.ptr, frames) }
    }

    pub fn load(&mut self, path: &Path) -> anyhow::Result<LoadReport> {
        let utf8 = path.to_str().ok_or_else(|| anyhow::anyhow!("path is not valid UTF-8: {}", path.display()))?;
        let c = CString::new(utf8)?;
        let ok = unsafe { sfizz_load_file(self.ptr, c.as_ptr()) };
        let regions = unsafe { sfizz_get_num_regions(self.ptr) }.max(0) as usize;
        if !ok || regions == 0 {
            anyhow::bail!("sfizz could not load {} ({} regions)", path.display(), regions);
        }
        let unknown = unsafe {
            let p = sfizz_get_unknown_opcodes(self.ptr);
            if p.is_null() {
                Vec::new()
            } else {
                let s = CStr::from_ptr(p).to_string_lossy().into_owned();
                sfizz_free_memory(p as *mut c_void);
                s.split(',').filter(|x| !x.is_empty()).map(str::to_owned).collect()
            }
        };
        Ok(LoadReport { regions, unknown_opcodes: unknown })
    }

    pub fn set_volume_db(&mut self, db: f32) {
        unsafe { sfizz_set_volume(self.ptr, db) }
    }

    // sfizz indexes 128-entry tables with these numbers and doesn't check them in release
    // builds, so anything outside MIDI's 0-127 is dropped here.
    pub fn note_on(&mut self, delay: usize, note: u8, velocity: u8) {
        if note > 127 {
            return;
        }
        unsafe { sfizz_send_note_on(self.ptr, delay as c_int, note as c_int, velocity.clamp(1, 127) as c_int) }
    }

    pub fn note_off(&mut self, delay: usize, note: u8, velocity: u8) {
        if note > 127 {
            return;
        }
        unsafe { sfizz_send_note_off(self.ptr, delay as c_int, note as c_int, velocity.min(127) as c_int) }
    }

    pub fn cc(&mut self, delay: usize, cc: u8, value: u8) {
        if cc > 127 {
            return;
        }
        unsafe { sfizz_send_cc(self.ptr, delay as c_int, cc as c_int, value.min(127) as c_int) }
    }

    pub fn all_sound_off(&mut self) {
        unsafe { sfizz_all_sound_off(self.ptr) }
    }

    pub fn active_voices(&self) -> usize {
        unsafe { sfizz_get_num_active_voices(self.ptr) }.max(0) as usize
    }

    /// Renders `frames` (at most `block`) and returns the left and right channels,
    /// mutable so output processing can work in place.
    pub fn render(&mut self, frames: usize) -> (&mut [f32], &mut [f32]) {
        assert!(frames <= self.block);
        let mut chans = [self.left.as_mut_ptr(), self.right.as_mut_ptr()];
        unsafe { sfizz_render_block(self.ptr, chans.as_mut_ptr(), 2, frames as c_int) };
        (&mut self.left[..frames], &mut self.right[..frames])
    }
}

impl Drop for Synth {
    fn drop(&mut self) {
        unsafe { sfizz_free(self.ptr) }
    }
}
