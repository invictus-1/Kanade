//! MIDI keyboards: connects to one, forwards what is played to the engine (which
//! sounds it and judges it in practice mode) and tells the UI.
//!
//! A background thread looks for devices every two seconds, so a keyboard
//! plugged in after start-up connects by itself and an unplugged one lets go.
//! While MIDI input is off, it doesn't look.

use crate::problem_list::Problem;
use crate::problems::{note, Detail};
use kanade_engine::{Command, Engine};
use midir::{Ignore, MidiInput, MidiInputConnection};
use serde::Serialize;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MidiDevices {
    pub inputs: Vec<String>,
    pub connected: Option<String>,
    /// The device the player picked; `None` means "any".
    pub preferred: Option<String>,
    pub enabled: bool,
}

#[derive(Serialize, Clone)]
struct NoteEvent {
    key: u8,
    /// 0 for note-off.
    velocity: u8,
}

/// What the keyboard holds down: keys, and pedals 64, 66 and 67. Let go when it is unplugged,
/// or those notes would ring on with nothing left to end them.
static KEYS: [AtomicU8; 128] = [const { AtomicU8::new(0) }; 128];
static PEDALS: [(u8, AtomicU8); 3] = [(64, AtomicU8::new(0)), (66, AtomicU8::new(0)), (67, AtomicU8::new(0))];

fn let_go(engine: Option<&Engine>, app: &AppHandle) {
    for (key, held) in (0u8..).zip(&KEYS) {
        if held.swap(0, Ordering::Relaxed) > 0 {
            if let Some(e) = engine {
                let _ = e.send(Command::NoteOff(key));
            }
            let _ = app.emit("midi-note", NoteEvent { key, velocity: 0 });
        }
    }
    for (cc, down) in &PEDALS {
        if down.swap(0, Ordering::Relaxed) > 0 {
            if let Some(e) = engine {
                let _ = e.send(Command::Control(*cc, 0));
            }
        }
    }
}

struct Inner {
    connection: Option<(String, MidiInputConnection<()>)>,
    preferred: Option<String>,
    enabled: bool,
    inputs: Vec<String>,
}

#[derive(Clone)]
pub struct MidiIn {
    inner: Arc<Mutex<Inner>>,
}

impl MidiIn {
    pub fn start(app: AppHandle, engine: Option<Arc<Engine>>) -> MidiIn {
        let me = MidiIn { inner: Arc::new(Mutex::new(Inner { connection: None, preferred: None, enabled: true, inputs: Vec::new() })) };
        let worker = me.clone();
        std::thread::Builder::new()
            .name("kanade-midi".into())
            .spawn(move || loop {
                let on = worker.inner.lock().unwrap().enabled;
                if on {
                    worker.tick(&app, engine.as_ref());
                }
                std::thread::sleep(Duration::from_secs(2));
            })
            .ok();
        me
    }

    pub fn devices(&self) -> MidiDevices {
        let i = self.inner.lock().unwrap();
        MidiDevices { inputs: i.inputs.clone(), connected: i.connection.as_ref().map(|c| c.0.clone()), preferred: i.preferred.clone(), enabled: i.enabled }
    }

    /// Picks a device (or any, with `None`), or turns MIDI input off.
    pub fn choose(&self, app: &AppHandle, engine: Option<&Arc<Engine>>, preferred: Option<String>, enabled: bool) {
        {
            let mut i = self.inner.lock().unwrap();
            i.preferred = preferred;
            i.enabled = enabled;
            if let Some((name, conn)) = i.connection.take() {
                let keep = enabled && i.preferred.as_ref().map(|p| *p == name).unwrap_or(true);
                if keep {
                    i.connection = Some((name, conn));
                } else {
                    conn.close();
                    let_go(engine.map(|e| &**e), app);
                }
            }
        }
        self.tick(app, engine);
    }

    fn tick(&self, app: &AppHandle, engine: Option<&Arc<Engine>>) {
        let Ok(probe) = MidiInput::new("Kanade") else { return };
        let ports = probe.ports();
        let names: Vec<String> = ports.iter().filter_map(|p| probe.port_name(p).ok()).collect();
        let mut i = self.inner.lock().unwrap();
        let before = i.connection.as_ref().map(|c| c.0.clone());
        let list_changed = names != i.inputs;
        i.inputs = names.clone();

        // Unplugged: let go.
        if let Some((name, _)) = &i.connection {
            if !names.contains(name) {
                if let Some((_, conn)) = i.connection.take() {
                    conn.close();
                    let_go(engine.map(|e| &**e), app);
                }
            }
        }
        if i.connection.is_none() && i.enabled {
            let pick = match &i.preferred {
                Some(p) => names.iter().position(|n| n == p),
                None => names.iter().position(|n| !n.to_lowercase().contains("microsoft gs")),
            };
            if let Some(idx) = pick {
                let name = names[idx].clone();
                let mut input = probe;
                input.ignore(Ignore::All);
                let engine = engine.cloned();
                let app2 = app.clone();
                let conn = input.connect(&ports[idx], "kanade-in", move |_t, msg, _| handle(msg, engine.as_deref(), &app2), ());
                match conn {
                    Ok(conn) => i.connection = Some((name, conn)),
                    // Tried again every two seconds: the log makes one entry of it.
                    Err(_) => note(Problem::Keyboard, Detail::None),
                }
            }
        }
        let after = i.connection.as_ref().map(|c| c.0.clone());
        let devices = MidiDevices { inputs: i.inputs.clone(), connected: after.clone(), preferred: i.preferred.clone(), enabled: i.enabled };
        drop(i);
        if before != after || list_changed {
            let _ = app.emit("midi-devices", devices);
        }
    }
}

fn handle(msg: &[u8], engine: Option<&Engine>, app: &AppHandle) {
    let (Some(&status), Some(&a)) = (msg.first(), msg.get(1)) else { return };
    // MIDI data bytes are 7-bit; a device (or driver) sending more must not reach the
    // engine as key 200 or velocity 255.
    let a = a & 0x7F;
    let b = msg.get(2).copied().unwrap_or(0) & 0x7F;
    let cmd = match status & 0xF0 {
        0x90 if b > 0 => Some(Command::NoteOn(a, b)),
        0x80 | 0x90 => Some(Command::NoteOff(a)),
        0xB0 if matches!(a, 64 | 66 | 67) => Some(Command::Control(a, b)),
        _ => None,
    };
    let Some(cmd) = cmd else { return };
    match cmd {
        Command::NoteOn(k, v) => KEYS[k as usize].store(v, Ordering::Relaxed),
        Command::NoteOff(k) => KEYS[k as usize].store(0, Ordering::Relaxed),
        Command::Control(cc, v) => PEDALS.iter().filter(|p| p.0 == cc).for_each(|p| p.1.store(v, Ordering::Relaxed)),
        _ => {}
    }
    let note = match cmd {
        Command::NoteOn(k, v) => Some(NoteEvent { key: k, velocity: v }),
        Command::NoteOff(k) => Some(NoteEvent { key: k, velocity: 0 }),
        _ => None,
    };
    if let Some(e) = engine {
        let _ = e.send(cmd);
    }
    if let Some(n) = note {
        let _ = app.emit("midi-note", n);
    }
}
