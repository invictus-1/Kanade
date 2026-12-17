//! Android's quick way to the speaker (MMAP), which can be jammed: a stream opens there and never starts.
//! Without it streams go through the phone's mixer, a little later but sure.

use std::ffi::{c_char, c_int, c_void};
use std::sync::OnceLock;

const NEVER: i32 = 1;
const AUTO: i32 = 2;

/// Whether streams opened from now on may use it. In Android since 8.1, but only listed since 16, so it is looked up.
pub fn allow(yes: bool) {
    static SET: OnceLock<Option<extern "C" fn(i32) -> i32>> = OnceLock::new();
    let set = SET.get_or_init(|| {
        const NOW: c_int = 2;
        // SAFETY: both names end in a zero; the library is one of Android's own and stays loaded.
        unsafe {
            let lib = libc::dlopen(c"libaaudio.so".as_ptr() as *const c_char, NOW);
            if lib.is_null() {
                return None;
            }
            let f = libc::dlsym(lib, c"AAudio_setMMapPolicy".as_ptr() as *const c_char);
            // SAFETY: `aaudio_result_t AAudio_setMMapPolicy(aaudio_policy_t)`, both 32-bit integers.
            (!f.is_null()).then(|| std::mem::transmute::<*mut c_void, extern "C" fn(i32) -> i32>(f))
        }
    });
    if let Some(set) = set {
        set(if yes { AUTO } else { NEVER });
    }
}
