//! The installer's payload, and the piano packs it can download.
//!
//! Layout of `Kanade Setup.exe`:
//!   [the setup program itself][file 1][file 2]...[index JSON][index offset u64][index length u64][MAGIC]
//! Windows ignores bytes after the program image, so the exe still runs; the setup
//! reads the trailer from its own file to find what to install.
//!
//! A piano pack (`*.pack`, published as a GitHub release asset) is made to be read
//! front to back while it downloads:
//!   [PACK_MAGIC][header length u64][header JSON][file 1][file 2]...
//! Its SHA-256 is listed in the setup's index, so a damaged download is caught.

use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub const MAGIC: &[u8; 8] = b"KNDPAK01";
pub const PACK_MAGIC: &[u8; 8] = b"KNDSTRM1";

#[derive(Serialize, Deserialize, Clone)]
pub struct Entry {
    /// "/"-separated path inside the install folder.
    pub path: String,
    pub offset: u64,
    pub size: u64,
}

/// A piano pack to download during install.
#[derive(Serialize, Deserialize, Clone)]
pub struct Remote {
    /// Short id, also the asset's file name without ".pack".
    pub name: String,
    /// What the setup shows while it downloads ("the concert grand").
    pub title: String,
    pub url: String,
    /// Bytes of the whole pack file.
    pub size: u64,
    /// Bytes of the files in it, as installed.
    pub installed: u64,
    pub sha256: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Index {
    pub version: String,
    /// Length of the setup program before the payload; the uninstaller is this part alone.
    pub exe_size: u64,
    pub total: u64,
    pub files: Vec<Entry>,
    /// Piano packs to download (the web installer); empty when everything is inside.
    #[serde(default)]
    pub remote: Vec<Remote>,
}

/// The header at the start of a piano pack.
#[derive(Serialize, Deserialize, Clone)]
pub struct PackHeader {
    pub name: String,
    /// Files in the order their bytes follow the header.
    pub files: Vec<PackFile>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PackFile {
    pub path: String,
    pub size: u64,
}

/// Reads the index from a packed setup exe; `None` when it carries no payload.
#[allow(dead_code)]
pub fn read_index(exe: &Path) -> std::io::Result<Option<Index>> {
    let mut f = File::open(exe)?;
    let len = f.metadata()?.len();
    if len < 24 {
        return Ok(None);
    }
    f.seek(SeekFrom::End(-24))?;
    let mut tail = [0u8; 24];
    f.read_exact(&mut tail)?;
    if &tail[16..] != MAGIC {
        return Ok(None);
    }
    let offset = u64::from_le_bytes(tail[0..8].try_into().unwrap());
    let size = u64::from_le_bytes(tail[8..16].try_into().unwrap());
    // A damaged or doctored trailer mustn't make us allocate (or read) more than the file holds.
    let body = len - 24;
    if offset > body || size > body - offset || size > MAX_JSON {
        return Err(invalid("the installer's file list is damaged"));
    }
    f.seek(SeekFrom::Start(offset))?;
    let mut json = vec![0u8; size as usize];
    f.read_exact(&mut json)?;
    let index: Index = serde_json::from_slice(&json).map_err(invalid)?;
    // The program and every file must lie before the index.
    let fits = |start: u64, n: u64| start.checked_add(n).is_some_and(|end| end <= offset);
    if !fits(0, index.exe_size) || !index.files.iter().all(|e| fits(e.offset, e.size)) {
        return Err(invalid("the installer's file list is damaged"));
    }
    Ok(Some(index))
}

/// The largest index or pack header we'll read.
const MAX_JSON: u64 = 64 << 20;

fn invalid(e: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, e)
}

/// Reads a pack's header from the front of a stream of `stream_len` bytes. Returns the
/// header and the bytes it took, so the caller can check the files fill exactly the rest.
#[allow(dead_code)]
pub fn read_pack_header(r: &mut impl Read, stream_len: u64) -> std::io::Result<(PackHeader, u64)> {
    let mut magic = [0u8; 8];
    r.read_exact(&mut magic)?;
    if &magic != PACK_MAGIC {
        return Err(invalid("not a Kanade piano pack"));
    }
    let mut len = [0u8; 8];
    r.read_exact(&mut len)?;
    let len = u64::from_le_bytes(len);
    // Checked against the pack's published size before allocating anything.
    if len > MAX_JSON || len > stream_len.saturating_sub(16) {
        return Err(invalid("piano pack header is too large"));
    }
    let mut json = vec![0u8; len as usize];
    r.read_exact(&mut json)?;
    let header = serde_json::from_slice(&json).map_err(invalid)?;
    Ok((header, 16 + len))
}

/// Windows device names: a file called "CON" or "nul.txt" opens the device, not a file.
const RESERVED: [&str; 24] = [
    "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
    "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Turns a "/"-separated path from the payload, a pack or an install record into a relative
/// Windows path, or `None` if it could reach anywhere but inside the install folder. Every
/// part must be a plain name: not empty, "." or "..", no drive, UNC or device name, no "\"
/// or ":" (which Windows reads as a separator or a stream), and no trailing dot or space
/// (which Windows silently drops, so "kanade.exe." would be "kanade.exe").
#[allow(dead_code)]
pub fn safe_path(path: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in path.split('/') {
        let bad_char = |c: char| c.is_control() || matches!(c, '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*');
        if part.is_empty() || part == "." || part == ".." || part.chars().any(bad_char) || part.ends_with(['.', ' ']) {
            return None;
        }
        let stem = part.split('.').next().unwrap_or(part).trim_end();
        if RESERVED.iter().any(|r| stem.eq_ignore_ascii_case(r)) {
            return None;
        }
        out.push(part);
    }
    Some(out)
}

/// `dir` joined with a payload path, if the path is safe and the result stays inside `dir`.
#[allow(dead_code)]
pub fn inside(dir: &Path, path: &str) -> Option<PathBuf> {
    let p = dir.join(safe_path(path)?);
    p.starts_with(dir).then_some(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_paths_stay_inside() {
        assert_eq!(safe_path("instruments/a/b.wav"), Some(PathBuf::from(r"instruments\a\b.wav")));
        assert!(safe_path("instruments/salamander/Salamander Grand Piano V3.sfz").is_some());
        assert!(safe_path("songs/Prelude in C (BWV 846).mid").is_some());
        for bad in [
            "", "/", "/x", "a//b", "a/", "./a", "a/./b", "..", "../x", "a/../b", r"..\x", r"\x", r"\\host\share\x", "C:x", "C:/x", "a/b:stream", "CON",
            "con", "nul.txt", "a/COM1", "LPT9.wav", "conin$", "a/b.", "a/b ", "x\0y", "a\tb", "a?b", "a*b",
        ] {
            assert!(safe_path(bad).is_none(), "{bad:?} should be refused");
        }
        let dir = Path::new(r"C:\Kanade");
        assert_eq!(inside(dir, "instruments/x.wav"), Some(dir.join(r"instruments\x.wav")));
        assert!(inside(dir, "a/../../evil.dll").is_none());
    }
}
