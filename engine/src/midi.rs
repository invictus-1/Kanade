//! Standard MIDI File loading: a tempo-mapped event list for playback and a
//! note list (with hand assignment) for the falling-notes view.

use anyhow::bail;
use midly::{Format, MetaMessage, MidiMessage, Smf, Timing, TrackEventKind};
use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::Path;

/// Bigger files are refused unread. Real piano MIDI is well under 1 MB; even
/// "black MIDI" showpieces with millions of notes stay under this.
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// And so are files with more events than this: every event takes far more memory than its 3 bytes
/// on disk. Room for "black MIDI" with 4 million notes.
const MAX_EVENTS: usize = 8_000_000;
/// Files over this size are read one at a time, so a folder of them can't use up the memory.
const BIG: u64 = 2 * 1024 * 1024;
/// Songs longer than this are taken to be broken (or crafted) timing.
pub const MAX_SECONDS: f64 = 6.0 * 60.0 * 60.0;
/// The tempo a file gets when it names none, or names an impossible one.
const DEFAULT_TEMPO: u32 = 500_000;
/// Titles and track names: this much of one is read, and this much kept.
const MAX_TEXT_BYTES: usize = 512;
const MAX_TEXT_CHARS: usize = 200;
/// How long the pedal may hold the last notes after the last key went up.
pub const MAX_RING: f64 = 8.0;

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
    /// For a note-off, when its note started; otherwise the same as `time`.
    pub began: f64,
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
    /// Until when it sounds: `duration`, or a little later while the pedal still holds the last notes.
    pub end: f64,
    /// Sorted by time; note-offs sort before note-ons at the same instant.
    pub events: Vec<Event>,
    /// Sorted by start.
    pub notes: Vec<Note>,
    pub tracks: Vec<TrackInfo>,
    /// Beats per minute at the start of the song.
    pub bpm: f64,
    /// Lookup tables for playback, built here (off the audio thread) by [`Song::prepare`].
    pub index: SongIndex,
}

/// What the audio thread would otherwise have to work out while playing.
#[derive(Debug, Clone, Default)]
pub struct SongIndex {
    /// For each pedal in [`PEDALS`] order: (event index, value) of every change, in order.
    pub pedals: [Vec<(usize, u8)>; 3],
    /// The notes practice judges, for each hand choice: [left, right, both].
    pub practice: [PracticeNotes; 3],
}

/// The notes a practice choice expects, and the chords it waits for.
#[derive(Debug, Clone, Default)]
pub struct PracticeNotes {
    /// (start, key), sorted by start.
    pub expected: Vec<(f64, u8)>,
    /// (time, first, end): each chord is `expected[first..end]`.
    pub gates: Vec<(f64, usize, usize)>,
}

/// Notes this close together form one chord to wait for.
pub const CHORD: f64 = 0.04;

/// Controllers forwarded to the sampler: sustain, sostenuto and soft pedal.
pub const PEDALS: [u8; 3] = [64, 66, 67];
const DRUM_CHANNEL: u8 = 9;

struct TempoMap {
    /// (tick, seconds at that tick, seconds per tick from there on)
    segments: Vec<(u64, f64, f64)>,
}

impl TempoMap {
    fn new(timing: Timing, mut changes: Vec<(u64, u32)>) -> anyhow::Result<Self> {
        Ok(match timing {
            Timing::Timecode(fps, sub) => {
                // A subframe count of 0 would make every tick infinitely long.
                if sub == 0 {
                    bail!("the file's timing (0 ticks per frame) can't be played");
                }
                let spt = 1.0 / (fps.as_f32() as f64 * sub as f64);
                TempoMap { segments: vec![(0, 0.0, spt)] }
            }
            Timing::Metrical(ppq) => {
                let ppq = ppq.as_int().max(1) as f64;
                changes.sort_by_key(|c| c.0);
                let mut segments = vec![(0u64, 0.0f64, DEFAULT_TEMPO as f64 / 1e6 / ppq)];
                for (tick, us_per_qn) in changes {
                    // A tempo of 0 would put everything after it at one instant.
                    let us_per_qn = if us_per_qn == 0 { DEFAULT_TEMPO } else { us_per_qn };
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
        })
    }

    fn seconds(&self, tick: u64) -> f64 {
        let i = self.segments.partition_point(|s| s.0 <= tick).saturating_sub(1);
        let (t0, s0, spt) = self.segments[i];
        s0 + (tick - t0) as f64 * spt
    }
}

pub fn load(path: &Path) -> anyhow::Result<Song> {
    static TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    if size > MAX_FILE_BYTES {
        bail!("the file is too big to be a MIDI song");
    }
    let _turn = (size > BIG).then(|| TURN.lock().unwrap_or_else(|e| e.into_inner()));
    let bytes = read_all(file)?;
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Untitled".into());
    parse(&bytes, &stem)
}

/// Reads to the end, but never more than a song may have, whatever size was given before.
fn read_all(source: impl Read) -> anyhow::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    source.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        bail!("the file is too big to be a MIDI song");
    }
    Ok(bytes)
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
/// Of a very long text only the beginning is kept.
pub fn decode_text(raw: &[u8]) -> Option<String> {
    let raw = raw.split(|b| *b == 0).next().unwrap_or(raw);
    if raw.is_empty() {
        return None;
    }
    let cut = raw.len() > MAX_TEXT_BYTES;
    let raw = &raw[..raw.len().min(MAX_TEXT_BYTES)];
    let tidy = |s: &str| Some(s.trim().chars().take(MAX_TEXT_CHARS).collect::<String>()).filter(|s| !s.is_empty());
    match std::str::from_utf8(raw) {
        Ok(s) => return tidy(s),
        // The cut went through a letter: the text up to it is fine.
        Err(e) if cut && e.error_len().is_none() => return tidy(&String::from_utf8_lossy(&raw[..e.valid_up_to()])),
        Err(_) => {}
    }
    // A letter has up to 3 bytes in these encodings, so a cut can leave 1 or 2 of them.
    let ends = if cut { 3 } else { 1 };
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
        .filter_map(|enc| {
            (0..ends).find_map(|less| enc.decode_without_bom_handling_and_without_replacement(&raw[..raw.len() - less]).map(|c| c.into_owned()))
        })
        .map(|s| (score(&s), s))
        // On a tie the earlier (more common) encoding wins.
        .fold(None::<(f64, String)>, |best, c| match best {
            Some(b) if b.0 >= c.0 => Some(b),
            _ => Some(c),
        })
        .and_then(|(_, s)| tidy(&s))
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
    if bytes.len() as u64 > BIG && midly::parse(bytes)?.1.flatten().map(|track| track.count()).sum::<usize>() > MAX_EVENTS {
        bail!("the file has too many notes to play");
    }
    let mut smf = Smf::parse(bytes)?;
    if smf.header.format == Format::Sequential {
        // Each track is a song of its own. The first one with notes is played.
        let has_notes = |kind: &TrackEventKind| matches!(kind, TrackEventKind::Midi { channel, message: MidiMessage::NoteOn { vel, .. } } if channel.as_int() != DRUM_CHANNEL && vel.as_int() > 0);
        if let Some(i) = smf.tracks.iter().position(|t| t.iter().any(|e| has_notes(&e.kind))) {
            smf.tracks = vec![smf.tracks.swap_remove(i)];
        }
    }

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
    let first_tempo = tempo_changes.iter().filter(|c| c.0 == 0 && c.1 > 0).last().map(|c| c.1).unwrap_or(DEFAULT_TEMPO);
    let map = TempoMap::new(smf.header.timing, tempo_changes)?;

    // Pass 2: notes and pedals.
    let mut events = Vec::new();
    let mut notes = Vec::new();
    let mut tracks = Vec::new();
    // (track, channel) of each event, until hands are known.
    let mut event_parts: Vec<(usize, u8)> = Vec::new();
    // Where each note's note-on and note-off are in `events`.
    let mut note_events: Vec<(usize, usize)> = Vec::new();
    let mut title = None;
    for (ti, track) in smf.tracks.iter().enumerate() {
        let mut tick = 0u64;
        let mut name = String::new();
        // Notes struck and not yet released, oldest first, per (channel, key).
        let mut open: HashMap<(u8, u8), VecDeque<(f64, u8, usize)>> = HashMap::new();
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
                            open.entry((ch, k)).or_default().push_back((time, v, events.len()));
                            events.push(Event { time, began: time, kind: EventKind::NoteOn { key: k, velocity: v }, hand: None });
                            event_parts.push((ti, ch));
                        }
                        MidiMessage::NoteOn { key, .. } | MidiMessage::NoteOff { key, .. } => {
                            let k = key.as_int();
                            if let Some(stack) = open.get_mut(&(ch, k)) {
                                if let Some((start, v, on)) = stack.pop_front() {
                                    // A note released the instant it starts would sort before its own
                                    // note-on and hang; give it the shortest length the view shows.
                                    let off = if time > start { time } else { start + 0.02 };
                                    note_events.push((on, events.len()));
                                    events.push(Event { time: off, began: start, kind: EventKind::NoteOff { key: k }, hand: None });
                                    event_parts.push((ti, ch));
                                    notes.push(Note { key: k, start, dur: (time - start).max(0.02), velocity: v, track: ti, channel: ch, hand: Hand::Right });
                                    count += 1;
                                }
                            }
                        }
                        MidiMessage::Controller { controller, value } if PEDALS.contains(&controller.as_int()) => {
                            events.push(Event { time, began: time, kind: EventKind::Control { cc: controller.as_int(), value: value.as_int() }, hand: None });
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
            for (start, v, on) in stack {
                note_events.push((on, events.len()));
                events.push(Event { time: end.max(start + 0.25), began: start, kind: EventKind::NoteOff { key: k }, hand: None });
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

    merge_doubles(&mut notes, &mut events, &mut tracks, &note_events);

    // Stable order: by time, note-ons last so a re-struck key releases before it sounds again.
    // Pedals and note-offs keep the file's order: a pedal pressed just before a key goes up holds it.
    let strikes = |k: &EventKind| matches!(k, EventKind::NoteOn { .. });
    events.sort_by(|a, b| a.time.total_cmp(&b.time).then(strikes(&a.kind).cmp(&strikes(&b.kind))));
    notes.sort_by(|a, b| a.start.total_cmp(&b.start).then(a.key.cmp(&b.key)));
    let duration = notes.iter().map(|n| n.start + n.dur).fold(0.0, f64::max);
    if !duration.is_finite() || duration > MAX_SECONDS {
        bail!("the file's timing puts its notes hours apart, so it can't be played");
    }
    let end = ring_end(&events, duration);
    // Pedal changes after the last note would keep playback going in silence.
    events.retain(|e| !matches!(e.kind, EventKind::Control { .. }) || e.time <= duration);

    let display = clean_name(file_stem);
    let mut song = Song {
        subtitle: title.and_then(|t| useful_subtitle(&t, &display)),
        title: display,
        duration,
        end,
        events,
        notes,
        tracks,
        bpm: 60_000_000.0 / first_tempo as f64,
        index: SongIndex::default(),
    };
    song.prepare();
    Ok(song)
}

/// The same key struck several times at one moment by one hand sounds and looks like one note. Keeps the
/// longest, as loud as the loudest: a crafted file could hand the piano a hundred thousand of them at once.
fn merge_doubles(notes: &mut Vec<Note>, events: &mut Vec<Event>, tracks: &mut [TrackInfo], note_events: &[(usize, usize)]) {
    let mut order: Vec<usize> = (0..notes.len()).collect();
    let place = |n: &Note| (n.key, n.hand == Hand::Right);
    order.sort_by(|&a, &b| {
        let (a, b) = (&notes[a], &notes[b]);
        a.start.total_cmp(&b.start).then(place(a).cmp(&place(b))).then(b.dur.total_cmp(&a.dur))
    });
    let mut note_goes = vec![false; notes.len()];
    let mut event_goes = vec![false; events.len()];
    let mut kept: Option<usize> = None;
    for i in order {
        match kept {
            Some(k) if notes[k].start == notes[i].start && place(&notes[k]) == place(&notes[i]) => {
                let loudest = notes[k].velocity.max(notes[i].velocity);
                notes[k].velocity = loudest;
                events[note_events[k].0].kind = EventKind::NoteOn { key: notes[k].key, velocity: loudest };
                tracks[notes[i].track].notes -= 1;
                note_goes[i] = true;
                event_goes[note_events[i].0] = true;
                event_goes[note_events[i].1] = true;
            }
            _ => kept = Some(i),
        }
    }
    let mut goes = note_goes.into_iter();
    notes.retain(|_| !goes.next().unwrap_or(false));
    let mut goes = event_goes.into_iter();
    events.retain(|_| !goes.next().unwrap_or(false));
}

/// Until when the song sounds: to the pedal's release if it is down when the last key goes up.
fn ring_end(events: &[Event], duration: f64) -> f64 {
    let mut down = false;
    for e in events {
        if let EventKind::Control { cc: 64, value } = e.kind {
            if e.time <= duration {
                down = value >= 64;
            } else if value < 64 && down {
                return e.time.min(duration + MAX_RING);
            }
        }
    }
    if down { duration + MAX_RING } else { duration }
}

/// Hands come from the file's parts: a part is one track's notes on one channel.
/// Two parts: the higher one is the right hand (the usual piano layout). One part:
/// split at middle C. More: each part by its average pitch.
/// Returns the rule it used, so events can be given the same hands as notes.
fn assign_hands(notes: &mut [Note], tracks: &mut [TrackInfo]) -> impl Fn((usize, u8), u8) -> Hand {
    let mut parts: Vec<((usize, u8), u64, u64)> = Vec::new(); // (track, channel), key sum, count
    let mut slot: HashMap<(usize, u8), usize> = HashMap::new(); // part -> index in `parts`
    for n in notes.iter() {
        let id = (n.track, n.channel);
        let i = *slot.entry(id).or_insert_with(|| {
            parts.push((id, 0, 0));
            parts.len() - 1
        });
        parts[i].1 += n.key as u64;
        parts[i].2 += 1;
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
    /// Builds [`Song::index`] from the events and notes. Call after changing either.
    pub fn prepare(&mut self) {
        let mut pedals: [Vec<(usize, u8)>; 3] = Default::default();
        for (i, e) in self.events.iter().enumerate() {
            if let EventKind::Control { cc, value } = e.kind {
                if let Some(p) = PEDALS.iter().position(|&c| c == cc) {
                    pedals[p].push((i, value));
                }
            }
        }
        let practice = |takes: &dyn Fn(Hand) -> bool| {
            let mut expected: Vec<(f64, u8)> = Vec::new();
            let mut gates: Vec<(f64, usize, usize)> = Vec::new();
            for n in self.notes.iter().filter(|n| takes(n.hand)) {
                let i = expected.len();
                match gates.last_mut() {
                    Some(g) if n.start - g.0 < CHORD => {
                        // A key two voices share is struck once.
                        if expected[g.1..].iter().any(|e| e.1 == n.key) {
                            continue;
                        }
                        g.2 = i + 1;
                    }
                    _ => gates.push((n.start, i, i + 1)),
                }
                expected.push((n.start, n.key));
            }
            PracticeNotes { expected, gates }
        };
        self.index = SongIndex {
            pedals,
            practice: [practice(&|h| h == Hand::Left), practice(&|h| h == Hand::Right), practice(&|_| true)],
        };
    }

    /// How hard the song is to play; see [`crate::difficulty`].
    pub fn difficulty(&self) -> crate::difficulty::Difficulty {
        crate::difficulty::analyse(&self.notes, self.duration)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vlq(mut v: u32, out: &mut Vec<u8>) {
        let mut stack = vec![(v & 0x7F) as u8];
        v >>= 7;
        while v > 0 {
            stack.push((v & 0x7F) as u8 | 0x80);
            v >>= 7;
        }
        out.extend(stack.iter().rev());
    }

    /// A one-track file: `division` is the header's timing word; events are (delta, bytes).
    fn smf(division: [u8; 2], events: &[(u32, &[u8])]) -> Vec<u8> {
        smf_of(0, division, &[events])
    }

    /// The same with a format and several tracks.
    fn smf_of(format: u8, division: [u8; 2], tracks: &[&[(u32, &[u8])]]) -> Vec<u8> {
        let mut f = b"MThd\x00\x00\x00\x06\x00".to_vec();
        f.extend_from_slice(&[format, 0, tracks.len() as u8]);
        f.extend_from_slice(&division);
        for events in tracks {
            let mut track = Vec::new();
            for (d, bytes) in *events {
                vlq(*d, &mut track);
                track.extend_from_slice(bytes);
            }
            track.extend_from_slice(&[0x00, 0xFF, 0x2F, 0x00]);
            f.extend_from_slice(b"MTrk");
            f.extend_from_slice(&(track.len() as u32).to_be_bytes());
            f.extend(track);
        }
        f
    }

    const PPQ_480: [u8; 2] = [0x01, 0xE0];

    #[test]
    fn timecode_with_no_subframes_is_refused() {
        // 25 fps (0xE7 = -25), 0 ticks per frame: every tick would last forever.
        let f = smf([0xE7, 0x00], &[(0, &[0x90, 60, 80]), (10, &[0x80, 60, 0])]);
        assert!(parse(&f, "x").is_err());
    }

    #[test]
    fn notes_hours_apart_are_refused() {
        // 1 tick per beat at the slowest tempo, then a huge gap: billions of seconds.
        let f = smf([0x00, 0x01], &[(0, &[0xFF, 0x51, 0x03, 0xFF, 0xFF, 0xFF]), (0, &[0x90, 60, 80]), (0x0FFF_FFFF, &[0x80, 60, 0])]);
        assert!(parse(&f, "x").is_err());
    }

    #[test]
    fn tempo_zero_falls_back_to_the_default() {
        let f = smf(PPQ_480, &[(0, &[0xFF, 0x51, 0x03, 0, 0, 0]), (0, &[0x90, 60, 80]), (480, &[0x80, 60, 0])]);
        let s = parse(&f, "x").unwrap();
        assert!((s.duration - 0.5).abs() < 1e-9, "duration {}", s.duration);
        assert!((s.bpm - 120.0).abs() < 1e-9);
    }

    #[test]
    fn a_note_released_as_it_starts_still_ends() {
        let f = smf(PPQ_480, &[(0, &[0x90, 60, 80]), (0, &[0x80, 60, 0])]);
        let s = parse(&f, "x").unwrap();
        let on = s.events.iter().position(|e| matches!(e.kind, EventKind::NoteOn { .. })).unwrap();
        let off = s.events.iter().position(|e| matches!(e.kind, EventKind::NoteOff { .. })).unwrap();
        assert!(off > on, "the note-off must follow its note-on");
    }

    #[test]
    fn the_pedal_holds_the_last_notes_for_a_while() {
        // The key goes up at 0.5 s, the pedal at 3 s.
        let held = |up: u32| parse(&smf(PPQ_480, &[(0, &[0xB0, 64, 127]), (0, &[0x90, 60, 80]), (480, &[0x80, 60, 0]), (up, &[0xB0, 64, 0])]), "x").unwrap();
        let s = held(2400);
        assert!((s.duration - 0.5).abs() < 1e-9 && (s.end - 3.0).abs() < 1e-9, "ends at {}", s.end);
        // Pedal changes after the last note would keep playback going in silence: only the end is kept.
        assert_eq!(s.index.pedals[0], vec![(0, 127)]);
        assert!(s.events.iter().all(|e| e.time <= s.duration));
        let s = held(48_000);
        assert!((s.end - 8.5).abs() < 1e-9, "ends at {}", s.end);
        // And without the pedal, later changes of it don't count.
        let s = parse(&smf(PPQ_480, &[(0, &[0x90, 60, 80]), (480, &[0x80, 60, 0]), (480, &[0xB0, 64, 127]), (480, &[0xB0, 64, 0])]), "x").unwrap();
        assert!(s.end == s.duration && s.index.pedals[0].is_empty());
    }

    #[test]
    fn a_pedal_pressed_as_a_note_ends_comes_first() {
        let s = parse(&smf(PPQ_480, &[(0, &[0x90, 60, 80]), (480, &[0xB0, 64, 127]), (0, &[0x80, 60, 0])]), "x").unwrap();
        assert!(matches!(s.events[1].kind, EventKind::Control { .. }), "{:?}", s.events);
        assert!(matches!(s.events[2].kind, EventKind::NoteOff { .. }));
    }

    #[test]
    fn a_key_two_voices_share_is_expected_once() {
        let voice: &[(u32, &[u8])] = &[(0, &[0x90, 60, 80]), (480, &[0x80, 60, 0])];
        let s = parse(&smf_of(1, PPQ_480, &[voice, voice]), "x").unwrap();
        assert_eq!(s.index.practice[2].expected, vec![(0.0, 60)]);
        assert_eq!(s.index.practice[2].gates, vec![(0.0, 0, 1)]);
    }

    #[test]
    fn equal_notes_at_one_moment_are_one_note() {
        let mut evs: Vec<(u32, &[u8])> = vec![(0, &[0x90, 60, 100])];
        evs.extend(std::iter::repeat_n((0, &[0x90, 60, 80][..]), 99_999));
        evs.push((480, &[0x80, 60, 0]));
        evs.extend(std::iter::repeat_n((0, &[0x80, 60, 0][..]), 99_998));
        evs.push((480, &[0x80, 60, 0]));
        let s = parse(&smf(PPQ_480, &evs), "x").unwrap();
        assert_eq!((s.notes.len(), s.events.len(), s.tracks[0].notes), (1, 2, 1));
        assert_eq!((s.notes[0].velocity, s.notes[0].dur), (100, 1.0));
        assert_eq!(s.events[0].kind, EventKind::NoteOn { key: 60, velocity: 100 });
    }

    #[test]
    fn of_several_songs_in_one_file_the_first_with_notes_is_played() {
        let empty: &[(u32, &[u8])] = &[(0, &[0xFF, 0x51, 0x03, 0x0F, 0x42, 0x40])];
        let one: &[(u32, &[u8])] = &[(0, &[0x90, 60, 80]), (480, &[0x80, 60, 0])];
        let two: &[(u32, &[u8])] = &[(0, &[0x90, 72, 80]), (960, &[0x80, 72, 0])];
        let s = parse(&smf_of(2, PPQ_480, &[empty, one, two]), "x").unwrap();
        assert_eq!(s.notes.iter().map(|n| n.key).collect::<Vec<_>>(), vec![60]);
        assert!((s.duration - 0.5).abs() < 1e-9, "with its own tempo, {}", s.duration);
        assert_eq!(parse(&smf_of(1, PPQ_480, &[one, two]), "x").unwrap().notes.len(), 2);
    }

    #[test]
    fn a_very_long_text_is_cut() {
        let long = "many words ".repeat(100_000);
        let mut name = vec![0xFF, 0x03];
        vlq(long.len() as u32, &mut name);
        name.extend_from_slice(long.as_bytes());
        let s = parse(&smf(PPQ_480, &[(0, &name), (0, &[0x90, 60, 80]), (480, &[0x80, 60, 0])]), "x").unwrap();
        assert_eq!(s.subtitle.unwrap().chars().count(), 200);
        assert_eq!(s.tracks[0].name.chars().count(), 200);
        // Cut in the middle of a letter, in UTF-8 and in Shift-JIS, it stays readable.
        for lead in ["", "a", "ab"] {
            let text = format!("{lead}{}", "ピアノ".repeat(200));
            let start: String = text.chars().take(150).collect();
            let sjis = encoding_rs::SHIFT_JIS.encode(&text).0.into_owned();
            assert!(decode_text(text.as_bytes()).unwrap().starts_with(&start));
            assert!(decode_text(&sjis).unwrap().starts_with(&start));
        }
    }

    #[test]
    fn a_file_without_an_end_is_too_big() {
        assert!(read_all(std::io::repeat(0)).unwrap_err().to_string().contains("too big"));
        assert_eq!(read_all(&b"abc"[..]).unwrap(), b"abc");
    }

    #[test]
    fn many_stacked_notes_parse_quickly() {
        // 20,000 note-ons on one key, then 20,000 note-offs: quadratic matching took seconds.
        let mut evs: Vec<(u32, &[u8])> = Vec::new();
        for _ in 0..20_000 {
            evs.push((1, &[0x90, 60, 80]));
        }
        for _ in 0..20_000 {
            evs.push((1, &[0x80, 60, 0]));
        }
        let started = std::time::Instant::now();
        let s = parse(&smf(PPQ_480, &evs), "x").unwrap();
        assert_eq!(s.notes.len(), 20_000);
        assert!(started.elapsed().as_secs_f64() < 2.0, "took {:?}", started.elapsed());
    }

    /// Zips to almost nothing, and took several GB of memory.
    #[test]
    fn too_many_events_are_refused() {
        let mut track = vec![0, 0x90, 60, 1];
        track.resize(4 + 3 * (MAX_EVENTS + 1), 0);
        track[4..].chunks_exact_mut(3).for_each(|e| e.copy_from_slice(&[0, 60, 1]));
        let mut f = b"MThd\x00\x00\x00\x06\x00\x00\x00\x01\x01\xe0MTrk".to_vec();
        f.extend((track.len() as u32).to_be_bytes());
        f.extend(track);
        assert!(parse(&f, "x").unwrap_err().to_string().contains("too many notes"));
    }

    #[test]
    fn practice_sets_group_chords() {
        let f = smf(PPQ_480, &[(0, &[0x90, 72, 80]), (0, &[0x90, 76, 80]), (0, &[0x90, 40, 80]), (480, &[0x80, 72, 0]), (0, &[0x80, 76, 0]), (0, &[0x80, 40, 0]), (0, &[0x90, 74, 80]), (480, &[0x80, 74, 0])]);
        let s = parse(&f, "x").unwrap();
        let both = &s.index.practice[2];
        assert_eq!(both.expected.len(), 4);
        assert_eq!(both.gates.len(), 2);
        assert_eq!((both.gates[0].1, both.gates[0].2), (0, 3));
        let right = &s.index.practice[1];
        assert_eq!(right.expected.iter().map(|e| e.1).collect::<Vec<_>>(), vec![72, 76, 74]);
    }
}
