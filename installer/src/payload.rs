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
use std::path::Path;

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
    f.seek(SeekFrom::Start(offset))?;
    let mut json = vec![0u8; size as usize];
    f.read_exact(&mut json)?;
    serde_json::from_slice(&json).map(Some).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}

/// Reads a pack's header from the front of a stream.
#[allow(dead_code)]
pub fn read_pack_header(r: &mut impl Read) -> std::io::Result<PackHeader> {
    let mut magic = [0u8; 8];
    r.read_exact(&mut magic)?;
    if &magic != PACK_MAGIC {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "not a Kanade piano pack"));
    }
    let mut len = [0u8; 8];
    r.read_exact(&mut len)?;
    let len = u64::from_le_bytes(len);
    if len > 64 << 20 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "piano pack header is too large"));
    }
    let mut json = vec![0u8; len as usize];
    r.read_exact(&mut json)?;
    serde_json::from_slice(&json).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}
