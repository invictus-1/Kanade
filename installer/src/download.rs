//! Downloads a piano pack and unpacks it while it arrives: no temporary copy, so the
//! disk only ever holds the installed files. Dropped connections resume where they
//! stopped (HTTP Range), and the whole stream is checked against its SHA-256.

use crate::payload::{read_pack_header, PackHeader, Remote};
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
}

impl Resuming {
    fn connect(&mut self) -> io::Result<()> {
        let mut req = self.agent.get(&self.url);
        if self.pos > 0 {
            req = req.set("Range", &format!("bytes={}-", self.pos));
        }
        let resp = req.call().map_err(|e| match e {
            ureq::Error::Status(404, _) => other("The piano download wasn't found on GitHub. This installer may be out of date; download a new one."),
            ureq::Error::Status(code, _) => other(format!("GitHub answered with an error ({code}) while downloading the pianos.")),
            ureq::Error::Transport(t) => other(format!("Couldn't reach GitHub to download the pianos. Check the internet connection and try again. ({t})")),
        })?;
        if self.pos > 0 && resp.status() != 206 {
            return Err(other("The download server can't resume, so the pianos would have to start over. Try again."));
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
            let want = buf.len().min((self.size - self.pos) as usize);
            match self.body.as_mut().unwrap().read(&mut buf[..want]) {
                Ok(0) => self.fail(other("The download stopped early."))?,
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
pub fn install_pack(remote: &Remote, dir: &Path, mut progress: impl FnMut(u64, &str)) -> Result<PackHeader, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(30))
        .user_agent(concat!("Kanade-Setup/", env!("CARGO_PKG_VERSION")))
        .build();
    let stream = Resuming { agent, url: remote.url.clone(), pos: 0, size: remote.size, body: None, failures: 0 };
    let mut r = Hashed { inner: stream, hash: Sha256::new() };
    let header = read_pack_header(&mut r).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    for f in &header.files {
        if f.path.contains("..") || f.path.starts_with('/') || f.path.contains(':') {
            return Err("The piano download contains an unsafe file name.".into());
        }
        let target = dir.join(f.path.replace('/', "\\"));
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
        }
        let mut out = File::create(&target).map_err(|e| format!("Couldn't write {}: {e}", target.display()))?;
        let mut left = f.size;
        while left > 0 {
            let chunk = left.min(buf.len() as u64) as usize;
            let n = r.read(&mut buf[..chunk]).map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("The piano download ended early. Try again.".into());
            }
            out.write_all(&buf[..n]).map_err(|e| format!("Couldn't write {}: {e}", target.display()))?;
            left -= n as u64;
            progress(r.inner.pos, &f.path);
        }
    }
    let digest: String = r.hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if r.inner.pos != remote.size || digest != remote.sha256 {
        return Err("The piano download was damaged on the way. Try again.".into());
    }
    Ok(header)
}
