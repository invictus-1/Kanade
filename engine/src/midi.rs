//! Standard MIDI File loading: a tempo-mapped event list for playback and a
//! note list (with hand assignment) for the falling-notes view.

use midly::{MetaMessage, MidiMessage, Smf, Timing, TrackEventKind};
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hand {
    Left,
    Right,
}

#[derive(Debug, Clone)]
pub struct Note {
    pub key: u8,
    pub start: f64,
    pub dur: f64,
    pub velocity: u8,
    pub track: usize,
    pub channel: u8,
    pub hand: Hand,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum EventKind {
    NoteOn { key: u8, velocity: u8 },
    NoteOff { key: u8 },
    Control { cc: u8, value: u8 },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Event {
    /// Seconds from the start of the song at 100% tempo.
    pub time: f64,
    pub kind: EventKind,
    /// Which hand plays it, for notes; practice mode mutes the hands the player takes.
    pub hand: Option<Hand>,
}

#[derive(Debug, Clone)]
pub struct TrackInfo {
    pub index: usize,
    pub name: String,
    pub notes: usize,
    pub hand: Option<Hand>,
}

#[derive(Debug, Clone)]
pub struct Song {
    /// Display name: the file name, which is what people recognise.
    pub title: String,
    /// The title stored inside the file, when it reads cleanly and adds something.
    pub subtitle: Option<String>,
    /// End of the last note, in seconds.
    pub duration: f64,
    /// Sorted by time; note-offs sort before note-ons at the same instant.
    pub events: Vec<Event>,
    /// Sorted by start.
    pub notes: Vec<Note>,
    pub tracks: Vec<TrackInfo>,
    /// Beats per minute at the start of the song.
    pub bpm: f64,
}

/// Controllers forwarded to the sampler: sustain, sostenuto and soft pedal.
const PEDALS: [u8; 3] = [64, 66, 67];
const DRUM_CHANNEL: u8 = 9;

struct TempoMap {
    /// (tick, seconds at that tick, seconds per tick from there on)
    segments: Vec<(u64, f64, f64)>,
}

impl TempoMap {
    fn new(timing: Timing, mut changes: Vec<(u64, u32)>) -> Self {
        match timing {
            Timing::Timecode(fps, sub) => {
                let spt = 1.0 / (fps.as_f32() as f64 * sub as f64);
                TempoMap { segments: vec![(0, 0.0, spt)] }
            }
            Timing::Metrical(ppq) => {
                let ppq = ppq.as_int().max(1) as f64;
                changes.sort_by_key(|c| c.0);
                let mut segments = vec![(0u64, 0.0f64, 500_000.0 / 1e6 / ppq)];
                for (tick, us_per_qn) in changes {
                    let (t0, s0, spt) = *segments.last().unwrap();
                    let secs = s0 + (tick - t0) as f64 * spt;
                    let next = (tick, secs, us_per_qn as f64 / 1e6 / ppq);
                    if tick == t0 {
                        *segments.last_mut().unwrap() = next;
                    } else {
                        segments.push(next);
                    }
                }
                TempoMap { segments }
            }
        }
    }

    fn seconds(&self, tick: u64) -> f64 {
        let i = self.segments.partition_point(|s| s.0 <= tick).saturating_sub(1);
        let (t0, s0, spt) = self.segments[i];
        s0 + (tick - t0) as f64 * spt
    }
}

pub fn load(path: &Path) -> anyhow::Result<Song> {
    let bytes = std::fs::read(path)?;
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Untitled".into());
    parse(&bytes, &stem)
}

/// Turns a file name into a display title: underscores become spaces.
pub fn clean_name(stem: &str) -> String {
    let s = stem.replace('_', " ");
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() {
        "Untitled".into()
    } else {
        s
    }
}

/// Decodes text from a MIDI meta event. Files in the wild use UTF-8, Shift-JIS,
/// GBK, EUC-JP, Big5, EUC-KR or Windows-1252 with no marker saying which, so
/// every candidate is scored by how much real text (kana, CJK, Latin) it yields.
pub fn decode_text(raw: &[u8]) -> Option<String> {
    let raw = raw.split(|b| *b == 0).next().unwrap_or(raw);
    if raw.is_empty() {
        return None;
    }
    if let Ok(s) = std::str::from_utf8(raw) {
        return Some(s.trim().to_string()).filter(|s| !s.is_empty());
    }
    let score = |s: &str| -> f64 {
        let hangul = s.chars().filter(|c| ('\u{AC00}'..='\u{D7AF}').contains(c)).count() as f64;
        let han = s.chars().filter(|c| ('\u{4E00}'..='\u{9FFF}').contains(c)).count() as f64;
        // Korean text rarely mixes in Chinese characters; that mix means a wrong guess.
        let mixed = if hangul > 0.0 && han > 0.0 { -2.0 * hangul } else { 0.0 };
        mixed
            + s.chars()
            .map(|ch| match ch as u32 {
                0x3040..=0x30FF => 3.0,
                0x4E00..=0x9FFF => 2.0,
                0xAC00..=0xD7AF => 1.5,
                0xFF01..=0xFF5E | 0x3000..=0x303F => 1.0,
                0x20..=0x7E => 1.0,
                0xC0..=0xFF => 0.5,
                0xFF61..=0xFF9F => -1.0,
                0xE000..=0xF8FF | 0x00..=0x1F | 0xFFFD => -4.0,
                _ => 0.0,
            })
            .sum::<f64>()
    };
    let candidates = [
        encoding_rs::SHIFT_JIS,
        encoding_rs::GBK,
        encoding_rs::EUC_JP,
        encoding_rs::BIG5,
        encoding_rs::EUC_KR,
        encoding_rs::WINDOWS_1252,
    ];
    candidates
        .iter()
        .filter_map(|enc| enc.decode_without_bom_handling_and_without_replacement(raw).map(|c| c.into_owned()))
        .map(|s| (score(&s), s))
        // On a tie the earlier (more common) encoding wins.
        .fold(None::<(f64, String)>, |best, c| match best {
            Some(b) if b.0 >= c.0 => Some(b),
            _ => Some(c),
        })
        .map(|(_, s)| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn has_kana(s: &str) -> bool {
    s.chars().any(|c| ('\u{3040}'..='\u{30FF}').contains(&c))
}

/// Keeps an embedded title only if it reads cleanly and says more than the file name.
fn useful_subtitle(embedded: &str, name: &str) -> Option<String> {
    let t = embedded.trim();
    let lower = t.to_lowercase();
    const GENERIC: [&str; 14] = [
        "piano", "untitled", "sequence", "melody", "right hand", "left hand", "rh", "lh", "acoustic grand piano", "grand piano", "track",
        "staff", "instrument", "song",
    ];
    let norm = |x: &str| x.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    let questions = t.chars().filter(|c| *c == '?').count();
    // Instrument and track labels ("PianoR", "Acoustic Piano", "control track").
    const LABEL_WORDS: [&str; 16] = [
        "piano", "pianor", "pianol", "acoustic", "grand", "track", "meta", "metatrack", "control", "conductor", "right", "left", "hand", "r", "l", "tempo",
    ];
    let is_label = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .all(|w| LABEL_WORDS.contains(&w) || w.chars().all(|c| c.is_ascii_digit()));
    // A bare file name such as "EMPIRE.SB16".
    let is_file = !t.contains(' ') && t.contains('.');
    if t.chars().count() < 2
        || GENERIC.contains(&lower.as_str())
        || lower.starts_with("track ")
        || lower.starts_with("staff")
        || lower.starts_with("copyright")
        || norm(t) == norm(name)
        || norm(name).contains(&norm(t))
        || questions * 5 > t.chars().count()
        || is_label
        || is_file
        // A Japanese file name with a decoded title that has no kana is a wrong guess.
        || (has_kana(name) && !has_kana(t))
    {
        return None;
    }
    Some(t.to_string())
}

pub fn parse(bytes: &[u8], file_stem: &str) -> anyhow::Result<Song> {
    let smf = Smf::parse(bytes)?;

    // Pass 1: tempo changes from every track (type 1 files keep them in track 0).
    let mut tempo_changes = Vec::new();
    for track in &smf.tracks {
        let mut tick = 0u64;
        for ev in track {
            tick += ev.delta.as_int() as u64;
            if let TrackEventKind::Meta(MetaMessage::Tempo(t)) = ev.kind {
                tempo_changes.push((tick, t.as_int()));
            }
        }
    }
    let first_tempo = tempo_changes.iter().filter(|c| c.0 == 0).last().map(|c| c.1).unwrap_or(500_000);
    let map = TempoMap::new(smf.header.timing, tempo_changes);

    // Pass 2: notes and pedals.
    let mut events = Vec::new();
    let mut notes = Vec::new();
    let mut tracks = Vec::new();
    // (track, channel) of each event, until hands are known.
    let mut event_parts: Vec<(usize, u8)> = Vec::new();
    let mut title = None;
    for (ti, track) in smf.tracks.iter().enumerate() {
        let mut tick = 0u64;
        let mut name = String::new();
        let mut open: HashMap<(u8, u8), Vec<(f64, u8)>> = HashMap::new();
        let mut count = 0usize;
        for ev in track {
            tick += ev.delta.as_int() as u64;
            match ev.kind {
                TrackEventKind::Meta(MetaMessage::TrackName(n)) if name.is_empty() => {
                    name = decode_text(n).unwrap_or_default();
                }
                TrackEventKind::Midi { channel, message } => {
                    let ch = channel.as_int();
                    if ch == DRUM_CHANNEL {
                        continue;
                    }
                    let time = map.seconds(tick);
                    match message {
                        MidiMessage::NoteOn { key, vel } if vel.as_int() > 0 => {
                            let (k, v) = (key.as_int(), vel.as_int());
                            events.push(Event { time, kind: EventKind::NoteOn { key: k, velocity: v }, hand: None });
                            event_parts.push((ti, ch));
                            open.entry((ch, k)).or_default().push((time, v));
                        }
                        MidiMessage::NoteOn { key, .. } | MidiMessage::NoteOff { key, .. } => {
                            let k = key.as_int();
                            if let Some(stack) = open.get_mut(&(ch, k)) {
                                if !stack.is_empty() {
                                    let (start, v) = stack.remove(0);
                                    events.push(Event { time, kind: EventKind::NoteOff { key: k }, hand: None });
                                    event_parts.push((ti, ch));
                                    notes.push(Note { key: k, start, dur: (time - start).max(0.02), velocity: v, track: ti, channel: ch, hand: Hand::Right });
                                    count += 1;
                                }
                            }
                        }
                        MidiMessage::Controller { controller, value } if PEDALS.contains(&controller.as_int()) => {
                            events.push(Event { time, kind: EventKind::Control { cc: controller.as_int(), value: value.as_int() }, hand: None });
                            event_parts.push((ti, ch));
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        // Close notes the file never released.
        let end = map.seconds(tick);
        for ((ch, k), stack) in open {
            for (start, v) in stack {
                events.push(Event { time: end.max(start + 0.25), kind: EventKind::NoteOff { key: k }, hand: None });
                event_parts.push((ti, ch));
                notes.push(Note { key: k, start, dur: (end - start).max(0.25), velocity: v, track: ti, channel: ch, hand: Hand::Right });
                count += 1;
            }
        }
        if ti == 0 && !name.is_empty() {
            title = Some(name.clone());
        }
        tracks.push(TrackInfo { index: ti, name, notes: count, hand: None });
    }

    let hand_of = assign_hands(&mut notes, &mut tracks);
    for (e, part) in events.iter_mut().zip(&event_parts) {
        if let EventKind::NoteOn { key, .. } | EventKind::NoteOff { key } = e.kind {
            e.hand = Some(hand_of(*part, key));
        }
    }

    // Stable order: by time, note-offs first so a re-struck key releases before it sounds again.
    let rank = |k: &EventKind| match k {
        EventKind::NoteOff { .. } => 0,
        EventKind::Control { .. } => 1,
        EventKind::NoteOn { .. } => 2,
    };
    events.sort_by(|a, b| a.time.total_cmp(&b.time).then(rank(&a.kind).cmp(&rank(&b.kind))));
    notes.sort_by(|a, b| a.start.total_cmp(&b.start).then(a.key.cmp(&b.key)));
    let duration = notes.iter().map(|n| n.start + n.dur).fold(0.0, f64::max);

    let display = clean_name(file_stem);
    Ok(Song {
        subtitle: title.and_then(|t| useful_subtitle(&t, &display)),
        title: display,
        duration,
        events,
        notes,
        tracks,
        bpm: 60_000_000.0 / first_tempo as f64,
    })
}

/// Hands come from the file's parts: a part is one track's notes on one channel.
/// Two parts: the higher one is the right hand (the usual piano layout). One part:
/// split at middle C. More: each part by its average pitch.
/// Returns the rule it used, so events can be given the same hands as notes.
fn assign_hands(notes: &mut [Note], tracks: &mut [TrackInfo]) -> impl Fn((usize, u8), u8) -> Hand {
    let mut parts: Vec<((usize, u8), u64, u64)> = Vec::new(); // (track, channel), key sum, count
    for n in notes.iter() {
        let id = (n.track, n.channel);
        match parts.iter_mut().find(|p| p.0 == id) {
            Some(p) => {
                p.1 += n.key as u64;
                p.2 += 1;
            }
            None => parts.push((id, n.key as u64, 1)),
        }
    }
    // Ignore stray parts (a handful of grace notes or a count-in).
    let total: u64 = parts.iter().map(|p| p.2).sum();
    parts.retain(|p| p.2 * 50 >= total);
    let avg = |p: &((usize, u8), u64, u64)| p.1 as f64 / p.2 as f64;
    let mut by_part: HashMap<(usize, u8), Hand> = HashMap::new();
    match parts.len() {
        0 | 1 => {}
        2 => {
            let (r, l) = if avg(&parts[0]) >= avg(&parts[1]) { (0, 1) } else { (1, 0) };
            by_part.insert(parts[r].0, Hand::Right);
            by_part.insert(parts[l].0, Hand::Left);
        }
        _ => {
            for p in &parts {
                by_part.insert(p.0, if avg(p) >= 60.0 { Hand::Right } else { Hand::Left });
            }
        }
    }
    for t in tracks.iter_mut() {
        let hs: Vec<Hand> = by_part.iter().filter(|(k, _)| k.0 == t.index).map(|(_, h)| *h).collect();
        t.hand = if !hs.is_empty() && hs.iter().all(|h| *h == hs[0]) { Some(hs[0]) } else { None };
    }
    let rule = move |part: (usize, u8), key: u8| match by_part.get(&part) {
        Some(h) => *h,
        None => if key >= 60 { Hand::Right } else { Hand::Left },
    };
    for n in notes.iter_mut() {
        n.hand = rule((n.track, n.channel), n.key);
    }
    rule
}

impl Song {
    /// How hard the song is to play; see [`crate::difficulty`].
    pub fn difficulty(&self) -> crate::difficulty::Difficulty {
        crate::difficulty::analyse(&self.notes, self.duration)
    }
}
