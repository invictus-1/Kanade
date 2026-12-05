//! Builds Kanade's installers.
//!
//!   kanade-pack piano <out.pack> <name> <title> <base-url> <dest=source>...
//!       A downloadable piano pack, plus <out.pack>.json describing it for `setup --remote`.
//!   kanade-pack setup <kanade-setup.exe> <out.exe> <version> [--remote <pack.json>]... <dest=source>...
//!       The setup program with files appended; `--remote` packs are downloaded at install time.
//!
//! Each mapping puts a file, or a folder's contents, at `dest` inside the install
//! folder. Version-control leftovers (.git, .gitattributes, .gitignore) are skipped.

#[path = "../payload.rs"]
mod payload;

use payload::{Entry, Index, PackFile, PackHeader, Remote, MAGIC, PACK_MAGIC};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

const SKIP: [&str; 3] = [".git", ".gitattributes", ".gitignore"];

fn walk(dir: &Path, dest: &str, out: &mut Vec<(String, PathBuf)>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("read {}: {e}", dir.display())).flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if SKIP.contains(&name.as_str()) {
            continue;
        }
        let p = e.path();
        let d = if dest.is_empty() { name } else { format!("{dest}/{name}") };
        if p.is_dir() {
            walk(&p, &d, out);
        } else {
            out.push((d, p));
        }
    }
}

fn collect(mappings: &[String]) -> Vec<(String, PathBuf)> {
    let mut files = Vec::new();
    for m in mappings {
        let (dest, src) = m.split_once('=').unwrap_or_else(|| panic!("expected dest=source, got {m}"));
        let src = Path::new(src);
        if src.is_dir() {
            walk(src, dest.trim_matches('/'), &mut files);
        } else if src.is_file() {
            files.push((dest.trim_matches('/').to_string(), src.to_path_buf()));
        } else {
            panic!("{} doesn't exist", src.display());
        }
    }
    files
}

/// A writer that hashes and counts what passes through it.
struct Hashing<W: Write> {
    inner: W,
    hash: Sha256,
    len: u64,
}
impl<W: Write> Write for Hashing<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hash.update(&buf[..n]);
        self.len += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn piano(args: &[String]) {
    let [out, name, title, base, mappings @ ..] = args else {
        eprintln!("usage: kanade-pack piano <out.pack> <name> <title> <base-url> <dest=source>...");
        std::process::exit(2);
    };
    let files = collect(mappings);
    let sizes: Vec<u64> = files.iter().map(|(_, p)| p.metadata().expect("stat").len()).collect();
    let header = PackHeader { name: name.clone(), files: files.iter().zip(&sizes).map(|((d, _), s)| PackFile { path: d.clone(), size: *s }).collect() };
    let json = serde_json::to_vec(&header).unwrap();
    let mut w = Hashing { inner: BufWriter::with_capacity(8 << 20, File::create(out).expect("create pack")), hash: Sha256::new(), len: 0 };
    w.write_all(PACK_MAGIC).unwrap();
    w.write_all(&(json.len() as u64).to_le_bytes()).unwrap();
    w.write_all(&json).unwrap();
    for ((_, src), size) in files.iter().zip(&sizes) {
        let n = std::io::copy(&mut File::open(src).expect("open"), &mut w).expect("copy");
        assert_eq!(n, *size, "{} changed while packing", src.display());
    }
    w.flush().unwrap();
    let remote = Remote {
        name: name.clone(),
        title: title.clone(),
        url: format!("{}/{}.pack", base.trim_end_matches('/'), name),
        size: w.len,
        installed: sizes.iter().sum(),
        sha256: hex(&w.hash.finalize()),
    };
    std::fs::write(format!("{out}.json"), serde_json::to_vec_pretty(&remote).unwrap()).unwrap();
    println!("piano pack {name}: {} files, {:.2} GB, sha256 {}", files.len(), remote.size as f64 / 1e9, remote.sha256);
}

fn setup(args: &[String]) {
    let [setup, output, version, rest @ ..] = args else {
        eprintln!("usage: kanade-pack setup <kanade-setup.exe> <out.exe> <version> [--remote <pack.json>]... <dest=source>...");
        std::process::exit(2);
    };
    let mut remote = Vec::new();
    let mut mappings = Vec::new();
    let mut it = rest.iter();
    while let Some(a) = it.next() {
        if a == "--remote" {
            let f = it.next().expect("--remote needs a file");
            remote.push(serde_json::from_slice::<Remote>(&std::fs::read(f).expect("read remote")).expect("parse remote"));
        } else {
            mappings.push(a.clone());
        }
    }
    let files = collect(&mappings);
    let started = std::time::Instant::now();
    let program = std::fs::read(setup).expect("read setup program");
    let mut out = BufWriter::with_capacity(8 << 20, File::create(output).expect("create output"));
    out.write_all(&program).unwrap();
    let mut offset = program.len() as u64;
    let mut entries = Vec::new();
    for (dest, src) in &files {
        let mut f = File::open(src).unwrap_or_else(|e| panic!("open {}: {e}", src.display()));
        let size = std::io::copy(&mut f, &mut out).expect("copy file");
        entries.push(Entry { path: dest.clone(), offset, size });
        offset += size;
    }
    let total: u64 = entries.iter().map(|e| e.size).sum();
    let downloads: u64 = remote.iter().map(|r| r.size).sum();
    let index = Index { version: version.clone(), exe_size: program.len() as u64, total, files: entries, remote };
    let json = serde_json::to_vec(&index).unwrap();
    out.write_all(&json).unwrap();
    out.write_all(&offset.to_le_bytes()).unwrap();
    out.write_all(&(json.len() as u64).to_le_bytes()).unwrap();
    out.write_all(MAGIC).unwrap();
    out.flush().unwrap();
    println!(
        "packed {} files ({:.2} GB) into {} ({:.2} GB){} in {:.1} s",
        index.files.len(),
        total as f64 / 1e9,
        Path::new(output).display(),
        (offset + json.len() as u64 + 24) as f64 / 1e9,
        if downloads > 0 { format!(", downloading {:.2} GB of pianos", downloads as f64 / 1e9) } else { String::new() },
        started.elapsed().as_secs_f64()
    );
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("piano") => piano(&args[1..]),
        Some("setup") => setup(&args[1..]),
        _ => {
            eprintln!("usage: kanade-pack piano ... | kanade-pack setup ...  (see the top of kanade-pack.rs)");
            std::process::exit(2);
        }
    }
}
