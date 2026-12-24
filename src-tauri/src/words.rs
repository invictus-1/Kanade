//! What Kanade's own half says to people, in their language: the page has the same in `src/words.ts`. The English
//! text is the key; a missing translation stays English. `lang/*.json` hold the rest, and `words_list.rs` finds
//! every key and checks them. Kanade's setup uses this file too.
//!
//! In a key `{name}` is a place to fill, and what follows `||` is a hint for translators that nobody sees.
#![allow(dead_code)]

use std::collections::HashMap;
use std::fmt::Display;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    En,
    De,
    Es,
    Ru,
    Zh,
    Ja,
    Ko,
}

impl Lang {
    pub const ALL: [Self; 7] = [Self::En, Self::De, Self::Es, Self::Ru, Self::Zh, Self::Ja, Self::Ko];

    pub fn tag(self) -> &'static str {
        ["en", "de", "es", "ru", "zh", "ja", "ko"][self as usize]
    }

    /// `de`, `de-AT` or `zh_Hans_CN`; anything Kanade doesn't speak is English.
    pub fn from_tag(tag: &str) -> Self {
        let first = tag.split(['-', '_', '.']).next().unwrap_or("");
        Self::ALL.into_iter().find(|l| l.tag().eq_ignore_ascii_case(first)).unwrap_or(Self::En)
    }

    /// The language Windows itself is shown in.
    #[cfg(windows)]
    pub fn from_windows() -> Self {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetUserDefaultUILanguage() -> u16;
        }
        Self::from_id(unsafe { GetUserDefaultUILanguage() })
    }

    /// The lower ten bits of Windows' number are the language, the others where it's spoken.
    pub fn from_id(id: u16) -> Self {
        match id & 0x3ff {
            0x07 => Self::De,
            0x0a => Self::Es,
            0x19 => Self::Ru,
            0x04 => Self::Zh,
            0x11 => Self::Ja,
            0x12 => Self::Ko,
            _ => Self::En,
        }
    }

    pub fn file(self) -> &'static str {
        match self {
            Self::En => "{}",
            Self::De => include_str!("../../lang/de.json"),
            Self::Es => include_str!("../../lang/es.json"),
            Self::Ru => include_str!("../../lang/ru.json"),
            Self::Zh => include_str!("../../lang/zh.json"),
            Self::Ja => include_str!("../../lang/ja.json"),
            Self::Ko => include_str!("../../lang/ko.json"),
        }
    }
}

/// The language Kanade starts in. Only the real one asks Windows: a copy made for tests speaks English on every
/// PC, or what `KANADE_LANGUAGE` says.
#[cfg(windows)]
pub fn system(real: bool) -> Lang {
    if real {
        return Lang::from_windows();
    }
    std::env::var("KANADE_LANGUAGE").map_or(Lang::En, |l| Lang::from_tag(&l))
}

#[cfg(not(test))]
mod now {
    use super::*;
    use std::sync::atomic::{AtomicU8, Ordering::Relaxed};
    static NOW: AtomicU8 = AtomicU8::new(0);
    pub fn set(l: Lang) {
        NOW.store(l as u8, Relaxed);
    }
    pub fn lang() -> Lang {
        Lang::ALL[NOW.load(Relaxed) as usize]
    }
}

/// Tests run side by side, so each has its own.
#[cfg(test)]
mod now {
    use super::*;
    thread_local!(static NOW: std::cell::Cell<Lang> = const { std::cell::Cell::new(Lang::En) });
    pub fn set(l: Lang) {
        NOW.set(l);
    }
    pub fn lang() -> Lang {
        NOW.get()
    }
}
pub use now::{lang, set};

type Table = HashMap<String, serde_json::Value>;

fn table(l: Lang) -> &'static Table {
    static TABLES: [OnceLock<Table>; Lang::ALL.len()] = [const { OnceLock::new() }; Lang::ALL.len()];
    TABLES[l as usize].get_or_init(|| serde_json::from_str(l.file()).unwrap_or_default())
}

/// A text in the language of now.
pub fn tr(key: &str) -> String {
    match table(lang()).get(key) {
        Some(serde_json::Value::String(s)) => s.clone(),
        _ => key.split("||").next().unwrap_or(key).to_string(),
    }
}

/// The same with its places filled. What is put in isn't looked at again.
pub fn put(key: &str, values: &[(&str, &dyn Display)]) -> String {
    let text = tr(key);
    let (mut out, mut rest) = (String::new(), text.as_str());
    while let Some(a) = rest.find('{') {
        let Some(b) = rest[a..].find('}') else { break };
        out.push_str(&rest[..a]);
        match values.iter().find(|(name, _)| *name == &rest[a + 1..a + b]) {
            Some((_, v)) => out.push_str(&v.to_string()),
            None => out.push_str(&rest[a..=a + b]),
        }
        rest = &rest[a + b + 1..];
    }
    out + rest
}
