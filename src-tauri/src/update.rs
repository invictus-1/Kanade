//! Updates from GitHub. Checks the latest release and, on request, downloads its web
//! installer, checks it against the SHA-256 GitHub publishes for it and against the 生活 Suite's
//! own signature (`<file>.sig`, so a file swapped on GitHub is refused too), and runs it with
//! `--update --stay`: Setup then waits for Kanade to close, installs over it (keeping the pianos,
//! settings and progress) and offers to open Kanade again.

use crate::words::{put, tr};
use crate::problem_list::Problem;
use crate::problems::{note, Detail};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
#[cfg(test)]
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const REPO: &str = "invictus-1/Kanade";
/// The public half of the 生活 Suite's signing key.
const UPDATE_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDhEQjg3RkQwODg3RjVBRUYKUldUdlduK0kwSCs0alUwQUs4a1FsbHlJcU1VUVJYZy9RTDJqd3hoNExDZEg3SkRJeEVSb1JYeUwK";
/// Far more than the web installer needs.
const MAX_SETUP: u64 = 300 << 20;

/// Checks `data` against a signature from `tauri signer sign`. Returns the file name that was signed with it.
fn signed_name(data: &[u8], sig_file: &str) -> Option<String> {
    use base64::Engine;
    let text = |s: &str| base64::engine::general_purpose::STANDARD.decode(s.trim()).ok().and_then(|b| String::from_utf8(b).ok());
    let key = minisign_verify::PublicKey::decode(&text(UPDATE_KEY)?).ok()?;
    let sig = minisign_verify::Signature::decode(&text(sig_file)?).ok()?;
    key.verify(data, &sig, false).ok()?;
    sig.trusted_comment().split('\t').find_map(|p| p.strip_prefix("file:")).map(str::to_string)
}

/// Whether a signed name is Kanade's web setup and newer than this copy. The key signs other
/// apps and older versions too, so a real signature alone isn't enough.
fn is_newer_setup(name: &str) -> bool {
    let v = name.strip_prefix("Kanade.Setup.").and_then(|v| v.strip_suffix(".exe")).filter(|v| v.bytes().all(|b| b.is_ascii_digit() || b == b'.'));
    v.and_then(version).is_some_and(|v| Some(v) > version(env!("CARGO_PKG_VERSION")))
}

fn stable_tag(tag: &str) -> Option<&str> {
    let v = tag.strip_prefix(['v', 'V']).unwrap_or(tag);
    (v.split('.').count() == 3 && v.split('.').all(|s| {
        s.bytes().all(|b| b.is_ascii_digit()) && s.parse::<u32>().is_ok()
    })).then_some(v)
}

fn signed_release(name: &str, expected: &str) -> bool {
    stable_tag(expected) == Some(expected) && name == format!("Kanade.Setup.{expected}.exe") && is_newer_setup(name)
}

#[test]
fn match_the_signed_release() {
    assert_eq!(stable_tag("v10.2.33"), Some("10.2.33"));
    for bad in ["", "v1.0", "1.0.1/other", "1.2.3.4", "1..2", "v1.2.3+other"] {
        assert_eq!(stable_tag(bad), None);
    }
    assert!(signed_release("Kanade.Setup.99.0.1.exe", "99.0.1"));
    assert!(!signed_release("Kanade.Setup.99.0.1.exe", "99.0.2"));
}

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
        .https_only(true)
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

/// Notes a failed answer (its number at most) and hands it on.
#[track_caller]
fn noted(p: Problem, e: ureq::Error) -> ureq::Error {
    note(p, if let ureq::Error::Status(n, _) = &e { Detail::Http(*n) } else { Detail::None });
    e
}

fn unsaved(e: std::io::Error) -> String {
    note(Problem::UpdateSave, &e);
    put("Couldn't save the update: {e}", &[("e", &e)])
}

fn latest() -> Result<(UpdateInfo, Option<Asset>), String> {
    let resp = agent()
        .get(&format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| noted(Problem::UpdateCheck, e))
        .map_err(|e| match e {
            ureq::Error::Status(404, _) => tr("No releases have been published yet."),
            ureq::Error::Status(403 | 429, _) => tr("GitHub is limiting requests right now. Try again in a few minutes."),
            ureq::Error::Status(code, _) => put("GitHub answered with an error ({code}).", &[("code", &code)]),
            ureq::Error::Transport(_) => tr("Couldn't reach GitHub. Check the internet connection and try again."),
        })?;
    let unclear = |e: String| {
        note(Problem::UpdateCheck, Detail::None);
        put("Couldn't read GitHub's answer: {e}", &[("e", &e)])
    };
    let body = resp.into_string().map_err(|e| unclear(e.to_string()))?;
    let r: Value = serde_json::from_str(&body).map_err(|e| unclear(e.to_string()))?;
    let s = |k: &str| r[k].as_str().unwrap_or_default().to_string();
    let tag = s("tag_name");
    let number = stable_tag(&tag).ok_or_else(|| unclear(tr("Unexpected release version.")))?;
    let current = env!("CARGO_PKG_VERSION").to_string();
    let newer = matches!((version(&tag), version(&current)), (Some(a), Some(b)) if a > b);
    let asset = web_installer(&r);
    let info = UpdateInfo {
        current,
        latest: number.to_owned(),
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

/// The setup's signature, from beside it on the release page.
fn signature(asset: &Asset) -> Result<String, String> {
    let mut sig = String::new();
    agent()
        .get(&format!("{}.sig", asset.url))
        .call()
        .ok()
        .and_then(|r| r.into_reader().take(64 << 10).read_to_string(&mut sig).ok())
        .map(|_| sig)
        .ok_or_else(|| {
            note(Problem::UpdateDownload, Detail::None);
            tr("The update's signature couldn't be read, so it wasn't run. Try again, or download it from the release page.")
        })
}

fn download(asset: &Asset, mut progress: impl FnMut(u64, u64)) -> Result<Vec<u8>, String> {
    if !verifiable(asset) { return Err(tr("The release has no usable size or checksum.")); }
    let resp = agent().get(&asset.url).call().map_err(|e| noted(Problem::UpdateDownload, e)).map_err(|e| match e {
        ureq::Error::Status(code, _) => put("GitHub answered with an error ({code}) while downloading the update.", &[("code", &code)]),
        ureq::Error::Transport(_) => tr("The download was interrupted. Check the internet connection and try again."),
    })?;
    let total = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(asset.size);
    let mut out = Vec::new();
    out.try_reserve_exact(asset.size as usize).map_err(|_| tr("Not enough memory for the update."))?;
    let mut body = resp.into_reader();
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 256 << 10];
    let (mut done, mut told) = (0u64, Instant::now());
    loop {
        let n = body.read(&mut buf).map_err(|e| {
            note(Problem::UpdateDownload, &e);
            tr("The download was interrupted. Try again.")
        })?;
        if n == 0 {
            break;
        }
        done += n as u64;
        if done > asset.size {
            break; // more than GitHub said: the check below refuses it
        }
        hash.update(&buf[..n]);
        out.extend_from_slice(&buf[..n]);
        if told.elapsed() > Duration::from_millis(80) {
            told = Instant::now();
            progress(done, total);
        }
    }
    let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    // Both are required (see `verifiable`): an installer that can't be checked is never run.
    let damaged = asset.size == 0 || done != asset.size || asset.sha256.as_deref() != Some(digest.as_str());
    if damaged {
        note(Problem::UpdateDamaged, Detail::None);
        return Err(tr("The update was damaged on the way, so it wasn't run. Try again."));
    }
    progress(done, done);
    Ok(out)
}

// The staging directory is new for each attempt. Keep the directory and
// the checked file open without delete sharing until CreateProcess returns.
fn stage(parent: &Path, version: &str, data: &[u8]) -> std::io::Result<(PathBuf, std::fs::File, std::fs::File)> {
    use std::fs::{self, OpenOptions};
    use std::io::{Read, Write};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    const OPEN_REPARSE_POINT: u32 = 0x00200000;
    const BACKUP_SEMANTICS: u32 = 0x02000000;
    let refused = || std::io::Error::from(std::io::ErrorKind::InvalidData);
    if stable_tag(version) != Some(version) {
        return Err(refused());
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let parent = parent.canonicalize()?;
    clear_old_updates(&parent);
    let dir = parent.join(format!("kanade-update-{}-{stamp}", std::process::id()));
    fs::create_dir(&dir)?;
    let folder = OpenOptions::new().access_mode(0).share_mode(3)
        .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS).open(&dir)?;
    let meta = folder.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
        return Err(refused());
    }
    let exe = dir.join(format!("Kanade.Setup.{version}.exe"));
    {
        let mut out = OpenOptions::new().create_new(true).write(true).share_mode(0).open(&exe)?;
        out.write_all(data)?;
        out.sync_all()?;
    }
    let mut held = OpenOptions::new().read(true).share_mode(1).custom_flags(OPEN_REPARSE_POINT).open(&exe)?;
    let meta = held.metadata()?;
    if !meta.is_file() || meta.file_attributes() & 0x400 != 0 || meta.len() != data.len() as u64 {
        return Err(refused());
    }
    let mut buf = vec![0u8; 64 << 10];
    for part in data.chunks(buf.len()) {
        held.read_exact(&mut buf[..part.len()])?;
        if &buf[..part.len()] != part {
            return Err(refused());
        }
    }
    Ok((exe, folder, held))
}

/// Removes the folders earlier updates left in `parent`: `kanade-update-<process>-<time>`, real folders (not links)
/// that hold only the setup they were made for. A setup that is still running keeps its folder.
/// Also asked at every start, so the last update's download doesn't wait for the next one.
pub fn clear_old_updates(parent: &Path) {
    use std::fs;
    use std::os::windows::fs::MetadataExt;
    let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let Ok(entries) = fs::read_dir(parent) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let ours = name.strip_prefix("kanade-update-").and_then(|r| r.split_once('-')).is_some_and(|(a, b)| number(a) && number(b));
        let dir = e.path();
        if !ours || !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x400 == 0) {
            continue;
        }
        let Ok(inside) = fs::read_dir(&dir) else { continue };
        let files: Vec<_> = inside.flatten().map(|f| f.path()).collect();
        let only_setups = files.iter().all(|f| {
            let n = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            n.starts_with("Kanade.Setup.") && n.ends_with(".exe")
                && fs::symlink_metadata(f).is_ok_and(|m| m.is_file() && m.file_attributes() & 0x400 == 0)
        });
        if only_setups {
            for f in &files {
                let _ = fs::remove_file(f);
            }
            let _ = fs::remove_dir(&dir);
        }
    }
}

#[test]
fn old_update_folders_go_and_nothing_else() {
    use std::fs;
    let root = std::env::temp_dir().join(format!("kanade-old-updates-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let made = |name: &str, files: &[&str]| {
        let d = root.join(name);
        fs::create_dir_all(&d).unwrap();
        for f in files {
            fs::write(d.join(f), "sample").unwrap();
        }
        d
    };
    let old = made("kanade-update-4242-1765800000", &["Kanade.Setup.0.4.1.exe"]);
    let mixed = made("kanade-update-4242-1765800001", &["Kanade.Setup.0.4.1.exe", "notes.txt"]);
    let other = made("kanade-update-notes", &["Kanade.Setup.0.4.1.exe"]);
    let outside = made("outside", &["Kanade.Setup.0.4.1.exe"]);
    let link = root.join("kanade-update-1-2");
    assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&outside).output().unwrap().status.success());

    clear_old_updates(&root);
    assert!(!old.exists(), "an old update folder goes");
    assert!(mixed.join("notes.txt").exists() && mixed.join("Kanade.Setup.0.4.1.exe").exists(), "a folder holding something else stays whole");
    assert!(other.exists(), "a folder with another name stays");
    assert!(outside.join("Kanade.Setup.0.4.1.exe").exists(), "nothing behind a link is touched");
    let _ = fs::remove_dir(&link);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn staged_bytes_stay_locked_and_distinct() {
    use std::fs::{self, OpenOptions};
    let root = std::env::temp_dir();
    let name = "99.0.0";
    assert!(stage(&root, "not-a-setup", b"sample").is_err());
    let (one, _dir, _held) = stage(&root, name, b"sample one").unwrap();
    let (two, _other_dir, _other) = stage(&root, name, b"sample two").unwrap();
    assert_ne!(one, two);
    assert_eq!(fs::read(&one).unwrap(), b"sample one");
    assert_eq!(fs::read(&two).unwrap(), b"sample two");
    assert_eq!(OpenOptions::new().write(true).open(&one).unwrap_err().raw_os_error(), Some(32));
}

/// Whether GitHub gave a size and a well-formed SHA-256 for the installer: without both
/// the download can't be checked, so it is never run.
fn verifiable(asset: &Asset) -> bool {
    asset.size > 0 && asset.size <= MAX_SETUP && asset.sha256.as_ref().is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Set while an update downloads, so a second click can't start another one alongside.
static INSTALLING: AtomicBool = AtomicBool::new(false);

/// Downloads and starts the update, then closes Kanade so Setup can replace it.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Err(tr("The update is already downloading."));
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
            return Err(tr("Kanade is already up to date."));
        }
        let asset = asset.ok_or_else(|| tr("This release has no installer to download yet. Try again later."))?;
        if !verifiable(&asset) {
            note(Problem::UpdateUnsafe, Detail::None);
            return Err(tr("GitHub didn't give a checksum for this release's installer, so Kanade can't check it and won't run it. Download the update from the release page instead."));
        }
        let data = download(&asset, |done, total| {
            let _ = handle.emit("update-progress", Progress { done, total });
        })?;
        if !signed_name(&data, &signature(&asset)?).is_some_and(|name| signed_release(&name, &info.latest)) {
            note(Problem::UpdateUnsafe, Detail::None);
            return Err(tr("The update's signature doesn't match, so it wasn't run."));
        }
        let (exe, _folder, _held) = stage(&std::env::temp_dir(), &info.latest, &data).map_err(unsaved)?;
        let dir = exe.parent().ok_or_else(|| tr("Missing update folder."))?;
        // --stay: the finished page waits for a click; Kanade is opened only if the person asks.
        std::process::Command::new(&exe).args(["--update", "--stay"]).current_dir(&dir).spawn().map_err(|e| {
            note(Problem::UpdateStart, &e);
            put("Couldn't start the installer: {e}", &[("e", &e)])
        })?;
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
        return Err(tr("That isn't a Kanade release page."));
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
    fn only_a_newer_web_setup_counts() {
        assert!(is_newer_setup("Kanade.Setup.99.0.0.exe"));
        for no in ["Kanade.Setup.0.2.1.exe", concat!("Kanade.Setup.", env!("CARGO_PKG_VERSION"), ".exe"), "Kanade.Setup.99.0.0.Offline.exe", "Ongaku-Setup-99.0.0.exe", "Kanade.Setup.exe", ""] {
            assert!(!is_newer_setup(no), "{no}");
        }
        assert_eq!(signed_name(b"MZ", "not a signature"), None);
    }

    /// The setup that is about to be published: KANADE_TEST_SETUP=<Kanade.Setup.x.y.z.exe> cargo test -p kanade signed
    #[test]
    fn the_signed_setup_checks_out() {
        let Ok(f) = std::env::var("KANADE_TEST_SETUP") else { return };
        let (mut data, sig) = (fs::read(&f).unwrap(), fs::read_to_string(format!("{f}.sig")).unwrap());
        assert_eq!(signed_name(&data, &sig).as_deref(), std::path::Path::new(&f).file_name().and_then(|n| n.to_str()));
        data[5000] ^= 1;
        assert_eq!(signed_name(&data, &sig), None);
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
        let mut calls = 0;
        let bytes = download(&asset, |_, _| calls += 1).expect("download");
        assert_eq!(bytes.len() as u64, asset.size);
        assert!(calls > 0);
        let bad = Asset { sha256: Some("0".repeat(64)), ..asset };
        assert!(download(&bad, |_, _| {}).is_err());
    }
}
