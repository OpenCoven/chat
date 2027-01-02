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
    reviewed_daemon_builds: Vec<String>,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DaemonStatus {
    Absent,
    Healthy,
}

// A daemon build review does not qualify its CLI to migrate the local profile.
fn check_writer(api: &str, version: &str) -> Result<DaemonStatus, String> {
    let release = version.strip_prefix('v').unwrap_or(version);
    if policy().is_some_and(|p| {
        p.format == 1
            && p.recommended == COVEN_VERSION
            && p.daemon.iter().any(|item| item == api)
            && !p.incompatible.iter().any(|item| item == release)
            && (p.qualified.iter().any(|item| item == release)
                || p.reviewed_daemon_builds.iter().any(|item| item == version))
    }) {
        return Ok(DaemonStatus::Healthy);
    }
    let label = |s: &str| {
        if !s.is_empty()
            && s.len() <= 64
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
        {
            s.to_owned()
        } else {
            "unknown".to_owned()
        }
    };
    Err(format!("The running Coven daemon is incompatible with Chat ({} / {}). Leave active sessions running. Once they finish, use a compatible daemon such as Coven {COVEN_VERSION} and refresh Chat. Keep your existing data.", label(version), label(api)))
}

// A v1 daemon can still have an older store writer. A compatible API alone
// cannot make it safe for a newer CLI to migrate a shared profile.
fn check_daemon(home: &Path) -> Result<DaemonStatus, String> {
    use coven_client::{DaemonClient, DaemonEndpoint};
    #[cfg(unix)]
    let marker = home.join("coven.sock");
    #[cfg(windows)]
    let marker = home.join("daemon.json");
    let absent =
        matches!(fs::symlink_metadata(&marker), Err(e) if e.kind()==std::io::ErrorKind::NotFound);
    #[cfg(unix)]
    if absent {
        return Ok(DaemonStatus::Absent);
    }
    let unavailable = "Chat could not verify the local Coven daemon. Check its status and retry. Leave active sessions running.";
    let endpoint = match DaemonEndpoint::discover(home) {
        Ok(endpoint) => endpoint,
        #[cfg(windows)]
        Err(_) if absent => return Ok(DaemonStatus::Absent),
        Err(_) => return Err(unavailable.into()),
    };
    let health = DaemonClient::new(endpoint)
        .health()
        .map_err(|_| unavailable.to_owned())?;
    check_writer(&health.api_version, &health.coven_version)
}

pub(crate) fn daemon_preflight_status() -> Result<DaemonStatus, String> {
    profile_stage!(daemon_preflight);
    let profile = match std::env::var_os("COVEN_HOME").filter(|value| !value.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => home()?.join(".coven"),
    };
    if !profile.is_absolute() {
        return Err("Set COVEN_HOME to an absolute folder and reopen Chat.".into());
    }
    check_daemon(&profile)
}

pub(crate) fn daemon_preflight() -> Result<(), String> {
    daemon_preflight_status().map(|_| ())
}

/// What a program said when asked for its version.
enum Answer {
    Said(String),
    /// Still running when its time ran out, as a good Coven can be on a busy
    /// computer. That says nothing about its version (#1141).
    TimedOut,
    Failed,
}

pub(super) fn version(path: &Path, timeout: impl Into<CommandBudget>) -> Option<String> {
    match ask_version(path, timeout) {
        Answer::Said(version) => Some(version),
        Answer::TimedOut | Answer::Failed => None,
    }
}

fn ask_version(path: &Path, timeout: impl Into<CommandBudget>) -> Answer {
    profile_stage!(cli_version);
    let (Ok(home), Ok(search_path)) = (home(), tool_search_path()) else {
        return Answer::Failed;
    };
    let mut command = child_env::command(path);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .env("NO_COLOR", "1")
        .current_dir(home)
        .env("PATH", search_path);
    match execute_command_bounded(command, &AtomicBool::new(false), timeout, None, 1024, None) {
        Ok(output) => String::from_utf8(output).map_or(Answer::Failed, Answer::Said),
        Err(problem) if problem == TIMED_OUT => Answer::TimedOut,
        Err(_) => Answer::Failed,
    }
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

pub(super) fn select(paths: Vec<PathBuf>) -> Result<(PathBuf, String), String> {
    selected(inspect(paths))
}

const SLOW: &str =
    "Coven didn't answer in time. This computer may be busy. Wait a moment, then try again.";

/// The status of a Coven Chat can't use: why, and the step that gets past it.
pub(super) fn unavailable(error: String) -> Value {
    let step = if error == SLOW {
        "check-again"
    } else {
        "install-cli"
    };
    json!({"available": false, "setup": step, "error": error})
}

fn selected(discovery: Discovery) -> Result<(PathBuf, String), String> {
    match discovery {
        Discovery::Ready(path, version) => Ok((path, version)),
        Discovery::Missing => Err("Coven CLI is not installed. Install Coven CLI, then retry.".into()),
        Discovery::Slow(_) => Err(SLOW.into()),
        Discovery::Unverified(..) => Err(format!("Chat could not verify a compatible Coven CLI. Install Coven {COVEN_VERSION} from setup or update Chat, then choose Check again. Keep your existing data.")),
    }
}

#[derive(Debug)]
pub(crate) enum Discovery {
    Missing,
    /// At least one copy ran out of time, and no copy that answered will do.
    Slow(PathBuf),
    Unverified(PathBuf, Option<String>),
    Ready(PathBuf, String),
}

pub(crate) fn discover() -> (Discovery, Option<audit_preflight::PinnedCli>) {
    let mut pinned = None;
    let discovery = inspect_with(cli_search_list(), |path, timeout| {
        pinned = audit_preflight::PinnedCli::open(path);
        ask_version(path, timeout)
    });
    (discovery, pinned)
}

// Identity is scoped to one workspace request, from before the version
// probe through the two reads. Never retain this between requests.
pub(super) struct WorkspaceCli {
    path: PathBuf,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64, u64),
}

#[cfg(unix)]
fn identity(path: &Path) -> Option<(u64, u64, i64, i64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = fs::metadata(path).ok()?;
    Some((m.dev(), m.ino(), m.ctime(), m.ctime_nsec(), m.len()))
}

#[cfg(unix)]
const CHANGED: &str = "Coven changed during loading. Refresh local data to check it again.";

impl WorkspaceCli {
    pub(super) fn select(paths: Vec<PathBuf>) -> Result<(Self, String), String> {
        #[cfg(unix)]
        let mut stamp = None;
        #[cfg(unix)]
        let discovery = inspect_with(paths, |path, timeout| {
            stamp = identity(path);
            ask_version(path, timeout)
        });
        #[cfg(not(unix))]
        let discovery = inspect(paths);
        let (path, release) = selected(discovery)?;
        let cli = Self {
            path,
            #[cfg(unix)]
            identity: stamp.ok_or(CHANGED)?,
        };
        #[cfg(unix)]
        cli.checked_path()?;
        Ok((cli, release))
    }

    #[cfg(unix)]
    pub(super) fn from_verified(
        path: PathBuf,
        identity: (u64, u64, i64, i64, u64),
    ) -> Result<Self, String> {
        let cli = Self { path, identity };
        cli.checked_path()?;
        Ok(cli)
    }

    #[cfg(not(unix))]
    pub(super) fn from_verified(path: PathBuf) -> Result<Self, String> {
        let cli = Self { path };
        cli.checked_path()?;
        Ok(cli)
    }

    pub(super) fn initial_path(&self) -> &Path {
        &self.path
    }

    pub(super) fn checked_path(&self) -> Result<&Path, String> {
        #[cfg(unix)]
        if identity(&self.path) != Some(self.identity) {
            return Err(CHANGED.into());
        }
        // On platforms without these file identity fields, qualify again.
        #[cfg(not(unix))]
        select(vec![self.path.clone()])?;
        Ok(&self.path)
    }
}

fn inspect(paths: Vec<PathBuf>) -> Discovery {
    inspect_with(paths, ask_version)
}

fn inspect_with(
    paths: Vec<PathBuf>,
    mut probe: impl FnMut(&Path, Duration) -> Answer,
) -> Discovery {
    profile_stage!(cli_selection);
    let mut fallback = Discovery::Missing;
    let mut slow = None;
    let mut seen = HashSet::new();
    let deadline = Instant::now() + Duration::from_secs(8);
    for path in paths {
        if !executable(&path) {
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
            slow.get_or_insert(path);
            break;
        }
        let output = match probe(&path, remaining.min(Duration::from_secs(3))) {
            Answer::Said(output) => Some(output),
            Answer::Failed => None,
            Answer::TimedOut => {
                slow.get_or_insert(path);
                continue;
            }
        };
        if let Some(release) = output.as_deref().filter(|s| qualified(s)) {
            return Discovery::Ready(path, release.trim().to_owned());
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
            fallback = Discovery::Unverified(path, label);
        }
    }
    // The copy that never answered may be the right one, so don't judge by the others.
    slow.map_or(fallback, Discovery::Slow)
}

// This path is available even when a store command cannot run. Never include
// subprocess text, profile directories or candidate paths in the support JSON.
pub(crate) fn diagnostics(runtime: &super::CovenRuntimeState) -> Value {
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
        Discovery::Slow(path) => ("slow", Some(path), None),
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
            "wardAudit": if state == "qualified" { super::audit_preflight::support_state(runtime) } else { "not_checked" },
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
    fn daemon_review_is_exact_and_separate_from_cli_selection() {
        let api = "coven.daemon.v1";
        let build = "0.5.5-8-g8181bc7e";
        for version in ["0.5.3", "v0.5.5", build, "0.5.6"] {
            assert_eq!(check_writer(api, version), Ok(DaemonStatus::Healthy));
        }
        for version in [build, "0.5.6"] {
            assert!(!qualified(&format!("coven {version}")));
        }
        for version in [
            "0.5.2",
            "0.5.7",
            "0.5.6-1-g00000000",
            "0.5.5-8-g8181bc7f",
            "0.5.5-8-g8181bc7e-dirty",
            "0.5.5 (engine fake)",
        ] {
            assert!(check_writer(api, version).is_err());
        }
        assert!(check_writer("coven.daemon.v2", build)
            .unwrap_err()
            .contains(build));
        assert!(!check_writer(api, "bad\ntext").unwrap_err().contains("bad"));
    }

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

    #[cfg(unix)]
    #[test]
    fn a_program_still_running_at_its_limit_timed_out_and_one_that_exits_badly_failed() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        let ask = |script: &str, limit| {
            fs::write(&cli, format!("#!/bin/sh\n{script}\n")).unwrap();
            fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
            ask_version(&cli, limit)
        };
        let patient = Duration::from_secs(60);
        let slow = ask("exec sleep 60", Duration::from_millis(200));
        assert!(matches!(slow, Answer::TimedOut));
        assert!(matches!(ask("exit 1", patient), Answer::Failed));
        assert!(matches!(ask("echo hello", patient), Answer::Said(said) if said == "hello\n"));
    }

    #[test]
    fn a_coven_that_is_slow_to_answer_is_not_called_missing_or_the_wrong_version() {
        let temp = tempfile::tempdir().unwrap();
        let choose = |names: &[&str]| {
            let paths = names.iter().map(|name| {
                let path = temp.path().join(name);
                fs::write(&path, "").unwrap();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
                }
                path
            });
            selected(inspect_with(paths.collect(), |path, _| {
                match path.file_stem().and_then(|name| name.to_str()) {
                    Some("slow") => Answer::TimedOut,
                    Some("old") => Answer::Said("coven v0.5.2\n".into()),
                    Some("good") => Answer::Said(format!("coven v{COVEN_VERSION}\n")),
                    _ => Answer::Failed,
                }
            }))
        };
        assert_eq!(choose(&["slow.exe"]), Err(SLOW.into()));
        assert!(!SLOW.contains("Install"));
        // One wrong copy says nothing about the copy that never answered.
        assert_eq!(choose(&["old.exe", "slow.exe"]), Err(SLOW.into()));
        assert_eq!(choose(&["slow.exe", "broken.exe"]), Err(SLOW.into()));
        // A real answer is still read as before.
        for wrong in ["old.exe", "broken.exe"] {
            assert!(choose(&[wrong])
                .unwrap_err()
                .contains("compatible Coven CLI"));
        }
        assert!(choose(&[]).unwrap_err().contains("not installed"));
        assert!(choose(&["slow.exe", "good.exe"])
            .unwrap()
            .0
            .ends_with("good.exe"));
    }

    #[test]
    fn a_slow_coven_asks_for_another_check_and_a_missing_one_for_an_install() {
        assert_eq!(unavailable(SLOW.into())["setup"], "check-again");
        assert_eq!(unavailable(SLOW.into())["error"], SLOW);
        for other in [
            selected(Discovery::Missing),
            selected(Discovery::Unverified("x".into(), None)),
        ] {
            assert_eq!(unavailable(other.unwrap_err())["setup"], "install-cli");
        }
    }

    #[test]
    fn rejects_unqualified_releases_and_ambiguous_versions() {
        for text in [
            "",
            "coven v0.5.2",
            "coven v0.5.4",
            "coven v0.5.5-rc.1",
            "coven v0.5.5-dirty",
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
