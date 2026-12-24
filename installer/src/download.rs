//! Downloads a piano pack and unpacks it while it arrives, into a staging folder inside
//! the install folder: no archive copy, and the files are moved into place only after
//! the whole stream has passed its SHA-256 check. Dropped connections resume where they
//! stopped (HTTP Range).

use crate::words::{put, tr};
use crate::payload::{self, read_pack_header, PackHeader, Remote};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::Duration;

const MAX_FAILURES: u32 = 8;

fn other(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::Other, msg.into())
}

/// A response body that reconnects and resumes when the connection drops.
struct Resuming {
    agent: ureq::Agent,
    url: String,
    pos: u64,
    size: u64,
    body: Option<Box<dyn Read + Send + Sync>>,
    failures: u32,
    /// Times the stream reconnected part-way through.
    resumes: u32,
    /// Tests: drop the connection once this many bytes have arrived.
    drop_at: Option<u64>,
}

impl Resuming {
    fn connect(&mut self) -> io::Result<()> {
        let mut req = self.agent.get(&self.url);
        if self.pos > 0 {
            req = req.set("Range", &format!("bytes={}-", self.pos));
        }
        let resp = req.call().map_err(|e| match e {
            ureq::Error::Status(404, _) => other(tr("The piano download wasn't found on GitHub. This installer may be out of date; download a new one.")),
            ureq::Error::Status(code, _) => other(put("GitHub answered with an error ({code}) while downloading the pianos.", &[("code", &code)])),
            ureq::Error::Transport(t) => other(put("Couldn't reach GitHub to download the pianos. Check the internet connection and try again. ({e})", &[("e", &t)])),
        })?;
        if self.pos > 0 && resp.status() != 206 {
            return Err(other(tr("The download server can't resume, so the pianos would have to start over. Try again.")));
        }
        if self.pos > 0 {
            self.resumes += 1;
        }
        self.body = Some(Box::new(resp.into_reader()));
        Ok(())
    }

    fn fail(&mut self, e: io::Error) -> io::Result<()> {
        self.body = None;
        self.failures += 1;
        if self.failures > MAX_FAILURES {
            return Err(e);
        }
        std::thread::sleep(Duration::from_millis(500 * u64::from(self.failures.min(6))));
        Ok(())
    }
}

impl Read for Resuming {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.size || buf.is_empty() {
            return Ok(0);
        }
        loop {
            if self.body.is_none() {
                if let Err(e) = self.connect() {
                    // A 404 won't fix itself; anything else gets another try.
                    if e.to_string().contains("wasn't found") {
                        return Err(e);
                    }
                    self.fail(e)?;
                    continue;
                }
            }
            if self.drop_at.is_some_and(|at| self.pos >= at) {
                self.drop_at = None;
                self.body = None;
                continue;
            }
            let want = buf.len().min((self.size - self.pos) as usize);
            match self.body.as_mut().unwrap().read(&mut buf[..want]) {
                Ok(0) => self.fail(other(tr("The download stopped early.")))?,
                Ok(n) => {
                    self.pos += n as u64;
                    self.failures = 0;
                    return Ok(n);
                }
                Err(e) => self.fail(e)?,
            }
        }
    }
}

struct Hashed<R> {
    inner: R,
    hash: Sha256,
}

impl<R: Read> Read for Hashed<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.hash.update(&buf[..n]);
        Ok(n)
    }
}

/// Downloads `remote` into `dir`. `progress(bytes_of_pack_read, file)` is called often.
/// Returns the pack's header, which lists the files it installed.
pub fn install_pack(remote: &Remote, dir: &Path, progress: impl FnMut(u64, &str)) -> Result<PackHeader, String> {
    install_pack_with(remote, dir, None, progress).map(|(h, _)| h)
}

/// Downloads into a staging folder inside `dir` and moves the files into place only once
/// the whole pack has passed its SHA-256 check, so a damaged or tampered download never
/// lands among the installed files. The staging folder is removed whatever happens.
fn install_pack_with(remote: &Remote, dir: &Path, drop_at: Option<u64>, progress: impl FnMut(u64, &str)) -> Result<(PackHeader, u32), String> {
    // The name comes from the setup's own index; anything odd still gets a plain folder name.
    let name = if remote.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { remote.name.as_str() } else { "pack" };
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let staging = dir.join(format!(".kanade-staging-{name}-{}-{stamp}", std::process::id()));
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    // A download of this piano that was ended part-way left its staging folder, which can hold over a gigabyte.
    clear_staging(dir, Some(name));
    fs::create_dir(&staging).map_err(|e| e.to_string())?;
    let result = download_and_place(remote, dir, &staging, drop_at, progress);
    let _ = fs::remove_dir_all(&staging);
    result
}

/// Whether `folder` is a staging folder a download made: `.kanade-staging-<piano>-<process>-<time>`,
/// of the piano `name` if one is given.
fn is_staging(folder: &str, name: Option<&str>) -> bool {
    let Some(rest) = folder.strip_prefix(".kanade-staging-") else { return false };
    // The piano's name may hold dashes itself, so the two numbers are read from the end.
    let mut parts = rest.rsplitn(3, '-');
    let (Some(stamp), Some(pid), Some(piano)) = (parts.next(), parts.next(), parts.next()) else { return false };
    let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    number(stamp) && number(pid) && !piano.is_empty() && name.is_none_or(|n| n == piano)
}

/// Removes the staging folders that earlier downloads left in `dir` (only those of the piano `name`, if
/// given), and nothing else. Only when `dir` and the staging folder are real folders, not links. Inside,
/// a link is taken away itself and never followed, so nothing outside the staging folder is touched.
pub fn clear_staging(dir: &Path, name: Option<&str>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let path = e.path();
        if !is_staging(&e.file_name().to_string_lossy(), name) || crate::blocked_component(dir, &path).is_some() {
            continue;
        }
        remove_tree(&path);
    }
}

/// Removes `folder` and what is in it, without ever going through a link (or any other reparse point).
fn remove_tree(folder: &Path) {
    use std::os::windows::fs::MetadataExt;
    if let Ok(entries) = fs::read_dir(folder) {
        for e in entries.flatten() {
            let path = e.path();
            let Ok(m) = fs::symlink_metadata(&path) else { continue };
            if m.file_attributes() & 0x400 != 0 {
                // A link: only the link itself goes.
                let _ = if m.is_dir() || m.file_attributes() & 0x10 != 0 { fs::remove_dir(&path) } else { fs::remove_file(&path) };
            } else if m.is_dir() {
                remove_tree(&path);
            } else {
                let _ = fs::remove_file(&path);
            }
        }
    }
    let _ = fs::remove_dir(folder);
}

#[test]
fn old_staging_folders_go_and_nothing_else() {
    let root = std::env::temp_dir().join(format!("kanade-staging-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let (dir, outside) = (root.join("Kanade"), root.join("outside"));
    let link = |at: &Path, to: &Path| {
        let out = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(at).arg(to).output().unwrap();
        assert!(out.status.success(), "{} -> {}: {}", at.display(), to.display(), String::from_utf8_lossy(&out.stdout));
    };
    let fill = |d: &Path| {
        fs::create_dir_all(d.join("instruments/salamander/Samples")).unwrap();
        fs::write(d.join("instruments/salamander/Samples/C4v8.flac"), "x").unwrap();
    };
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("theirs.txt"), "x").unwrap();
    let old_same = dir.join(".kanade-staging-salamander-4242-1765800000000000000");
    let old_other = dir.join(".kanade-staging-accurate-salamander-4242-1765800000000000000");
    for d in [&old_same, &old_other] {
        fill(d);
    }
    // A link planted inside a staging folder, and one in place of a staging folder.
    link(&old_same.join("instruments").join("elsewhere"), &outside);
    let planted = dir.join(".kanade-staging-salamander-1-2");
    link(&planted, &outside);
    // Not staging folders, though the names come close.
    for keep in [".kanade-staging-salamander", ".kanade-staging-salamander-x-1", "instruments"] {
        fill(&dir.join(keep));
    }

    clear_staging(&dir, Some("salamander"));
    assert!(!old_same.exists(), "the old staging folder of this piano goes");
    assert!(old_other.exists(), "another piano's stays");
    assert!(outside.join("theirs.txt").exists(), "nothing behind a link is touched");
    assert!(fs::symlink_metadata(&planted).is_ok(), "a link in place of a staging folder is left alone");
    for keep in [".kanade-staging-salamander", ".kanade-staging-salamander-x-1", "instruments"] {
        assert!(dir.join(keep).join("instruments/salamander/Samples/C4v8.flac").exists(), "{keep}");
    }
    // The uninstaller's turn: every piano's.
    clear_staging(&dir, None);
    assert!(!old_other.exists() && outside.join("theirs.txt").exists());
    // The install folder itself is a link: nothing is done.
    let real = root.join("real");
    let old = real.join(".kanade-staging-salamander-7-8");
    fill(&old);
    let linked = root.join("linked");
    link(&linked, &real);
    clear_staging(&linked, None);
    assert!(old.join("instruments/salamander/Samples/C4v8.flac").exists());

    let _ = fs::remove_dir(&planted);
    let _ = fs::remove_dir(&linked);
    assert!(outside.join("theirs.txt").exists());
    fs::remove_dir_all(&root).unwrap();
}

fn pack_paths(name: &str, header: &PackHeader) -> Result<Vec<std::path::PathBuf>, String> {
    if name.is_empty() || header.name != name || header.files.is_empty()
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(tr("The piano download has an unexpected name or is empty."));
    }
    let folder = format!("instruments/{name}/");
    let mut seen = std::collections::HashSet::new();
    let mut places = Vec::with_capacity(header.files.len());
    for f in &header.files {
        let rel = payload::safe_path(&f.path).ok_or_else(|| tr("The piano download contains an unsafe file name."))?;
        if !f.path.starts_with(&folder) || !seen.insert(f.path.to_lowercase())
            || crate::PROTECTED.iter().any(|p| rel.as_os_str().eq_ignore_ascii_case(p)) {
            return Err(tr("The piano download contains a duplicate file or a file outside its folder."));
        }
        places.push(rel);
    }
    Ok(places)
}

#[test]
fn one_piano_only() {
    let header = |names: &[&str]| PackHeader {
        name: "one".into(),
        files: names.iter().map(|p| payload::PackFile { path: p.to_string(), size: 2 }).collect(),
    };
    let one = "instruments/one/A.wav";
    assert!(pack_paths("one", &header(&[one])).is_ok());
    assert!(pack_paths("two", &header(&[one])).is_err());
    for bad in ["instruments/one/a.wav", "instruments/two/x.sfz", "instruments/one/../x", "sfizz.dll"] {
        assert!(pack_paths("one", &header(&[one, bad])).is_err());
    }
}

fn download_and_place(remote: &Remote, dir: &Path, staging: &Path, drop_at: Option<u64>, mut progress: impl FnMut(u64, &str)) -> Result<(PackHeader, u32), String> {
    let agent = ureq::AgentBuilder::new()
        .https_only(true)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(30))
        .user_agent(concat!("Kanade-Setup/", env!("CARGO_PKG_VERSION")))
        .build();
    let stream = Resuming { agent, url: remote.url.clone(), pos: 0, size: remote.size, body: None, failures: 0, resumes: 0, drop_at };
    let mut r = Hashed { inner: stream, hash: Sha256::new() };
    let (header, header_len) = read_pack_header(&mut r, remote.size).map_err(|e| e.to_string())?;
    // Every name is checked before anything is written, and the sizes must add up to the pack.
    let places = pack_paths(&remote.name, &header)?;
    if places.iter().any(|rel| crate::blocked_component(dir, &dir.join(rel)).is_some()) {
        return Err(tr("The piano folder contains a link or unreadable path."));
    }
    let total = header.files.iter().try_fold(header_len, |sum, f| sum.checked_add(f.size));
    if total != Some(remote.size) || header_len.checked_add(remote.installed) != Some(remote.size) {
        return Err(tr("The piano download was damaged on the way. Try again."));
    }
    let mut buf = vec![0u8; 1 << 20];
    for (f, rel) in header.files.iter().zip(&places) {
        let target = staging.join(rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| put("Couldn't create {folder}: {e}", &[("folder", &parent.display()), ("e", &e)]))?;
        }
        let mut out = File::create_new(&target).map_err(|e| put("Couldn't write {file}: {e}", &[("file", &target.display()), ("e", &e)]))?;
        let mut left = f.size;
        while left > 0 {
            let chunk = left.min(buf.len() as u64) as usize;
            let n = r.read(&mut buf[..chunk]).map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(tr("The piano download ended early. Try again."));
            }
            out.write_all(&buf[..n]).map_err(|e| put("Couldn't write {file}: {e}", &[("file", &target.display()), ("e", &e)]))?;
            left -= n as u64;
            progress(r.inner.pos, &f.path);
        }
    }
    let digest: String = r.hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if r.inner.pos != remote.size || digest != remote.sha256 {
        return Err(tr("The piano download was damaged on the way. Try again."));
    }
    // Verified: move each file over whatever was there (same drive, so this is quick).
    for rel in &places {
        let from = staging.join(rel);
        let to = dir.join(rel);
        if !to.starts_with(dir) || crate::blocked_component(dir, &to).is_some() || crate::blocked_component(staging, &from).is_some() {
            return Err(tr("The piano download contains an unsafe file name."));
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|e| put("Couldn't create {folder}: {e}", &[("folder", &parent.display()), ("e", &e)]))?;
        }
        // `rename` replaces an existing file on Windows.
        fs::rename(&from, &to).map_err(|e| put("Couldn't write {file}: {e}", &[("file", &to.display()), ("e", &e)]))?;
    }
    Ok((header, r.inner.resumes))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Downloads a published pack through a connection that drops part-way:
    ///   KANADE_TEST_PACK=dist-installer/pianos/salamander.pack.json cargo test --release -p kanade-setup download
    #[test]
    fn download_resumes_and_verifies() {
        let Ok(json) = std::env::var("KANADE_TEST_PACK") else { return };
        let remote: Remote = serde_json::from_slice(&fs::read(json).unwrap()).unwrap();
        let dir = std::env::temp_dir().join(format!("kanade-pack-test-{}", std::process::id()));
        let started = std::time::Instant::now();
        let (header, resumes) = install_pack_with(&remote, &dir, Some(remote.size / 3), |_, _| {}).expect("download");
        let secs = started.elapsed().as_secs_f64();
        let bytes: u64 = header.files.iter().map(|f| fs::metadata(dir.join(f.path.replace('/', "\\"))).unwrap().len()).sum();
        let staging_left = fs::read_dir(&dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with(".kanade-staging-"));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(bytes, remote.installed);
        assert!(!staging_left, "the staging folder should be gone");
        assert!(resumes >= 1, "the dropped connection should have resumed");
        println!("{}: {} files, {:.0} MB in {secs:.0} s ({:.1} MB/s), resumed {resumes}x", remote.name, header.files.len(), remote.size as f64 / 1e6, remote.size as f64 / 1e6 / secs);
    }
}
