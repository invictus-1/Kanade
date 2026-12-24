//! The parts of installing that touch Windows: registry, shortcuts, disk space.
//! Everything is per user (HKCU, the user's own folders), so no admin rights are needed.

use std::io;
use std::path::{Path, PathBuf};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

pub const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Kanade";
const APP_PATHS_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\App Paths\kanade.exe";
const APPLICATION_KEY: &str = r"Software\Classes\Applications\kanade.exe";
const PROG_ID: &str = "Kanade.MIDI";
const EXTENSIONS: [&str; 3] = [".mid", ".midi", ".kar"];

/// Free bytes on the drive that holds `dir` (or its nearest existing parent).
pub fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let existing = dir.ancestors().find(|a| a.is_dir())?;
    let wide: Vec<u16> = existing.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

/// Where and which version Kanade is installed, from its uninstall entry.
pub fn existing_install() -> Option<(PathBuf, String)> {
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(UNINSTALL_KEY, KEY_READ).ok()?;
    let dir: String = key.get_value("InstallLocation").ok()?;
    let version: String = key.get_value("DisplayVersion").unwrap_or_default();
    let dir = PathBuf::from(dir);
    dir.join(crate::APP_EXE).is_file().then_some((dir, version))
}

/// Whether Kanade is offered in "Open with" for MIDI files (the install's associate option).
pub fn is_associated() -> bool {
    RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(format!(r"Software\Classes\{PROG_ID}"), KEY_READ).is_ok()
}

fn quoted(p: &Path) -> String {
    format!("\"{}\"", p.display())
}

/// Adds Kanade to Apps & features, Win+R and (optionally) the "Open with" list for MIDI files.
pub fn register(dir: &Path, version: &str, size_kb: u32, associate: bool) -> io::Result<()> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let exe = dir.join(crate::APP_EXE);
    let open = format!("{} \"%1\"", quoted(&exe));

    let (key, _) = hkcu.create_subkey(UNINSTALL_KEY)?;
    key.set_value("DisplayName", &"Kanade")?;
    key.set_value("DisplayVersion", &version)?;
    key.set_value("Publisher", &"Kanade")?;
    key.set_value("DisplayIcon", &format!("{},0", exe.display()))?;
    key.set_value("InstallLocation", &dir.display().to_string())?;
    key.set_value("UninstallString", &format!("{} --uninstall", quoted(&dir.join(crate::UNINSTALLER))))?;
    key.set_value("EstimatedSize", &size_kb)?;
    key.set_value("NoModify", &1u32)?;
    key.set_value("NoRepair", &1u32)?;
    key.set_value("InstallDate", &today())?;

    let (paths, _) = hkcu.create_subkey(APP_PATHS_KEY)?;
    paths.set_value("", &exe.display().to_string())?;
    paths.set_value("Path", &dir.display().to_string())?;

    let (app, _) = hkcu.create_subkey(APPLICATION_KEY)?;
    app.set_value("FriendlyAppName", &"Kanade")?;
    let (cmd, _) = app.create_subkey(r"shell\open\command")?;
    cmd.set_value("", &open)?;
    let (types, _) = app.create_subkey("SupportedTypes")?;
    for ext in EXTENSIONS {
        types.set_value(ext, &"")?;
    }

    if associate {
        offer(&hkcu, &exe, &open)?;
    } else {
        withdraw(&hkcu);
    }
    notify_associations();
    Ok(())
}

/// OpenWithProgids offers Kanade for MIDI files without taking the default away
/// from whatever the user chose; Windows asks them which to use.
fn offer(root: &RegKey, exe: &Path, open: &str) -> io::Result<()> {
    let (prog, _) = root.create_subkey(format!(r"Software\Classes\{PROG_ID}"))?;
    prog.set_value("", &crate::words::tr("MIDI file"))?;
    prog.create_subkey("DefaultIcon")?.0.set_value("", &format!("{},0", exe.display()))?;
    prog.create_subkey(r"shell\open\command")?.0.set_value("", &open)?;
    for ext in EXTENSIONS {
        let (k, _) = root.create_subkey(format!(r"Software\Classes\{ext}\OpenWithProgids"))?;
        k.set_value(PROG_ID, &"")?;
    }
    Ok(())
}

/// Undoes `offer`; what other programs put there stays.
fn withdraw(root: &RegKey) {
    let _ = root.delete_subkey_all(format!(r"Software\Classes\{PROG_ID}"));
    for ext in EXTENSIONS {
        if let Ok(k) = root.open_subkey_with_flags(format!(r"Software\Classes\{ext}\OpenWithProgids"), KEY_READ | KEY_WRITE) {
            let _ = k.delete_value(PROG_ID);
        }
    }
}

/// Undoes `register`. Missing keys are fine: the user may have removed them already.
pub fn unregister() {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for key in [UNINSTALL_KEY, APP_PATHS_KEY, APPLICATION_KEY] {
        let _ = hkcu.delete_subkey_all(key);
    }
    withdraw(&hkcu);
    notify_associations();
}

fn notify_associations() {
    use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) };
}

/// Today as YYYYMMDD, for Apps & features' "Installed on".
fn today() -> String {
    let days = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() / 86_400).unwrap_or(0) as i64;
    // Civil-from-days (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}{m:02}{d:02}")
}

/// A .lnk to Kanade, as Explorer would make it.
pub fn shortcut(lnk: &Path, dir: &Path) -> Result<(), String> {
    let exe = dir.join(crate::APP_EXE);
    let mut link = mslnk::ShellLink::new(&exe).map_err(|e| e.to_string())?;
    link.set_working_dir(Some(dir.display().to_string()));
    link.set_icon_location(Some(exe.display().to_string()));
    link.set_name(Some(crate::words::tr("Play, practise and listen to MIDI on a concert grand")));
    if let Some(parent) = lnk.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    link.create_lnk(lnk).map_err(|e| e.to_string())
}

/// For what can't be deleted because it is running (this very exe). It can be moved, though: into
/// Windows' folder for temporary files, where the next setup, Seikatsu or Windows' own cleaning takes
/// it. From another drive it can't, and stays (see `can_step_aside`). Folders only go if they are empty.
pub fn step_aside(files: &[PathBuf], dirs: &[PathBuf]) {
    for (i, f) in files.iter().enumerate() {
        let _ = std::fs::rename(f, std::env::temp_dir().join(format!("kanade-uninstalled-{}{i}.tmp", std::process::id())));
    }
    for d in dirs {
        let _ = std::fs::remove_dir(d);
    }
}

/// Whether `file` can be moved into `temp`: only on the same drive.
pub fn can_step_aside(file: &Path, temp: &Path) -> bool {
    let drive = |p: &Path| p.components().next().map(|c| c.as_os_str().to_ascii_uppercase());
    drive(file) == drive(temp)
}

/// Takes away the uninstallers that stepped aside earlier. One that still runs can't be deleted.
pub fn clear_aside(temp: &Path) {
    for old in std::fs::read_dir(temp).into_iter().flatten().flatten() {
        let name = old.file_name().to_string_lossy().into_owned();
        let ours = name.strip_prefix("kanade-uninstalled-").and_then(|n| n.strip_suffix(".tmp")).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        if ours && old.file_type().is_ok_and(|t| t.is_file()) {
            let _ = std::fs::remove_file(old.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// In a corner of the registry of its own, not in Windows' real list.
    #[test]
    fn midi_files_are_no_longer_offered_when_switched_off() {
        let name = format!(r"Software\KanadeSetupTest-{}", std::process::id());
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (root, _) = hkcu.create_subkey(&name).unwrap();
        let list = || root.open_subkey(r"Software\Classes\.mid\OpenWithProgids").unwrap();
        offer(&root, Path::new(r"C:\Kanade\kanade.exe"), "open").unwrap();
        root.create_subkey(r"Software\Classes\.mid\OpenWithProgids").unwrap().0.set_value("Other.MIDI", &"").unwrap();
        let offered = list().get_value::<String, _>(PROG_ID).is_ok();
        withdraw(&root);
        let gone = list().get_value::<String, _>(PROG_ID).is_err() && root.open_subkey(format!(r"Software\Classes\{PROG_ID}")).is_err();
        let theirs = list().get_value::<String, _>("Other.MIDI").is_ok();
        hkcu.delete_subkey_all(&name).unwrap();
        assert!(offered && gone && theirs);
    }

    #[test]
    fn only_uninstallers_that_stepped_aside_are_cleared() {
        assert!(can_step_aside(Path::new(r"C:\Kanade\u.exe"), Path::new(r"c:\Temp")));
        assert!(!can_step_aside(Path::new(r"E:\Kanade\u.exe"), Path::new(r"C:\Temp")));
        let temp = std::env::temp_dir().join(format!("kanade-clear-{}", std::process::id()));
        std::fs::create_dir_all(&temp).unwrap();
        for f in ["kanade-uninstalled-120.tmp", "kanade-uninstalled-mine.tmp", "other.tmp"] {
            std::fs::write(temp.join(f), "x").unwrap();
        }
        clear_aside(&temp);
        let left = ["kanade-uninstalled-120.tmp", "kanade-uninstalled-mine.tmp", "other.tmp"].map(|f| temp.join(f).exists());
        std::fs::remove_dir_all(&temp).unwrap();
        assert_eq!(left, [false, true, true]);
    }

    #[test]
    fn a_running_exe_steps_aside() {
        let dir = std::env::temp_dir().join(format!("kanade-aside-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("Uninstall Kanade.exe");
        std::fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
        let mut running = std::process::Command::new(&exe).args(["--ignored", "waits"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        assert!(std::fs::remove_file(&exe).is_err(), "it isn't running");
        step_aside(&[exe], &[dir.clone()]);
        let left = dir.exists();
        let _ = running.kill();
        let _ = running.wait();
        let _ = std::fs::remove_file(std::env::temp_dir().join(format!("kanade-uninstalled-{}0.tmp", std::process::id())));
        assert!(!left, "the folder should have been removed");
    }

    #[test]
    #[ignore = "plays the running uninstaller for the test above"]
    fn waits() {
        std::thread::sleep(std::time::Duration::from_secs(5));
    }
}
