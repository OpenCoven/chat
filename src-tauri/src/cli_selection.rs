//! Probe only --version during discovery. Ordinary CLI commands may migrate
//! the shared database, even when the caller only wants to inspect state.
use super::*;
use crate::coven_install::COVEN_VERSION;

#[derive(Deserialize)]
struct Policy {
    format: u32,
    recommended: String,
    qualified: Vec<String>,
    daemon: Vec<String>,
    incompatible: Vec<String>,
}

fn policy() -> Option<&'static Policy> {
    static POLICY: OnceLock<Option<Policy>> = OnceLock::new();
    POLICY
        .get_or_init(|| serde_json::from_str(include_str!("../../runtime-compatibility.json")).ok())
        .as_ref()
}

pub(crate) fn qualified(output: &str) -> bool {
    let Some(text) = output.trim().strip_prefix("coven ") else {
        return false;
    };
    if text.contains(['\n', '\r']) {
        return false;
    }
    let version = match text.split_once(" (") {
        Some((version, detail)) if detail.starts_with("engine ") && detail.ends_with(')') => {
            version
        }
        Some(_) => return false,
        None => text,
    };
    let version = version.strip_prefix('v').unwrap_or(version);
    policy().is_some_and(|p| {
        p.format == 1
            && p.recommended == COVEN_VERSION
            && p.qualified.iter().any(|v| v == version)
            && !p.incompatible.iter().any(|v| v == version)
    })
}

// A v1 daemon can still have an older store writer. A compatible API alone
// cannot make it safe for a newer CLI to migrate a shared profile.
fn check_daemon(home: &Path) -> Result<(), String> {
    use coven_client::{DaemonClient, DaemonEndpoint};
    #[cfg(unix)]
    let marker = home.join("coven.sock");
    #[cfg(windows)]
    let marker = home.join("daemon.json");
    let absent =
        matches!(fs::symlink_metadata(&marker), Err(e) if e.kind()==std::io::ErrorKind::NotFound);
    #[cfg(unix)]
    if absent {
        return Ok(());
    }
    let unavailable = "Chat could not verify the local Coven daemon. Check its status and retry. Leave active sessions running.";
    let endpoint = match DaemonEndpoint::discover(home) {
        Ok(endpoint) => endpoint,
        #[cfg(windows)]
        Err(_) if absent => return Ok(()),
        Err(_) => return Err(unavailable.into()),
    };
    let health = DaemonClient::new(endpoint)
        .health()
        .map_err(|_| unavailable.to_owned())?;
    if !policy().is_some_and(|p| p.daemon.contains(&health.api_version))
        || !qualified(&format!("coven {}", health.coven_version))
    {
        return Err(format!("The running Coven daemon is incompatible with Chat. Finish active sessions, then restart the daemon using Coven {COVEN_VERSION} and choose Check again. Keep your existing data."));
    }
    Ok(())
}

pub(crate) fn daemon_preflight() -> Result<(), String> {
    let profile = match std::env::var_os("COVEN_HOME").filter(|value| !value.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => home()?.join(".coven"),
    };
    if !profile.is_absolute() {
        return Err("Set COVEN_HOME to an absolute folder and reopen Chat.".into());
    }
    check_daemon(&profile)
}

fn version(path: &Path, timeout: Duration) -> Option<String> {
    let mut command = child_env::command(path);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .env("NO_COLOR", "1")
        .current_dir(home().ok()?)
        .env("PATH", tool_search_path().ok()?);
    let output =
        execute_command_bounded(command, &AtomicBool::new(false), timeout, None, 1024, None)
            .ok()?;
    String::from_utf8(output).ok()
}

/// Check the release in a disposable store before publishing its directory.
pub(crate) fn validate_staged(
    candidate: PathBuf,
    scratch: &Path,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let (path, _) = select(vec![candidate])?;
    let mut command = child_env::command(path);
    command
        .args(["adapter", "list", "--json"])
        .stdin(Stdio::null())
        .current_dir(scratch)
        .env("COVEN_HOME", scratch.join("store"))
        .env("HOME", scratch)
        .env("USERPROFILE", scratch);
    let bytes = execute_command_bounded(command, cancel, READ_TIMEOUT, None, OUTPUT_LIMIT, None)?;
    if serde_json::from_slice::<Value>(&bytes).is_ok_and(|v| run_budget::takes_budgets(&v)) {
        Ok(())
    } else {
        Err("The downloaded Coven lacks support for Chat run budgets. Your previous installation is unchanged.".into())
    }
}

/// Cross-platform filesystem identity for an executable or data file.
///
/// Used for zero-TTL, stat-keyed qualification caches: any replacement,
/// truncation, rewrite, or symlink retarget changes the identity and causes
/// immediate re-qualification without relying on wall-clock TTLs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FileIdentity {
    canonical_path: PathBuf,
    len: u64,
    #[cfg(unix)]
    unix: (u64, u64, i64, i64, i64, i64),
    #[cfg(windows)]
    windows: (u32, u32, u32, u32, u32, u32, u32),
    #[cfg(not(any(unix, windows)))]
    modified: Option<std::time::SystemTime>,
}

pub(crate) fn file_identity(path: &Path) -> Option<FileIdentity> {
    let canonical_path = path.canonicalize().ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = fs::metadata(&canonical_path).ok()?;
        Some(FileIdentity {
            canonical_path,
            len: m.len(),
            unix: (
                m.dev(),
                m.ino(),
                m.ctime(),
                m.ctime_nsec(),
                m.mtime(),
                m.mtime_nsec(),
            ),
        })
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::HANDLE;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let file = fs::File::open(&canonical_path).ok()?;
        let mut info = unsafe { std::mem::zeroed::<BY_HANDLE_FILE_INFORMATION>() };
        // SAFETY: `file` owns a valid open handle for the duration of the call,
        // and `info` is a properly aligned output struct.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as HANDLE, &mut info) } == 0 {
            return None;
        }
        let len = ((info.nFileSizeHigh as u64) << 32) | info.nFileSizeLow as u64;
        Some(FileIdentity {
            canonical_path,
            len,
            windows: (
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
                info.ftLastWriteTime.dwHighDateTime,
                info.ftLastWriteTime.dwLowDateTime,
                info.ftCreationTime.dwHighDateTime,
                info.ftCreationTime.dwLowDateTime,
            ),
        })
    }
    #[cfg(not(any(unix, windows)))]
    {
        let m = fs::metadata(&canonical_path).ok()?;
        Some(FileIdentity {
            canonical_path,
            len: m.len(),
            modified: m.modified().ok(),
        })
    }
}

#[derive(Clone, Debug)]
struct CachedSelection {
    paths: Vec<PathBuf>,
    selected_index: usize,
    selected_path: PathBuf,
    identity: FileIdentity,
    version: String,
}

const MAX_SELECTION_CACHE_ENTRIES: usize = 8;

static SELECTION_CACHE: Mutex<Vec<CachedSelection>> = Mutex::new(Vec::new());

fn lookup_cached_selection(paths: &[PathBuf]) -> Option<(PathBuf, String, FileIdentity)> {
    let cached = SELECTION_CACHE
        .lock()
        .ok()?
        .iter()
        .find(|entry| entry.paths == paths)?
        .clone();
    if cached.selected_index >= paths.len() {
        return None;
    }
    // Any higher-priority executable appearing before the cached entry must
    // immediately invalidate the cache so managed/PATH installs take effect.
    if paths[..cached.selected_index]
        .iter()
        .any(|candidate| executable(candidate))
    {
        return None;
    }
    if !executable(&cached.selected_path) {
        return None;
    }
    if file_identity(&cached.selected_path).as_ref() != Some(&cached.identity) {
        return None;
    }
    Some((cached.selected_path, cached.version, cached.identity))
}

fn store_cached_selection(
    paths: Vec<PathBuf>,
    selected_index: usize,
    selected_path: PathBuf,
    identity: FileIdentity,
    version: String,
) {
    if let Ok(mut guard) = SELECTION_CACHE.lock() {
        guard.retain(|entry| entry.paths != paths);
        if guard.len() >= MAX_SELECTION_CACHE_ENTRIES {
            guard.remove(0);
        }
        guard.push(CachedSelection {
            paths,
            selected_index,
            selected_path,
            identity,
            version,
        });
    }
}

pub(super) fn select(paths: Vec<PathBuf>) -> Result<(PathBuf, String), String> {
    if let Some((path, version, _)) = lookup_cached_selection(&paths) {
        return Ok((path, version));
    }
    let mut selected_meta: Option<(usize, FileIdentity)> = None;
    let discovery = inspect_with_index(&paths, |index, path, timeout| {
        let before = file_identity(path);
        let output = version(path, timeout);
        if output.as_deref().is_some_and(qualified) {
            if let Some(before) = before.filter(|stamp| file_identity(path).as_ref() == Some(stamp))
            {
                selected_meta = Some((index, before));
            }
        }
        output
    });
    let (path, release) = selected(discovery)?;
    if let Some((index, identity)) = selected_meta {
        store_cached_selection(paths, index, path.clone(), identity, release.clone());
    }
    Ok((path, release))
}

fn selected(discovery: Discovery) -> Result<(PathBuf, String), String> {
    match discovery {
        Discovery::Ready(path, version) => Ok((path, version)),
        Discovery::Missing => Err("Coven CLI is not installed. Install Coven CLI, then retry.".into()),
        Discovery::Unverified(..) => Err(format!("Chat could not verify a compatible Coven CLI. Install Coven {COVEN_VERSION} from setup or update Chat, then choose Check again. Keep your existing data.")),
    }
}

#[derive(Debug)]
pub(crate) enum Discovery {
    Missing,
    Unverified(PathBuf, Option<String>),
    Ready(PathBuf, String),
}

pub(crate) fn discover() -> Discovery {
    let paths = cli_search_list();
    if let Some((path, version, _)) = lookup_cached_selection(&paths) {
        return Discovery::Ready(path, version);
    }
    let mut selected_meta: Option<(usize, FileIdentity)> = None;
    let discovery = inspect_with_index(&paths, |index, path, timeout| {
        let before = file_identity(path);
        let output = version(path, timeout);
        if output.as_deref().is_some_and(qualified) {
            if let Some(before) = before.filter(|stamp| file_identity(path).as_ref() == Some(stamp))
            {
                selected_meta = Some((index, before));
            }
        }
        output
    });
    if let Discovery::Ready(ref path, ref release) = discovery {
        if let Some((index, identity)) = selected_meta {
            store_cached_selection(paths, index, path.clone(), identity, release.clone());
        }
    }
    discovery
}

// Identity is scoped to one workspace request, from before the version
// probe through the reads that share it. Cross-request caching re-verifies
// prefix absence and file identity before returning a cached selection.
pub(crate) struct WorkspaceCli {
    path: PathBuf,
    identity: FileIdentity,
}

const CHANGED: &str = "Coven changed during loading. Refresh local data to check it again.";

impl WorkspaceCli {
    pub(crate) fn select(paths: Vec<PathBuf>) -> Result<(Self, String), String> {
        if let Some((path, release, identity)) = lookup_cached_selection(&paths) {
            return Ok((Self { path, identity }, release));
        }
        let mut stamp: Option<(usize, FileIdentity)> = None;
        let discovery = inspect_with_index(&paths, |index, path, timeout| {
            stamp = file_identity(path).map(|id| (index, id));
            version(path, timeout)
        });
        let (path, release) = selected(discovery)?;
        let (index, identity) = stamp.ok_or(CHANGED)?;
        let cli = Self { path, identity };
        cli.checked_path()?;
        store_cached_selection(
            paths,
            index,
            cli.path.clone(),
            cli.identity.clone(),
            release.clone(),
        );
        Ok((cli, release))
    }

    pub(crate) fn initial_path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn checked_path(&self) -> Result<&Path, String> {
        if file_identity(&self.path).as_ref() != Some(&self.identity) {
            return Err(CHANGED.into());
        }
        Ok(&self.path)
    }
}

fn inspect(paths: Vec<PathBuf>) -> Discovery {
    inspect_with_index(&paths, |_, path, timeout| version(path, timeout))
}

fn inspect_with_index(
    paths: &[PathBuf],
    mut probe: impl FnMut(usize, &Path, Duration) -> Option<String>,
) -> Discovery {
    let mut fallback = Discovery::Missing;
    let mut seen = HashSet::new();
    let deadline = Instant::now() + Duration::from_secs(8);
    for (index, path) in paths.iter().enumerate() {
        if !executable(path) {
            continue;
        }
        let Ok(identity) = path.canonicalize() else {
            continue;
        };
        if !seen.insert(identity) {
            continue;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let output = probe(index, path, remaining.min(Duration::from_secs(3)));
        if let Some(release) = output.as_deref().filter(|s| qualified(s)) {
            return Discovery::Ready(path.clone(), release.trim().to_owned());
        }
        if matches!(fallback, Discovery::Missing) {
            // Never forward arbitrary subprocess output to setup.
            let label = output
                .as_deref()
                .and_then(|s| s.strip_prefix("coven "))
                .and_then(|s| s.split_ascii_whitespace().next())
                .filter(|v| {
                    v.len() <= 64 && v.bytes().all(|b| b.is_ascii_digit() || b".v".contains(&b))
                })
                .map(|v| format!("coven {v}"));
            fallback = Discovery::Unverified(path.clone(), label);
        }
    }
    fallback
}

// This path is available even when a store command cannot run. Never include
// subprocess text, profile directories or candidate paths in the support JSON.
pub(crate) fn diagnostics() -> Value {
    let inherited = child_env::var_os("PATH").and_then(|value| {
        std::env::split_paths(&value)
            .filter(|p| p.is_absolute())
            .map(|p| p.join(if cfg!(windows) { "coven.exe" } else { "coven" }))
            .find(|p| executable(p))
    });
    let candidates = cli_search_list();
    let managed = home().ok().and_then(|h| {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        crate::coven_install::install_dir(cfg!(windows), &h, local.as_deref()).ok()
    });
    let (state, path, found) = match inspect(candidates) {
        Discovery::Missing => ("missing", None, None),
        Discovery::Unverified(path, label) => ("unverified", Some(path), label),
        Discovery::Ready(path, version) => (
            "qualified",
            Some(path),
            version
                .split_ascii_whitespace()
                .nth(1)
                .map(|n| format!("coven {n}")),
        ),
    };
    let same = path
        .as_deref()
        .and_then(|p| p.canonicalize().ok())
        .zip(inherited.and_then(|p| p.canonicalize().ok()))
        .map(|(a, b)| a == b);
    let source = match path.as_deref() {
        None => "none",
        Some(p) if p.parent() == managed.as_deref() => "managed",
        Some(p)
            if p.components()
                .any(|part| part.as_os_str() == "node_modules") =>
        {
            "npm"
        }
        Some(_) => "external",
    };
    json!({
        "path": path.as_deref().and_then(Path::to_str),
        "support": {
            "chat": env!("CARGO_PKG_VERSION"), "os": std::env::consts::OS, "arch": std::env::consts::ARCH,
            "wardAudit": if state == "qualified" { super::audit_preflight::support_state() } else { "not_checked" },
            "daemonCheck": if daemon_preflight().is_ok() { "clear" } else { "blocked" },
            "state":state, "cli":found, "source":source, "recommended":COVEN_VERSION, "matchesLaunchPath":same,
        }
    })
}

#[cfg(all(test, unix))]
#[test]
fn workspace_rejects_a_cli_replaced_during_qualification() {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let cli = temp.path().join("coven");
    fs::write(
        &cli,
        r#"#!/bin/sh
mv "$0.next" "$0" || exit 1
echo 'coven v0.5.3'
"#,
    )
    .unwrap();
    fs::write(
        cli.with_extension("next"),
        "#!/bin/sh\necho 'coven v0.5.2'\n",
    )
    .unwrap();
    for path in [&cli, &cli.with_extension("next")] {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    assert!(matches!(WorkspaceCli::select(vec![cli]), Err(error) if error == CHANGED));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires a disposable profile with a running released daemon"]
    fn published_daemon_boundary() {
        let profile = PathBuf::from(std::env::var_os("CHAT_TEST_DAEMON_HOME").unwrap());
        let result = check_daemon(&profile);
        if std::env::var("CHAT_TEST_DAEMON_VERSION").unwrap() == "0.5.2" {
            assert!(result.unwrap_err().contains("incompatible"));
        } else {
            result.unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn discovery_returns_the_qualified_version_and_rechecks_on_the_next_operation() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        let answer = format!("coven v{COVEN_VERSION} (engine not installed, pinned 0.9.3)");
        fs::write(
            &cli,
            format!("#!/bin/sh\n[ \"$*\" = --version ] || exit 1\necho probe >> \"$0.log\"\necho '{answer}'\n"),
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let (selected, version) = select(vec![cli.clone()]).unwrap();
        assert_eq!(selected, cli);
        assert_eq!(version, answer);
        assert_eq!(
            fs::read_to_string(cli.with_extension("log")).unwrap(),
            "probe\n"
        );
        fs::write(&cli, "#!/bin/sh\necho 'coven v0.5.2'\n").unwrap();
        assert!(select(vec![cli]).is_err());
    }

    #[test]
    fn rejects_unqualified_releases_and_ambiguous_versions() {
        for text in [
            "",
            "coven v0.5.2",
            "coven v0.5.3-dirty",
            "coven v0.5.3-rc.1",
            "coven v9.9.9",
            "other v0.5.3",
            "coven v0.5.3 (dirty)",
            "coven v0.5.3 (engine fake)\nmore",
        ] {
            assert!(!qualified(text), "{text}");
        }
        assert!(qualified(&format!(
            "coven v{COVEN_VERSION} (engine not installed, pinned 0.9.3)\n"
        )));
    }

    #[cfg(unix)]
    #[test]
    fn stat_cache_reuses_unchanged_cli_and_invalidates_on_higher_priority_candidate() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let higher = temp.path().join("managed-coven");
        let lower = temp.path().join("path-coven");
        let answer = format!("coven v{COVEN_VERSION} (engine coven-code 0.9.4, pinned 0.9.4)");
        let write_stub = |path: &Path, tag: &str| {
            fs::write(
                path,
                format!(
                    "#!/bin/sh\n[ \"$*\" = --version ] || exit 1\necho {tag} >> \"$0.log\"\necho '{answer}'\n"
                ),
            )
            .unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        };
        write_stub(&lower, "lower");
        let candidates = vec![higher.clone(), lower.clone()];

        // First call probes `lower` once; second call with unchanged files hits the stat cache.
        let (first_path, _) = select(candidates.clone()).unwrap();
        assert_eq!(first_path, lower);
        let (second_path, _) = select(candidates.clone()).unwrap();
        assert_eq!(second_path, lower);
        assert_eq!(
            fs::read_to_string(lower.with_extension("log")).unwrap(),
            "lower\n"
        );

        // Installing a higher-priority candidate invalidates the cached lower-priority entry.
        write_stub(&higher, "higher");
        let (third_path, _) = select(candidates).unwrap();
        assert_eq!(third_path, higher);
        assert_eq!(
            fs::read_to_string(higher.with_extension("log")).unwrap(),
            "higher\n"
        );
    }

    #[test]
    fn file_identity_detects_content_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("bin");
        fs::write(&file, b"v1").unwrap();
        let id1 = file_identity(&file).unwrap();
        assert_eq!(file_identity(&file), Some(id1.clone()));
        fs::write(&file, b"v2-longer").unwrap();
        let id2 = file_identity(&file).unwrap();
        assert_ne!(id1, id2);
    }

    #[test]
    #[ignore = "requires extracted release executables and a disposable home"]
    fn published_cli_boundary() {
        let old = PathBuf::from(std::env::var_os("CHAT_TEST_OLD_CLI").unwrap());
        let current = PathBuf::from(std::env::var_os("CHAT_TEST_CURRENT_CLI").unwrap());
        assert!(matches!(inspect(vec![]), Discovery::Missing));
        assert!(
            matches!(inspect(vec![old.clone()]), Discovery::Unverified(p, Some(v)) if p == old && v == "coven v0.5.2")
        );
        assert!(select(vec![old.clone()])
            .unwrap_err()
            .contains("compatible"));
        for paths in [
            vec![old.clone(), current.clone()],
            vec![current.clone(), old],
        ] {
            let (path, version) = select(paths).unwrap();
            assert_eq!(path, current);
            assert!(qualified(&version));
        }
    }
}
