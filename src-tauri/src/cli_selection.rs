//! Probe only --version during discovery. Ordinary CLI commands may migrate
//! the shared database, even when the caller only wants to inspect state.
use super::*;
use crate::coven_install::COVEN_VERSION;

#[derive(Deserialize)]
struct Policy {
    format: u32,
    recommended: String,
    qualified: Vec<String>,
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
    let path = select(vec![candidate])?;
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

pub(super) fn select(paths: Vec<PathBuf>) -> Result<PathBuf, String> {
    match inspect(paths) {
        Discovery::Ready(path) => Ok(path),
        Discovery::Missing => Err("Coven CLI is not installed. Install Coven CLI, then retry.".into()),
        Discovery::Unverified(..) => Err(format!("Chat could not verify a compatible Coven CLI. Install Coven {COVEN_VERSION} from setup or update Chat, then choose Check again. Keep your existing data.")),
    }
}

#[derive(Debug)]
pub(crate) enum Discovery {
    Missing,
    Unverified(PathBuf, Option<String>),
    Ready(PathBuf),
}

pub(crate) fn discover() -> Discovery {
    inspect(cli_search_list())
}

fn inspect(paths: Vec<PathBuf>) -> Discovery {
    let mut fallback = Discovery::Missing;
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
            break;
        }
        let output = version(&path, remaining.min(Duration::from_secs(3)));
        if output.as_deref().is_some_and(qualified) {
            return Discovery::Ready(path);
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
    fallback
}

#[cfg(test)]
mod tests {
    use super::*;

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
            assert_eq!(select(paths).unwrap(), current);
        }
    }
}
