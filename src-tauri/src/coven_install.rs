//! Installs the Coven CLI for a person who does not have it, from Coven's
//! pinned GitHub release. The download is checked against a SHA-256 built
//! into Chat before anything is unpacked, and only the release's own
//! executables are installed, into the folder Chat already searches.

use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, SystemTime},
};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// Generated with the target pins by node scripts/runtime-compatibility.mjs --write.
pub(crate) const COVEN_VERSION: &str = "0.5.3";
/// Larger than any Coven release asset; a bigger response is refused.
const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// One platform's release archive. `files` are the executables at its root.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Release {
    pub(crate) asset: &'static str,
    pub(crate) sha256: &'static str,
    pub(crate) size: u64,
    pub(crate) files: &'static [&'static str],
}

pub(crate) fn release_for(os: &str, arch: &str) -> Option<Release> {
    let release = |asset, sha256, size, files| Release {
        asset,
        sha256,
        size,
        files,
    };
    match (os, arch) {
        ("macos", "aarch64") => Some(release(
            "coven-v0.5.3-macos-aarch64.tar.gz",
            "6cebbdd6cf25f615b4deddfb8a0ce34a3c6cdc63bf1699bf41774646b2d189b8",
            19_863_820,
            &["coven", "coven-afs-serve"],
        )),
        ("macos", "x86_64") => Some(release(
            "coven-v0.5.3-macos-x64.tar.gz",
            "7b702774a00d130bde1c8ca7ac752c005c7b8b0cb4be3e021a39d37967a38c8e",
            20_632_315,
            &["coven", "coven-afs-serve"],
        )),
        ("linux", "x86_64") => Some(release(
            "coven-v0.5.3-linux-x64.tar.gz",
            "cb2b7ee1abb4cd66c2af9bea9898f8e5d4a707e52122c045106f0177f080e88e",
            19_595_554,
            &["coven"],
        )),
        ("windows", "x86_64") => Some(release(
            "coven-v0.5.3-windows-x64.zip",
            "7bc9f1cb886f47c8c09ac3f87ca0d1cbcf42d26825353f2cbbf3e11c0bb3a224",
            51_081_844,
            &["coven.exe"],
        )),
        _ => None,
    }
}

pub(crate) fn download_url(release: &Release) -> String {
    format!(
        "https://github.com/OpenCoven/coven/releases/download/v{COVEN_VERSION}/{}",
        release.asset
    )
}

/// Chat owns only this versioned directory. Leave existing PATH installations alone.
pub(crate) fn install_dir(
    windows: bool,
    home: &Path,
    local_app_data: Option<&Path>,
) -> Result<PathBuf, String> {
    if windows {
        local_app_data
            .map(|base| {
                base.join("Programs/OpenCoven/Chat/runtime")
                    .join(COVEN_VERSION)
            })
            .ok_or_else(|| "Cannot locate the local programs folder.".to_owned())
    } else {
        Ok(home
            .join(".local/share/opencoven-chat/runtime")
            .join(COVEN_VERSION))
    }
}

pub(crate) fn windows_install_dir(local_app_data: &Path) -> PathBuf {
    local_app_data
        .join("Programs")
        .join("OpenCoven")
        .join("Coven")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Streams the release archive to `destination`, checking its size as it
/// arrives and its SHA-256 at the end. A mismatch leaves nothing installed.
pub(crate) async fn download(
    client: &reqwest::Client,
    url: &str,
    release: &Release,
    destination: &Path,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(u64, u64) + Send),
) -> Result<(), String> {
    const FAILED: &str =
        "Coven could not be downloaded. Check your internet connection, then try again.";
    let mut response = client.get(url).send().await.map_err(|_| FAILED)?;
    if !response.status().is_success() {
        return Err(FAILED.into());
    }
    if response
        .content_length()
        .is_some_and(|length| length != release.size || length > MAX_ARCHIVE_BYTES)
    {
        return Err(
            "The Coven download was not the expected file, so it was not installed. Try again."
                .into(),
        );
    }
    let mut file = File::create(destination).map_err(|_| "Coven could not be saved to disk.")?;
    let mut hasher = Sha256::new();
    let mut received = 0u64;
    progress(0, release.size);
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILED)? {
        if cancel.load(Ordering::SeqCst) {
            return Err(crate::coven_runtime::RUN_CANCELLED.into());
        }
        received += chunk.len() as u64;
        if received > release.size || received > MAX_ARCHIVE_BYTES {
            return Err(
                "The Coven download was larger than expected, so it was not installed. Try again."
                    .into(),
            );
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .map_err(|_| "Coven could not be saved to disk.")?;
        progress(received, release.size);
    }
    file.sync_all()
        .map_err(|_| "Coven could not be saved to disk.")?;
    if received != release.size || hex(&hasher.finalize()) != release.sha256 {
        return Err("The Coven download did not match the expected file, so it was not installed. Try again.".into());
    }
    Ok(())
}

/// The system `tar`, by absolute path: macOS and Linux ship one, and so does
/// Windows 10 and later, which also reads zip archives.
fn tar_program(windows: bool) -> Option<PathBuf> {
    if windows {
        std::env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join("System32").join("tar.exe"))
            .filter(|path| path.is_file())
    } else {
        ["/usr/bin/tar", "/bin/tar"]
            .into_iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())
    }
}

fn run_tar(tar: &Path, args: &[&std::ffi::OsStr]) -> Result<String, String> {
    let output = crate::coven_runtime::child_env::command(tar)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "Coven could not be unpacked.")?;
    if !output.status.success() {
        return Err("Coven could not be unpacked.".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The archive must hold exactly the release's executables, at its root.
fn check_entries(listing: &str, expected: &[&str]) -> Result<(), String> {
    let mut entries: Vec<&str> = listing
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    entries.sort_unstable();
    let mut wanted = expected.to_vec();
    wanted.sort_unstable();
    if entries != wanted {
        return Err("The Coven download held unexpected files, so it was not installed.".into());
    }
    Ok(())
}

/// Lists, checks, then unpacks `archive` into `staging`.
pub(crate) fn unpack(
    windows: bool,
    archive: &Path,
    staging: &Path,
    release: &Release,
) -> Result<(), String> {
    let tar = tar_program(windows).ok_or("This computer has no tar program to unpack Coven.")?;
    check_entries(
        &run_tar(&tar, &["-tf".as_ref(), archive.as_os_str()])?,
        release.files,
    )?;
    run_tar(
        &tar,
        &[
            "-xf".as_ref(),
            archive.as_os_str(),
            "-C".as_ref(),
            staging.as_os_str(),
        ],
    )?;
    Ok(())
}

/// Moves each unpacked executable into `destination`. `staging` must be on
/// the same volume (it is created inside `destination`), so each move is a
/// rename: no half-written executable is ever visible under its real name.
pub(crate) fn install_files(
    staging: &Path,
    destination: &Path,
    files: &[&str],
) -> Result<(), String> {
    for name in files {
        let from = staging.join(name);
        let metadata = fs::symlink_metadata(&from).map_err(|_| "Coven could not be unpacked.")?;
        if !metadata.is_file() {
            return Err(
                "The Coven download held unexpected files, so it was not installed.".into(),
            );
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&from, fs::Permissions::from_mode(0o755))
                .map_err(|_| "Coven could not be installed.")?;
        }
        let to = destination.join(name);
        if cfg!(windows) && to.exists() {
            fs::remove_file(&to).map_err(|_| "Coven could not replace an older copy.")?;
        }
        fs::rename(&from, &to).map_err(|_| "Coven could not be installed.")?;
    }
    Ok(())
}

/// Downloads, verifies and installs Coven, reporting each stage through
/// `on_event` as `{ type: "progress", stage, received?, total? }`.
pub(crate) async fn install(
    cancel: &AtomicBool,
    on_event: &mut (dyn FnMut(Value) -> Result<(), String> + Send),
) -> Result<Value, String> {
    let windows = cfg!(windows);
    let release = release_for(std::env::consts::OS, std::env::consts::ARCH)
        .ok_or("Coven Chat cannot install Coven on this computer yet.")?;
    let home = crate::coven_runtime::home()?;
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let destination = install_dir(windows, &home, local_app_data.as_deref())?;
    crate::coven_runtime::cli_selection::daemon_preflight()?;
    let parent = destination.parent().ok_or("Invalid Chat runtime folder.")?;
    clear_leftovers(parent, SystemTime::now());
    if crate::coven_runtime::resolve_cli().is_ok() && crate::coven_runtime::cli_takes_run_budgets()
    {
        return Ok(json!({ "version": COVEN_VERSION, "installed": true }));
    }
    fs::create_dir_all(parent).map_err(|_| "Coven's install folder could not be created.")?;
    let staging = parent.join(format!("{STAGING}{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|_| "Coven's install folder could not be created.")?;
    let result = async {
        let client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(DOWNLOAD_TIMEOUT)
            .build()
            .map_err(|_| "Coven could not be downloaded.")?;
        let archive = staging.join(release.asset);
        let mut sent: Result<(), String> = Ok(());
        download(
            &client,
            &download_url(&release),
            &release,
            &archive,
            cancel,
            &mut |received, total| {
                if sent.is_ok() {
                    sent = on_event(json!({
                        "type": "progress",
                        "stage": "download",
                        "received": received,
                        "total": total,
                    }));
                }
            },
        )
        .await?;
        sent?;
        on_event(json!({ "type": "progress", "stage": "install" }))?;
        let unpacked = staging.join("unpacked");
        fs::create_dir(&unpacked).map_err(|_| "Coven could not be unpacked.")?;
        unpack(windows, &archive, &unpacked, &release)?;
        let ready = staging.join("ready");
        fs::create_dir(&ready).map_err(|_| "Could not stage Coven.")?;
        install_files(&unpacked, &ready, release.files)?;
        let candidate = ready.join(release.files[0]);
        crate::coven_runtime::cli_selection::validate_staged(candidate, &staging, cancel)?;
        if cancel.load(Ordering::SeqCst) {
            return Err(crate::coven_runtime::RUN_CANCELLED.into());
        }
        activate(&ready, &destination, cancel, || {
            let installed = crate::coven_runtime::resolve_cli()?;
            if installed != destination.join(release.files[0])
                || !crate::coven_runtime::cli_takes_run_budgets()
            {
                return Err(
                    "Chat could not verify the activated Coven release. Choose Check again.".into(),
                );
            }
            Ok(())
        })
    }
    .await;
    let _ = fs::remove_dir_all(&staging);
    result?;
    Ok(json!({ "version": COVEN_VERSION, "installed": true }))
}

const STAGING: &str = ".coven-install-";
/// Longer than any setup can run: the download alone stops after 15 minutes.
const LEFTOVER_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// Removes folders an earlier setup couldn't clear, which happens on Windows
/// when a program still has a file in one open (#1121). Only a real folder
/// with exactly the name Chat gives one, untouched for a day, is removed.
/// Links are never followed, and a folder that still can't go is left alone.
fn clear_leftovers(parent: &Path, now: SystemTime) {
    for entry in fs::read_dir(parent).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let ours = name
            .to_str()
            .and_then(|name| name.strip_prefix(STAGING))
            .and_then(|id| Some((id, uuid::Uuid::try_parse(id).ok()?)))
            .is_some_and(|(id, uuid)| uuid.hyphenated().to_string() == id);
        // DirEntry::metadata describes a link itself, not what it points to.
        let old = entry.metadata().is_ok_and(|info| {
            info.is_dir()
                && info
                    .modified()
                    .is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age > LEFTOVER_AGE))
        });
        if ours && old {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// How long a move waits for another program to let go of a folder.
const MOVE_PATIENCE: Duration = Duration::from_secs(3);
const MOVE_PAUSE: Duration = Duration::from_millis(100);

/// Moves the files instead of their folder. Windows won't move a folder while
/// any program has a file in it open, but it will move the file itself if that
/// program allows it. On an ARM computer that was so every time just after
/// Chat had run the new Coven to check it (#1121). All of the files move, or
/// none do.
fn move_files(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir(to)?;
    let mut moved = Vec::new();
    let result = (|| {
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            let target = to.join(entry.file_name());
            fs::rename(entry.path(), &target)?;
            moved.push((entry.path(), target));
        }
        // The old place must be free, so that a later move back can use it.
        fs::remove_dir(from)
    })();
    if result.is_err() {
        for (original, target) in moved {
            fs::rename(target, original)?;
        }
        fs::remove_dir(to)?;
    }
    result
}

/// Moves a folder in one step, or its files if Windows refuses that. A virus
/// scanner may allow neither just after Chat has written and run those files,
/// so there both are tried again for a few seconds (#1121).
fn move_folder(from: &Path, to: &Path, stopped: impl Fn() -> bool) -> std::io::Result<()> {
    let windows = cfg!(windows);
    move_when_free(
        windows,
        || match fs::rename(from, to) {
            Err(error) if in_use(windows, &error) => move_files(from, to),
            result => result,
        },
        std::thread::sleep,
        stopped,
    )
}

fn move_when_free(
    windows: bool,
    mut attempt: impl FnMut() -> std::io::Result<()>,
    mut pause: impl FnMut(Duration),
    stopped: impl Fn() -> bool,
) -> std::io::Result<()> {
    let mut waited = Duration::ZERO;
    loop {
        match attempt() {
            Err(error) if in_use(windows, &error) && waited < MOVE_PATIENCE => {
                if stopped() {
                    return Err(std::io::ErrorKind::Interrupted.into());
                }
                pause(MOVE_PAUSE);
                waited += MOVE_PAUSE;
            }
            result => return result,
        }
    }
}

/// Whether Windows refused because of ERROR_ACCESS_DENIED,
/// ERROR_SHARING_VIOLATION or ERROR_LOCK_VIOLATION. Nothing else changes by
/// waiting.
fn in_use(windows: bool, error: &std::io::Error) -> bool {
    windows && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

/// What a person reads when a move failed: what it was for, what to do, and
/// the system's own reason.
fn move_problem(windows: bool, what: &str, error: &std::io::Error) -> String {
    let advice = if in_use(windows, error) {
        "Another program, such as a virus scanner or a running Coven session, may be using its files. Wait a moment, then choose Try again."
    } else {
        "Choose Try again."
    };
    format!("{what} {advice} The system said: {error}")
}

// Only the managed version directory is eligible for repair. Keep any
// displaced directory outside temporary staging, even if recovery fails.
// Cancelling stops the way forward, never the way back.
fn activate(
    ready: &Path,
    destination: &Path,
    cancel: &AtomicBool,
    verify: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let cancelled = || cancel.load(Ordering::SeqCst);
    let explain = |what: &str, error: std::io::Error| {
        if error.kind() == std::io::ErrorKind::Interrupted {
            crate::coven_runtime::RUN_CANCELLED.to_string()
        } else {
            move_problem(cfg!(windows), what, &error)
        }
    };
    let back = |from: &Path, to: &Path| move_folder(from, to, || false);
    let backup = destination.with_file_name(format!(".previous-{}", uuid::Uuid::new_v4()));
    let displaced = match fs::symlink_metadata(destination) {
        Ok(info) if info.is_dir() => {
            move_folder(destination, &backup, cancelled).map_err(|error| {
                explain(
                    "Chat couldn't replace its older copy of Coven, so nothing changed.",
                    error,
                )
            })?;
            true
        }
        Ok(_) => {
            return Err(
                "The Chat runtime location is not a directory. No files were changed.".into(),
            )
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(_) => return Err("Cannot inspect the Chat runtime folder.".into()),
    };
    let moved = move_folder(ready, destination, cancelled).map_err(|error| {
        explain(
            "Chat downloaded Coven but couldn't move it into place.",
            error,
        )
    });
    let activated = moved.is_ok();
    let result = moved.and_then(|()| verify());
    let Err(problem) = result else { return Ok(()) };
    if activated {
        back(destination, ready).map_err(|error| {
            let earlier = if displaced {
                " Chat's older copy was kept, but isn't in use."
            } else {
                ""
            };
            format!("{problem} Chat also couldn't take the new copy of Coven out again.{earlier} Choose Try again. The system said: {error}")
        })?;
    }
    if displaced {
        back(&backup, destination).map_err(|error| {
            format!("{problem} Chat also couldn't put its older copy of Coven back. Its files were kept, and Try again installs a new copy. The system said: {error}")
        })?;
    }
    Err(problem)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn temp(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("opencoven-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn repair_restores_previous_directory_on_failed_verification() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let destination = root.join("managed");
        let ready = root.join("ready");
        for path in [&destination, &ready] {
            fs::create_dir_all(path).unwrap();
        }
        fs::write(destination.join("old"), "old").unwrap();
        fs::write(ready.join("new"), "new").unwrap();
        let go = AtomicBool::new(false);
        assert!(activate(&ready, &destination, &go, || Err("failed".into())).is_err());
        assert!(destination.join("old").is_file());
        assert!(ready.join("new").is_file());
        activate(&ready, &destination, &go, || Ok(())).unwrap();
        assert!(destination.join("new").is_file());
        assert!(fs::read_dir(&root).unwrap().any(|entry| entry
            .unwrap()
            .path()
            .join("old")
            .is_file()));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_old_folders_chat_made_are_cleared() {
        let root = temp("leftovers");
        let folder = |name: &str| {
            let path = root.join(name);
            fs::create_dir_all(path.join("ready")).unwrap();
            fs::write(path.join("ready/coven.exe"), "x").unwrap();
            path
        };
        let ours = folder(&format!("{STAGING}{}", uuid::Uuid::new_v4()));
        let kept = [
            folder("0.5.3"),
            folder(&format!(".previous-{}", uuid::Uuid::new_v4())),
            folder(".coven-install-"),
            folder(".coven-install-notes"),
            folder(&format!("{STAGING}{}", uuid::Uuid::new_v4().simple())),
            folder(&format!("{STAGING}{}-mine", uuid::Uuid::new_v4())),
        ];
        // A file with the right name, and a link to someone's folder.
        let file = root.join(format!("{STAGING}{}", uuid::Uuid::new_v4()));
        fs::write(&file, "x").unwrap();
        let link = root.join(format!("{STAGING}{}", uuid::Uuid::new_v4()));
        #[cfg(unix)]
        std::os::unix::fs::symlink(&kept[0], &link).unwrap();
        #[cfg(windows)]
        assert!(Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([&link, &kept[0]])
            .status()
            .unwrap()
            .success());

        // Just made, so a setup may be using it. The same if the clock is behind.
        let now = SystemTime::now();
        clear_leftovers(&root, now);
        clear_leftovers(&root, now + LEFTOVER_AGE - Duration::from_secs(60));
        clear_leftovers(&root, now - LEFTOVER_AGE * 2);
        assert!(ours.join("ready/coven.exe").is_file());

        clear_leftovers(&root, now + LEFTOVER_AGE + Duration::from_secs(60));
        assert!(!ours.exists());
        for path in &kept {
            assert!(path.join("ready/coven.exe").is_file(), "{path:?}");
        }
        assert!(file.is_file());
        assert!(fs::symlink_metadata(&link).is_ok());
        clear_leftovers(&root.join("missing"), now);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_folder_in_use_is_moved_once_windows_lets_go() {
        let refused = |code| Err(std::io::Error::from_raw_os_error(code));
        // Let go after two refusals: moved on the third try.
        for code in [5, 32, 33] {
            let (mut tries, mut waited) = (0, Duration::ZERO);
            let moved = move_when_free(
                true,
                || {
                    tries += 1;
                    if tries < 3 {
                        refused(code)
                    } else {
                        Ok(())
                    }
                },
                |pause| waited += pause,
                || false,
            );
            assert!(moved.is_ok());
            assert_eq!((tries, waited), (3, MOVE_PAUSE * 2));
        }
        // Never let go: gives up at the limit and keeps the system's reason.
        let mut waited = Duration::ZERO;
        let error =
            move_when_free(true, || refused(32), |pause| waited += pause, || false).unwrap_err();
        assert_eq!(error.raw_os_error(), Some(32));
        assert_eq!(waited, MOVE_PATIENCE);
        // Cancel ends the wait at once.
        let error = move_when_free(true, || refused(32), |_| panic!("waited"), || true);
        assert_eq!(error.unwrap_err().kind(), std::io::ErrorKind::Interrupted);
        // Waiting can't help with anything else, or on another system.
        for (windows, code) in [(true, 2), (true, 112), (false, 5), (false, 32)] {
            let mut tries = 0;
            let moved = move_when_free(
                windows,
                || {
                    tries += 1;
                    refused(code)
                },
                |_| panic!("waited for {code}"),
                || false,
            );
            assert_eq!((moved.is_err(), tries), (true, 1));
        }
    }

    #[test]
    fn files_move_together_or_not_at_all() {
        let root = temp("move-files");
        let (from, to) = (root.join("ready"), root.join("managed"));
        fs::create_dir(&from).unwrap();
        for name in ["coven", "helper"] {
            fs::write(from.join(name), name).unwrap();
        }
        move_files(&from, &to).unwrap();
        assert!(to.join("coven").is_file() && to.join("helper").is_file());
        assert!(!from.exists());
        // Something is already there: nothing moves.
        fs::create_dir(&from).unwrap();
        fs::write(from.join("coven"), "newer").unwrap();
        assert!(move_files(&from, &to).is_err());
        assert_eq!(fs::read_to_string(from.join("coven")).unwrap(), "newer");
        assert_eq!(fs::read_to_string(to.join("coven")).unwrap(), "coven");
        // Every file moved, but the old folder can't go: they all come back.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let locked = root.join("locked");
            let from = locked.join("ready");
            fs::create_dir_all(&from).unwrap();
            for name in ["coven", "helper"] {
                fs::write(from.join(name), name).unwrap();
            }
            let allow = |mode| fs::set_permissions(&locked, fs::Permissions::from_mode(mode));
            allow(0o500).unwrap();
            let moved = move_files(&from, &root.join("second"));
            allow(0o700).unwrap();
            assert!(moved.is_err());
            assert!(from.join("coven").is_file() && from.join("helper").is_file());
            assert!(!root.join("second").exists());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_failed_move_blames_another_program_only_when_one_may_be_there() {
        for (windows, code, other_program) in [
            (true, 5, true),
            (true, 32, true),
            (true, 112, false),
            (false, 13, false),
        ] {
            let error = std::io::Error::from_raw_os_error(code);
            let words = move_problem(windows, "It didn't move.", &error);
            assert!(words.starts_with("It didn't move. "), "{words}");
            assert!(words.contains("hoose Try again."), "{words}");
            assert!(
                words.ends_with(&format!("The system said: {error}")),
                "{words}"
            );
            assert_eq!(words.contains("virus scanner"), other_program, "{words}");
        }
    }

    // The case from #1121: another program has a file open as Chat moves the
    // folder it is in. windows-project-metadata.yml runs this one.
    #[cfg(windows)]
    #[test]
    fn windows_setup_waits_for_a_program_using_the_files() {
        let root = temp("held-open");
        let (ready, destination) = (root.join("ready"), root.join("managed"));
        let write = |folder: &Path, words: &str| {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join("coven.exe"), words).unwrap();
        };
        let installed = || fs::read_to_string(destination.join("coven.exe")).unwrap();
        // A program that lets nobody move the file it has open.
        let hold = |folder: &Path| {
            use std::os::windows::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .read(true)
                .share_mode(1) // FILE_SHARE_READ
                .open(folder.join("coven.exe"))
                .unwrap()
        };
        let go = AtomicBool::new(false);
        // One that does allow it, as happens on ARM computers: the folder
        // can't move but the file can, so there's nothing to wait for.
        write(&ready, "first");
        let open = File::open(ready.join("coven.exe")).unwrap();
        let blocked = fs::rename(&ready, root.join("elsewhere")).unwrap_err();
        assert!(
            in_use(true, &blocked),
            "an open file no longer blocks the move: {blocked}"
        );
        activate(&ready, &destination, &AtomicBool::new(true), || Ok(())).unwrap();
        drop(open);
        assert_eq!(installed(), "first");
        assert!(!ready.exists());

        // The new copy fails its check while that program still has it open:
        // it goes back out and the earlier one returns, without waiting.
        write(&ready, "bad");
        let open = File::open(ready.join("coven.exe")).unwrap();
        let started = std::time::Instant::now();
        let error = activate(&ready, &destination, &go, || Err("It failed.".into())).unwrap_err();
        assert!(started.elapsed() < MOVE_PATIENCE);
        drop(open);
        assert_eq!(error, "It failed.");
        assert_eq!(installed(), "first");
        assert_eq!(fs::read_to_string(ready.join("coven.exe")).unwrap(), "bad");

        write(&ready, "new");
        write(&destination, "old");
        let held = hold(&ready);
        let reader = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            drop(held);
        });
        activate(&ready, &destination, &go, || Ok(())).unwrap();
        reader.join().unwrap();
        assert_eq!(installed(), "new");

        // Held for longer than Chat waits, in the new copy and then in the old
        // one: the previous copy stays in use, and the reason is passed on.
        write(&ready, "newer");
        for folder in [&ready, &destination] {
            let held = hold(folder);
            let error = activate(&ready, &destination, &go, || Ok(())).unwrap_err();
            drop(held);
            assert!(error.contains("choose Try again"), "{error}");
            assert!(error.contains("os error"), "{error}");
            assert_eq!(installed(), "new");
            assert!(ready.join("coven.exe").is_file());
        }

        // Cancelled during the wait: stops at once and puts the old copy back.
        let held = hold(&ready);
        let started = std::time::Instant::now();
        let error = activate(&ready, &destination, &AtomicBool::new(true), || Ok(())).unwrap_err();
        drop(held);
        assert_eq!(error, crate::coven_runtime::RUN_CANCELLED);
        assert!(started.elapsed() < MOVE_PATIENCE);
        assert_eq!(installed(), "new");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn every_supported_platform_pins_a_release() {
        for (os, arch, extension) in [
            ("macos", "aarch64", ".tar.gz"),
            ("macos", "x86_64", ".tar.gz"),
            ("linux", "x86_64", ".tar.gz"),
            ("windows", "x86_64", ".zip"),
        ] {
            let release = release_for(os, arch).unwrap();
            assert!(release
                .asset
                .starts_with(&format!("coven-v{COVEN_VERSION}-")));
            assert!(release.asset.ends_with(extension));
            assert_eq!(release.sha256.len(), 64);
            assert!(release.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()));
            assert!(release.size > 0 && release.size <= MAX_ARCHIVE_BYTES);
            assert!(!release.files.is_empty());
            assert!(download_url(&release)
                .starts_with("https://github.com/OpenCoven/coven/releases/download/v"));
        }
        assert_eq!(release_for("linux", "aarch64"), None);
        assert_eq!(release_for("freebsd", "x86_64"), None);
    }

    #[test]
    fn installs_into_a_folder_chat_already_searches() {
        let home = Path::new("/home/val");
        assert_eq!(
            install_dir(false, home, None).unwrap(),
            home.join(".local/share/opencoven-chat/runtime")
                .join(COVEN_VERSION)
        );
        let local = Path::new("/c/Users/val/AppData/Local");
        assert_eq!(
            install_dir(true, home, Some(local)).unwrap(),
            local
                .join("Programs/OpenCoven/Chat/runtime")
                .join(COVEN_VERSION)
        );
        assert!(install_dir(true, home, None).is_err());
    }

    #[test]
    fn archive_must_hold_exactly_the_release_executables() {
        assert!(check_entries("coven\ncoven-afs-serve\n", &["coven", "coven-afs-serve"]).is_ok());
        assert!(check_entries("coven-afs-serve\ncoven", &["coven", "coven-afs-serve"]).is_ok());
        for listing in [
            "coven\n",
            "coven\nextra\n",
            "../coven\n",
            "bin/coven\n",
            "/coven\n",
            "",
        ] {
            assert!(
                check_entries(listing, &["coven"]).is_ok() == (listing == "coven\n"),
                "{listing:?}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn unpacks_and_installs_only_the_listed_executables() {
        let root = temp("coven-unpack");
        let source = root.join("source");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("coven"), "#!/bin/sh\necho coven 0.4.9\n").unwrap();
        let archive = root.join("coven.tar.gz");
        let status = Command::new(tar_program(false).unwrap())
            .args([
                "-czf".as_ref(),
                archive.as_os_str(),
                "-C".as_ref(),
                source.as_os_str(),
                "coven".as_ref(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let release = Release {
            asset: "coven.tar.gz",
            sha256: "",
            size: 0,
            files: &["coven"],
        };
        let staging = root.join("staging");
        fs::create_dir_all(&staging).unwrap();
        unpack(false, &archive, &staging, &release).unwrap();
        let destination = root.join("bin");
        fs::create_dir_all(&destination).unwrap();
        install_files(&staging, &destination, release.files).unwrap();
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(destination.join("coven"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o755);
        assert!(!staging.join("coven").exists());
        // An archive with anything else in it is refused before unpacking.
        fs::write(source.join("surprise"), "x").unwrap();
        let mixed = root.join("mixed.tar.gz");
        Command::new(tar_program(false).unwrap())
            .args([
                "-czf".as_ref(),
                mixed.as_os_str(),
                "-C".as_ref(),
                source.as_os_str(),
                "coven".as_ref(),
                "surprise".as_ref(),
            ])
            .status()
            .unwrap();
        let other = root.join("other");
        fs::create_dir_all(&other).unwrap();
        assert!(unpack(false, &mixed, &other, &release).is_err());
        assert!(!other.join("surprise").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    /// Serves `body` once over plain HTTP on a loopback port.
    async fn serve_once(body: Vec<u8>, length: Option<usize>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request).await;
            let header = match length {
                Some(length) => format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
                ),
                None => "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_owned(),
            };
            let _ = socket.write_all(header.as_bytes()).await;
            let _ = socket.write_all(&body).await;
            let _ = socket.shutdown().await;
        });
        format!("http://{address}/coven.tar.gz")
    }

    #[tokio::test]
    async fn download_accepts_only_the_pinned_bytes() {
        let body = b"pinned coven archive".to_vec();
        let digest = hex(&Sha256::digest(&body));
        let digest: &'static str = Box::leak(digest.into_boxed_str());
        let release = Release {
            asset: "coven.tar.gz",
            sha256: digest,
            size: body.len() as u64,
            files: &["coven"],
        };
        let client = reqwest::Client::new();
        let root = temp("coven-download");
        let cancel = AtomicBool::new(false);
        let mut seen = Vec::new();

        let url = serve_once(body.clone(), Some(body.len())).await;
        let target = root.join("good");
        download(
            &client,
            &url,
            &release,
            &target,
            &cancel,
            &mut |received, total| seen.push((received, total)),
        )
        .await
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), body);
        assert_eq!(seen.first(), Some(&(0, body.len() as u64)));
        assert_eq!(seen.last(), Some(&(body.len() as u64, body.len() as u64)));

        // Same length, different bytes: the digest refuses it.
        let url = serve_once(
            b"tampered coven archiv".to_vec()[..body.len()].to_vec(),
            Some(body.len()),
        )
        .await;
        let error = download(
            &client,
            &url,
            &release,
            &root.join("tampered"),
            &cancel,
            &mut |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(error.contains("did not match"), "{error}");

        // A declared length other than the release's is refused before reading.
        let url = serve_once(body.clone(), Some(body.len() + 1)).await;
        let error = download(
            &client,
            &url,
            &release,
            &root.join("long"),
            &cancel,
            &mut |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(error.contains("not the expected file"), "{error}");

        // Without a declared length, extra bytes are still refused as they arrive.
        let mut longer = body.clone();
        longer.extend_from_slice(b" and more");
        let url = serve_once(longer, None).await;
        let error = download(
            &client,
            &url,
            &release,
            &root.join("stream"),
            &cancel,
            &mut |_, _| {},
        )
        .await
        .unwrap_err();
        assert!(error.contains("larger than expected"), "{error}");

        // A cancelled run stops before writing anything more.
        cancel.store(true, Ordering::SeqCst);
        let url = serve_once(body.clone(), Some(body.len())).await;
        let error = download(
            &client,
            &url,
            &release,
            &root.join("cancelled"),
            &cancel,
            &mut |_, _| {},
        )
        .await
        .unwrap_err();
        assert_eq!(error, crate::coven_runtime::RUN_CANCELLED);
        fs::remove_dir_all(&root).unwrap();
    }

    /// Downloads, verifies and installs the real pinned release. Network and
    /// a scratch home are required:
    /// `HOME=$(mktemp -d) cargo test --lib live_install -- --ignored`.
    #[tokio::test]
    #[ignore = "downloads the pinned Coven release; run with HOME set to a scratch folder"]
    async fn live_install_into_a_scratch_home() {
        let home = crate::coven_runtime::home().unwrap();
        let real = std::env::var_os("USER")
            .map(|user| Path::new("/Users").join(user))
            .unwrap_or_default();
        assert_ne!(home, real, "point HOME at a scratch folder first");
        let cancel = AtomicBool::new(false);
        let mut stages = Vec::new();
        install(&cancel, &mut |event| {
            stages.push(event["stage"].as_str().unwrap_or_default().to_owned());
            Ok(())
        })
        .await
        .unwrap();
        assert!(stages.contains(&"download".to_owned()));
        assert!(stages.contains(&"install".to_owned()));
        let release = release_for(std::env::consts::OS, std::env::consts::ARCH).unwrap();
        let destination = install_dir(cfg!(windows), &home, None).unwrap();
        for name in release.files {
            assert!(destination.join(name).is_file(), "{name}");
        }
        let output = Command::new(destination.join(release.files[0]))
            .arg("--version")
            .env("COVEN_HOME", home.join(".coven-scratch"))
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains(COVEN_VERSION));
        assert!(fs::read_dir(&destination).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".coven-install-")));
    }
}
