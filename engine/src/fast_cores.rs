//! Android puts the sound thread on the phone's smallest cores, where a dense song with the
//! pedal down takes longer to work out than it lasts (Galaxy S23 Ultra: half of the blocks late).
//! So that thread asks for the others.

use std::cell::Cell;
use std::sync::OnceLock;

/// Every core but the smallest kind, as (core, top speed) tells them apart. None: all are alike.
fn larger(cores: &[(usize, u64)]) -> Vec<usize> {
    let least = cores.iter().map(|c| c.1).min().unwrap_or(0);
    cores.iter().filter(|c| c.1 > least).map(|c| c.0).collect()
}

fn cores() -> &'static [usize] {
    static CORES: OnceLock<Vec<usize>> = OnceLock::new();
    CORES.get_or_init(|| {
        let speed = |i: usize| std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{i}/cpufreq/cpuinfo_max_freq")).ok()?.trim().parse().ok();
        let count = (0..64).take_while(|i| std::path::Path::new(&format!("/sys/devices/system/cpu/cpu{i}")).exists()).count();
        larger(&(0..count).filter_map(|i| Some((i, speed(i)?))).collect::<Vec<_>>())
    })
}

/// Reads what the phone has; before the stream opens, so the sound thread never waits for a file.
pub fn look() {
    cores();
}

/// For the thread that calls, once. When the phone says no, it stays where it was.
pub fn ask() {
    thread_local!(static ASKED: Cell<bool> = const { Cell::new(false) });
    if ASKED.replace(true) || cores().is_empty() {
        return;
    }
    // SAFETY: the set is a plain array of bits, filled in here, and 0 is the calling thread.
    unsafe {
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        for &i in cores() {
            libc::CPU_SET(i, &mut set);
        }
        libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &set);
    }
}
