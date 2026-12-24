//! Finds every text Kanade says, in both halves, the player and the setup, and holds `lang/*.json` against them:
//! each has all six languages, the same places to fill, and the forms its numbers need.
//!
//! A new text: write it as `t("…")` in a page or `tr("…")` in Rust, then add it to the six files.

use crate::words::{put, set, tr, Lang};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

/// Every key with where it was found, and the English for a single one where things are counted.
type Found = BTreeMap<String, (String, Option<String>)>;

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

fn files(dir: &str, kinds: &[&str], into: &mut Vec<(String, String)>) {
    let mut all: Vec<_> = std::fs::read_dir(root().join(dir)).unwrap().map(|e| e.unwrap()).collect();
    all.sort_by_key(|e| e.file_name());
    for e in all {
        let path = format!("{dir}/{}", e.file_name().to_str().unwrap());
        if e.path().is_dir() {
            files(&path, kinds, into);
        } else if kinds.iter().any(|k| path.ends_with(k)) {
            into.push((path, std::fs::read_to_string(e.path()).unwrap().replace("\r\n", "\n")));
        }
    }
}

/// The text in double quotes that `s` starts with.
fn quoted(s: &str) -> Option<String> {
    let s = s.strip_prefix('"')?;
    let (mut out, mut signs) = (String::new(), s.chars());
    loop {
        match signs.next()? {
            '"' => return Some(out),
            '\n' => return None,
            '\\' => out.push(match signs.next()? {
                'n' => '\n',
                c => c,
            }),
            c => out.push(c),
        }
    }
}

/// What follows each `word` in the code, where it stands alone and not in a comment.
fn after<'a>(code: &'a str, word: &'a str) -> impl Iterator<Item = &'a str> {
    code.match_indices(word).filter_map(move |(at, _)| {
        let line = &code[code[..at].rfind('\n').map_or(0, |n| n + 1)..at];
        let joined = code[..at].ends_with(|c: char| c.is_alphanumeric() || "_.$".contains(c));
        (!joined && !line.contains("//") && !line.trim_end().ends_with("fn")).then(|| &code[at + word.len()..])
    })
}

fn found() -> (Found, Vec<String>) {
    let (mut all, mut wrong) = (Found::new(), Vec::new());
    let mut add = |key: String, path: &str, one: Option<String>| {
        let known = all.entry(key).or_insert_with(|| (path.to_string(), None));
        known.1 = known.1.take().or(one);
    };

    let mut pages = Vec::new();
    files("src", &[".ts", ".tsx"], &mut pages);
    files("setup", &[".ts", ".tsx"], &mut pages);
    for (path, code) in pages.iter().filter(|(p, _)| !p.ends_with("/words.ts") && !p.ends_with("/rich.tsx")) {
        for word in ["t(", "say(", "tn(", "<Rich text="] {
            for rest in after(code, word) {
                let Some(key) = quoted(rest) else {
                    wrong.push(format!("{path}: {word}{} isn't a text in quotes (td is for those)", rest.chars().take(30).collect::<String>()));
                    continue;
                };
                let one = (word == "tn(").then(|| rest.split_once("one: ").and_then(|r| quoted(r.1)).unwrap_or_default());
                add(key, path, one);
            }
        }
    }

    let mut rust = Vec::new();
    files("src-tauri/src", &[".rs"], &mut rust);
    files("installer/src", &[".rs"], &mut rust);
    for (path, code) in rust.iter().filter(|(p, _)| !p.ends_with("/words.rs") && !p.ends_with("/words_list.rs")) {
        for word in ["tr(", "put("] {
            for key in after(code, word).filter_map(quoted) {
                add(key, path, None);
            }
        }
        if path.ends_with("src/lib.rs") {
            after(code, "detail: ").filter_map(quoted).for_each(|key| add(key, path, None));
        }
        if path.ends_with("/problem_list.rs") {
            for line in code.lines().filter(|l| l.starts_with("    ") && l.trim_end().ends_with("\";")) {
                line.match_indices(", \"").filter_map(|(at, _)| quoted(&line[at + 2..])).for_each(|key| add(key, path, None));
            }
        }
    }
    // Why a song can't be played, put into a sentence of `lib.rs`.
    let midi = std::fs::read_to_string(root().join("engine/src/midi.rs")).unwrap();
    after(&midi, "bail!(").filter_map(quoted).filter(|k| k.starts_with("the file")).for_each(|key| add(key, "engine/src/midi.rs", None));
    (all, wrong)
}

fn places(text: &str) -> BTreeSet<&str> {
    text.split('{').skip(1).filter_map(|p| Some(p.split_once('}')?.0)).collect()
}

fn forms(l: Lang) -> usize {
    match l {
        Lang::Ru => 3,
        Lang::Zh | Lang::Ja | Lang::Ko => 1,
        _ => 2,
    }
}

#[test]
fn every_text_is_there_in_every_language() {
    let (all, mut wrong) = found();
    assert!(all.len() > 600, "only {} texts found", all.len());
    for l in Lang::ALL.into_iter().filter(|l| *l != Lang::En) {
        let table: BTreeMap<String, Value> = serde_json::from_str(l.file()).unwrap_or_else(|e| panic!("lang/{}.json: {e}", l.tag()));
        assert_eq!(l.file().lines().filter(|line| line.starts_with("  \"")).count(), table.len(), "lang/{}.json has a text twice", l.tag());
        let mut say = |key: &str, what: String| wrong.push(format!("lang/{}.json: {key:?} {what}", l.tag()));
        for key in table.keys().filter(|k| !all.contains_key(*k)) {
            say(key, "isn't used anywhere".into());
        }
        for (key, (path, one)) in &all {
            let texts: Vec<&str> = match (table.get(key), one) {
                (Some(Value::String(s)), None) => vec![s],
                (Some(Value::Array(a)), Some(_)) if a.len() == forms(l) => a.iter().filter_map(Value::as_str).collect(),
                (None, _) => {
                    say(key, format!("is missing ({path})"));
                    continue;
                }
                (_, one) => {
                    say(key, one.as_ref().map_or("needs one text".into(), |_| format!("needs {} forms", forms(l))));
                    continue;
                }
            };
            for text in texts {
                let (want, mut has) = (places(key), places(text));
                // "One song" can do without its number.
                if one.is_some() && want.contains("n") {
                    has.insert("n");
                }
                if has != want {
                    say(key, format!("has other places: {text:?}"));
                }
                if text.trim() != text || text.is_empty() || text.contains("||") {
                    say(key, format!("isn't a clean text: {text:?}"));
                }
            }
        }
    }
    wrong.extend(all.iter().filter(|(_, (_, one))| one.as_deref() == Some("")).map(|(k, (path, _))| format!("{path}: {k:?} has no English for a single one")));
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn the_language_of_windows_is_understood() {
    for (tag, l) in [("de-AT", Lang::De), ("de", Lang::De), ("zh-TW", Lang::Zh), ("zh_Hans_CN", Lang::Zh), ("es-419", Lang::Es), ("ja-JP", Lang::Ja), ("ko", Lang::Ko), ("ru-RU", Lang::Ru), ("pt-BR", Lang::En), ("en-GB", Lang::En), ("", Lang::En), ("deutsch", Lang::En)] {
        assert_eq!(Lang::from_tag(tag), l, "{tag}");
    }
    // Austria, Taiwan, Mexico, Russia, Japan, Korea; Brazil and the USA.
    for (id, l) in [(0x0c07, Lang::De), (0x0404, Lang::Zh), (0x080a, Lang::Es), (0x0419, Lang::Ru), (0x0411, Lang::Ja), (0x0412, Lang::Ko), (0x0416, Lang::En), (0x0409, Lang::En)] {
        assert_eq!(Lang::from_id(id), l, "{id:#x}");
    }
}

#[test]
fn a_text_is_said_in_the_language_of_now() {
    let missing = "{file} is a made-up text||with a hint";
    assert_eq!(tr("Kanade is already up to date."), "Kanade is already up to date.");
    set(Lang::De);
    assert_eq!(tr("Kanade is already up to date."), "Kanade ist schon auf dem neuesten Stand.");
    assert_eq!(put("GitHub answered with an error ({code}).", &[("code", &503)]), "GitHub hat mit einem Fehler geantwortet (503).");
    // Not translated: English, without its hint. What is put in isn't filled again.
    assert_eq!(put(missing, &[("file", &"{file}")]), "{file} is a made-up text");
}
