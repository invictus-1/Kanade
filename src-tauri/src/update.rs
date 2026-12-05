//! Updates from GitHub. Checks the latest release and, on request, downloads its web
//! installer, checks it against the SHA-256 GitHub publishes for it, and runs it with
//! `--update`: Setup then waits for Kanade to close, installs over it (keeping the pianos,
//! settings and progress) and opens Kanade again.

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const REPO: &str = "invictus-1/Kanade";

/// True when `url` starts with `prefix`, ignoring case: GitHub owner and repository names are
/// case-insensitive, and its download links follow the repository's current spelling.
fn starts_with_ci(url: &str, prefix: &str) -> bool {
    url.get(..prefix.len()).is_some_and(|p| p.eq_ignore_ascii_case(prefix))
}

/// The web installer among a release's assets (small; the pianos already installed are kept),
/// never the offline one, and only from Kanade's own repository.
fn web_installer(release: &Value) -> Option<Asset> {
    let prefix = format!("https://github.com/{REPO}/releases/download/");
    release["assets"].as_array().into_iter().flatten().find_map(|a| {
        let name = a["name"].as_str()?.to_ascii_lowercase();
        let url = a["browser_download_url"].as_str()?;
        let wanted = name.starts_with("kanade") && name.contains("setup") && name.ends_with(".exe") && !name.contains("offline");
        (wanted && starts_with_ci(url, &prefix)).then(|| Asset {
            url: url.to_string(),
            size: a["size"].as_u64().unwrap_or(0),
            sha256: a["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).map(str::to_ascii_lowercase),
        })
    })
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current: String,
    latest: String,
    /// The latest release is newer than this copy.
    newer: bool,
    title: String,
    /// The release notes (GitHub Markdown).
    notes: String,
    page: String,
    published: String,
    /// Bytes to download (the web installer).
    size: u64,
}

struct Asset {
    url: String,
    size: u64,
    sha256: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: u64,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .user_agent(concat!("Kanade/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// "v0.1.2" or "0.1.2-beta" → (0, 1, 2).
fn version(s: &str) -> Option<(u64, u64, u64)> {
    let core = s.trim().trim_start_matches(['v', 'V']).split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    Some((parts.next()??, parts.next().flatten().unwrap_or(0), parts.next().flatten().unwrap_or(0)))
}

fn latest() -> Result<(UpdateInfo, Option<Asset>), String> {
    let resp = agent()
        .get(&format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(404, _) => "No releases have been published yet.".to_string(),
            ureq::Error::Status(403 | 429, _) => "GitHub is limiting requests right now. Try again in a few minutes.".to_string(),
            ureq::Error::Status(code, _) => format!("GitHub answered with an error ({code})."),
            ureq::Error::Transport(_) => "Couldn't reach GitHub. Check the internet connection and try again.".to_string(),
        })?;
    let body = resp.into_string().map_err(|e| format!("Couldn't read GitHub's answer: {e}"))?;
    let r: Value = serde_json::from_str(&body).map_err(|e| format!("Couldn't read GitHub's answer: {e}"))?;
    let s = |k: &str| r[k].as_str().unwrap_or_default().to_string();
    let tag = s("tag_name");
    let current = env!("CARGO_PKG_VERSION").to_string();
    let newer = matches!((version(&tag), version(&current)), (Some(a), Some(b)) if a > b);
    let asset = web_installer(&r);
    let info = UpdateInfo {
        current,
        latest: tag.trim_start_matches(['v', 'V']).to_string(),
        newer,
        title: s("name"),
        notes: s("body"),
        page: s("html_url"),
        published: s("published_at"),
        size: asset.as_ref().map_or(0, |a| a.size),
    };
    Ok((info, asset))
}

#[tauri::command]
pub async fn check_update() -> Result<UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(|| latest().map(|(info, _)| info)).await.map_err(|e| e.to_string())?
}

fn download(asset: &Asset, to: &PathBuf, mut progress: impl FnMut(u64, u64)) -> Result<(), String> {
    let resp = agent().get(&asset.url).call().map_err(|e| match e {
        ureq::Error::Status(code, _) => format!("GitHub answered with an error ({code}) while downloading the update."),
        ureq::Error::Transport(_) => "The download was interrupted. Check the internet connection and try again.".to_string(),
    })?;
    let total = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(asset.size);
    let part = to.with_extension("part");
    let mut out = File::create(&part).map_err(|e| format!("Couldn't save the update: {e}"))?;
    let mut body = resp.into_reader();
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 256 << 10];
    let (mut done, mut told) = (0u64, Instant::now());
    loop {
        let n = body.read(&mut buf).map_err(|_| "The download was interrupted. Try again.".to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(|e| format!("Couldn't save the update: {e}"))?;
        done += n as u64;
        if told.elapsed() > Duration::from_millis(80) {
            told = Instant::now();
            progress(done, total);
        }
    }
    drop(out);
    let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    // Both are required (see `verifiable`): an installer that can't be checked is never run.
    let damaged = asset.size == 0 || done != asset.size || asset.sha256.as_deref() != Some(digest.as_str());
    if damaged {
        let _ = fs::remove_file(&part);
        return Err("The update was damaged on the way, so it wasn't run. Try again.".into());
    }
    progress(done, done);
    let _ = fs::remove_file(to);
    fs::rename(&part, to).map_err(|e| format!("Couldn't save the update: {e}"))
}

/// Whether GitHub gave a size and a well-formed SHA-256 for the installer: without both
/// the download can't be checked, so it is never run.
fn verifiable(asset: &Asset) -> bool {
    asset.size > 0 && asset.sha256.as_ref().is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Set while an update downloads, so a second click can't start another one alongside.
static INSTALLING: AtomicBool = AtomicBool::new(false);

/// Downloads and starts the update, then closes Kanade so Setup can replace it.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Err("The update is already downloading.".into());
    }
    let result = download_and_run(app.clone()).await;
    if result.is_err() {
        // Kanade stays open, so another try is allowed; on success it is about to close.
        INSTALLING.store(false, Ordering::SeqCst);
    }
    result
}

async fn download_and_run(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (info, asset) = latest()?;
        if !info.newer {
            return Err("Kanade is already up to date.".to_string());
        }
        let asset = asset.ok_or("This release has no installer to download yet. Try again later.")?;
        if !verifiable(&asset) {
            return Err("GitHub didn't give a checksum for this release's installer, so Kanade can't check it and won't run it. Download the update from the release page instead.".to_string());
        }
        let dir = std::env::temp_dir().join("Kanade update");
        fs::create_dir_all(&dir).map_err(|e| format!("Couldn't save the update: {e}"))?;
        let exe = dir.join(format!("Kanade Setup {}.exe", info.latest));
        // Installers left from earlier updates.
        for old in fs::read_dir(&dir).into_iter().flatten().flatten() {
            if old.path() != exe {
                let _ = fs::remove_file(old.path());
            }
        }
        download(&asset, &exe, |done, total| {
            let _ = handle.emit("update-progress", Progress { done, total });
        })?;
        std::process::Command::new(&exe).arg("--update").current_dir(&dir).spawn().map_err(|e| format!("Couldn't start the installer: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    // Give the page a moment to say what's happening, then make way for Setup.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1200));
        app.exit(0);
    });
    Ok(())
}

/// Opens the release page in the default browser (only pages of Kanade's own repository).
#[tauri::command]
pub fn open_release_page(url: String) -> Result<(), String> {
    if !starts_with_ci(&url, &format!("https://github.com/{REPO}/")) || url.contains(['"', ' ', '^', '&']) {
        return Err("That isn't a Kanade release page.".into());
    }
    // By full path, so no explorer.exe in the current folder or on PATH is picked up instead.
    let windows = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    std::process::Command::new(windows.join("explorer.exe")).arg(&url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare() {
        assert_eq!(version("v0.1.2"), Some((0, 1, 2)));
        assert_eq!(version("1.4"), Some((1, 4, 0)));
        assert_eq!(version("0.2.0-beta.1"), Some((0, 2, 0)));
        assert_eq!(version("pianos-1"), None);
        assert!(version("v0.1.10") > version("0.1.9"));
    }

    #[test]
    fn unverifiable_installers_are_refused() {
        let asset = |size, sha256: Option<&str>| Asset { url: String::new(), size, sha256: sha256.map(str::to_string) };
        assert!(verifiable(&asset(10, Some(&"ab".repeat(32)))));
        assert!(!verifiable(&asset(10, None)));
        assert!(!verifiable(&asset(0, Some(&"ab".repeat(32)))));
        assert!(!verifiable(&asset(10, Some("abc"))));
        assert!(!verifiable(&asset(10, Some(&"zz".repeat(32)))));
    }

    #[test]
    fn installer_found_whatever_the_repository_spelling() {
        let release = |base: &str| {
            serde_json::json!({ "assets": [
                { "name": "Kanade.Setup.0.2.0.Offline.exe", "browser_download_url": format!("{base}/v0.2.0/Kanade.Setup.0.2.0.Offline.exe"), "size": 9 },
                { "name": "Kanade.Setup.0.2.0.exe", "browser_download_url": format!("{base}/v0.2.0/Kanade.Setup.0.2.0.exe"), "size": 5, "digest": format!("sha256:{}", "AB".repeat(32)) },
            ]})
        };
        for base in ["https://github.com/invictus-1/Kanade/releases/download", "https://github.com/invictus-1/kanade/releases/download", "https://github.com/INVICTUS-1/KANADE/releases/download"] {
            let a = web_installer(&release(base)).expect(base);
            assert!(a.url.ends_with("/Kanade.Setup.0.2.0.exe"));
            assert_eq!((a.size, a.sha256.as_deref()), (5, Some("ab".repeat(32).as_str())));
        }
        // Someone else's repository, or a look-alike name, is never used.
        assert!(web_installer(&release("https://github.com/someone/kanade/releases/download")).is_none());
        assert!(web_installer(&release("https://github.com/invictus-1/kanade-x/releases/download")).is_none());
        assert!(!starts_with_ci("https://github.com/invictus-1/Kanad", "https://github.com/invictus-1/Kanade/"));
    }

    /// Asks the live GitHub API: `cargo test -p kanade update -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn reads_the_latest_release() {
        let (info, asset) = latest().expect("GitHub");
        let asset = asset.expect("a web installer");
        assert!(asset.url.ends_with(".exe") && !asset.url.to_lowercase().contains("offline"));
        assert_eq!(asset.sha256.as_ref().map(String::len), Some(64));
        println!("latest {} (this is {}), newer: {}, {} bytes, {}", info.latest, info.current, info.newer, asset.size, asset.url);

        // Download it the way "Update now" does, checked against GitHub's SHA-256.
        let dir = std::env::temp_dir().join(format!("kanade-update-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("setup.exe");
        let mut calls = 0;
        download(&asset, &exe, |_, _| calls += 1).expect("download");
        assert_eq!(fs::metadata(&exe).unwrap().len(), asset.size);
        assert!(calls > 0);
        // A wrong checksum is refused and leaves nothing behind.
        let bad = Asset { sha256: Some("0".repeat(64)), ..asset };
        assert!(download(&bad, &dir.join("bad.exe"), |_, _| {}).is_err());
        assert!(!dir.join("bad.exe").exists() && !dir.join("bad.part").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
