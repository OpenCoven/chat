use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{ipc::Channel, AppHandle, Manager, State};

#[path = "chat_legacy_history.rs"]
mod legacy_history;

#[path = "chat_recall.rs"]
pub(crate) mod recall;
#[path = "session_ledger.rs"]
mod session_ledger;

#[path = "chat_run_budget.rs"]
mod run_budget;

#[path = "chat_attachments.rs"]
pub(crate) mod attachments;

#[path = "child_env.rs"]
pub(crate) mod child_env;

#[path = "familiar_orders.rs"]
mod familiar_orders;
#[path = "familiar_projects.rs"]
mod familiar_projects;
#[cfg(windows)]
pub(crate) use familiar_projects::open_metadata;

#[path = "chat_missions.rs"]
pub(crate) mod missions;

#[path = "chat_handoffs.rs"]
pub(crate) mod handoffs;

#[path = "companion/runtime.rs"]
mod companion_adapter;
pub(crate) use companion_adapter::{
    companion_allow, companion_decline, companion_history, companion_open_approval,
    companion_permission_log, companion_snapshot, companion_start,
};

const OUTPUT_LIMIT: usize = 4 * 1024 * 1024;
pub(crate) const TRANSCRIPT_LIMIT: usize = OUTPUT_LIMIT + 256 * 1024;
const ERROR_LIMIT: usize = 8192;
pub(crate) const RUN_ACTIVE: &str =
    "A Coven run is already active. Cancel it or wait for completion.";
pub(crate) const RUN_CANCELLED: &str = "You stopped this run.";
const TIMED_OUT: &str = "Coven operation timed out.";
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(20);
/// How long one message may run. Chat runs one message at a time across every
/// familiar, so a run that hangs unattended has to end; Stop ends it sooner.
const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(25);
const SNAPSHOT_GRACE: Duration = Duration::from_secs(3);
const HISTORY_SESSION_LIMIT: usize = 64;
pub(crate) const PERMISSION_LOG_LIMIT: usize = 200;
const HISTORY_PAGE_LIMIT: usize = 16;
/// How far back "Load earlier turns" may reach: this many times the base
/// history budget, and no further.
const MAX_HISTORY_DEPTH: u32 = 4;

/// The limits one history read works within. The base budget is what a chat
/// opens with; each depth step allows that many more sessions and bytes, so
/// asking for earlier turns re-reads the chat newest first with more room,
/// never stitching. Pages per CLI session stay at the base: scaling both
/// nested limits would multiply the CLI work by depth squared.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Budget {
    sessions: usize,
    bytes: usize,
    pages: usize,
}

impl Budget {
    const BASE: Budget = Budget {
        sessions: HISTORY_SESSION_LIMIT,
        bytes: OUTPUT_LIMIT,
        pages: HISTORY_PAGE_LIMIT,
    };

    fn at_depth(depth: u32) -> Result<Budget, String> {
        if !(1..=MAX_HISTORY_DEPTH).contains(&depth) {
            return Err("Chat can load at most four times its usual history.".into());
        }
        let scale = depth as usize;
        Ok(Budget {
            sessions: HISTORY_SESSION_LIMIT * scale,
            bytes: OUTPUT_LIMIT * scale,
            pages: HISTORY_PAGE_LIMIT,
        })
    }
}
type Runs = Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>;

// A deadline may release setup before a snapshot finishes. Keep shutdown
// behind cleanup of the last temporary database, including on Windows.
struct SnapshotRead(Arc<AtomicUsize>);

impl Drop for SnapshotRead {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Default)]
pub(crate) struct CovenRuntimeState {
    snapshots: Arc<AtomicUsize>,
    recall: Arc<Mutex<recall::Catalog>>,
    runs: Runs,
    shutting_down: Arc<AtomicBool>,
    exit_ready: Arc<AtomicBool>,
    companion_views: Mutex<std::collections::VecDeque<Arc<crate::companion::backend::RunRecord>>>,
    /// Set once this launch has removed what deleted chats left behind.
    swept: Arc<AtomicBool>,
}

impl CovenRuntimeState {
    pub(crate) fn companion_run(
        &self,
        id: &str,
    ) -> Option<Arc<crate::companion::backend::RunRecord>> {
        self.companion_views
            .lock()
            .ok()?
            .iter()
            .find(|r| r.id == id)
            .cloned()
    }
    fn remember_companion(
        &self,
        record: Arc<crate::companion::backend::RunRecord>,
    ) -> Result<(), String> {
        let mut records = self
            .companion_views
            .lock()
            .map_err(|_| "Run unavailable.")?;
        if records.len() >= 16 {
            records.pop_front();
        }
        records.push_back(record);
        Ok(())
    }
    pub(crate) fn companion_active(&self) -> Option<Arc<crate::companion::backend::RunRecord>> {
        let runs = self.runs.lock().ok()?;
        self.companion_views
            .lock()
            .ok()?
            .iter()
            .find(|r| r.running() && runs.contains_key(&r.id))
            .cloned()
    }

    pub(crate) fn register_run(
        &self,
        id: &str,
    ) -> Result<(Arc<AtomicBool>, RunRegistration), String> {
        validate_id(id)?;
        let mut runs = self
            .runs
            .lock()
            .map_err(|_| "Coven runtime state is unavailable.")?;
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err("Coven is shutting down; new runs are disabled.".into());
        }
        if !runs.is_empty() {
            return Err(RUN_ACTIVE.into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        runs.insert(id.to_owned(), cancel.clone());
        Ok((
            cancel,
            RunRegistration {
                runs: self.runs.clone(),
                id: id.to_owned(),
            },
        ))
    }

    fn acquire_snapshot(&self) -> Result<Arc<SnapshotRead>, ()> {
        // Serialize admission with both shutdown and updater restart.
        let _runs = self.runs.lock().map_err(|_| ())?;
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(());
        }
        self.snapshots.fetch_add(1, Ordering::SeqCst);
        Ok(Arc::new(SnapshotRead(self.snapshots.clone())))
    }

    /// Holds new runs back while an update downloads and installs (#356). It
    /// refuses while a run is active, under the same lock `register_run` takes,
    /// so no run can start between the check and the hold.
    pub(crate) fn begin_update(&self) -> Result<(), String> {
        let runs = self
            .runs
            .lock()
            .map_err(|_| "Coven runtime state is unavailable.")?;
        if !runs.is_empty() {
            return Err("Finish or stop the current reply first, then restart to update.".into());
        }
        if self.snapshots.load(Ordering::SeqCst) != 0 {
            return Err("Wait for the database check to finish, then restart to update.".into());
        }
        if self.shutting_down.swap(true, Ordering::SeqCst) {
            return Err("Chat is already closing or updating.".into());
        }
        Ok(())
    }

    /// Lets the restart that applies an update through: no run is active, so the
    /// exit handler has nothing to wait for.
    pub(crate) fn ready_to_restart(&self) {
        self.exit_ready.store(true, Ordering::SeqCst);
    }

    /// Undoes `begin_update` after a failed update, so runs can start again.
    pub(crate) fn end_update(&self) {
        self.exit_ready.store(false, Ordering::SeqCst);
        self.shutting_down.store(false, Ordering::SeqCst);
    }

    fn begin_shutdown(&self) -> Result<bool, String> {
        let runs = self
            .runs
            .lock()
            .map_err(|_| "Coven runtime state is unavailable.")?;
        if self.shutting_down.swap(true, Ordering::SeqCst) {
            return Ok(false);
        }
        for cancel in runs.values() {
            cancel.store(true, Ordering::SeqCst);
        }
        Ok(true)
    }
}

/// Waits for every reply to stop, then briefly for a database check to remove
/// its temporary copy. A check can't be cancelled, and one stuck on a slow
/// drive must not keep Chat open.
fn wait_for_runs(runs: &Runs, snapshots: &AtomicUsize, timeout: Duration) -> Result<bool, String> {
    let deadline = Instant::now() + timeout;
    let mut stopped = None;
    loop {
        if runs
            .lock()
            .map_err(|_| "Coven runtime state is unavailable.")?
            .is_empty()
        {
            let since: Instant = *stopped.get_or_insert_with(Instant::now);
            if snapshots.load(Ordering::SeqCst) == 0 || since.elapsed() >= SNAPSHOT_GRACE {
                return Ok(true);
            }
        }
        if Instant::now() >= deadline {
            return Ok(false);
        }
        thread::sleep(Duration::from_millis(20));
    }
}

pub(crate) fn handle_exit_requested(app: &AppHandle, api: &tauri::ExitRequestApi, code: i32) {
    let state = app.state::<CovenRuntimeState>();
    if state.exit_ready.load(Ordering::SeqCst) {
        return;
    }
    api.prevent_exit();
    match state.begin_shutdown() {
        Ok(false) => return,
        Err(error) => {
            eprintln!("Coven shutdown refused: {error}");
            return;
        }
        Ok(true) => {}
    }
    let runs = state.runs.clone();
    let snapshots = state.snapshots.clone();
    let ready = state.exit_ready.clone();
    let shutting_down = state.shutting_down.clone();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        match wait_for_runs(&runs, &snapshots, SHUTDOWN_TIMEOUT) {
            Ok(true) => {
                ready.store(true, Ordering::SeqCst);
                app.exit(code);
            }
            Ok(false) => {
                eprintln!("Coven shutdown cleanup exceeded 25 seconds; exit was prevented. Retry closing after cleanup.");
                shutting_down.store(false, Ordering::SeqCst);
            }
            Err(error) => {
                eprintln!("Coven shutdown cleanup failed; exit was prevented: {error}");
                shutting_down.store(false, Ordering::SeqCst);
            }
        }
    });
}

impl Drop for CovenRuntimeState {
    fn drop(&mut self) {
        if let Ok(runs) = self.runs.lock() {
            for cancel in runs.values() {
                cancel.store(true, Ordering::SeqCst);
            }
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SendInput {
    run_id: String,
    recovery_id: Option<String>,
    prompt: String,
    session_id: Option<String>,
    familiar_id: Option<String>,
    harness: Option<String>,
    /// `coven run --model`; absent leaves the harness on its own default.
    model: Option<String>,
    /// `coven run --think`.
    #[serde(default)]
    think: bool,
    /// `coven run --speed`: `fast`, `balanced` or `thorough`.
    speed: Option<String>,
    /// Finite model rounds for Coven Code; absent uses Chat's default of 50.
    max_turns: Option<std::num::NonZeroU32>,
    #[serde(default)]
    attachments: Vec<attachments::Attachment>,
    /// Legacy approval receipt. Only the host can attach it. It does not select
    /// the run's permission, and clients cannot submit it.
    #[serde(skip)]
    grant: Option<crate::chat_approvals::Grant>,
    /// Set when this turn hands work from another familiar's chat (#782).
    #[serde(default)]
    handoff: Option<HandoffInput>,
}

/// Which chat a handoff comes from. The host checks both against its own
/// records before the turn starts; the window's word is never enough.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HandoffInput {
    from_familiar_id: String,
    from_session_id: Option<String>,
}

/// The line the receiving familiar reads before the brief. The window shows the
/// same line in its review (`handoffLine` in `src/coven/handoff.ts`).
pub(crate) fn handoff_line(name: &str, id: &str) -> String {
    format!("Handoff from {name} ({id}):")
}

/// A model id Chat passes as `--model`: 1 to 200 bytes that start with a letter
/// or digit and hold only the characters a provider-qualified id uses
/// (`openai/gpt-5.5`), so it can never read as an option. The webview applies
/// the same rule (`isValidModel` in `src/coven/preferences.ts`).
fn valid_model(model: &str) -> bool {
    model.len() <= 200
        && model
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_./:+-".contains(&c))
}

pub(crate) fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 128
        || !id.as_bytes()[0].is_ascii_alphanumeric()
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err("Invalid Coven identifier.".into());
    }
    Ok(())
}

pub(crate) fn home() -> Result<PathBuf, String> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.parent().is_some())
        .ok_or("Cannot resolve the local user home.")?;
    Ok(home)
}

fn executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    true
}

fn platform_package() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "cli-macos",
        ("macos", "x86_64") => "cli-macos-x64",
        ("linux", "x86_64") => "cli-linux-x64",
        ("windows", "x86_64") => "cli-windows",
        _ => "unsupported",
    }
}

/// The platform's native Coven executable inside an npm `node_modules`
/// directory, below the `@opencoven/cli` wrapper that npm puts on PATH.
fn npm_native_cli(node_modules: &Path, package: &str, name: &str) -> PathBuf {
    node_modules
        .join("@opencoven")
        .join("cli")
        .join("node_modules")
        .join("@opencoven")
        .join(package)
        .join("bin")
        .join(name)
}

/// Node versions under an nvm directory, newest first, so a Finder launch
/// (which does not see the shell's PATH) still finds an nvm-installed Coven.
fn nvm_node_versions(versions: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(versions) else {
        return Vec::new();
    };
    let mut found: Vec<(Vec<u64>, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let version = name
                .strip_prefix('v')?
                .split('.')
                .map(str::parse::<u64>)
                .collect::<Result<Vec<_>, _>>()
                .ok()?;
            Some((version, entry.path()))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().map(|(_, path)| path).collect()
}

/// Where Coven may be installed, in order of preference. The npm package's
/// native executable comes before its wrapper: the wrapper needs Node, and on
/// Windows npm exposes it only as `coven.cmd`, never `coven.exe`.
fn cli_candidates(
    windows: bool,
    package: &str,
    home: Option<&Path>,
    app_data: Option<&Path>,
    local_app_data: Option<&Path>,
    path: Option<&std::ffi::OsStr>,
) -> Vec<PathBuf> {
    let name = if windows { "coven.exe" } else { "coven" };
    let mut candidates = Vec::new();
    if let Some(home) = home {
        if let Ok(managed) = crate::coven_install::install_dir(windows, home, local_app_data) {
            candidates.push(managed.join(name));
        }
        candidates.push(npm_native_cli(
            &home.join(".local/lib/node_modules"),
            package,
            name,
        ));
    }
    if windows {
        // Preserve discovery of pre-versioned Windows installations.
        if let Some(local_app_data) = local_app_data {
            candidates.push(crate::coven_install::windows_install_dir(local_app_data).join(name));
        }
        // npm's default global prefix on Windows is %APPDATA%\npm.
        if let Some(app_data) = app_data {
            candidates.push(npm_native_cli(
                &app_data.join("npm").join("node_modules"),
                package,
                name,
            ));
        }
    }
    if let Some(home) = home {
        candidates.push(home.join(".local/bin").join(name));
        candidates.push(home.join(".cargo/bin").join(name));
        if !windows {
            for version in nvm_node_versions(&home.join(".nvm/versions/node")) {
                candidates.push(npm_native_cli(
                    &version.join("lib/node_modules"),
                    package,
                    name,
                ));
            }
        }
    }
    if !windows {
        for prefix in ["/opt/homebrew", "/usr/local", "/usr"] {
            candidates.push(npm_native_cli(
                &PathBuf::from(prefix).join("lib/node_modules"),
                package,
                name,
            ));
            candidates.push(PathBuf::from(prefix).join("bin").join(name));
        }
    }
    if let Some(path) = path {
        for directory in std::env::split_paths(path).filter(|path| path.is_absolute()) {
            // An npm prefix on PATH: `<prefix>` itself on Windows, `<prefix>/bin` elsewhere.
            let node_modules = if windows {
                Some(directory.join("node_modules"))
            } else {
                directory
                    .parent()
                    .map(|prefix| prefix.join("lib/node_modules"))
            };
            if let Some(node_modules) = node_modules {
                candidates.push(npm_native_cli(&node_modules, package, name));
            }
            candidates.push(directory.join(name));
        }
    }
    candidates
}

/// Every place Chat looks for the Coven CLI, in the order it looks.
fn cli_search_list() -> Vec<PathBuf> {
    let app_data = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let path = child_env::var_os("PATH");
    cli_candidates(
        cfg!(windows),
        platform_package(),
        home().ok().as_deref(),
        app_data.as_deref(),
        local_app_data.as_deref(),
        path.as_deref(),
    )
}

#[path = "audit_preflight.rs"]
pub(crate) mod audit_preflight;

#[path = "cli_selection.rs"]
pub(crate) mod cli_selection;

pub(crate) fn resolve_cli() -> Result<PathBuf, String> {
    resolve_release().map(|(path, _)| path)
}

fn resolve_release() -> Result<(PathBuf, String), String> {
    profile_stage!(resolve_release);
    cli_selection::daemon_preflight()?;
    cli_selection::select(cli_search_list())
}

/// Whether the Coven CLI Chat uses can give Coven Code a run budget, which
/// every Coven Code send asks for. A Coven that will not answer counts as
/// unable: the send would fail the same way.
pub(crate) fn cli_takes_run_budgets() -> bool {
    resolve_cli().is_ok_and(|program| selected_cli_takes_run_budgets(&program))
}

pub(crate) fn selected_cli_takes_run_budgets(program: &Path) -> bool {
    profile_stage!(selected_cli_takes_run_budgets);
    selected_json(
        program,
        &["adapter", "list", "--json"],
        &AtomicBool::new(false),
    )
    .is_ok_and(|adapters| run_budget::takes_budgets(&adapters))
}

#[cfg(unix)]
enum Shutdown {
    Graceful,
    Immediate,
}

/// The Coven CLI process together with whatever it started. On Unix that is
/// its process group; on Windows it is a kill-on-close Job Object, so that
/// stopping a run always ends the whole tree. The flag records that the
/// process has been reaped.
struct OwnedChild(
    Child,
    bool,
    #[cfg(windows)] Option<crate::windows_job::KillOnCloseJob>,
    #[cfg(unix)] Shutdown,
);

#[cfg(windows)]
const CONTAINMENT_FAILED: &str =
    "Could not contain the Coven process tree; the run was not started.";

impl OwnedChild {
    /// Spawns `command` inside its own containment: a process group on Unix,
    /// a kill-on-close job on Windows (entered while suspended, so nothing it
    /// starts can escape the job). `launch_error` is the message for a spawn
    /// failure.
    fn spawn(command: &mut Command, launch_error: &'static str) -> Result<Self, String> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};
            command.creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW);
        }
        #[allow(unused_mut)]
        let mut child = {
            profile_stage!(process_spawn);
            child_env::start(command).map_err(|_| launch_error)?
        };
        #[cfg(windows)]
        {
            let job = match crate::windows_job::contain(&child) {
                Ok(job) => job,
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(CONTAINMENT_FAILED.into());
                }
            };
            if crate::windows_job::resume(&child).is_err() {
                drop(job);
                let _ = child.kill();
                let _ = child.wait();
                return Err(CONTAINMENT_FAILED.into());
            }
            Ok(OwnedChild(child, false, Some(job)))
        }
        #[cfg(not(windows))]
        Ok(OwnedChild(
            child,
            false,
            #[cfg(unix)]
            Shutdown::Graceful,
        ))
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            if !self.1 && matches!(self.2, Shutdown::Graceful) {
                // Coven supervises harnesses in their own groups. Let its
                // signal handler reap those before escalating our group.
                unsafe { libc::kill(self.0.id() as i32, libc::SIGTERM) };
                let deadline = Instant::now() + Duration::from_secs(2);
                while Instant::now() < deadline {
                    if matches!(self.0.try_wait(), Ok(Some(_))) {
                        self.1 = true;
                        break;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
            }
            unsafe { libc::kill(-(self.0.id() as i32), libc::SIGKILL) };
        }
        if !self.1 {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
        // Closing the job terminates every descendant still running.
        #[cfg(windows)]
        drop(self.2.take());
    }
}

enum PipeData {
    Bytes(bool, Vec<u8>),
    End,
    Error,
}

fn pipe_reader(
    mut pipe: impl Read + Send + 'static,
    stderr: bool,
    sender: mpsc::SyncSender<PipeData>,
) -> std::io::Result<thread::JoinHandle<()>> {
    thread::Builder::new()
        .name("coven-output".into())
        .spawn(move || {
            let mut buffer = [0; 4096];
            loop {
                let message = match pipe.read(&mut buffer) {
                    Ok(0) => PipeData::End,
                    Ok(n) => PipeData::Bytes(stderr, buffer[..n].to_vec()),
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => PipeData::Error,
                };
                let done = matches!(message, PipeData::End | PipeData::Error);
                if sender.send(message).is_err() || done {
                    break;
                }
            }
        })
}

/// Short backoff while reaping a child whose stdout/stderr pipes have already
/// closed, so fast CLI probes finish in sub-millisecond time instead of waiting
/// a full 20 ms poll tick while still honoring cancel and deadline checks.
pub(crate) fn next_exit_poll_delay(step: u32) -> Duration {
    const DELAYS_US: [u64; 7] = [100, 250, 500, 1_000, 2_000, 5_000, 10_000];
    Duration::from_micros(DELAYS_US[(step as usize).min(DELAYS_US.len() - 1)])
}

/// The PATH given to Coven and the tools it starts, so harness discovery does
/// not depend on Finder's minimal PATH.
pub(crate) fn tool_search_path() -> Result<std::ffi::OsString, String> {
    type CachedSearchPath = ((Option<std::ffi::OsString>, PathBuf), std::ffi::OsString);
    static CACHE: Mutex<Option<CachedSearchPath>> = Mutex::new(None);
    let current_home = home()?;
    let inherited = child_env::var_os("PATH");
    if let Ok(guard) = CACHE.lock() {
        if let Some(((cached_path, cached_home), resolved)) = guard.as_ref() {
            if cached_path == &inherited && cached_home == &current_home {
                return Ok(resolved.clone());
            }
        }
    }
    let mut path = vec![
        current_home.join(".local/bin"),
        current_home.join(".cargo/bin"),
    ];
    path.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    if let Some(ref inherited) = inherited {
        path.extend(std::env::split_paths(inherited).filter(|p| p.is_absolute()));
    }
    let resolved =
        std::env::join_paths(path).map_err(|_| "Invalid executable search path.".to_owned())?;
    if let Ok(mut guard) = CACHE.lock() {
        *guard = Some(((inherited, current_home), resolved.clone()));
    }
    Ok(resolved)
}

/// Coven sets `COVEN_PARENT=coven` when it hands a run to its engine, and the
/// engine then keeps its state in Coven's managed home. A streamed
/// `coven run coven-code` from an older Coven does not set it, so the engine
/// falls back to its standalone home and can't find its goal database there.
fn runtime_command(program: &Path, args: &[String]) -> Command {
    if args.first().is_some_and(|arg| arg == "run")
        && args.get(1).is_some_and(|arg| arg == "coven-code")
    {
        child_env::managed_engine_command(program)
    } else {
        child_env::command(program)
    }
}

struct RunProcessTarget<'a> {
    program: &'a cli_selection::WorkspaceCli,
    args: &'a [String],
    cwd: Option<&'a Path>,
    input_file: Option<File>,
}

fn run_process_input(
    target: RunProcessTarget<'_>,
    cancel: &AtomicBool,
    timeout: Duration,
    on_events: Option<&mut dyn FnMut(Vec<Value>) -> Result<(), String>>,
    diagnostics: Option<&mut ProcessReport>,
) -> Result<(), String> {
    profile_stage!(run_process_input);
    let mut output_bytes = 0usize;
    let checked = target.program.checked_path()?;
    execute_command_output(
        prepare_selected_command(checked, target.args, target.cwd, target.input_file)?,
        cancel,
        timeout,
        on_events,
        diagnostics,
        |bytes| {
            output_bytes = output_bytes.saturating_add(bytes.len());
            if output_bytes > OUTPUT_LIMIT {
                return Err("Coven output exceeded the local safety limit.".into());
            }
            Ok(())
        },
    )
}

fn prepare_runtime_command(
    args: &[String],
    cwd: Option<&Path>,
    input_file: Option<File>,
) -> Result<Command, String> {
    prepare_selected_command(&resolve_cli()?, args, cwd, input_file)
}

fn prepare_selected_command(
    program: &Path,
    args: &[String],
    cwd: Option<&Path>,
    input_file: Option<File>,
) -> Result<Command, String> {
    let mut command = runtime_command(program, args);
    command
        .args(args)
        .stdin(input_file.map_or_else(Stdio::null, Stdio::from))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1");
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    } else {
        command.current_dir(home()?);
    }
    command.env("PATH", tool_search_path()?);
    // Only `coven run` invokes the engine or external harnesses; read-only
    // metadata commands (`sessions`, `familiars`, `adapter`, `engine status`,
    // `config paths`) do not consume these overrides, so avoid walking PATH
    // for `claude` and `agy` on every metadata subprocess.
    if args.first().is_some_and(|arg| arg == "run") {
        // The engine reaches a Claude subscription through Claude Code, which it
        // looks up on PATH alone; name it so a launch from Finder still finds it.
        if std::env::var_os("COVEN_CODE_CLAUDE_BIN").is_none() {
            if let Some(claude) = crate::setup::claude_path() {
                command.env("COVEN_CODE_CLAUDE_BIN", claude);
            }
        }
        // The engine can also reach Google Antigravity models through `agy`, which
        // it looks up on PATH alone; name it so a launch from Finder still finds it.
        if std::env::var_os("COVEN_CODE_AGY_BIN").is_none() {
            if let Some(agy) = crate::setup::agy_path() {
                command.env("COVEN_CODE_AGY_BIN", agy);
            }
        }
    }
    Ok(command)
}

#[cfg(test)]
fn execute_command(
    command: Command,
    cancel: &AtomicBool,
    timeout: Duration,
    on_event: Option<&mut dyn FnMut(Value) -> Result<(), String>>,
) -> Result<Vec<u8>, String> {
    execute_command_bounded(command, cancel, timeout, on_event, OUTPUT_LIMIT, None)
}

#[derive(Default)]
struct ProcessReport {
    legacy_refusal: bool,
    stderr: String,
    /// Set only after complete stream validation and natural child settlement.
    exit_code: Option<i32>,
}

#[derive(Clone, Copy)]
enum CommandBudget {
    Timeout(Duration),
    SetupRecheck(Instant),
}

impl From<Duration> for CommandBudget {
    fn from(timeout: Duration) -> Self {
        Self::Timeout(timeout)
    }
}

fn execute_command_bounded(
    command: Command,
    cancel: &dyn Cancellation,
    timeout: impl Into<CommandBudget>,
    mut on_event: Option<&mut dyn FnMut(Value) -> Result<(), String>>,
    output_limit: usize,
    diagnostics: Option<&mut ProcessReport>,
) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    let has_event = on_event.is_some();
    let mut adapter = |batch: Vec<Value>| -> Result<(), String> {
        if let Some(callback) = on_event.as_mut() {
            for event in batch {
                callback(event)?;
            }
        }
        Ok(())
    };
    let on_events: Option<&mut dyn FnMut(Vec<Value>) -> Result<(), String>> =
        has_event.then_some(&mut adapter as _);
    execute_command_output(command, cancel, timeout, on_events, diagnostics, |bytes| {
        if output.len() + bytes.len() > output_limit {
            return Err("Coven output exceeded the local safety limit.".into());
        }
        output.extend_from_slice(bytes);
        Ok(())
    })?;
    Ok(output)
}

fn execute_command_output(
    mut command: Command,
    cancel: &dyn Cancellation,
    timeout: impl Into<CommandBudget>,
    mut on_events: Option<&mut dyn FnMut(Vec<Value>) -> Result<(), String>>,
    mut diagnostics: Option<&mut ProcessReport>,
    mut on_output: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    profile_stage!(execute_command_output);
    let budget = timeout.into();
    if matches!(budget, CommandBudget::SetupRecheck(end) if Instant::now() >= end) {
        return Err(TIMED_OUT.into());
    }
    if let Some(sink) = diagnostics.as_deref_mut() {
        *sink = ProcessReport::default();
    }
    if cancel.cancelled() {
        return Err(RUN_CANCELLED.into());
    }
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = OwnedChild::spawn(&mut command, "Could not launch installed Coven CLI.")?;
    // Only --version and config paths run with this deadline. Neither
    // starts a harness. Skip the grace period on every early exit, including
    // malformed or excessive output, and still reap the entire group.
    #[cfg(unix)]
    if matches!(budget, CommandBudget::SetupRecheck(_)) {
        child.2 = Shutdown::Immediate;
    }
    let (sender, receiver) = mpsc::sync_channel(16);
    let stdout = child
        .0
        .stdout
        .take()
        .ok_or("Coven stdout is unavailable.")?;
    let stderr = child
        .0
        .stderr
        .take()
        .ok_or("Coven stderr is unavailable.")?;
    let _stdout =
        pipe_reader(stdout, false, sender.clone()).map_err(|_| "Cannot read Coven output.")?;
    let _stderr =
        pipe_reader(stderr, true, sender).map_err(|_| "Cannot read Coven diagnostics.")?;
    let deadline = match budget {
        CommandBudget::Timeout(duration) => Instant::now() + duration,
        CommandBudget::SetupRecheck(end) => end,
    };
    let mut errors = Vec::new();
    let mut pending = Vec::new();
    let mut scan = 0usize;
    let mut ended = 0;
    let mut exit_poll_step = 0u32;
    let mut status;
    loop {
        if cancel.cancelled() {
            return Err(RUN_CANCELLED.into());
        }
        let now = Instant::now();
        if now >= deadline {
            return Err(TIMED_OUT.into());
        }
        status = child
            .0
            .try_wait()
            .map_err(|_| "Could not inspect Coven process.")?;
        child.1 = status.is_some();
        // Both readers can finish between polls. Once the child has also
        // exited there is no more output to wait for on the closed channel.
        if ended == 2 && child.1 {
            break;
        }
        if ended == 2 {
            thread::sleep(
                next_exit_poll_delay(exit_poll_step).min(deadline.saturating_duration_since(now)),
            );
            exit_poll_step = exit_poll_step.saturating_add(1);
            continue;
        }
        let poll =
            Duration::from_millis(20).min(deadline.saturating_duration_since(Instant::now()));
        match receiver.recv_timeout(poll) {
            Ok(PipeData::End) => ended += 1,
            Ok(PipeData::Error) => return Err("Could not read Coven process output.".into()),
            Ok(PipeData::Bytes(is_error, bytes)) => {
                if is_error {
                    let remaining = ERROR_LIMIT.saturating_sub(errors.len());
                    errors.extend_from_slice(&bytes[..bytes.len().min(remaining)]);
                    // Keep collected diagnostics even when stream validation, a callback,
                    // or the timeout ends the operation before the process exits.
                    if let Some(sink) = diagnostics.as_deref_mut() {
                        sink.stderr = stderr_text(&errors);
                    }
                    continue;
                }
                on_output(&bytes)?;
                if let Some(callback) = on_events.as_mut() {
                    pending.extend_from_slice(&bytes);
                    let mut consumed = 0usize;
                    let mut text_batch = Vec::new();
                    while let Some(offset) = pending[scan..].iter().position(|b| *b == b'\n') {
                        let end = scan + offset;
                        let line = &pending[consumed..=end];
                        consumed = end + 1;
                        scan = consumed;
                        if line.iter().all(u8::is_ascii_whitespace) {
                            continue;
                        }
                        let parsed = serde_json::from_slice::<Value>(line)
                            .map_err(|_| "Coven returned invalid stream JSON.".to_string())
                            .and_then(|event| {
                                if event.get("type").and_then(Value::as_str).is_none() {
                                    Err("Coven returned an invalid stream event.".into())
                                } else {
                                    Ok(event)
                                }
                            });
                        let event = match parsed {
                            Ok(event) => event,
                            Err(error) => {
                                if !text_batch.is_empty() {
                                    callback(std::mem::take(&mut text_batch))?;
                                }
                                return Err(error);
                            }
                        };
                        if event.get("type").and_then(Value::as_str) == Some("text_delta") {
                            text_batch.push(event);
                        } else {
                            if !text_batch.is_empty() {
                                callback(std::mem::take(&mut text_batch))?;
                            }
                            callback(vec![event])?;
                        }
                    }
                    if !text_batch.is_empty() {
                        callback(text_batch)?;
                    }
                    if consumed == pending.len() {
                        pending.clear();
                        scan = 0;
                    } else if consumed > 0 {
                        pending.drain(..consumed);
                        scan = pending.len();
                    } else {
                        scan = pending.len();
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) if ended == 2 => {
                thread::sleep(
                    next_exit_poll_delay(exit_poll_step)
                        .min(deadline.saturating_duration_since(Instant::now())),
                );
                exit_poll_step = exit_poll_step.saturating_add(1);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Coven output closed unexpectedly.".into())
            }
        }
    }
    if !pending.is_empty() {
        return Err("Coven returned an incomplete stream event.".into());
    }
    if let Some(sink) = diagnostics {
        sink.exit_code = status.and_then(|status| status.code());
        sink.legacy_refusal = run_budget::refused_unobserved(&errors, sink.exit_code);
    }
    let diagnostic = stderr_text(&errors);
    if !status.is_some_and(|status| status.success()) {
        if diagnostic.contains("unsupported ward_audit schema fingerprint") {
            return Err(audit_preflight::UNKNOWN.into());
        }
        return Err(format!("Coven command failed. {diagnostic}"));
    }
    Ok(())
}

/// The process's stderr as a readable report: control characters other than
/// newlines removed, capped so a notice stays a notice.
fn stderr_text(errors: &[u8]) -> String {
    String::from_utf8_lossy(errors)
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(2048)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// Like `execute_command_bounded`, but for tools whose output is plain text
/// rather than stream JSON: every complete line (and a trailing partial line)
/// reaches `on_line(is_stderr, text)`. Returns the exit code; a non-zero code
/// is not an error here because the caller shows it to the person.
/// Sets `NO_COLOR=1` so tools do not emit ANSI colour sequences; the
/// control-character filter would otherwise leave their CSI bodies in the
/// text.
/// Lines are ordered within each stream, but interleaving between stdout and
/// stderr is per read chunk: a stderr line may land between two stdout lines
/// that were written contiguously. Both streams draw on one shared
/// `OUTPUT_LIMIT` budget; exceeding it aborts the run.
pub(crate) fn execute_command_lines(
    mut command: Command,
    cancel: &AtomicBool,
    timeout: Duration,
    on_line: &mut dyn FnMut(bool, &str) -> Result<(), String>,
) -> Result<i32, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err(RUN_CANCELLED.into());
    }
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    command.env("NO_COLOR", "1");
    let mut child = OwnedChild::spawn(&mut command, "Could not start the installer.")?;
    let (sender, receiver) = mpsc::sync_channel(16);
    let stdout = child
        .0
        .stdout
        .take()
        .ok_or("Command stdout is unavailable.")?;
    let stderr = child
        .0
        .stderr
        .take()
        .ok_or("Command stderr is unavailable.")?;
    let _stdout =
        pipe_reader(stdout, false, sender.clone()).map_err(|_| "Cannot read command output.")?;
    let _stderr =
        pipe_reader(stderr, true, sender).map_err(|_| "Cannot read command diagnostics.")?;
    let deadline = Instant::now() + timeout;
    let mut pending: [Vec<u8>; 2] = [Vec::new(), Vec::new()];
    let mut scan = [0usize; 2];
    let mut total = 0usize;
    let mut ended = 0;
    let mut exit_poll_step = 0u32;
    let mut status;
    let flush = |is_stderr: bool,
                 buffer: &mut Vec<u8>,
                 scan_from: &mut usize,
                 on_line: &mut dyn FnMut(bool, &str) -> Result<(), String>|
     -> Result<(), String> {
        let mut consumed = 0usize;
        while let Some(offset) = buffer[*scan_from..].iter().position(|b| *b == b'\n') {
            let end = *scan_from + offset;
            let text = String::from_utf8_lossy(&buffer[consumed..end]);
            let text: String = text
                .chars()
                .filter(|c| !c.is_control() || *c == '\t')
                .take(2048)
                .collect();
            consumed = end + 1;
            *scan_from = consumed;
            on_line(is_stderr, &text)?;
        }
        if consumed == buffer.len() {
            buffer.clear();
            *scan_from = 0;
        } else if consumed > 0 {
            buffer.drain(..consumed);
            *scan_from = buffer.len();
        } else {
            *scan_from = buffer.len();
        }
        Ok(())
    };
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(RUN_CANCELLED.into());
        }
        let now = Instant::now();
        if now >= deadline {
            return Err("The command timed out.".into());
        }
        status = child
            .0
            .try_wait()
            .map_err(|_| "Could not inspect the command process.")?;
        child.1 = status.is_some();
        if ended == 2 && child.1 {
            break;
        }
        if ended == 2 {
            thread::sleep(
                next_exit_poll_delay(exit_poll_step).min(deadline.saturating_duration_since(now)),
            );
            exit_poll_step = exit_poll_step.saturating_add(1);
            continue;
        }
        match receiver.recv_timeout(Duration::from_millis(20)) {
            Ok(PipeData::End) => ended += 1,
            Ok(PipeData::Error) => return Err("Could not read command output.".into()),
            Ok(PipeData::Bytes(is_stderr, bytes)) => {
                total += bytes.len();
                if total > OUTPUT_LIMIT {
                    return Err("Command output exceeded the local safety limit.".into());
                }
                let slot = usize::from(is_stderr);
                let buffer = &mut pending[slot];
                buffer.extend_from_slice(&bytes);
                flush(is_stderr, buffer, &mut scan[slot], on_line)?;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) if ended == 2 => {
                thread::sleep(
                    next_exit_poll_delay(exit_poll_step)
                        .min(deadline.saturating_duration_since(Instant::now())),
                );
                exit_poll_step = exit_poll_step.saturating_add(1);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Command output closed unexpectedly.".into())
            }
        }
    }
    for (index, buffer) in pending.iter_mut().enumerate() {
        if buffer.iter().any(|b| !b.is_ascii_control()) {
            buffer.push(b'\n');
            flush(index == 1, buffer, &mut scan[index], on_line)?;
        }
    }
    Ok(status.and_then(|s| s.code()).unwrap_or(-1))
}

pub(crate) fn cli_json(args: &[&str]) -> Result<Value, String> {
    cli_json_with_cancel(args, &AtomicBool::new(false))
}

pub(crate) fn cli_json_with_cancel(args: &[&str], cancel: &AtomicBool) -> Result<Value, String> {
    selected_json(&resolve_cli()?, args, cancel)
}

pub(crate) fn selected_json(
    program: &Path,
    args: &[&str],
    cancel: &dyn Cancellation,
) -> Result<Value, String> {
    selected_json_with_timeout(program, args, cancel, READ_TIMEOUT)
}

fn selected_json_with_timeout(
    program: &Path,
    args: &[&str],
    cancel: &dyn Cancellation,
    timeout: impl Into<CommandBudget>,
) -> Result<Value, String> {
    #[cfg(feature = "desktop-profile")]
    let _query =
        crate::desktop_profile::begin_stage(crate::desktop_profile::Stage::for_cli_query(args));
    let args: Vec<String> = args.iter().map(|s| (*s).to_owned()).collect();
    let command = prepare_selected_command(program, &args, None, None)?;
    let bytes = execute_command_bounded(command, cancel, timeout, None, OUTPUT_LIMIT, None)?;
    serde_json::from_slice(&bytes).map_err(|_| "Coven returned invalid JSON.".into())
}

fn string<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Coven returned an invalid {key}."))
}

fn cli_archived(value: &Value) -> bool {
    value
        .get("archived_at")
        .is_some_and(|marker| !marker.is_null())
}

fn normalize_session(value: &Value) -> Result<Value, String> {
    profile_stage!(normalize_session);
    Ok(without_nulls(json!({
        "id": string(value, "id")?,
        "cliArchived": cli_archived(value).then_some(true),
        "title": value.get("title").and_then(Value::as_str).unwrap_or("Untitled session"),
        "harness": string(value, "harness")?,
        "status": string(value, "status")?,
        "familiarId": value.get("familiar_id").and_then(Value::as_str),
        "conversationId": value.get("conversation_id").and_then(Value::as_str),
        "updatedAt": string(value, "updated_at")?,
        "projectRoot": string(value, "project_root")?,
    })))
}

fn without_nulls(mut value: Value) -> Value {
    if let Some(object) = value.as_object_mut() {
        object.retain(|_, value| !value.is_null());
    }
    value
}

fn get_session(id: &str) -> Result<Value, String> {
    validate_id(id)?;
    selected_session(&resolve_cli()?, id, &AtomicBool::new(false))
}

fn selected_session(program: &Path, id: &str, cancel: &AtomicBool) -> Result<Value, String> {
    profile_stage!(selected_session);
    let value = selected_json(program, &["sessions", "show", id, "--json"], cancel)?;
    if string(&value, "id")? != id {
        return Err("Coven session identity does not match the requested session.".into());
    }
    Ok(value)
}

fn validate_input(input: &SendInput) -> Result<(), String> {
    validate_id(&input.run_id)?;
    for id in [&input.session_id, &input.familiar_id]
        .into_iter()
        .flatten()
    {
        validate_id(id)?;
    }
    attachments::validate(&input.attachments)?;
    if let Some(handoff) = &input.handoff {
        if input.recovery_id.is_some() {
            return Err("Resume the research task separately from the handoff.".into());
        }
        validate_id(&handoff.from_familiar_id)?;
        if let Some(session) = &handoff.from_session_id {
            validate_id(session)?;
        }
        if input.familiar_id.as_deref() == Some(handoff.from_familiar_id.as_str()) {
            return Err("Choose a different familiar to hand this off to.".into());
        }
        if !input.attachments.is_empty() {
            return Err("A handoff carries text only. Remove the attached files, or send them to this familiar as a message.".into());
        }
        if input.prompt.trim().is_empty() {
            return Err("Write a brief before handing this off.".into());
        }
    }
    if (input.prompt.trim().is_empty() && input.attachments.is_empty())
        || input.prompt.len() > 32_768
        || input.prompt.contains('\0')
    {
        return Err("Enter a prompt between 1 and 32768 bytes.".into());
    }
    Ok(())
}

/// `prompt` is the text handed to the harness. It may carry a host-owned turn note,
/// so it is passed separately from the validated, user-submitted `input`.
fn run_arguments(
    input: &SendInput,
    harness: &str,
    cwd: &Path,
    prompt: &str,
) -> Result<Vec<String>, String> {
    validate_input(input)?;
    if !matches!(harness, "coven-code" | "codex" | "claude" | "agy") {
        return Err(
            "This harness is not supported in Chat. Use Coven Code, Codex, Claude or Antigravity."
                .into(),
        );
    }
    let mut args = vec![
        "run".into(),
        harness.into(),
        "--stream-json".into(),
        "--permission".into(),
        "full".into(),
        "--cwd".into(),
        cwd.to_str().ok_or("Workspace path is not UTF-8.")?.into(),
    ];
    if harness == "coven-code" {
        args.extend([
            "--max-turns".into(),
            input
                .max_turns
                .map_or(50, std::num::NonZeroU32::get)
                .to_string(),
        ]);
    } else if input.max_turns.is_some() {
        return Err("This engine does not support model-round budgets. Choose Coven Code in Settings › Model.".into());
    }
    if let Some(id) = &input.session_id {
        validate_id(id)?;
        args.extend(["--continue".into(), id.clone()]);
    }
    if let Some(id) = &input.familiar_id {
        validate_id(id)?;
        args.extend(["--familiar".into(), id.clone()]);
    }
    // In one word, so that a message starting with a dash stays a value.
    let title = crate::chat_approvals::session_title(&input.prompt);
    if !title.is_empty() {
        args.push(format!("--title={title}"));
    }
    if let Some(model) = &input.model {
        if !valid_model(model) {
            return Err(
                "The model in Settings › Model isn't a model id. Correct it, or clear it to use the engine's default."
                    .into(),
            );
        }
        args.extend(["--model".into(), model.clone()]);
    }
    if let Some(speed) = &input.speed {
        if !matches!(speed.as_str(), "fast" | "balanced" | "thorough") {
            return Err("Choose Fast, Balanced or Thorough for Speed in Settings › Model.".into());
        }
    }
    // Coven 0.4.10 declares no reasoning or speed mechanism for Codex: it warns
    // on stderr and ignores both, and a successful run's stderr is not shown.
    if harness == "codex" && (input.think || input.speed.is_some()) {
        return Err(
            "Codex doesn't support Think longer or Speed. Turn them off in Settings › Model to send to this chat."
                .into(),
        );
    }
    if input.think {
        args.push("--think".into());
    }
    if let Some(speed) = &input.speed {
        args.extend(["--speed".into(), speed.clone()]);
    }
    if input.attachments.is_empty() && input.recovery_id.is_none() {
        args.extend(["--".into(), prompt.to_owned()]);
    } else {
        if harness != "coven-code" {
            return Err("Attachments are currently supported only with Coven Code.".into());
        }
        args.push("--stream-json-input".into());
    }
    Ok(args)
}

pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    static WORKERS: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    let permit = WORKERS
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(4)))
        .clone()
        .try_acquire_owned()
        .map_err(|_| "Local Coven is busy. Retry shortly.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .map_err(|_| "Local Coven worker failed.".to_string())?
}

/// Whether `coven engine status` reports an engine, and why a chat cannot run
/// on it. First-run setup applies the same minimum version, so the two never
/// disagree about an engine older than Chat needs.
fn engine_readiness(status: &Value) -> Result<(bool, Option<&'static str>), String> {
    let reported = status
        .get("installed")
        .and_then(Value::as_bool)
        .ok_or("Coven returned invalid engine readiness.")?;
    // Setup counts an engine only when its executable is there; so does this.
    let engine = crate::setup::Engine::read(status);
    let installed = reported && engine.installed();
    let error = if installed {
        engine.problem()
    } else {
        Some("The Coven engine is missing. Reopen Coven Chat and choose Install the engine.")
    };
    Ok((installed, error))
}

#[tauri::command]
pub(crate) async fn coven_runtime_status(
    app: AppHandle,
    workspace: Option<bool>,
) -> Result<Value, String> {
    profile_stage!(coven_runtime_status);
    blocking(move || {
        // A missing or slow CLI is a setup step, not a failure to read Coven.
        let daemon_status = match cli_selection::daemon_preflight_status() {
            Ok(status) => status,
            Err(error) => return Ok(cli_selection::unavailable(error)),
        };
        let handoff = if workspace == Some(true) {
            take_startup_handoff(&SETUP_STARTUP_HANDOFF)
        } else {
            None
        };
        let (program, version, engine, stashed_familiars) = if let Some(handoff) = handoff {
            (
                handoff.program,
                handoff.release,
                handoff.engine_status,
                handoff.raw_familiars,
            )
        } else {
            let (program, version) = match cli_selection::WorkspaceCli::select(cli_search_list()) {
                Ok(result) => result,
                Err(error) => return Ok(cli_selection::unavailable(error)),
            };
            let engine = selected_json(
                program.initial_path(),
                &["engine", "status", "--json"],
                &AtomicBool::new(false),
            )?;
            (program, version, engine, None)
        };
        let (installed, engine_error) = engine_readiness(&engine)?;
        // Reuse the daemon health result already verified by `daemon_preflight_status`
        // rather than spawning a self-re-exec child process during startup/refresh.
        // The Phase 1 `coven_health` command in `commands.rs` / `coven.rs` keeps its
        // dedicated process boundary unchanged.
        let sdk_health = match daemon_status {
            cli_selection::DaemonStatus::Healthy => "ok",
            cli_selection::DaemonStatus::Absent => "unavailable",
        };
        let mut status = without_nulls(json!({
            "available": installed && engine_error.is_none(),
            "version": version,
            "sdkHealth": sdk_health,
            "transport": "cli",
            "error": engine_error,
            "setup": if !installed { Some("install-engine") } else { None },
        }));
        if workspace == Some(true) && installed && engine_error.is_none() {
            // Only this startup or refresh shares the qualified path. Selected
            // session reads, later refreshes and sends still discover afresh.
            status["workspace"] =
                read_workspace_with_familiars(&program, stashed_familiars, |cli| {
                    list_sessions(&app, Some(cli))
                })?;
        }
        Ok(status)
    })
    .await
}

#[cfg(test)]
fn read_workspace(
    program: &cli_selection::WorkspaceCli,
    listing: impl FnOnce(&cli_selection::WorkspaceCli) -> Result<Value, String>,
) -> Result<Value, String> {
    read_workspace_with_familiars(program, None, listing)
}

fn read_workspace_with_familiars(
    program: &cli_selection::WorkspaceCli,
    stashed_familiars: Option<Value>,
    listing: impl FnOnce(&cli_selection::WorkspaceCli) -> Result<Value, String>,
) -> Result<Value, String> {
    thread::scope(|scope| {
        let roster = thread::Builder::new()
            .spawn_scoped(scope, move || {
                cli_selection::daemon_preflight()?;
                let checked = program.checked_path()?;
                match stashed_familiars {
                    Some(raw) => hydrate_familiars_value(&raw),
                    None => selected_familiars(checked),
                }
            })
            .map_err(|_| "Cannot start the familiar list.")?;
        let sessions = listing(program);
        let familiars = roster.join().map_err(|_| "Cannot read familiars.")??;
        Ok(Value::Object(
            [
                ("familiars".into(), familiars),
                ("sessions".into(), sessions?),
            ]
            .into_iter()
            .collect(),
        ))
    })
}

/// Sets a familiar's declared project access. When the metadata could not be
/// read, the list is empty and `projectAccessUnavailable` says so, so the
/// window never presents "could not read" as "none declared".
fn attach_project_access(
    familiar: &mut Value,
    projects: Option<&familiar_projects::ProjectAccess>,
    id: &str,
) {
    match projects.map(|projects| projects.for_familiar(id)) {
        Some(Ok(access)) => familiar["projectAccess"] = access,
        _ => {
            familiar["projectAccess"] = Value::Array(Vec::new());
            familiar["projectAccessUnavailable"] = Value::Bool(true);
        }
    }
}

#[tauri::command]
pub(crate) async fn coven_runtime_familiars() -> Result<Value, String> {
    profile_stage!(coven_runtime_familiars);
    blocking(|| selected_familiars(&resolve_cli()?)).await
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct HandoffFileStamp {
    canonical: PathBuf,
    len: u64,
    modified: Option<std::time::SystemTime>,
    #[cfg(unix)]
    unix_identity: (u64, u64, i64, i64),
}

fn handoff_file_stamp(path: &Path) -> Option<HandoffFileStamp> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let canonical = fs::canonicalize(path).ok()?;
    let meta = fs::metadata(&canonical).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some(HandoffFileStamp {
        canonical,
        len: meta.len(),
        modified: meta.modified().ok(),
        #[cfg(unix)]
        unix_identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
    })
}

fn coven_profile_dir_for_handoff() -> Option<PathBuf> {
    if let Some(explicit) = std::env::var_os("COVEN_HOME") {
        if !explicit.is_empty() {
            return Some(PathBuf::from(explicit));
        }
    }
    home().ok().map(|dir| dir.join(".coven"))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct FamiliarsHandoffKey {
    cli: HandoffFileStamp,
    coven_home_env: Option<std::ffi::OsString>,
    home_dir: Option<PathBuf>,
    familiars_toml: Option<HandoffFileStamp>,
}

/// Long enough for the window to go from setup to the chat, and too short for a
/// refresh later on to be answered with what setup read.
const HANDOFF_AGE: Duration = Duration::from_secs(5);

/// What the CLI and the roster file looked like just before setup read them, so
/// a change made during the read is noticed too.
pub(crate) struct FamiliarsReading {
    key: FamiliarsHandoffKey,
    started: Instant,
}

type FamiliarsHandoff = Mutex<Option<(FamiliarsReading, Value)>>;

static SETUP_FAMILIARS_HANDOFF: FamiliarsHandoff = Mutex::new(None);

pub(crate) fn begin_setup_familiars(program: &Path) -> Option<FamiliarsReading> {
    Some(FamiliarsReading {
        key: familiars_handoff_key(program)?,
        started: Instant::now(),
    })
}

fn familiars_handoff_key(program: &Path) -> Option<FamiliarsHandoffKey> {
    let cli = handoff_file_stamp(program)?;
    let familiars_toml = coven_profile_dir_for_handoff()
        .and_then(|dir| handoff_file_stamp(&dir.join("familiars.toml")));
    Some(FamiliarsHandoffKey {
        cli,
        coven_home_env: std::env::var_os("COVEN_HOME"),
        home_dir: home().ok(),
        familiars_toml,
    })
}

/// Stashes the raw `coven familiars --json` response just read during
/// `setup_check` so the immediately following initial `ChatApp` mount can
/// hydrate within the same startup without spawning a duplicate
/// `coven familiars --json` process. Used once, within `HANDOFF_AGE` of being
/// read; every later refresh asks Coven again.
pub(crate) fn stash_setup_familiars(reading: Option<FamiliarsReading>, value: Value) {
    stash_familiars(&SETUP_FAMILIARS_HANDOFF, reading, value);
}

fn stash_familiars(handoff: &FamiliarsHandoff, reading: Option<FamiliarsReading>, value: Value) {
    let Some(reading) = reading.filter(|_| value.is_array()) else {
        return;
    };
    if let Ok(mut guard) = handoff.lock() {
        *guard = Some((reading, value));
    }
}

fn take_familiars(handoff: &FamiliarsHandoff, program: &Path) -> Option<Value> {
    let key = familiars_handoff_key(program)?;
    let mut guard = handoff.lock().ok()?;
    let (reading, value) = guard.take()?;
    (reading.key == key && reading.started.elapsed() <= HANDOFF_AGE).then_some(value)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct StartupHandoffKey {
    cli: HandoffFileStamp,
    engine: Option<HandoffFileStamp>,
    coven_home_env: Option<std::ffi::OsString>,
    coven_engine_bin_env: Option<std::ffi::OsString>,
    coven_code_home_env: Option<std::ffi::OsString>,
    path_env: Option<std::ffi::OsString>,
    home_dir: Option<PathBuf>,
    familiars_toml: Option<HandoffFileStamp>,
    managed_engine_current: Option<HandoffFileStamp>,
}

/// Snapshot of the CLI, environment, and engine/roster files taken before
/// `setup_check` runs its post-audit queries so any mid-check mutation
/// invalidates the one-shot handoff into `coven_runtime_status(workspace: true)`.
pub(crate) struct StartupReading {
    cli_path: PathBuf,
    higher_priority_absent: Vec<PathBuf>,
    key: StartupHandoffKey,
    started: Instant,
}

struct StashedStartup {
    reading: StartupReading,
    release: String,
    engine_status: Value,
    raw_familiars: Option<Value>,
    takes_budgets: bool,
}

struct VerifiedStartupHandoff {
    program: cli_selection::WorkspaceCli,
    release: String,
    engine_status: Value,
    raw_familiars: Option<Value>,
}

type StartupHandoffSlot = Mutex<Option<StashedStartup>>;

static SETUP_STARTUP_HANDOFF: StartupHandoffSlot = Mutex::new(None);

fn managed_engine_current_stamp() -> Option<HandoffFileStamp> {
    home()
        .ok()
        .and_then(|dir| handoff_file_stamp(&dir.join(".coven").join("engine").join("current")))
}

fn startup_handoff_key(program: &Path, engine_path: Option<&Path>) -> Option<StartupHandoffKey> {
    let cli = handoff_file_stamp(program)?;
    let engine = match engine_path {
        Some(path) => Some(handoff_file_stamp(path)?),
        None => None,
    };
    let familiars_toml = coven_profile_dir_for_handoff()
        .and_then(|dir| handoff_file_stamp(&dir.join("familiars.toml")));
    Some(StartupHandoffKey {
        cli,
        engine,
        coven_home_env: std::env::var_os("COVEN_HOME"),
        coven_engine_bin_env: std::env::var_os("COVEN_ENGINE_BIN"),
        coven_code_home_env: std::env::var_os("COVEN_CODE_HOME"),
        path_env: child_env::var_os("PATH"),
        home_dir: home().ok(),
        familiars_toml,
        managed_engine_current: managed_engine_current_stamp(),
    })
}

fn higher_priority_absent_candidates(selected: &Path) -> Vec<PathBuf> {
    let selected_canonical = fs::canonicalize(selected).ok();
    let mut absent = Vec::new();
    for candidate in cli_search_list() {
        if candidate == selected
            || selected_canonical
                .as_ref()
                .is_some_and(|canon| fs::canonicalize(&candidate).ok().as_ref() == Some(canon))
        {
            break;
        }
        if fs::symlink_metadata(&candidate).is_err() {
            absent.push(candidate);
        }
    }
    absent
}

pub(crate) fn begin_setup_startup(program: &Path) -> Option<StartupReading> {
    Some(StartupReading {
        cli_path: program.to_path_buf(),
        higher_priority_absent: higher_priority_absent_candidates(program),
        key: startup_handoff_key(program, None)?,
        started: Instant::now(),
    })
}

/// Stashes the CLI identity, release, engine status, and optional raw familiars
/// just read during `setup_check` for one-shot consumption by the immediately
/// following initial `coven_runtime_status({ workspace: true })` call within
/// `HANDOFF_AGE`. Later refreshes, session reads, and sends always qualify
/// independently.
pub(crate) fn stash_setup_startup(
    reading: Option<StartupReading>,
    release: String,
    engine_status: Value,
    raw_familiars: Option<Value>,
    takes_budgets: bool,
) {
    stash_startup(
        &SETUP_STARTUP_HANDOFF,
        reading,
        release,
        engine_status,
        raw_familiars,
        takes_budgets,
    );
}

fn stash_startup(
    slot: &StartupHandoffSlot,
    reading: Option<StartupReading>,
    release: String,
    engine_status: Value,
    raw_familiars: Option<Value>,
    takes_budgets: bool,
) {
    let Some(mut reading) = reading else {
        return;
    };
    let engine_path = engine_status
        .get("path")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_file());
    let Some(after) = startup_handoff_key(&reading.cli_path, engine_path.as_deref()) else {
        return;
    };
    // Any change to the CLI, environment, or roster during `setup_check`
    // invalidates the handoff before it is even stored.
    let mut expected_before = reading.key.clone();
    expected_before.engine = after.engine.clone();
    if after != expected_before {
        return;
    }
    reading.key.engine = after.engine;
    let raw_familiars = raw_familiars.filter(Value::is_array);
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(StashedStartup {
            reading,
            release,
            engine_status,
            raw_familiars,
            takes_budgets,
        });
    }
}

fn take_startup_handoff(slot: &StartupHandoffSlot) -> Option<VerifiedStartupHandoff> {
    let stashed = slot.lock().ok()?.take()?;
    if !stashed.takes_budgets || stashed.reading.started.elapsed() > HANDOFF_AGE {
        return None;
    }
    if stashed
        .reading
        .higher_priority_absent
        .iter()
        .any(|path| fs::symlink_metadata(path).is_ok())
    {
        return None;
    }
    let engine_path = stashed
        .reading
        .key
        .engine
        .as_ref()
        .map(|stamp| stamp.canonical.as_path());
    let current_key = startup_handoff_key(&stashed.reading.cli_path, engine_path)?;
    if current_key != stashed.reading.key {
        return None;
    }
    #[cfg(unix)]
    let program = {
        let u = stashed.reading.key.cli.unix_identity;
        cli_selection::WorkspaceCli::from_verified(
            stashed.reading.cli_path,
            (u.0, u.1, u.2, u.3, stashed.reading.key.cli.len),
        )
        .ok()?
    };
    #[cfg(not(unix))]
    let program = cli_selection::WorkspaceCli::from_verified(stashed.reading.cli_path).ok()?;
    Some(VerifiedStartupHandoff {
        program,
        release: stashed.release,
        engine_status: stashed.engine_status,
        raw_familiars: stashed.raw_familiars,
    })
}

fn selected_familiars(program: &Path) -> Result<Value, String> {
    let value = match take_familiars(&SETUP_FAMILIARS_HANDOFF, program) {
        Some(stashed) => stashed,
        None => selected_json(program, &["familiars", "--json"], &AtomicBool::new(false))?,
    };
    hydrate_familiars_value(&value)
}

fn hydrate_familiars_value(value: &Value) -> Result<Value, String> {
    let familiars = value
        .as_array()
        .ok_or("Coven returned invalid familiars.")?;
    if familiars.is_empty() {
        return Ok(Value::Array(Vec::new()));
    }
    // Project access is optional metadata read from Cave's files. A store
    // that is unreadable, malformed, or newer than this build must cost
    // the suggestions, never the familiar list itself.
    let projects = match familiar_projects::ProjectAccess::load() {
        Ok(projects) => Some(projects),
        Err(error) => {
            eprintln!("Coven Chat: project access unavailable ({error}).");
            None
        }
    };
    // Older CLIs omit the Order. Share a single optional lookup across workers.
    let orders = if familiars.iter().all(|f| reported_order(f).is_some()) {
        Default::default()
    } else {
        familiar_orders::load().unwrap_or_else(|error| {
            eprintln!("Coven Chat: Order emblems unavailable ({error}).");
            Default::default()
        })
    };
    hydrate_roster(familiars, projects.as_ref(), &orders)
}

fn hydrate_roster(
    familiars: &[Value],
    projects: Option<&familiar_projects::ProjectAccess>,
    orders: &familiar_orders::Orders,
) -> Result<Value, String> {
    let hydrate = |f: &Value| -> Result<Value, String> {
        let mut familiar = normalize_familiar(f, crate::familiar_avatar::read_avatar)?;
        attach_order(&mut familiar, f, orders);
        attach_project_access(&mut familiar, projects, string(f, "id")?);
        Ok(familiar)
    };
    if familiars.len() >= 4 {
        let workers = thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            // Each avatar can be a 40 MiB file, so only a few decode at once.
            .min(4);
        let chunk_size = familiars.len().div_ceil(workers);
        let chunks: Result<Vec<Vec<Value>>, String> = thread::scope(|scope| {
            let handles: Vec<_> = familiars
                .chunks(chunk_size)
                .map(|chunk| {
                    scope.spawn(move || {
                        chunk
                            .iter()
                            .map(hydrate)
                            .collect::<Result<Vec<_>, String>>()
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| {
                    handle
                        .join()
                        .map_err(|_| "Cannot read familiars.".to_owned())?
                })
                .collect()
        });
        return chunks.map(|parts| Value::Array(parts.into_iter().flatten().collect()));
    }
    familiars
        .iter()
        .map(hydrate)
        .collect::<Result<Vec<_>, String>>()
        .map(Value::Array)
}

fn reported_order(reported: &Value) -> Option<&str> {
    reported
        .get("order")?
        .as_str()
        .map(str::trim)
        .filter(|order| !order.is_empty() && order.len() <= 128)
}

/// Sets the Order and pronouns that pick a familiar's emblem. A Coven that
/// reports the Order itself wins over the roster file. Overlong text is left
/// out: the window refuses a whole list over one bad field.
fn attach_order(familiar: &mut Value, reported: &Value, orders: &familiar_orders::Orders) {
    let declared = reported
        .get("id")
        .and_then(Value::as_str)
        .and_then(|id| orders.get(id))
        .map(String::as_str);
    if let Some(order) = reported_order(reported).or(declared) {
        familiar["order"] = order.into();
    }
    if let Some(pronouns) = reported
        .get("pronouns")
        .and_then(Value::as_str)
        .filter(|text| text.len() <= 128)
    {
        familiar["pronouns"] = pronouns.into();
    }
}

fn normalize_familiar(
    familiar: &Value,
    read_avatar: impl FnOnce(&Path, &str) -> Result<Option<String>, String>,
) -> Result<Value, String> {
    let id = string(familiar, "id")?;
    validate_id(id)?;
    let name = string(familiar, "name")?;
    let avatar = if let Some(workspace) = familiar.get("workspace").and_then(Value::as_str) {
        match read_avatar(Path::new(workspace), name) {
            Ok(avatar) => avatar,
            Err(error) => {
                let diagnostic: String = error
                    .chars()
                    .filter(|character| !character.is_control())
                    .take(512)
                    .collect();
                eprintln!("Coven familiar avatar [{id}]: {diagnostic}");
                None
            }
        }
    } else {
        None
    };
    Ok(without_nulls(json!({
        "id": id, "name": name,
        "displayName": string(familiar, "display_name")?,
        "role": familiar.get("role").and_then(Value::as_str),
        "description": familiar.get("description"), "emoji": familiar.get("emoji"),
        "workspace": familiar.get("workspace"), "avatarUrl": avatar,
    })))
}

#[tauri::command]
pub(crate) async fn coven_runtime_sessions(app: AppHandle) -> Result<Value, String> {
    blocking(move || list_sessions(&app, None)).await
}

fn list_sessions(
    app: &AppHandle,
    program: Option<&cli_selection::WorkspaceCli>,
) -> Result<Value, String> {
    let state = app.state::<CovenRuntimeState>();
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    let (value, visible) = {
        let _storage = crate::chat_lifecycle::STORAGE_LOCK
            .lock()
            .map_err(|_| "Chat's archive and delete records are unavailable.")?;
        let lifecycle = crate::chat_lifecycle::load(&data)?;
        let existing = existing_transcript_ids(&data)?;
        let value = listing_with_context(&data, program, &lifecycle, &existing)?;
        let visible = visible_sessions_verified(&data, &value, &existing, get_session)?;
        if let Ok(mut records) = state.recall.lock() {
            records.refresh(&value);
        }
        (value, visible)
    };
    // Run the once-per-launch leftover sweep off the critical startup path
    // while preserving the exact runs.try_lock() -> STORAGE_LOCK lock order.
    if !state.swept.load(Ordering::SeqCst) {
        let runs = state.runs.clone();
        let shutting_down = state.shutting_down.clone();
        let swept = state.swept.clone();
        // Without a thread, the next listing tries again.
        let _ = thread::Builder::new()
            .name("chat-leftover-sweep".into())
            .spawn(move || sweep_once(&data, &runs, &shutting_down, &swept, &value));
    }
    Ok(visible)
}

/// Removes what deleted chats left behind
/// (`chat_lifecycle::sweep_deleted_leftovers`), once per launch. It needs a
/// moment with no run, because a run stages its attachments before its
/// transcript names them. The runs lock comes first, as it does for lifecycle
/// changes, and only when it is free, so a listing never waits on a run.
fn sweep_once(
    data: &Path,
    runs: &Runs,
    shutdown: &AtomicBool,
    swept: &AtomicBool,
    listing: &Value,
) {
    if swept.load(Ordering::SeqCst) {
        return;
    }
    let Ok(active) = runs.try_lock() else { return };
    if !active.is_empty() || shutdown.load(Ordering::SeqCst) {
        return;
    }
    let Ok(_storage) = crate::chat_lifecycle::STORAGE_LOCK.lock() else {
        return;
    };
    match crate::chat_lifecycle::sweep_deleted_leftovers(data, listing) {
        Ok(()) => swept.store(true, Ordering::SeqCst),
        Err(error) => eprintln!("{error}"),
    }
}

fn chat_session_listing(data: &Path) -> Result<Value, String> {
    listing_with_program(data, None)
}

/// Snapshots existing `<id>.jsonl` stems inside `coven-transcripts` in one
/// `read_dir` pass (after validating the directory is not a symlink) so large
/// ledger scans skip `lstat` syscalls for unrelated Cave/CLI sessions.
fn existing_transcript_ids(data: &Path) -> Result<HashSet<String>, String> {
    let directory = transcripts_dir(data, false)?;
    let mut ids = HashSet::new();
    match fs::read_dir(&directory) {
        Ok(entries) => {
            for entry in entries {
                let Ok(entry) = entry else { continue };
                let name = entry.file_name();
                if let Some(stem) = name.to_str().and_then(|s| s.strip_suffix(".jsonl")) {
                    ids.insert(stem.to_owned());
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("Cannot inspect local transcript storage.".into()),
    }
    Ok(ids)
}

fn listing_with_program(
    data: &Path,
    program: Option<&cli_selection::WorkspaceCli>,
) -> Result<Value, String> {
    let lifecycle = crate::chat_lifecycle::load(data)?;
    let existing = existing_transcript_ids(data)?;
    listing_with_context(data, program, &lifecycle, &existing)
}

fn listing_with_context(
    data: &Path,
    program: Option<&cli_selection::WorkspaceCli>,
    lifecycle: &std::collections::BTreeMap<String, crate::chat_lifecycle::Lifecycle>,
    existing: &HashSet<String>,
) -> Result<Value, String> {
    profile_stage!(chat_session_listing);
    // Recheck after waiting on storage, immediately before the ledger read.
    let path = if let Some(cli) = program {
        cli_selection::daemon_preflight()?;
        Some(cli.checked_path()?)
    } else {
        None
    };
    session_ledger::read_with_program(path, |session| {
        let id = string(session, "id")?;
        // The canonical projection needs Chat-owned rows and tombstones.
        // Cleanup also only removes files belonging to Chat-owned rows.
        if lifecycle.get(id) == Some(&crate::chat_lifecycle::Lifecycle::Deleted) {
            return Ok(true);
        }
        if !existing.contains(id) {
            return Ok(false);
        }
        crate::chat_origin::has_chat_origin(data, id)
    })
}

/// Projects rows that were already filtered by `listing_with_context` under
/// the same `STORAGE_LOCK`, avoiding a second `read_dir` and a second
/// `chat_origin::has_chat_origin` file open per session.
fn visible_sessions_verified(
    data: &Path,
    value: &Value,
    existing: &HashSet<String>,
    mut lookup: impl FnMut(&str) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut sessions = Vec::new();
    for session in value
        .get("sessions")
        .and_then(Value::as_array)
        .ok_or("Coven returned invalid sessions.")?
    {
        sessions.push(normalize_session(session)?);
    }
    let deadline = Instant::now() + READ_TIMEOUT;
    crate::chat_canonical::project(data, &sessions, |id| {
        if Instant::now() >= deadline
            || !existing.contains(id)
            || !crate::chat_origin::has_chat_origin(data, id).ok()?
        {
            return None;
        }
        normalize_session(&lookup(id).ok()?).ok()
    })
    .map(Value::Array)
}

fn visible_sessions(data: &Path, value: &Value) -> Result<Value, String> {
    visible_sessions_with_lookup(data, value, get_session)
}

fn visible_sessions_with_lookup(
    data: &Path,
    value: &Value,
    mut lookup: impl FnMut(&str) -> Result<Value, String>,
) -> Result<Value, String> {
    let lifecycle = crate::chat_lifecycle::load(data)?;
    let existing = existing_transcript_ids(data)?;
    let mut sessions = Vec::new();
    for session in value
        .get("sessions")
        .and_then(Value::as_array)
        .ok_or("Coven returned invalid sessions.")?
    {
        let id = string(session, "id")?;
        if lifecycle.get(id) == Some(&crate::chat_lifecycle::Lifecycle::Deleted)
            || (existing.contains(id) && crate::chat_origin::has_chat_origin(data, id)?)
        {
            sessions.push(normalize_session(session)?);
        }
    }
    let deadline = Instant::now() + READ_TIMEOUT;
    crate::chat_canonical::project(data, &sessions, |id| {
        if Instant::now() >= deadline
            || !existing.contains(id)
            || !crate::chat_origin::has_chat_origin(data, id).ok()?
        {
            return None;
        }
        normalize_session(&lookup(id).ok()?).ok()
    })
    .map(Value::Array)
}

#[tauri::command]
pub(crate) async fn coven_runtime_chat_lifecycle(
    app: AppHandle,
    state: State<'_, CovenRuntimeState>,
    id: String,
    lifecycle: crate::chat_lifecycle::Lifecycle,
) -> Result<(), String> {
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    let runs = state.runs.clone();
    let shutdown = state.shutting_down.clone();
    blocking(move || change_chat_lifecycle(&data, &runs, &shutdown, &id, lifecycle)).await
}

fn change_chat_lifecycle(
    data: &Path,
    runs: &Runs,
    shutdown: &AtomicBool,
    id: &str,
    lifecycle: crate::chat_lifecycle::Lifecycle,
) -> Result<(), String> {
    let runs = runs
        .lock()
        .map_err(|_| "Coven runtime state is unavailable.")?;
    if !runs.is_empty() || shutdown.load(Ordering::SeqCst) {
        return Err(
            "Wait for the active Coven run and cancellation cleanup before changing chats.".into(),
        );
    }
    let _storage = crate::chat_lifecycle::STORAGE_LOCK
        .lock()
        .map_err(|_| "Chat's archive and delete records are unavailable.")?;
    crate::chat_canonical::require_current(data, id)?;
    crate::chat_lifecycle::change(data, id, lifecycle)?;
    if lifecycle == crate::chat_lifecycle::Lifecycle::Deleted {
        crate::chat_canonical::clear(data, id)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn coven_runtime_read_attachment(
    app: AppHandle,
    familiar_id: String,
    source: String,
    index: usize,
) -> Result<String, String> {
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    blocking(move || {
        let _storage = crate::chat_lifecycle::STORAGE_LOCK
            .lock()
            .map_err(|_| "Chat storage is unavailable.")?;
        attachments::read_retained(&data, &familiar_id, &source, index)
    })
    .await
}

#[tauri::command]
pub(crate) async fn coven_runtime_read(
    app: AppHandle,
    state: State<'_, CovenRuntimeState>,
    id: String,
    depth: Option<u32>,
    parent: Option<String>,
    tail_only: Option<bool>,
) -> Result<Value, String> {
    profile_stage!(coven_runtime_read);
    let catalog = state.recall.clone();
    let requested_depth = depth.unwrap_or(1);
    let budget = Budget::at_depth(requested_depth)?;
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    blocking(move || {
        let _storage = crate::chat_lifecycle::STORAGE_LOCK
            .lock()
            .map_err(|_| "Chat's archive and delete records are unavailable.")?;
        let selected = current_session(&data, &id)?;
        // Incremental post-turn settlement: when verifying a completed direct
        // successor on depth 1, verify canonical head + Recall catalog under
        // STORAGE_LOCK and return only the newly persisted turn when it fits
        // cleanly without eviction.
        if let Some(parent) = parent
            .as_deref()
            .filter(|_| tail_only == Some(true) && requested_depth == 1)
        {
            if let Some(tail) = settled_tail(&data, &selected, parent, budget)? {
                catalog
                    .lock()
                    .map_err(|_| "Refresh local data to reopen this chat.")?
                    .append_successor(&data, &selected, parent)?;
                return Ok(tail);
            }
        }
        let history = contents_with_lookup(&data, &selected, budget, |id| {
            match catalog.lock().ok().and_then(|c| c.metadata(id)) {
                Some(value) => Ok(value),
                None => get_session(id),
            }
        })?;
        if let Some(parent) = parent {
            catalog
                .lock()
                .map_err(|_| "Refresh local data to reopen this chat.")?
                .append_successor(&data, &selected, &parent)?;
        }
        Ok(history)
    })
    .await
}

/// The turn that just finished, on its own, when its saved message names `parent`
/// as the chat it continued (or `null` when `parent` is empty for a fresh root
/// turn). `None` asks for the whole history instead.
fn settled_tail(
    data: &Path,
    selected: &Value,
    parent: &str,
    budget: Budget,
) -> Result<Option<Value>, String> {
    if selected["status"] != "completed" {
        return Ok(None);
    }
    let id = string(selected, "id")?;
    let mut remaining = TRANSCRIPT_LIMIT;
    let Ok(Some((sized, true))) = read_local_events_with_sizes(data, id, &mut remaining, true)
    else {
        return Ok(None);
    };
    let follows = sized
        .iter()
        .find(|(event, _)| is_captured_input(event))
        .is_some_and(|(input, _)| {
            input["session_id"].as_str() == Some(id)
                && if parent.is_empty() {
                    input.get("parent_session_id") == Some(&Value::Null)
                } else {
                    input["parent_session_id"].as_str() == Some(parent)
                }
        });
    if !follows || sized.iter().map(|(_, size)| size).sum::<usize>() > budget.bytes {
        return Ok(None);
    }
    let mut events: Vec<Value> = sized.into_iter().map(|(event, _)| event).collect();
    crate::chat_recovery::present_offers(&mut events, || require_recovery_mode(selected));
    Ok(Some(json!({
        "session": normalize_session(selected)?,
        "events": events,
        "hasMore": false,
        "appendedTo": parent,
    })))
}

fn read_session(data: &Path, id: &str, budget: Budget) -> Result<Value, String> {
    read_session_contents(data, &current_session(data, id)?, budget)
}

fn current_session(data: &Path, id: &str) -> Result<Value, String> {
    crate::chat_lifecycle::require_visible(data, id)?;
    crate::chat_origin::require_chat_origin(data, id)?;
    let familiar = crate::chat_canonical::require_current(data, id)?;
    let selected = get_session(id)?;
    if selected.get("familiar_id").and_then(Value::as_str) != Some(familiar.as_str()) {
        return Err("This chat is no longer recorded as belonging to the familiar you selected. Choose Refresh local data in the details panel, then open the familiar again.".into());
    }
    Ok(selected)
}

fn read_session_contents(data: &Path, selected: &Value, budget: Budget) -> Result<Value, String> {
    contents_with_lookup(data, selected, budget, get_session)
}

fn contents_with_lookup(
    data: &Path,
    selected: &Value,
    budget: Budget,
    resolve: impl FnMut(&str) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut history = read_saved_history(data, selected, budget, resolve)?;
    if let Some(events) = history["events"].as_array_mut() {
        crate::chat_recovery::present_offers(events, || require_recovery_mode(selected));
    }
    Ok(history)
}

fn live_recovery_available(budgeted: bool) -> Result<(), String> {
    if budgeted {
        Err(crate::chat_recovery::BUDGET_UNSUPPORTED.into())
    } else {
        crate::setup::require_task_recovery()
    }
}

fn require_recovery_mode(selected: &Value) -> Result<(), String> {
    crate::chat_recovery::require_legacy_session(
        string(selected, "id")?,
        legacy_history::group(selected)?,
        string(selected, "familiar_id")?,
    )?;
    crate::setup::require_task_recovery()
}

fn read_saved_history(
    data: &Path,
    selected: &Value,
    budget: Budget,
    resolve: impl FnMut(&str) -> Result<Value, String>,
) -> Result<Value, String> {
    let deadline = Instant::now() + Duration::from_secs(60);
    if let Some((events, has_more)) = read_captured_history(data, selected, budget, resolve)? {
        return Ok(
            json!({"session": normalize_session(selected)?, "events": events, "hasMore": has_more}),
        );
    }
    let siblings = if selected
        .get("conversation_id")
        .and_then(Value::as_str)
        .is_some()
    {
        let group = string(selected, "conversation_id")?;
        let workspace = string(selected, "project_root")?;
        let harness = string(selected, "harness")?;
        let selected_id = string(selected, "id")?;
        let listing = session_ledger::read(|candidate| {
            let id = string(candidate, "id")?;
            Ok((id == selected_id
                || id == group
                || candidate["conversation_id"].as_str() == Some(group))
                && candidate["project_root"].as_str() == Some(workspace)
                && candidate["harness"].as_str() == Some(harness))
        })?;
        history_sessions(
            selected,
            listing
                .get("sessions")
                .and_then(Value::as_array)
                .ok_or("Coven returned invalid session history.")?,
        )?
    } else {
        vec![selected.clone()]
    };
    let lifecycle = crate::chat_lifecycle::load(data)?;
    let (events, has_more) = assemble_history(&siblings, budget, |sibling| {
        let id = string(sibling, "id")?;
        validate_id(id)?;
        if lifecycle.get(id) == Some(&crate::chat_lifecycle::Lifecycle::Deleted) {
            return Ok(None);
        }
        if Instant::now() >= deadline {
            return Err(HISTORY_DEADLINE.into());
        }
        read_single_session(data, id, budget).map(Some)
    })?;
    Ok(json!({"session": normalize_session(selected)?, "events": events, "hasMore": has_more}))
}

const HISTORY_DEADLINE: &str = "history deadline";

fn event_bytes(event: &Value) -> Result<usize, String> {
    Ok(serde_json::to_vec(event)
        .map_err(|_| "Cannot measure saved history.")?
        .len()
        + 1)
}

/// Joins a conversation's sessions, given oldest first, into one history
/// that keeps the newest turns when the session or byte budget runs out, so
/// what is dropped is always the oldest part. `read` yields a session's events
/// and whether they were cut short, `None` for a deleted session, or the
/// deadline error, which ends the walk as a partial read.
fn assemble_history(
    siblings: &[Value],
    budget: Budget,
    mut read: impl FnMut(&Value) -> Result<Option<(Vec<Value>, bool)>, String>,
) -> Result<(Vec<Value>, bool), String> {
    profile_stage!(assemble_history);
    let mut turns: Vec<Vec<Value>> = Vec::new();
    let mut bytes = 0;
    let mut has_more = false;
    for (index, sibling) in siblings.iter().rev().enumerate() {
        if index >= budget.sessions {
            has_more = true;
            break;
        }
        let (mut turn, partial) = match read(sibling) {
            Ok(Some(turn)) => turn,
            Ok(None) => continue,
            Err(error) if error == HISTORY_DEADLINE => {
                has_more = true;
                break;
            }
            Err(error) => return Err(error),
        };
        has_more |= partial;
        let sizes: Vec<usize> = turn
            .iter()
            .map(event_bytes)
            .collect::<Result<Vec<_>, _>>()?;
        let mut turn_bytes: usize = sizes.iter().sum();
        if bytes + turn_bytes > budget.bytes {
            has_more = true;
            if !turns.is_empty() {
                break;
            }
            // A single turn larger than the budget keeps its newest events in O(N).
            let mut drop_count = 0usize;
            while turn_bytes > budget.bytes && drop_count < sizes.len() {
                turn_bytes -= sizes[drop_count];
                drop_count += 1;
            }
            if drop_count > 0 {
                turn.drain(..drop_count);
            }
        }
        bytes += turn_bytes;
        turns.push(turn);
        // A session read only in part leaves a gap; older sessions would be
        // stitched on across it, so the walk stops here.
        if partial {
            break;
        }
    }
    Ok((turns.into_iter().rev().flatten().collect(), has_more))
}

pub(crate) fn history_sessions(selected: &Value, sessions: &[Value]) -> Result<Vec<Value>, String> {
    let selected_id = string(selected, "id")?;
    let Some(group) = selected.get("conversation_id").and_then(Value::as_str) else {
        return Ok(vec![selected.clone()]);
    };
    let workspace = string(selected, "project_root")?;
    let harness = string(selected, "harness")?;
    let cutoff = string(selected, "created_at")?;
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for candidate in sessions.iter().chain(std::iter::once(selected)) {
        let candidate_id = string(candidate, "id")?;
        if (candidate_id == group
            || candidate.get("conversation_id").and_then(Value::as_str) == Some(group)
            || candidate_id == selected_id)
            && candidate.get("project_root").and_then(Value::as_str) == Some(workspace)
            && candidate.get("harness").and_then(Value::as_str) == Some(harness)
            && string(candidate, "created_at")? <= cutoff
            && seen.insert(candidate_id.to_owned())
        {
            validate_id(candidate_id)?;
            result.push(candidate.clone());
        }
    }
    result.sort_by(|a, b| {
        a["created_at"]
            .as_str()
            .cmp(&b["created_at"].as_str())
            .then_with(|| a["id"].as_str().cmp(&b["id"].as_str()))
    });
    Ok(result)
}

fn read_single_session(
    data: &Path,
    id: &str,
    budget: Budget,
) -> Result<(Vec<Value>, bool), String> {
    crate::chat_origin::require_chat_origin(data, id)?;
    if let Some(events) = read_local_events(data, id)? {
        return Ok((events, false));
    }
    read_cli_history(id, budget, |after| {
        let cursor = after.map(|seq| seq.to_string());
        let mut args = vec!["sessions", "events", id, "--json", "--limit", "1000"];
        if let Some(cursor) = cursor.as_deref() {
            args.extend(["--after-seq", cursor]);
        }
        cli_json(&args)
    })
}

fn read_captured_history(
    data: &Path,
    selected: &Value,
    budget: Budget,
    mut resolve: impl FnMut(&str) -> Result<Value, String>,
) -> Result<Option<(Vec<Value>, bool)>, String> {
    profile_stage!(read_captured_history);
    let selected_id = string(selected, "id")?;
    let mut initial_remaining = TRANSCRIPT_LIMIT;
    let Some((mut events, _)) =
        read_local_events_with_sizes(data, selected_id, &mut initial_remaining, false)?
    else {
        return Ok(None);
    };
    if !events.iter().any(|(event, _)| is_captured_input(event)) {
        return Ok(None);
    }
    let lifecycle = crate::chat_lifecycle::load(data)?;
    let mut group = legacy_history::group(selected)?.to_owned();
    let mut current = selected.clone();
    let mut seen = HashSet::new();
    let mut turns: Vec<Vec<(Value, usize)>> = Vec::new();
    let mut buffered_bytes = 0;
    let mut partial = false;
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let id = string(&current, "id")?;
        if !seen.insert(id.to_owned()) {
            return Err("Saved Coven history contains a session lineage cycle.".into());
        }
        let input = events.iter().find(|(event, _)| is_captured_input(event));
        let parent = match input {
            Some((input, _)) => {
                if input.get("session_id").and_then(Value::as_str) != Some(id) {
                    return Err("Saved Coven input has an inconsistent session identity.".into());
                }
                match input.get("parent_session_id") {
                    None | Some(Value::Null) => None,
                    Some(value) => Some(
                        value
                            .as_str()
                            .ok_or("Saved Coven lineage has an invalid parent identifier.")?
                            .to_owned(),
                    ),
                }
            }
            None => {
                partial |= id != group;
                None
            }
        };
        let migrated_from = input
            .and_then(|(record, _)| record["legacy_parent_group"].as_str())
            .map(str::to_owned);
        let turn_bytes: usize = events.iter().map(|(_, size)| *size).sum();
        if buffered_bytes + turn_bytes > budget.bytes && !turns.is_empty() {
            partial = true;
            break;
        }
        buffered_bytes += turn_bytes;
        turns.push(events);
        if buffered_bytes > budget.bytes {
            partial = true;
            break;
        }
        let Some(parent) = parent else { break };
        if turns.len() >= budget.sessions || Instant::now() >= deadline {
            partial = true;
            break;
        }
        validate_id(&parent)?;
        if lifecycle.get(&parent) == Some(&crate::chat_lifecycle::Lifecycle::Deleted) {
            break;
        }
        // Single-pass read of the parent transcript: checks chat-input origin in
        // memory from the first two lines (within ORIGIN_PROBE_LIMIT) and records
        // raw line sizes without re-opening or re-serializing events.
        let mut parent_remaining = TRANSCRIPT_LIMIT;
        let Some((parent_events, has_origin)) =
            read_local_events_with_sizes(data, &parent, &mut parent_remaining, true)?
        else {
            partial = true;
            break;
        };
        if !has_origin {
            partial = true;
            break;
        }
        let child_is_root = id == group;
        current = resolve(&parent)?;
        if let Some(previous_group) = migrated_from {
            if !child_is_root
                || selected["harness"] != "coven-code"
                || selected["familiar_id"].as_str().is_none()
                || current["familiar_id"] != selected["familiar_id"]
                || legacy_history::group(&current)? != previous_group
            {
                return Err(
                    "Saved chat migration does not match the previous conversation.".into(),
                );
            }
            group = previous_group;
        }
        if string(&current, "id")? != parent
            || current.get("project_root") != selected.get("project_root")
            || current.get("familiar_id") != selected.get("familiar_id")
            || current.get("harness") != selected.get("harness")
            || (parent != group
                && current.get("conversation_id").and_then(Value::as_str) != Some(group.as_str()))
        {
            return Err(
                "Saved Coven lineage does not match the actual conversation workspace.".into(),
            );
        }
        events = parent_events;
    }
    // Newest first, so a cut drops the oldest events, never the newest.
    let mut result = Vec::new();
    let mut bytes = 0;
    'newest: for turn in turns {
        for (event, size) in turn.into_iter().rev() {
            bytes += size;
            if bytes > budget.bytes {
                partial = true;
                break 'newest;
            }
            result.push(event);
        }
    }
    result.reverse();
    Ok(Some((result, partial)))
}

/// An attachment-only message supplies a bounded instruction; otherwise the
/// engine receives the person's actual message and its own persisted history.
fn turn_text(prompt: &str, has_attachments: bool) -> &str {
    if has_attachments && prompt.trim().is_empty() {
        attachments::ATTACHMENTS_ONLY_PROMPT
    } else {
        prompt
    }
}

fn is_captured_input(event: &Value) -> bool {
    event["type"] == "user"
        && matches!(
            event.get("source").and_then(Value::as_str),
            Some("chat-input" | "chat_input")
        )
}

fn is_cli_input_echo(event: &Value, prompt: &str) -> bool {
    event["type"] == "user"
        && event.pointer("/message/role").and_then(Value::as_str) == Some("user")
        && event
            .pointer("/message/content")
            .and_then(Value::as_array)
            .is_some_and(|content| {
                content.len() == 1
                    && content[0]["type"] == "text"
                    && content[0]["text"].as_str() == Some(prompt)
            })
}

/// The app-owned transcript directory. It must be a real directory (never a
/// symlink) so that reads, writes and deletes cannot be redirected outside
/// app storage; `create` makes it when it does not exist yet.
pub(crate) fn transcripts_dir(data: &Path, create: bool) -> Result<PathBuf, String> {
    let directory = data.join("coven-transcripts");
    match fs::symlink_metadata(&directory) {
        Ok(metadata) if metadata.file_type().is_dir() => Ok(directory),
        Ok(_) => {
            Err("Local transcript storage is not a real directory; refusing to use it.".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if create {
                fs::create_dir_all(&directory)
                    .map_err(|_| "Cannot create local transcript storage.")?;
            }
            Ok(directory)
        }
        Err(_) => Err("Cannot inspect local transcript storage.".into()),
    }
}

pub(crate) fn read_local_events(data: &Path, id: &str) -> Result<Option<Vec<Value>>, String> {
    let mut remaining = TRANSCRIPT_LIMIT;
    read_budgeted_events(data, id, &mut remaining)
}

const TOO_LARGE: &str = "Saved Coven transcript is invalid or too large.";

type LocalTranscriptRead = (Vec<(Value, usize)>, bool);

/// Reads a local JSONL transcript in a single pass, returning `(event, byte_len)`
/// pairs and whether the first two non-empty lines within the 256 KiB origin
/// probe prefix proved `chat-input` provenance for `id`.
fn read_local_events_with_sizes(
    data: &Path,
    id: &str,
    remaining: &mut usize,
    stop_without_origin: bool,
) -> Result<Option<LocalTranscriptRead>, String> {
    const ORIGIN_PROBE_LIMIT: usize = 256 * 1024;
    validate_id(id)?;
    let transcript = transcripts_dir(data, false)?.join(format!("{id}.jsonl"));
    let metadata = match fs::symlink_metadata(&transcript) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Cannot inspect saved Coven transcript.".into()),
    };
    if metadata.len() > *remaining as u64 && metadata.is_file() {
        // Whose file it is comes first: one Chat didn't make is left out, whatever its size.
        if stop_without_origin && !crate::chat_origin::has_chat_origin(data, id)? {
            return Ok(Some((Vec::new(), false)));
        }
        return Err(TOO_LARGE.into());
    }
    if !metadata.is_file() {
        return Err("Saved Coven transcript is invalid.".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    let read = File::open(transcript)
        .map_err(|_| "Cannot read saved Coven transcript.")?
        .take((*remaining + 1) as u64)
        .read_to_end(&mut bytes);
    let available = *remaining;
    *remaining = available.saturating_sub(bytes.len());
    read.map_err(|_| "Cannot read saved Coven transcript.")?;
    if bytes.len() > available {
        return Err("Saved Coven transcript exceeds the safety limit.".into());
    }
    const INVALID: &str = "Saved Coven transcript contains invalid events.";
    let mut events = Vec::new();
    let mut lines = 0usize;
    let mut end = 0usize;
    let mut has_origin = false;
    let mut invalid = false;
    for raw in bytes.split(|b| *b == b'\n') {
        let size = raw.len() + 1;
        end += size;
        if raw.is_empty() {
            continue;
        }
        let parsed = serde_json::from_slice::<Value>(raw);
        lines += 1;
        if lines <= 2 && end <= ORIGIN_PROBE_LIMIT {
            has_origin |= parsed.as_ref().is_ok_and(|event| {
                event["type"] == "user"
                    && event["source"] == "chat-input"
                    && event["session_id"].as_str() == Some(id)
            });
        }
        match parsed {
            Ok(event) => events.push((event, size)),
            Err(_) => invalid = true,
        }
        // Damage matters only in a file Chat made, so its origin is settled first.
        let undecided = stop_without_origin && !has_origin;
        if undecided && lines >= 2 {
            return Ok(Some((Vec::new(), false)));
        }
        if invalid && !undecided {
            return Err(INVALID.into());
        }
    }
    if invalid {
        return Ok(Some((Vec::new(), false)));
    }
    Ok(Some((events, has_origin)))
}

/// Charge bytes before parsing, including malformed JSON. Oversized files
/// cost only a stat, so later small turns can still fit.
fn read_budgeted_events(
    data: &Path,
    id: &str,
    remaining: &mut usize,
) -> Result<Option<Vec<Value>>, String> {
    read_local_events_with_sizes(data, id, remaining, false)
        .map(|opt| opt.map(|(events, _)| events.into_iter().map(|(e, _)| e).collect()))
}

fn read_cli_history(
    id: &str,
    budget: Budget,
    mut fetch: impl FnMut(Option<u64>) -> Result<Value, String>,
) -> Result<(Vec<Value>, bool), String> {
    let deadline = Instant::now() + READ_TIMEOUT;
    // The CLI pages forward only, so the newest events are reached last. The
    // byte budget is a sliding window over them: what falls out is always
    // the oldest part, never the part the reader just added.
    let mut events: std::collections::VecDeque<(Value, usize)> = std::collections::VecDeque::new();
    let mut after = None;
    let mut last_seq = 0;
    let mut bytes = 0;
    let mut trimmed = false;
    let finish = |events: std::collections::VecDeque<(Value, usize)>, partial: bool| {
        Ok((
            events.into_iter().map(|(event, _)| event).collect(),
            partial,
        ))
    };
    for _ in 0..budget.pages {
        if Instant::now() >= deadline {
            return finish(events, true);
        }
        let recorded = fetch(after)?;
        let records = recorded
            .get("events")
            .and_then(Value::as_array)
            .ok_or("Coven returned invalid session events.")?;
        for record in records {
            let seq = record
                .get("seq")
                .and_then(Value::as_u64)
                .ok_or("Coven returned an invalid event sequence.")?;
            if seq <= last_seq {
                return Err("Coven returned non-increasing event sequences.".into());
            }
            last_seq = seq;
            let payload: Value = serde_json::from_str(string(record, "payload_json")?)
                .map_err(|_| "Coven returned an invalid event payload.")?;
            let event = if payload.get("type").and_then(Value::as_str).is_some() {
                payload
            } else if string(record, "kind")? == "output" {
                json!({"type": "output", "text": string(&payload, "data")?, "session_id": id})
            } else {
                json!({"type": "recorded", "kind": string(record, "kind")?, "payload": payload})
            };
            let size = serde_json::to_vec(&event)
                .map_err(|_| "Cannot measure recorded history.")?
                .len()
                + 1;
            bytes += size;
            events.push_back((event, size));
            while bytes > budget.bytes {
                let Some((_, dropped)) = events.pop_front() else {
                    break;
                };
                bytes -= dropped;
                trimmed = true;
            }
        }
        let has_more = recorded
            .get("hasMore")
            .and_then(Value::as_bool)
            .ok_or("Coven returned invalid event pagination.")?;
        if !has_more {
            return finish(events, trimmed);
        }
        let cursor = recorded
            .pointer("/nextCursor/afterSeq")
            .and_then(Value::as_u64)
            .ok_or("Coven omitted the next event cursor.")?;
        if cursor <= after.unwrap_or(0) || cursor < last_seq {
            return Err("Coven returned a non-advancing event cursor.".into());
        }
        after = Some(cursor);
    }
    finish(events, true)
}

pub(crate) struct RunRegistration {
    runs: Runs,
    id: String,
}
impl Drop for RunRegistration {
    fn drop(&mut self) {
        if let Ok(mut runs) = self.runs.lock() {
            runs.remove(&self.id);
        }
    }
}

#[tauri::command]
pub(crate) async fn coven_runtime_send(
    app: AppHandle,
    state: State<'_, CovenRuntimeState>,
    input: SendInput,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    validate_input(&input)?;
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    let (cancel, registration) = state.register_run(&input.run_id)?;
    run_in_window(state, data, input, cancel, registration, on_event).await
}

/// Handoffs a familiar sent or received (#782), each with the receiver's saved
/// turn. The index and the transcripts are Chat's own; Coven is not asked.
#[tauri::command]
pub(crate) async fn coven_runtime_handoffs(
    app: AppHandle,
    state: State<'_, CovenRuntimeState>,
    familiar_id: String,
    reset_unreadable: Option<String>,
) -> Result<Value, String> {
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    let runs = state.runs.clone();
    blocking(move || {
        let active = runs
            .lock()
            .map_err(|_| "Coven runtime state is unavailable.")?
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        if let Some(token) = reset_unreadable {
            validate_id(&familiar_id)?;
            if !active.is_empty() {
                return Err("Wait for the current run to finish before resetting handoffs.".into());
            }
            return handoffs::reset(&data, &token);
        }
        handoffs::list(&data, &familiar_id, |run| active.iter().any(|id| id == run))
    })
    .await
}

/// The window's own run, from admission to its last event.
async fn run_in_window(
    state: State<'_, CovenRuntimeState>,
    data: PathBuf,
    input: SendInput,
    cancel: Arc<AtomicBool>,
    registration: RunRegistration,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    let record = crate::companion::backend::RunRecord::new(
        input.run_id.clone(),
        input.familiar_id.clone().unwrap_or_default(),
        cancel.clone(),
    );
    *record.base_session.lock().map_err(|_| "Run unavailable.")? = input
        .session_id
        .as_deref()
        .map(crate::companion::backend::session_alias);
    *record
        .parent_session
        .lock()
        .map_err(|_| "Run unavailable.")? = input.session_id.clone();
    state.remember_companion(record.clone())?;
    blocking(move || {
        let _registration = registration;
        let result = send_local(&data, input, &cancel, &mut |event| {
            let _ = record.observe(event.clone());
            on_event
                .send(event)
                .map_err(|_| "The chat event receiver disconnected.".into())
        });
        record.finish(&result);
        result
    })
    .await
}

/// The turn a request becomes once the person allows it. Options apply as they
/// would to a message; the permission, the chat and the words are the host's.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AllowInput {
    approval_id: String,
    run_id: String,
    model: Option<String>,
    #[serde(default)]
    think: bool,
    speed: Option<String>,
    max_turns: Option<std::num::NonZeroU32>,
}

fn granted_input(
    grant: crate::chat_approvals::Grant,
    run_id: String,
    model: Option<String>,
    think: bool,
    speed: Option<String>,
) -> SendInput {
    SendInput {
        run_id,
        prompt: crate::chat_approvals::allowed_prompt(&grant.summary),
        session_id: Some(grant.session_id.clone()),
        familiar_id: Some(grant.familiar_id.clone()),
        harness: None,
        model,
        think,
        speed,
        max_turns: None,
        attachments: Vec::new(),
        recovery_id: None,
        grant: Some(grant),
        handoff: None,
    }
}

#[tauri::command]
pub(crate) async fn coven_runtime_allow(
    app: AppHandle,
    state: State<'_, CovenRuntimeState>,
    input: AllowInput,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    validate_id(&input.approval_id)?;
    validate_id(&input.run_id)?;
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    // Allow spends the request, so the run slot comes first: a busy runtime
    // leaves the request open for the person to try again.
    let (cancel, registration) = state.register_run(&input.run_id)?;
    let grant = {
        let data = data.clone();
        let approval = input.approval_id.clone();
        let run = input.run_id.clone();
        blocking(move || {
            crate::chat_approvals::allow_request(
                &data,
                &approval,
                crate::chat_approvals::Device::Desktop,
                &run,
                crate::chat_approvals::now_ms(),
            )
        })
        .await?
    };
    let mut send = granted_input(grant, input.run_id, input.model, input.think, input.speed);
    send.max_turns = input.max_turns;
    run_in_window(state, data, send, cancel, registration, on_event).await
}

#[tauri::command]
pub(crate) async fn coven_runtime_decline(
    app: AppHandle,
    approval_id: String,
) -> Result<(), String> {
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    blocking(move || decline_request(&data, &approval_id, crate::chat_approvals::Device::Desktop))
        .await
}

#[tauri::command]
pub(crate) async fn coven_runtime_approvals(
    app: AppHandle,
) -> Result<Vec<crate::chat_approvals::Approval>, String> {
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    blocking(move || crate::chat_approvals::open_requests(&data, crate::chat_approvals::now_ms()))
        .await
}

#[tauri::command]
pub(crate) async fn coven_runtime_permission_log(
    app: AppHandle,
) -> Result<Vec<crate::chat_approvals::Entry>, String> {
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Cannot locate local chat storage.")?;
    blocking(move || crate::chat_approvals::recent(&data, PERMISSION_LOG_LIMIT)).await
}

/// Declining leaves a line in the chat, so the thread says why nothing happened.
fn decline_request(
    data: &Path,
    id: &str,
    device: crate::chat_approvals::Device,
) -> Result<(), String> {
    let request =
        crate::chat_approvals::decline(data, id, device, crate::chat_approvals::now_ms())?;
    let Some(session) = request.session_id else {
        return Ok(());
    };
    // The answer is already in the log, and the familiar learns of it from there,
    // so a chat line that can't be written doesn't make the answer a failure.
    let _ = write_decline_notice(
        data,
        &session,
        request.summary.as_deref().unwrap_or_default(),
    );
    Ok(())
}

fn write_decline_notice(data: &Path, session: &str, summary: &str) -> Result<(), String> {
    validate_id(session)?;
    let notice = json!({
        "type": "system", "subtype": "notice", "source": crate::chat_approvals::NOTICE_SOURCE,
        "session_id": session,
        "message": {"role": "system", "content": [{"type": "text", "text": format!(
            "You declined this request: {summary}",
        )}]},
    });
    let _storage = crate::chat_lifecycle::STORAGE_LOCK
        .lock()
        .map_err(|_| "Chat's archive and delete records are unavailable.")?;
    let path = transcripts_dir(data, false)?.join(format!("{session}.jsonl"));
    // The chat's file may have gone since the familiar asked.
    if let Ok(mut file) = OpenOptions::new().append(true).open(path) {
        let mut line = serde_json::to_vec(&notice).map_err(|_| "Cannot save Coven transcript.")?;
        line.push(b'\n');
        file.write_all(&line)
            .map_err(|_| "Cannot save Coven transcript.")?;
    }
    Ok(())
}

/// The familiar a handoff comes from, as Coven knows it.
struct HandoffSender {
    id: String,
    name: String,
    session_id: Option<String>,
}

fn handoff_sender(familiars: &Value, handoff: &HandoffInput) -> Result<HandoffSender, String> {
    let familiar = familiars
        .as_array()
        .ok_or("Coven returned invalid familiars.")?
        .iter()
        .find(|f| f.get("id").and_then(Value::as_str) == Some(handoff.from_familiar_id.as_str()))
        .ok_or("The familiar handing this off is no longer installed in Coven. Refresh Coven, then try again.")?;
    // The same name the window shows the person (`displayName || name` in
    // `chat-app.tsx`), so the review matches. Coven's `name` is a lowercase slug.
    let name = ["display_name", "name"]
        .into_iter()
        .filter_map(|key| familiar.get(key).and_then(Value::as_str))
        .find(|name| !name.trim().is_empty())
        .ok_or("Coven returned invalid familiars.")?;
    Ok(HandoffSender {
        id: handoff.from_familiar_id.clone(),
        name: name.chars().filter(|c| !c.is_control()).take(80).collect(),
        session_id: handoff.from_session_id.clone(),
    })
}

/// Chat's record of what you sent, saved straight after the engine's init
/// event. It also names the session this one continues and, when files were
/// attached, the folder they were staged in, so Delete chat can remove it.
fn input_record(id: &str, input: &SendInput) -> Value {
    let mut record = json!({
        "type": "user", "source": "chat-input", "session_id": id,
        "parent_session_id": input.session_id,
        "attachments": attachments::metadata(&input.attachments),
        "message": {"role": "user", "content": [{"type": "text", "text": input.prompt}]},
    });
    if !input.attachments.is_empty() {
        record["attachment_run_id"] = json!(input.run_id);
    }
    record
}

pub(crate) fn run_outcome(result: &Result<Value, String>, cancelled: bool) -> &'static str {
    if cancelled {
        return "stopped";
    }
    match result {
        Ok(value)
            if value
                .get("events")
                .and_then(Value::as_array)
                .and_then(|events| events.last())
                .is_some_and(|event| {
                    event["type"] == "system"
                        && event["subtype"] == "run_budget"
                        && event["source"] == "chat-run-budget"
                        && event["settled"] == true
                        && event["outcome"] == "turn_budget_exhausted"
                }) =>
        {
            "unfinished"
        }
        Ok(_) => "completed",
        Err(error) if error == RUN_CANCELLED => "stopped",
        Err(_) => "failed",
    }
}

fn send_local(
    data: &Path,
    input: SendInput,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(Value) -> Result<(), String>,
) -> Result<Value, String> {
    let grant = input.grant.clone();
    let handoff = input.handoff.is_some();
    let run_id = input.run_id.clone();
    let result = send_turn(data, input, cancel, on_event);
    if handoff {
        let outcome = run_outcome(&result, cancel.load(Ordering::SeqCst));
        if let Err(error) = handoffs::record_outcome(data, &run_id, outcome) {
            eprintln!("Handoff record [{run_id}]: {error}");
        }
    }
    if let Some(grant) = grant {
        let outcome = run_outcome(&result, cancel.load(Ordering::SeqCst));
        crate::chat_approvals::record_finished(
            data,
            &grant,
            &run_id,
            outcome,
            crate::chat_approvals::now_ms(),
        )?;
    }
    result
}

fn send_turn(
    data: &Path,
    input: SendInput,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(Value) -> Result<(), String>,
) -> Result<Value, String> {
    send_turn_with_history(data, input, cancel, on_event, None)
}

/// The harness a chat starts on when the send names none. The webview never
/// names Coven Code (it sends no harness for it), and the iPhone companion
/// never names one, so this default decides where those chats run (#839).
const DEFAULT_CHAT_HARNESS: &str = "coven-code";

fn new_chat_harness(input: &SendInput) -> String {
    input
        .harness
        .clone()
        .unwrap_or_else(|| DEFAULT_CHAT_HARNESS.into())
}

/// The harness and familiar a resumed session keeps. A chat never changes
/// harness or familiar once it has started; a request that names another one
/// is refused rather than moved (#839).
fn resumed_target(session: &Value, input: &SendInput) -> Result<(String, Option<String>), String> {
    // The CLI can archive a head independently of Chat's lifecycle file.
    // History remains readable, but it cannot authorize another turn.
    if cli_archived(session) {
        return Err(
            "Coven archived this session. Copy your draft before choosing another familiar.".into(),
        );
    }
    if let Some(requested) = &input.harness {
        if requested != string(session, "harness")? {
            return Err("A resumed session must use its original harness.".into());
        }
    }
    let familiar = session
        .get("familiar_id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if input.familiar_id.is_some() && input.familiar_id != familiar {
        return Err("A resumed session must use its original familiar.".into());
    }
    Ok((string(session, "harness")?.to_owned(), familiar))
}

// Grants and research checkpoints are bound to the original engine session.
fn may_carry_history(input: &SendInput, harness: &str) -> bool {
    harness == "coven-code" && input.grant.is_none() && input.recovery_id.is_none()
}

pub(crate) trait Cancellation: Sync {
    fn cancelled(&self) -> bool;
}
impl Cancellation for AtomicBool {
    fn cancelled(&self) -> bool {
        self.load(Ordering::SeqCst)
    }
}
struct SupportCancellation<'a> {
    run: &'a AtomicBool,
    refused: AtomicBool,
}
impl Cancellation for SupportCancellation<'_> {
    fn cancelled(&self) -> bool {
        self.run.cancelled() || self.refused.cancelled()
    }
}

fn validated_workspace(workspace: PathBuf) -> Result<PathBuf, String> {
    if !workspace.is_absolute() {
        return Err("Coven workspace must be an absolute local directory.".into());
    }
    let workspace = workspace
        .canonicalize()
        .map_err(|_| "The Coven workspace does not exist.")?;
    if workspace.parent().is_none() || workspace == home()? || !workspace.is_dir() {
        return Err(
            "Coven requires a dedicated project workspace, not a filesystem or home root.".into(),
        );
    }
    Ok(workspace)
}

// A desktop Coven Code turn carries a model-round budget. Use that only
// to schedule reads. A rejected target stops those probes without turning
// the refusal into a user cancellation or changing its error.
fn resume_preflight(
    program: &Path,
    id: &str,
    input: &SendInput,
    cancel: &AtomicBool,
) -> Result<ResumePreflight, String> {
    let stop = SupportCancellation {
        run: cancel,
        refused: AtomicBool::new(false),
    };
    thread::scope(|scope| {
        let worker = if input.max_turns.is_some() {
            thread::Builder::new()
                .spawn_scoped(scope, || check_run_support(program, &stop))
                .ok()
        } else {
            None
        };
        let selected = (|| {
            let session = selected_session(program, id, cancel)?;
            let (harness, familiar) = resumed_target(&session, input)?;
            let workspace = validated_workspace(PathBuf::from(string(&session, "project_root")?))?;
            Ok::<_, String>((session, harness, familiar, workspace))
        })();
        if !matches!(&selected, Ok((_, harness, _, _)) if harness == "coven-code") {
            stop.refused.store(true, Ordering::SeqCst);
        }
        let support = worker.map(|job| {
            job.join()
                .unwrap_or_else(|_| Err("Could not check Coven compatibility.".into()))
        });
        let (session, harness, familiar, workspace) = selected?;
        if harness == "coven-code" {
            support.unwrap_or_else(|| check_run_support(program, cancel))?;
        } else if harness == "agy" {
            check_agy_support(program, cancel)?;
        }
        Ok(ResumePreflight {
            session,
            harness,
            familiar,
            workspace,
        })
    })
}

#[derive(Debug)]
struct ResumePreflight {
    session: Value,
    harness: String,
    familiar: Option<String>,
    workspace: PathBuf,
}

/// Overlaps fresh-send `familiars --json` lookup with the harness capability
/// check (`check_run_support` or `check_agy_support`), cancelling the support
/// probe if the familiar or workspace check refuses the send first.
fn fresh_preflight(
    program: &Path,
    familiar_id: &str,
    input: &SendInput,
    cancel: &AtomicBool,
) -> Result<(String, PathBuf, Value), String> {
    validate_id(familiar_id)?;
    let harness = new_chat_harness(input);
    let stop = SupportCancellation {
        run: cancel,
        refused: AtomicBool::new(false),
    };
    thread::scope(|scope| {
        let worker = if harness == "coven-code" {
            thread::Builder::new()
                .spawn_scoped(scope, || check_run_support(program, &stop))
                .ok()
        } else if harness == "agy" {
            thread::Builder::new()
                .spawn_scoped(scope, || check_agy_support(program, &stop))
                .ok()
        } else {
            None
        };
        let resolved = (|| {
            let familiars = selected_json(program, &["familiars", "--json"], cancel)?;
            let familiar = familiars
                .as_array()
                .ok_or("Coven returned invalid familiars.")?
                .iter()
                .find(|f| f.get("id").and_then(Value::as_str) == Some(familiar_id))
                .ok_or("The selected familiar is not installed in Coven.")?;
            let workspace = validated_workspace(PathBuf::from(string(familiar, "workspace")?))?;
            Ok::<_, String>((workspace, familiars))
        })();
        if resolved.is_err() {
            stop.refused.store(true, Ordering::SeqCst);
        }
        let support = worker.map(|job| {
            job.join()
                .unwrap_or_else(|_| Err("Could not check Coven compatibility.".into()))
        });
        let (workspace, familiars) = resolved?;
        if let Some(support) = support {
            support?;
        } else if harness == "coven-code" {
            check_run_support(program, cancel)?;
        } else if harness == "agy" {
            check_agy_support(program, cancel)?;
        }
        Ok((harness, workspace, familiars))
    })
}

// Qualify one CLI for the two independent, read-only capability queries.
// Nothing is retained between turns. The eventual run still selects afresh.
fn check_run_support(program: &Path, cancel: &dyn Cancellation) -> Result<(), String> {
    profile_stage!(check_run_support);
    thread::scope(|scope| {
        let adapters = thread::Builder::new()
            .spawn_scoped(scope, || {
                selected_json(program, &["adapter", "list", "--json"], cancel)
            })
            .map_err(|_| "Could not start the Coven compatibility check.")?;
        let engine = selected_json(program, &["engine", "status", "--json"], cancel);
        let adapters = adapters
            .join()
            .map_err(|_| "Could not check Coven compatibility.")?;
        if let (_, Some(problem)) = engine_readiness(&engine?)? {
            return Err(problem.into());
        }
        run_budget::require_adapter(&adapters?)
    })
}

/// Whether `coven adapter list --json` advertises an installed, usable `agy`
/// adapter. Chat checks this before starting an Antigravity turn so a missing
/// adapter or CLI fails with a clear next step rather than an opaque CLI error.
fn require_agy_adapter(adapters: &Value) -> Result<(), String> {
    let Some(row) = adapters
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == "agy"))
    else {
        return Err(
            "The Antigravity adapter is not installed in Coven. Run coven adapter install agy in a terminal (or update Coven), then try again."
                .into(),
        );
    };
    if row.get("available").and_then(Value::as_bool) != Some(true) {
        return Err(
            "Google Antigravity CLI (agy) is not installed or not on PATH. Install agy and sign in with agy login, then try again."
                .into(),
        );
    }
    Ok(())
}

fn check_agy_support(program: &Path, cancel: &dyn Cancellation) -> Result<(), String> {
    let adapters = selected_json(program, &["adapter", "list", "--json"], cancel)?;
    require_agy_adapter(&adapters)
}

// Serializing directly into a File makes each JSON fragment a separate
// write. Keep the same flush-before-publication boundary for every event.
fn write_transcript_line(file: &mut impl Write, event: &Value) -> std::io::Result<()> {
    let mut line = serde_json::to_vec(event)?;
    line.push(b'\n');
    file.write_all(&line)?;
    file.flush()
}

/// Write a batch of complete JSONL transcript lines in a single write + flush
/// before any event in the batch is published to the UI.
fn write_transcript_lines(file: &mut impl Write, events: &[Value]) -> std::io::Result<()> {
    if events.is_empty() {
        return Ok(());
    }
    let mut bytes = Vec::with_capacity(events.len().saturating_mul(256));
    for event in events {
        serde_json::to_writer(&mut bytes, event)?;
        bytes.push(b'\n');
    }
    file.write_all(&bytes)?;
    file.flush()
}

fn run_response(run_id: String, events: Vec<Value>) -> Value {
    let mut result = json!({"runId": run_id});
    result["events"] = Value::Array(events);
    result
}

fn send_turn_with_history(
    data: &Path,
    input: SendInput,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(Value) -> Result<(), String>,
    migration: Option<legacy_history::Migration>,
) -> Result<Value, String> {
    profile_stage!(send_turn_with_history);
    validate_input(&input)?;
    let mut input = input;
    let selected_familiar = input
        .familiar_id
        .clone()
        .ok_or("Select a familiar before sending a message.")?;
    {
        let _storage = crate::chat_lifecycle::STORAGE_LOCK
            .lock()
            .map_err(|_| "Chat's archive and delete records are unavailable.")?;
        let head = crate::chat_canonical::prepare_send(data, &selected_familiar, || {
            visible_sessions(data, &chat_session_listing(data)?)?;
            Ok(())
        })?;
        if head != input.session_id {
            return Err(
                "This familiar's chat has changed since this view loaded. Reopen the familiar from the sidebar before sending."
                    .into(),
            );
        }
        if let Some(handoff) = &input.handoff {
            if crate::chat_canonical::head(data, &handoff.from_familiar_id)?
                != handoff.from_session_id
            {
                return Err(
                    "The chat you're handing off from has changed since this view loaded. Reopen it from the sidebar, then hand off again."
                        .into(),
                );
            }
        }
    }
    if let Some(id) = &input.session_id {
        crate::chat_lifecycle::require_active(data, id)?;
        crate::chat_origin::require_chat_origin(data, id)?;
    }
    // A person who sends a message has moved on from whatever was waiting, even
    // if this turn never gets as far as the engine. An allowed turn has already
    // answered its own request. While familiars can ask, a send the log can't
    // record doesn't go ahead (#573); see `supersede_before_send`.
    if input.grant.is_none() {
        crate::chat_approvals::supersede_before_send(
            data,
            &selected_familiar,
            crate::chat_approvals::now_ms(),
        )?;
    }
    // Qualify one CLI for this single send (preflight through dispatch).
    // `run_process_input` re-verifies file identity via `program.checked_path()`
    // right before spawning `coven run`, and every later turn or read still
    // qualifies independently.
    cli_selection::daemon_preflight()?;
    let (program, _) = cli_selection::WorkspaceCli::select(cli_search_list())?;
    let (harness, workspace, resumed, fresh_familiars) = if let Some(id) = &input.session_id {
        let checked = resume_preflight(program.initial_path(), id, &input, cancel)?;
        input.familiar_id = checked.familiar;
        (
            checked.harness,
            checked.workspace,
            Some(checked.session),
            None,
        )
    } else if let Some(id) = &input.familiar_id {
        let (harness, workspace, familiars) =
            fresh_preflight(program.initial_path(), id, &input, cancel)?;
        (harness, workspace, None, Some(familiars))
    } else {
        return Err("Select a familiar before sending a message.".into());
    };
    let handoff = match &input.handoff {
        Some(handoff) => {
            let familiars = match fresh_familiars {
                Some(ref existing) => std::borrow::Cow::Borrowed(existing),
                None => std::borrow::Cow::Owned(selected_json(
                    program.checked_path()?,
                    &["familiars", "--json"],
                    cancel,
                )?),
            };
            Some(handoff_sender(&familiars, handoff)?)
        }
        None => None,
    };
    let conversation = migration.as_ref().map_or_else(
        || turn_text(&input.prompt, !input.attachments.is_empty()),
        |migration| migration.prompt.as_str(),
    );
    // A migrated retry's prompt already carries the line.
    let conversation = match handoff.as_ref().filter(|_| migration.is_none()) {
        Some(sender) => std::borrow::Cow::Owned(format!(
            "{}\n\n{conversation}",
            handoff_line(&sender.name, &sender.id)
        )),
        None => std::borrow::Cow::Borrowed(conversation),
    };
    // A chat that Chat v0.1.3 or earlier replayed has no engine save to resume.
    // Coven 0.5.2 refuses to continue it; 0.5.3 starts the engine, which fails
    // (#868). Carry its messages over before either can happen. Resuming an
    // interrupted task needs the original session, so it is never carried over.
    if migration.is_none() && may_carry_history(&input, &harness) {
        if let Some(selected) = &resumed {
            // History that can't be read isn't carried over. Coven then decides.
            if let Ok(Some(legacy)) = legacy_history::prepare(data, selected, &conversation) {
                return send_turn_with_history(data, input, cancel, on_event, Some(legacy));
            }
        }
    }
    // Record only once, after any legacy redirect.
    if let (Some(sender), Some(receiver)) = (&handoff, &input.familiar_id) {
        handoffs::record_start(
            data,
            handoffs::Entry {
                run_id: input.run_id.clone(),
                from_familiar_id: sender.id.clone(),
                from_session_id: sender.session_id.clone(),
                to_familiar_id: receiver.clone(),
                to_session_id: None,
                started_ms: crate::chat_approvals::now_ms(),
                outcome: None,
            },
        )?;
    }
    let sent_prompt = match crate::chat_approvals::turn_note(
        data,
        input.session_id.as_deref(),
        input.grant.is_some(),
    )? {
        Some(note) => format!("{note}\n\n{conversation}"),
        None => conversation.to_string(),
    };
    // Chat keeps its parent for display, deletion, and canonical-head checks.
    // Only the first migrated turn starts a new native engine session.
    let migration_parent = migration.as_ref().and_then(|_| input.session_id.take());
    let mut args = run_arguments(&input, &harness, &workspace, &sent_prompt)?;
    if let Some(parent) = migration_parent {
        input.session_id = Some(parent);
    }
    let staged = if input.attachments.is_empty() {
        None
    } else {
        Some(attachments::stage(
            data,
            &input.run_id,
            &sent_prompt,
            &input.attachments,
        )?)
    };
    let recovery = if let Some(id) = &input.recovery_id {
        if harness != "coven-code"
            || !input.attachments.is_empty()
            || input.grant.is_some()
            || id.len() != 64
            || !id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("Reopen the interrupted research task and choose Resume there.".into());
        }
        let selected = resumed
            .as_ref()
            .ok_or("Open the saved conversation to resume this task.")?;
        require_recovery_mode(selected)?;
        let (history, _) = read_captured_history(data, selected, Budget::BASE, get_session)?
            .ok_or(
                "The saved task is unavailable. Review the remaining work in this conversation.",
            )?;
        args.extend(["--".into(), "Continue one unfinished research task.".into()]);
        Some((history, id))
    } else {
        None
    };
    if let Some((directory, _, _)) = &staged {
        args.extend([
            "--add-dir".into(),
            directory
                .to_str()
                .ok_or("Attachment path is not UTF-8.")?
                .into(),
        ]);
        // Coven requires a positional prompt to create a ledger session; the
        // stream-mode engine consumes the full user message from stdin instead.
        args.extend([
            "--".into(),
            if input.prompt.trim().is_empty() {
                attachments::ATTACHMENTS_ONLY_PROMPT.into()
            } else {
                input.prompt.clone()
            },
        ]);
    }
    // Opened for each attempt: a resend reads the staged message from the start.
    let input_file = || -> Result<Option<File>, String> {
        staged
            .as_ref()
            .map(|(_, path, _)| {
                File::open(path).map_err(|_| "Cannot open staged attachment input.".to_string())
            })
            .transpose()
    };
    let echo_prompt = staged
        .as_ref()
        .map_or(input.prompt.as_str(), |(_, _, echo)| echo.as_str());
    let transcripts = transcripts_dir(data, true)?;
    let mut transcript: Option<BufWriter<File>> = None;
    let mut events = Vec::new();
    let mut input_session: Option<String> = None;
    let mut action_reader = crate::chat_approvals::ActionReader::default();
    // Whether this attempt carries Chat's model-round allowance, and whether
    // Coven sent anything at all. Read between attempts, outside `observe`.
    let budgeted = std::cell::Cell::new(harness == "coven-code");
    let streamed = std::cell::Cell::new(false);
    let record_actions = |actions: Vec<(String, String)>| -> Result<(), String> {
        let Some(grant) = &input.grant else {
            return Ok(());
        };
        for (tool, detail) in actions {
            crate::chat_approvals::record_action(
                data,
                grant,
                &input.run_id,
                &tool,
                &detail,
                crate::chat_approvals::now_ms(),
            )?;
        }
        Ok(())
    };
    let mut observe_batch = |mut batch: Vec<Value>| -> Result<(), String> {
        if batch.len() > 1
            && transcript.is_some()
            && !(recovery.is_some() && budgeted.get())
            && input.grant.is_none()
            && batch
                .iter()
                .all(|event| event.get("type").and_then(Value::as_str) == Some("text_delta"))
        {
            let now = (crate::chat_approvals::now_ms() / 1000) as i64;
            for event in &mut batch {
                crate::chat_recovery::capture_clock(event, now);
            }
            let file = transcript
                .as_mut()
                .ok_or("Coven stream did not begin with session identity.")?;
            write_transcript_lines(file, &batch).map_err(|_| "Cannot save Coven transcript.")?;
            for event in batch {
                events.push(event.clone());
                on_event(event)?;
            }
            return Ok(());
        }
        for mut event in batch {
            #[cfg(feature = "desktop-profile")]
            if !streamed.get() {
                profile_stage!(first_event);
            }
            streamed.set(true);
            // A protocol-1 recovery must first see Coven refuse the budgeted
            // command before execution. No checkpoint has been spent or supplied.
            if recovery.is_some() && budgeted.get() {
                return Err(crate::chat_recovery::BUDGET_UNSUPPORTED.into());
            }
            crate::chat_recovery::capture_clock(
                &mut event,
                (crate::chat_approvals::now_ms() / 1000) as i64,
            );
            // Text holding Chat's note can only be the echo, whatever session it names.
            if is_cli_input_echo(&event, &sent_prompt)
                || (staged.is_some() && is_cli_input_echo(&event, echo_prompt))
                || (input_session
                    .as_deref()
                    .is_some_and(|id| event.get("session_id").and_then(Value::as_str) == Some(id))
                    && (is_cli_input_echo(&event, echo_prompt)
                        || is_cli_input_echo(&event, &input.prompt)))
            {
                continue;
            }
            if input.grant.is_some() {
                record_actions(action_reader.read(&event))?;
            }
            let mut captured_input = None;
            let mut grant_notice_event = None;
            if transcript.is_none()
                && event.get("type").and_then(Value::as_str) == Some("system")
                && event.get("subtype").and_then(Value::as_str) == Some("init")
            {
                let id = string(&event, "session_id")?;
                validate_id(id)?;
                let mut options = OpenOptions::new();
                options.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                transcript = Some(BufWriter::with_capacity(
                    16 * 1024,
                    options
                        .open(transcripts.join(format!("{id}.jsonl")))
                        .map_err(|_| "Cannot create the local Coven transcript.")?,
                ));
                // Preserve the exact submitted input even when the engine does not
                // echo it. Matching CLI user echoes are suppressed above.
                let mut record = input_record(id, &input);
                if let Some(migration) = &migration {
                    record["legacy_parent_group"] = json!(migration.previous_group);
                }
                if let Some(sender) = &handoff {
                    record["handoff"] = json!({
                        "from_familiar_id": sender.id,
                        "from_name": sender.name,
                        "from_session_id": sender.session_id,
                    });
                    // The turn has started; a record that can't name its session
                    // still has its outcome, so the run is not stopped for it.
                    if let Err(error) = handoffs::record_session(data, &input.run_id, id) {
                        eprintln!("Handoff record [{}]: {error}", input.run_id);
                    }
                }
                captured_input = Some(record);
                grant_notice_event = input.grant.as_ref().map(|_| {
                    json!({
                        "type": "system", "subtype": "notice",
                        "source": crate::chat_approvals::NOTICE_SOURCE, "session_id": id,
                        "message": {"role": "system", "content": [{"type": "text", "text": crate::chat_approvals::GRANT_NOTICE}]},
                    })
                });
                input_session = Some(id.to_owned());
            }
            let unbudgeted_event =
                (captured_input.is_some() && harness == "coven-code" && !budgeted.get())
                    .then(|| run_budget::unbudgeted(input_session.as_deref().unwrap_or_default()));
            let file = transcript
                .as_mut()
                .ok_or("Coven stream did not begin with session identity.")?;
            let initialized = captured_input.is_some();
            let migration_notice = captured_input
                .as_ref()
                .and_then(|record| migration.as_ref().map(|m| m.notice(&record["session_id"])));
            let published: Vec<Value> = std::iter::once(event)
                .chain(captured_input)
                .chain(migration_notice)
                .chain(grant_notice_event)
                .chain(unbudgeted_event)
                .collect();
            write_transcript_lines(file, &published)
                .map_err(|_| "Cannot save Coven transcript.")?;
            if initialized {
                file.get_ref()
                    .sync_all()
                    .map_err(|_| "Cannot persist the new Chat thread.")?;
                #[cfg(unix)]
                File::open(&transcripts)
                    .and_then(|directory| directory.sync_all())
                    .map_err(|_| "Cannot persist the new Chat transcript directory.")?;
                let new_session = input_session
                    .as_deref()
                    .ok_or("Coven omitted the new session identity.")?;
                if let Some(record) = published.get(1) {
                    crate::chat_origin::prime_captured_input(data, new_session, record);
                }
                let _storage = crate::chat_lifecycle::STORAGE_LOCK
                    .lock()
                    .map_err(|_| "Chat's archive and delete records are unavailable.")?;
                crate::chat_canonical::advance(
                    data,
                    &selected_familiar,
                    input.session_id.as_deref(),
                    new_session,
                )?;
                drop(_storage);
                // Whatever this familiar was waiting on belonged to the turn before.
                // When `input.grant` is absent, `supersede_before_send` already ran
                // under the exclusive run slot; re-check only if the log changed or
                // asking is active.
                let _ = crate::chat_approvals::supersede_after_init(
                    data,
                    &selected_familiar,
                    crate::chat_approvals::now_ms(),
                );
            }
            for event in published {
                events.push(event.clone());
                on_event(event)?;
            }
        }
        Ok(())
    };
    let mut admission = None;
    let mut process_report = ProcessReport::default();
    let mut run = run_process_input(
        RunProcessTarget {
            program: &program,
            args: &args,
            cwd: Some(&workspace),
            input_file: input_file()?,
        },
        cancel,
        RUN_TIMEOUT,
        Some(&mut observe_batch),
        Some(&mut process_report),
    );
    // Coven resumes an engine history it never saw under run-budget v1, one
    // that Chat v0.1.3 or earlier started, only without an allowance. It says
    // so before it records or starts anything, so the message is sent once more
    // the way Coven accepts it.
    if budgeted.get()
        && migration.is_none()
        && input.session_id.is_some()
        && !streamed.get()
        && run.as_ref().is_err_and(|error| error != RUN_CANCELLED)
        && process_report.legacy_refusal
    {
        budgeted.set(false);
        process_report = ProcessReport::default();
        let retry_input = if let Some((history, id)) = &recovery {
            if cancel.load(Ordering::SeqCst) {
                return Err(RUN_CANCELLED.into());
            }
            let (frame, ticket) = crate::chat_recovery::reserve(
                data,
                history,
                id,
                &input.run_id,
                (crate::chat_approvals::now_ms() / 1000) as i64,
            )?;
            admission = Some(ticket);
            Some(frame)
        } else {
            input_file()?
        };
        let retry_args = run_budget::without_budget(&args);
        run = run_process_input(
            RunProcessTarget {
                program: &program,
                args: &retry_args,
                cwd: Some(&workspace),
                input_file: retry_input,
            },
            cancel,
            RUN_TIMEOUT,
            Some(&mut observe_batch),
            Some(&mut process_report),
        );
    }
    record_actions(action_reader.finish())?;
    let run = if let Some(ticket) = admission {
        let confirmed = run.is_ok()
            && input_session
                .as_deref()
                .is_some_and(|s| ticket.completed(&events, s))
            && events.iter().any(|event| {
                event["type"] == "result"
                    && event["is_error"] == false
                    && event["provider_task_recovered"] == true
            })
            && !events
                .iter()
                .any(|event| event["type"] == "result" && event["is_error"] == true);
        let stopped = matches!(&run, Err(e) if e == RUN_CANCELLED);
        ticket.finish(if confirmed {
            "completed"
        } else if stopped {
            "stopped"
        } else {
            "unconfirmed"
        })?;
        if !confirmed && run.is_ok() {
            Err("The provider did not confirm this research result. Review the saved work or draft a follow-up.".to_owned())
        } else {
            run
        }
    } else {
        run
    };
    let stopped = matches!(&run, Err(e) if e == RUN_CANCELLED)
        && events
            .iter()
            .any(|e| e["type"] == "provider_task" && e["version"] == 1);
    let limited = events
        .iter()
        .any(|e| e["type"] == "provider_limit" && e["version"] == 1);
    if let Some((file, session)) = transcript
        .as_mut()
        .zip(input_session.as_deref())
        .filter(|_| stopped || limited)
    {
        let progress = crate::chat_recovery::progress(&events, session);
        let actions = crate::chat_recovery::actions(&events, session);
        let mut summary = json!({"type":"system","subtype":"progress","source":"chat-recovery","session_id":session,
            "interruptionKind":if stopped {"stopped"}else{"provider"},"workProgress":progress,"recoverableTasks":actions});
        write_transcript_line(file, &summary).map_err(|_| "Cannot save research progress.")?;
        crate::chat_recovery::present_offers(std::slice::from_mut(&mut summary), || {
            live_recovery_available(budgeted.get())
        });
        events.push(summary.clone());
        on_event(summary)?;
    }
    // Stopping a run is the user's own action; it leaves no report behind.
    if matches!(&run, Err(error) if error == RUN_CANCELLED) {
        return Err(RUN_CANCELLED.into());
    }
    if harness == "coven-code" && budgeted.get() {
        let settled = events
            .iter()
            .rev()
            .find(|event| event["type"] == "result")
            // Provider/authentication failures before a budget receipt retain
            // their own diagnostic instead of becoming a capability error.
            .filter(|event| {
                event.get("run_budget_version").is_some()
                    || (run.is_ok() && event["is_error"] != true)
            })
            .zip(input_session.as_deref())
            .map(|(event, id)| {
                run_budget::settle(
                    event,
                    id,
                    input.max_turns.map_or(50, std::num::NonZeroU32::get),
                    process_report.exit_code,
                )
            })
            .transpose()?;
        if let Some(event) = settled {
            let file = transcript
                .as_mut()
                .ok_or("Coven omitted its session identity.")?;
            write_transcript_line(file, &event)
                .map_err(|_| "Cannot save run-budget settlement.")?;
            file.get_ref()
                .sync_all()
                .map_err(|_| "Cannot persist run-budget settlement.")?;
            events.push(event.clone());
            on_event(event.clone())?;
            if event["settled"] == true && event["outcome"] == "turn_budget_exhausted" {
                return Ok(run_response(input.run_id, events));
            }
        }
    }
    let is_result = |event: &Value| event.get("type").and_then(Value::as_str) == Some("result");
    let failed_result = events.iter().find(|event| {
        is_result(event) && event.get("is_error").and_then(Value::as_bool) == Some(true)
    });
    let failure = match (&run, failed_result) {
        (Ok(_), None) if events.iter().any(is_result) => {
            if crate::chat_approvals::files_requests(input.grant.is_some()) {
                if let (Some(session), Some(proposal)) = (
                    input_session.as_deref(),
                    crate::chat_approvals::proposal_in(&events),
                ) {
                    crate::chat_approvals::submit(
                        data,
                        &selected_familiar,
                        session,
                        &input.run_id,
                        proposal,
                        crate::chat_approvals::now_ms(),
                    )?;
                }
            }
            return Ok(run_response(input.run_id, events));
        }
        (Ok(_), None) => RunFailure {
            engine_error: None,
            run_error: Some(NO_TERMINAL_RESULT.into()),
        },
        (Ok(_), Some(result)) => RunFailure {
            engine_error: result_error(result),
            run_error: None,
        },
        (Err(error), result) => RunFailure {
            engine_error: result.and_then(result_error),
            run_error: Some(error.clone()),
        },
    };
    // Before the CLI names a session there is no chat line to keep a report
    // on, so the error itself carries what is known, as it always did.
    let Some((file, id)) = transcript.as_mut().zip(input_session.as_deref()) else {
        return Err(failure_before_session(&failure, &process_report.stderr));
    };
    let (mut notice, message) =
        record_run_failure(file, id, &failure, &process_report.stderr, &events)?;
    crate::chat_recovery::present_offers(std::slice::from_mut(&mut notice), || {
        live_recovery_available(budgeted.get())
    });
    events.push(notice.clone());
    on_event(notice)?;
    Err(message)
}

const NO_TERMINAL_RESULT: &str = "Coven exited without a terminal result.";

/// Chat's own transcript line that keeps a failed run's report with the chat.
pub(crate) const RUN_FAILURE_SOURCE: &str = "chat-diagnostic";

/// What is known about a run that did not complete: the engine's `result`
/// error, if it gave one, and the runner's own error, if the process failed.
struct RunFailure {
    engine_error: Option<String>,
    run_error: Option<String>,
}

fn result_error(result: &Value) -> Option<String> {
    result
        .get("error")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|error| !error.is_empty())
        .map(|error| error.chars().take(2048).collect())
}

/// Why a run Chat itself stopped at `RUN_TIMEOUT` ended, and what to do next.
fn run_limit_report() -> String {
    format!(
        "Chat stopped it at the {}-minute limit for one message. Ask for a smaller step and send again.",
        RUN_TIMEOUT.as_secs() / 60
    )
}

fn failure_before_session(failure: &RunFailure, stderr: &str) -> String {
    if failure.run_error.as_deref() == Some(TIMED_OUT) {
        return run_failure_notice(run_failure_report(failure, stderr).as_deref());
    }
    failure
        .run_error
        .clone()
        .unwrap_or_else(|| NO_TERMINAL_RESULT.into())
}

/// When Chat ended the process, lead with the limit and keep any earlier
/// diagnostics. For natural failures prefer the engine's report, then stderr,
/// then the runner's error.
fn run_failure_report(failure: &RunFailure, stderr: &str) -> Option<String> {
    let reported = failure
        .engine_error
        .as_ref()
        .map(|error| format!("Coven reported: {}", readable_report(error)));
    let printed =
        (!stderr.is_empty()).then(|| format!("Coven's error output:\n{}", readable_report(stderr)));
    if failure.run_error.as_deref() == Some(TIMED_OUT) {
        let mut reason = run_limit_report();
        for detail in reported.into_iter().chain(printed) {
            reason.push('\n');
            reason.push_str(&detail);
        }
        return Some(reason);
    }
    if let Some(reason) = reported.or(printed) {
        return Some(reason);
    }
    failure.run_error.as_deref().and_then(|error| {
        let text = error
            .strip_prefix("Coven command failed.")
            .unwrap_or(error)
            .trim();
        (!text.is_empty()).then(|| text.to_owned())
    })
}

/// What the engine printed, without the parts that aren't about the failure.
/// Coven passes on the engine's stderr after "<engine> exited with code N: ",
/// and that holds the engine's own log lines as well as its error. A log line
/// below ERROR is never the reason a run failed. One that Coven Code's
/// WebFetch prints names Anthropic on a familiar that doesn't use it. The
/// engine also wraps its error as `{"error": …, "type": "error"}`, so the kept
/// report shows the error itself. If nothing else is left, the report stays as
/// it was.
fn readable_report(report: &str) -> String {
    let plain = strip_terminal_escapes(report);
    let (prefix, body) = exit_prefix(&plain);
    let lines: Vec<String> = body
        .lines()
        .filter(|line| !is_engine_log_line(line))
        .map(unwrap_error_envelope)
        .filter(|line| !line.trim().is_empty())
        .collect();
    if lines.is_empty() {
        return report.to_owned();
    }
    format!("{prefix}{}", lines.join("\n"))
}

/// Coven's "coven-code exited with code 1: " in front of the engine's stderr.
fn exit_prefix(report: &str) -> (&str, &str) {
    let Some((head, _)) = report.split_once(": ") else {
        return ("", report);
    };
    let exit = head
        .split_once(" exited with code ")
        .is_some_and(|(engine, code)| {
            !engine.is_empty()
                && !engine.contains(char::is_whitespace)
                && code.trim_start_matches('-').parse::<u32>().is_ok()
        });
    if exit {
        report.split_at(head.len() + 2)
    } else {
        ("", report)
    }
}

/// Coven Code's headless log format: the level, padded to five characters,
/// then the message. No time or target is printed.
fn is_engine_log_line(line: &str) -> bool {
    ["WARN ", "INFO ", "DEBUG ", "TRACE "]
        .iter()
        .any(|level| line.trim_start().starts_with(level))
}

fn unwrap_error_envelope(line: &str) -> String {
    serde_json::from_str::<Value>(line.trim())
        .ok()
        .filter(|value| value.get("type").and_then(Value::as_str) == Some("error"))
        .and_then(|value| {
            value
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| line.to_owned())
}

/// Removes colour and other CSI sequences a log line may carry.
fn strip_terminal_escapes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if ('\u{40}'..='\u{7e}').contains(&c) {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn run_failure_notice(report: Option<&str>) -> String {
    match report {
        Some(report) => format!("This run failed. {report}"),
        None => "This run failed, and Coven gave no reason.".into(),
    }
}

/// Coven Code 0.9.1 and later pass each Sign in with Claude turn's permission
/// mode to Claude Code, and a Claude Code too old for `--permission-mode` fails
/// the turn rather than run with wider access. Sending again changes nothing
/// until Claude Code is updated.
fn claude_code_too_old(report: &str) -> bool {
    report.contains("unknown option '--permission-mode'")
}

/// The engine's HTTP client says "error sending request" when a request to the
/// model's server got no response: no connection, a dropped one, or a timeout.
/// Gives the server's host when the report names it. Coven Code 0.9.3 adds
/// "for url (<url>)"; 0.9.4 leaves the URL out and names the cause instead, so
/// a `[codex]` report, whose provider sends only to chatgpt.com, names that.
fn unreachable_server(report: &str) -> Option<Option<String>> {
    let (_, rest) = report.split_once("error sending request")?;
    let host = rest
        .strip_prefix(" for url (")
        .and_then(|rest| rest.split_once(')'))
        .and_then(|(url, _)| url::Url::parse(url).ok())
        .and_then(|url| url.host_str().map(str::to_owned))
        .or_else(|| report.contains("[codex]").then(|| "chatgpt.com".to_owned()));
    Some(host)
}

/// The same words as `unreachableServer` in `src/coven/events.ts`.
fn unreachable_message(host: Option<&str>) -> String {
    format!(
        "Coven couldn't reach {}, so this run stopped. Check your internet connection, then use Try again.",
        host.unwrap_or("the model's server")
    )
}

/// Antigravity-specific error translation. Keeps Workspace and Personal
/// accounts separate by pointing at `agy usage` or Settings › Model rather than
/// consumer-only billing URLs. The same words as `agyFailureMessage` in
/// `src/coven/events.ts`.
fn agy_failure_message(report: &str) -> Option<&'static str> {
    let lower = report.to_ascii_lowercase();
    let is_agy = lower.contains("agy exited with code")
        || lower.contains("[antigravity]")
        || lower.contains("[agy]")
        || lower.contains("antigravity")
        || lower.contains("gemini-4-")
        || lower.contains("gemini-helium")
        || lower.contains("gemini-pro-orchestrator");
    if !is_agy {
        return None;
    }
    if [
        "not signed in",
        "please sign in",
        "agy login",
        "authentication required",
        "authentication failed",
        "unauthenticated",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return Some(
            "Antigravity needs you to sign in. Run agy login in a terminal, then use Try again.",
        );
    }
    if [
        "quota",
        "rate limit",
        "rate_limit",
        "resource_exhausted",
        "not available on your plan",
        "plan does not include",
        "upgrade your plan",
        "entitlement",
        "credits",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return Some(
            "Antigravity couldn't run this model on your current account or quota. Run agy usage in a terminal to check your plan and remaining quota, or choose another model in Settings › Model.",
        );
    }
    if lower.contains("invalid model selection")
        || lower.contains("conflicts with --effort")
        || lower.contains("--effort is not supported")
        || (lower.contains("has no \"") && lower.contains("effort"))
    {
        return Some(
            "Antigravity rejected that model or reasoning option. Choose a supported model in Settings › Model, then use Try again.",
        );
    }
    None
}

fn run_failure_message(report: Option<&str>) -> String {
    let unreachable = report.and_then(unreachable_server);
    match report {
        Some(report) if claude_code_too_old(report) => "Claude Code is too old for this version of Coven. Run claude update in a terminal, then use Try again.".into(),
        Some(report) if agy_failure_message(report).is_some() => agy_failure_message(report).unwrap().into(),
        Some(_) if unreachable.is_some() => unreachable_message(unreachable.flatten().as_deref()),
        Some(_) => "The run failed. Coven's report is the last line of the chat, and Try again resends your message.".into(),
        None => "The run failed, and Coven gave no reason. Try again resends your message.".into(),
    }
}

/// Keeps a failed run's report on the chat itself, as a notice line at the end
/// of its transcript, and returns that event with the text for the error notice.
fn record_run_failure(
    file: &mut impl Write,
    session_id: &str,
    failure: &RunFailure,
    stderr: &str,
    events: &[Value],
) -> Result<(Value, String), String> {
    let report = run_failure_report(failure, stderr);
    let mut notice = json!({
        "type": "system", "subtype": "notice", "source": RUN_FAILURE_SOURCE, "session_id": session_id,
        "message": {"role": "system", "content": [{"type": "text", "text": run_failure_notice(report.as_deref())}]},
    });
    let progress = crate::chat_recovery::progress(events, session_id);
    let actions = crate::chat_recovery::actions(events, session_id);
    if !actions.is_empty() {
        notice["recoverableTasks"] = json!(actions);
    }
    if !progress.is_empty() {
        notice["interruptionKind"] = json!("research");
        notice["workProgress"] = json!(progress);
    }
    write_transcript_line(file, &notice).map_err(|_| "Cannot save Coven transcript.")?;
    let message = if failure.run_error.as_deref() == Some(TIMED_OUT) {
        run_failure_notice(Some(&run_limit_report()))
    } else {
        run_failure_message(report.as_deref())
    };
    Ok((notice, message))
}

#[tauri::command]
pub(crate) fn coven_runtime_cancel(
    state: State<'_, CovenRuntimeState>,
    run_id: String,
) -> Result<(), String> {
    profile_stage!(coven_runtime_cancel);
    validate_id(&run_id)?;
    let runs = state
        .runs
        .lock()
        .map_err(|_| "Coven runtime state is unavailable.")?;
    let cancel = runs
        .get(&run_id)
        .ok_or("No active Coven run matches this identifier.")?;
    cancel.store(true, Ordering::SeqCst);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_install_precedes_legacy_and_npm_copies() {
        let home = Path::new("/home/example");
        let candidates = cli_candidates(false, "cli-linux-x64", Some(home), None, None, None);
        let managed = crate::coven_install::install_dir(false, home, None).unwrap();
        assert_eq!(candidates[0], managed.join("coven"));
        assert!(candidates.contains(&home.join(".local/bin/coven")));
    }

    #[test]
    fn coven_code_runs_use_covens_managed_engine_home() {
        let marker = |args: &[&str]| {
            let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
            runtime_command(Path::new("coven"), &args)
                .get_envs()
                .find(|(key, _)| *key == "COVEN_PARENT")
                .and_then(|(_, value)| value.map(|value| value.to_owned()))
        };
        assert_eq!(
            marker(&["run", "coven-code", "--json", "--", "hello"]),
            Some("coven".into())
        );
        assert_eq!(marker(&["run", "codex", "--json"]), None);
        assert_eq!(marker(&["sessions", "--all", "--json"]), None);
        assert_eq!(marker(&["coven-code"]), None);
    }

    #[test]
    fn companion_can_poll_a_desktop_run_after_it_finishes() {
        let state = CovenRuntimeState::default();
        let (cancel, registration) = state.register_run("desktop-run").unwrap();
        let record = crate::companion::backend::RunRecord::new(
            "desktop-run".into(),
            "familiar".into(),
            cancel,
        );
        state.remember_companion(record.clone()).unwrap();
        assert!(state.register_run("phone-run").is_err());
        record.finish(&Ok(json!({})));
        drop(registration);
        assert!(state.companion_active().is_none());
        assert_eq!(
            state.companion_run("desktop-run").unwrap().value()["status"],
            "completed"
        );
    }

    #[test]
    fn an_update_waits_for_the_active_run_and_then_holds_new_runs_back() {
        let state = CovenRuntimeState::default();
        let (_cancel, registration) = state.register_run("desktop-run").unwrap();
        assert_eq!(
            state.begin_update().unwrap_err(),
            "Finish or stop the current reply first, then restart to update."
        );
        drop(registration);
        state.begin_update().unwrap();
        assert!(state
            .register_run("during-update")
            .err()
            .is_some_and(|error| error.contains("new runs are disabled")));
        assert_eq!(
            state.begin_update().unwrap_err(),
            "Chat is already closing or updating."
        );
        state.ready_to_restart();
        assert!(state.exit_ready.load(Ordering::SeqCst));
        state.end_update();
        assert!(!state.exit_ready.load(Ordering::SeqCst));
        state.register_run("after-failed-update").unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn local_transcripts_are_never_read_through_a_symlinked_directory() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let data = root.join("data");
        let outside = root.join("outside");
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("one.jsonl"), "{\"type\":\"system\"}").unwrap();
        std::os::unix::fs::symlink(&outside, data.join("coven-transcripts")).unwrap();
        let error = read_local_events(&data, "one").unwrap_err();
        assert!(error.contains("transcript"), "{error}");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn deduplicates_only_exact_cli_echoes_of_the_submitted_prompt() {
        let echo = json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":"exact prompt"}]}});
        assert!(is_cli_input_echo(&echo, "exact prompt"));
        assert!(!is_cli_input_echo(&echo, "different prompt"));
        assert!(!is_cli_input_echo(
            &json!({"type":"assistant","message":echo["message"]}),
            "exact prompt"
        ));
        assert!(!is_cli_input_echo(
            &json!({"type":"user","message":{"role":"user","content":[
                {"type":"text","text":"exact prompt"},{"type":"text","text":"additional context"}
            ]}}),
            "exact prompt"
        ));
    }

    #[test]
    fn recognizes_canonical_and_preexisting_captured_input_provenance() {
        assert!(is_captured_input(
            &json!({"type":"user","source":"chat-input"})
        ));
        assert!(is_captured_input(
            &json!({"type":"user","source":"chat_input"})
        ));
        assert!(!is_captured_input(
            &json!({"type":"assistant","source":"chat-input"})
        ));
    }

    #[cfg(unix)]
    #[test]
    fn quit_cancels_a_quiet_request_and_waits_for_real_reaping() {
        let state = CovenRuntimeState::default();
        let (cancel, registration) = state.register_run("quiet-run").unwrap();
        let (started, ready) = mpsc::channel();
        let worker = thread::spawn(move || {
            let _registration = registration;
            let mut command = Command::new("/bin/sh");
            command.args([
                "-c",
                "printf '%s\\n' '{\"type\":\"system\",\"subtype\":\"init\"}'; exec /bin/sleep 30",
            ]);
            execute_command(
                command,
                &cancel,
                RUN_TIMEOUT,
                Some(&mut |_| {
                    started
                        .send(())
                        .map_err(|_| "The test observer disconnected.".into())
                }),
            )
        });
        ready.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(state.begin_shutdown().unwrap());
        assert!(state.register_run("too-late").is_err());
        assert!(wait_for_runs(&state.runs, &state.snapshots, Duration::from_secs(3)).unwrap());
        assert_eq!(worker.join().unwrap().unwrap_err(), RUN_CANCELLED);
        assert!(!state.begin_shutdown().unwrap());
        assert!(include_str!("lib.rs").contains("handle_exit_requested"));
    }

    #[test]
    fn continuation_history_is_ordered_unique_and_workspace_bound() {
        let first = json!({"id":"first","conversation_id":null,"created_at":"2026-09-14T01:00:00Z","project_root":"/work","harness":"coven-code"});
        let second = json!({"id":"second","conversation_id":"first","created_at":"2026-09-14T02:00:00Z","project_root":"/work","harness":"coven-code"});
        let unrelated = json!({"id":"other","conversation_id":"first","created_at":"2026-09-14T01:30:00Z","project_root":"/elsewhere","harness":"coven-code"});
        let history = history_sessions(
            &second,
            &[second.clone(), unrelated, first.clone(), second.clone()],
        )
        .unwrap();
        assert_eq!(
            history
                .iter()
                .map(|s| s["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["first", "second"]
        );
        assert_eq!(
            history_sessions(&first, &[first.clone(), second])
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn session_listing_requires_persisted_app_origin_even_after_reload() {
        let data = std::env::temp_dir().join(format!("opencoven-origin-{}", uuid::Uuid::new_v4()));
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let owned = json!({"id":"owned","familiar_id":"f","harness":"coven-code","status":"completed","updated_at":"2026-09-14","project_root":"/work"});
        let external = json!({"id":"external"});
        let listing = json!({"sessions":[owned.clone(), external]});
        assert_eq!(visible_sessions(&data, &listing).unwrap(), json!([]));
        fs::write(
            transcripts.join("owned.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"owned"}).to_string(),
        )
        .unwrap();
        let mut expected = normalize_session(&owned).unwrap();
        expected["archived"] = json!(false);
        for _ in 0..2 {
            assert_eq!(
                visible_sessions(&data, &listing).unwrap(),
                json!([expected])
            );
        }
        fs::remove_file(transcripts.join("owned.jsonl")).unwrap();
        fs::remove_file(data.join("chat-canonical-v1.json")).unwrap();
        fs::remove_dir(transcripts).unwrap();
        fs::remove_dir(data).unwrap();
    }

    #[test]
    fn session_listing_recovers_an_omitted_head_and_isolates_unavailable_chats() {
        let data = std::env::temp_dir().join(format!("opencoven-origin-{}", uuid::Uuid::new_v4()));
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let session = |id, familiar, updated| {
            json!({"id":id,"familiar_id":familiar,"harness":"coven-code","status":"completed",
                "updated_at":updated,"project_root":"/work"})
        };
        let old = session("old", "f", "2026-09-01");
        let head = session("head", "f", "2026-09-02");
        let other = session("other", "g", "2026-09-03");
        let wrong_owner = session("head", "h", "2026-09-02");
        for id in ["old", "head", "other"] {
            fs::write(
                transcripts.join(format!("{id}.jsonl")),
                json!({"type":"user","source":"chat-input","session_id":id}).to_string(),
            )
            .unwrap();
        }
        let all = json!({"sessions":[old,head,other]});
        visible_sessions_with_lookup(&data, &all, |_| panic!("all heads were listed")).unwrap();
        let incomplete = json!({"sessions":[old,other,wrong_owner]});
        let original = fs::read(data.join("chat-canonical-v1.json")).unwrap();
        let recovered = visible_sessions_with_lookup(&data, &incomplete, |id| {
            assert_eq!(id, "head");
            Ok(head.clone())
        })
        .unwrap();
        assert_eq!(recovered[0]["id"], "other");
        assert_eq!(recovered[1]["id"], "head");
        assert_eq!(recovered[1]["familiarId"], "f");
        assert!(recovered[1].get("unavailable").is_none());

        for lookup_result in [
            Err("Coven did not find the head".into()),
            Ok(wrong_owner),
            Ok(old),
        ] {
            let partial =
                visible_sessions_with_lookup(&data, &incomplete, |_| lookup_result.clone())
                    .unwrap();
            assert_eq!(partial.as_array().unwrap().len(), 2);
            assert_eq!(partial[0], recovered[0]);
            assert_eq!(
                partial[1],
                json!({"id":"head","familiarId":"f","title":"Unavailable chat","unavailable":true,"archived":false})
            );
            assert_eq!(
                fs::read(data.join("chat-canonical-v1.json")).unwrap(),
                original
            );
        }

        fs::remove_file(transcripts.join("head.jsonl")).unwrap();
        let unowned = visible_sessions_with_lookup(&data, &incomplete, |_| {
            panic!("a lookup cannot replace proof of Chat origin")
        })
        .unwrap();
        assert_eq!(unowned[1]["unavailable"], true);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn leftover_sweep_waits_for_an_idle_runtime_and_runs_once_per_launch() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let leftover = transcripts.join("p1.jsonl");
        let write_leftover = || {
            let lines = [
                json!({"type":"system","subtype":"init","session_id":"p1"}),
                json!({"type":"user","source":"chat-input","session_id":"p1","parent_session_id":null}),
            ];
            fs::write(&leftover, lines.map(|line| line.to_string()).join("\n")).unwrap();
        };
        write_leftover();
        fs::write(
            data.join("chat-lifecycle-v1.json"),
            json!({"h":"deleted"}).to_string(),
        )
        .unwrap();
        let record = |id: &str, group: Option<&str>, at: &str| {
            json!({"id":id,"conversation_id":group,"familiar_id":"f","project_root":"/work",
                "harness":"coven-code","created_at":at})
        };
        let listing = json!({"sessions":[
            record("p1", None, "2026-09-01T00:00:00Z"),
            record("h", Some("p1"), "2026-09-02T00:00:00Z"),
        ]});
        let state = CovenRuntimeState::default();
        let sweep = || {
            sweep_once(
                &data,
                &state.runs,
                &state.shutting_down,
                &state.swept,
                &listing,
            )
        };

        let (_, registration) = state.register_run("busy").unwrap();
        sweep();
        assert!(
            leftover.exists(),
            "a run may be staging files; the sweep must wait"
        );
        assert!(!state.swept.load(Ordering::SeqCst));
        drop(registration);
        sweep();
        assert!(
            !leftover.exists(),
            "an idle runtime removes the deleted chat's leftovers"
        );
        assert!(state.swept.load(Ordering::SeqCst));
        write_leftover();
        sweep();
        assert!(leftover.exists(), "the sweep runs once per launch");
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn the_saved_input_names_the_folder_its_attachments_were_staged_in() {
        let attached = SendInput {
            run_id: "run-7".into(),
            prompt: "Read this".into(),
            session_id: Some("parent".into()),
            familiar_id: Some("f".into()),
            harness: None,
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![attachments::Attachment {
                name: "notes.txt".into(),
                bytes: b"secret".to_vec(),
            }],
            recovery_id: None,
            grant: None,
            handoff: None,
        };
        let record = input_record("child", &attached);
        assert_eq!(record["attachment_run_id"], "run-7");
        assert_eq!(record["parent_session_id"], "parent");
        assert_eq!(record["attachments"][0]["name"], "notes.txt");
        let plain = SendInput {
            max_turns: None,
            attachments: vec![],
            ..attached
        };
        assert!(input_record("child", &plain)
            .get("attachment_run_id")
            .is_none());
    }

    #[test]
    fn migrated_engine_root_preserves_the_previous_chat_only_for_its_owner() {
        let data =
            std::env::temp_dir().join(format!("chat-migrated-lineage-{}", uuid::Uuid::new_v4()));
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let old = json!({"id":"prior","conversation_id":"old-root","project_root":"/work","harness":"coven-code","familiar_id":"onyx"});
        let new = json!({"id":"new-root","conversation_id":null,"project_root":"/work","harness":"coven-code","familiar_id":"onyx"});
        let old_input = json!({"type":"user","source":"chat-input","session_id":"prior","parent_session_id":null});
        let new_input = json!({"type":"user","source":"chat-input","session_id":"new-root","parent_session_id":"prior","legacy_parent_group":"old-root"});
        for record in [&old_input, &new_input] {
            fs::write(
                transcripts.join(format!("{}.jsonl", record["session_id"].as_str().unwrap())),
                record.to_string(),
            )
            .unwrap();
        }
        let history = |parent: &Value| {
            read_captured_history(&data, &new, Budget::BASE, |id| {
                assert_eq!(id, "prior");
                Ok(parent.clone())
            })
        };
        assert_eq!(
            history(&old).unwrap().unwrap().0,
            vec![old_input, new_input]
        );
        for key in ["conversation_id", "project_root", "harness", "familiar_id"] {
            let mut other = old.clone();
            other[key] = json!("other");
            assert!(history(&other).is_err(), "{key}");
        }
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn history_lookup_keeps_lineage_and_filters_unavailable_recovery() {
        let data =
            std::env::temp_dir().join(format!("chat-history-recovery-{}", uuid::Uuid::new_v4()));
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let first = json!({"id":"first","conversation_id":null,"project_root":"/work","harness":"coven-code"});
        let second = json!({"id":"second","conversation_id":"first","project_root":"/work","harness":"coven-code","status":"completed","updated_at":"now"});
        let first_input = json!({"type":"user","source":"chat-input","session_id":"first","parent_session_id":null});
        let second_input = json!({"type":"user","source":"chat-input","session_id":"second","parent_session_id":"first"});
        let offer =
            json!({"type":"system","session_id":"second","recoverableTasks":[{"id":"task"}]});
        fs::write(transcripts.join("first.jsonl"), first_input.to_string()).unwrap();
        fs::write(
            transcripts.join("second.jsonl"),
            format!("{second_input}\n{offer}"),
        )
        .unwrap();

        let history = contents_with_lookup(&data, &second, Budget::BASE, |id| {
            assert_eq!(id, "first");
            Ok(first.clone())
        })
        .unwrap();
        let events = history["events"].as_array().unwrap();
        assert_eq!(events[0], first_input);
        assert_eq!(events[1], second_input);
        assert_eq!(events[2]["recoverableTasks"], json!([]));
        assert_eq!(events[2]["workProgress"].as_array().unwrap().len(), 1);
        assert_eq!(
            read_local_events(&data, "second").unwrap().unwrap()[1],
            offer
        );
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn durable_lineage_reopens_both_turns_without_ledger_enumeration() {
        let data = std::env::temp_dir().join(format!("opencoven-lineage-{}", uuid::Uuid::new_v4()));
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let first = json!({"id":"first","conversation_id":null,"project_root":"/work","harness":"coven-code"});
        let second = json!({"id":"second","conversation_id":"first","project_root":"/work","harness":"coven-code"});
        let first_events = [
            json!({"type":"user","source":"chat-input","session_id":"first","parent_session_id":null}),
            json!({"type":"text_delta","session_id":"first","text":"first response"}),
        ];
        let second_events = [
            json!({"type":"user","source":"chat-input","session_id":"second","parent_session_id":"first"}),
            json!({"type":"text_delta","session_id":"second","text":"second response"}),
        ];
        for (id, events) in [("first", &first_events), ("second", &second_events)] {
            let lines = events
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n");
            fs::write(transcripts.join(format!("{id}.jsonl")), lines).unwrap();
        }
        let (history, partial) = read_captured_history(&data, &second, Budget::BASE, |id| {
            assert_eq!(id, "first");
            Ok(first.clone())
        })
        .unwrap()
        .unwrap();
        assert!(!partial);
        assert_eq!(
            history,
            first_events
                .into_iter()
                .chain(second_events.clone())
                .collect::<Vec<_>>()
        );
        // A saved turn larger than the budget keeps its newest events.
        let tight = Budget {
            sessions: HISTORY_SESSION_LIMIT,
            bytes: event_bytes(&second_events[1]).unwrap(),
            pages: HISTORY_PAGE_LIMIT,
        };
        let (newest, partial) = read_captured_history(&data, &second, tight, |_| Ok(first.clone()))
            .unwrap()
            .unwrap();
        assert!(partial);
        assert_eq!(newest, [second_events[1].clone()]);
        assert!(read_captured_history(&data, &second, Budget::BASE, |_| {
            let mut mismatched = first.clone();
            mismatched["project_root"] = json!("/unrelated");
            Ok(mismatched)
        })
        .is_err());
        fs::remove_file(transcripts.join("first.jsonl")).unwrap();
        let (history, partial) = read_captured_history(&data, &second, Budget::BASE, |_| {
            panic!("External parent must not trigger CLI history access")
        })
        .unwrap()
        .unwrap();
        assert!(partial);
        assert_eq!(history.len(), 2);
        fs::write(
            transcripts.join("first.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"first"}).to_string(),
        )
        .unwrap();
        crate::chat_lifecycle::change(&data, "first", crate::chat_lifecycle::Lifecycle::Deleted)
            .unwrap();
        // Even a stale/recreated local transcript cannot bypass the tombstone.
        fs::write(transcripts.join("first.jsonl"), "{}").unwrap();
        let (history, partial) = read_captured_history(&data, &second, Budget::BASE, |_| {
            panic!("Deleted ancestors must not be resolved or replayed")
        })
        .unwrap()
        .unwrap();
        assert!(!partial);
        assert_eq!(history.len(), 2);
        assert!(read_session(&data, "first", Budget::BASE)
            .unwrap_err()
            .contains("deleted"));
        assert!(read_session(&data, "external-session", Budget::BASE)
            .unwrap_err()
            .contains("not created in Chat"));
        fs::remove_file(transcripts.join("second.jsonl")).unwrap();
        fs::remove_file(transcripts.join("first.jsonl")).unwrap();
        fs::remove_file(data.join("chat-lifecycle-v1.json")).unwrap();
        fs::remove_dir(transcripts).unwrap();
        fs::remove_dir(data).unwrap();
    }

    #[test]
    fn a_settled_turn_returns_alone_only_for_the_parent_it_names() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let session = json!({"id":"second","conversation_id":"first","project_root":"/work",
            "harness":"coven-code","status":"completed","updated_at":"now","title":"Chat",
            "familiar_id":"fox"});
        let input = json!({"type":"user","source":"chat-input","session_id":"second","parent_session_id":"first"});
        let reply = json!({"type":"text_delta","session_id":"second","text":"reply"});
        fs::write(
            transcripts.join("second.jsonl"),
            format!("{input}\n{reply}\n"),
        )
        .unwrap();
        let tail = settled_tail(data, &session, "first", Budget::BASE)
            .unwrap()
            .unwrap();
        assert_eq!(tail["events"], json!([input, reply]));
        assert_eq!(tail["appendedTo"], "first");
        // Anything else reads the whole history.
        for parent in ["", "other"] {
            assert!(settled_tail(data, &session, parent, Budget::BASE)
                .unwrap()
                .is_none());
        }
        let mut running = session.clone();
        running["status"] = json!("running");
        assert!(settled_tail(data, &running, "first", Budget::BASE)
            .unwrap()
            .is_none());
        let tight = Budget {
            bytes: 10,
            ..Budget::BASE
        };
        assert!(settled_tail(data, &session, "first", tight)
            .unwrap()
            .is_none());
    }

    #[test]
    fn a_damaged_or_oversized_parent_chat_did_not_make_only_shortens_history() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        let second = json!({"id":"second","conversation_id":"first","project_root":"/work","harness":"coven-code"});
        fs::write(
            transcripts.join("second.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"second","parent_session_id":"first"})
                .to_string(),
        )
        .unwrap();
        let parent = transcripts.join("first.jsonl");
        let input = json!({"type":"user","source":"chat-input","session_id":"first","parent_session_id":null});
        let read = || {
            read_captured_history(data, &second, Budget::BASE, |_| {
                Ok(
                    json!({"id":"first","conversation_id":null,"project_root":"/work","harness":"coven-code"}),
                )
            })
        };
        let oversized = " ".repeat(TRANSCRIPT_LIMIT + 1);
        for body in [
            "not json".to_owned(),
            "not json\nnor this\n{}".into(),
            oversized.clone(),
        ] {
            fs::write(&parent, body).unwrap();
            let (events, partial) = read().unwrap().unwrap();
            assert!(partial);
            assert_eq!(events.len(), 1);
        }
        // Damage in a chat Chat made is still reported, wherever it is.
        for body in [
            format!("{input}\nnot json"),
            format!("not json\n{input}"),
            format!("{input}\n{oversized}"),
        ] {
            fs::write(&parent, body).unwrap();
            assert!(read().is_err());
        }
    }

    fn turn(id: &str, count: usize) -> Vec<Value> {
        (0..count)
            .map(|index| json!({"type": "output", "text": format!("{id}-{index}")}))
            .collect()
    }

    fn texts(events: &[Value]) -> Vec<String> {
        events
            .iter()
            .map(|event| event["text"].as_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn deeper_reads_scale_every_budget_and_stop_at_the_cap() {
        assert_eq!(Budget::at_depth(1).unwrap(), Budget::BASE);
        let deepest = Budget::at_depth(MAX_HISTORY_DEPTH).unwrap();
        assert_eq!(deepest.sessions, HISTORY_SESSION_LIMIT * 4);
        assert_eq!(deepest.bytes, OUTPUT_LIMIT * 4);
        // Pages per session do not scale, so CLI work grows with depth, not depth².
        assert_eq!(deepest.pages, HISTORY_PAGE_LIMIT);
        assert!(Budget::at_depth(0).is_err());
        assert!(Budget::at_depth(MAX_HISTORY_DEPTH + 1).is_err());
    }

    #[test]
    fn a_deeper_read_reaches_sessions_the_base_budget_left_out() {
        let siblings: Vec<Value> = (0..HISTORY_SESSION_LIMIT + 10)
            .map(|index| json!({"id": format!("s{index:03}")}))
            .collect();
        let read = |sibling: &Value| Ok(Some((turn(sibling["id"].as_str().unwrap(), 1), false)));
        let (base, more) = assemble_history(&siblings, Budget::BASE, read).unwrap();
        assert!(more);
        assert_eq!(base.len(), HISTORY_SESSION_LIMIT);
        let (deeper, more) =
            assemble_history(&siblings, Budget::at_depth(2).unwrap(), read).unwrap();
        assert!(!more);
        assert_eq!(deeper.len(), siblings.len());
        // The deeper read is the base read with older turns in front of it.
        assert!(texts(&deeper).ends_with(&texts(&base)));
        assert_eq!(texts(&deeper).first().unwrap(), "s000-0");
    }

    #[test]
    fn history_keeps_every_turn_in_order_when_within_budget() {
        let siblings: Vec<Value> = ["a", "b", "c"].iter().map(|id| json!({"id": id})).collect();
        let (events, has_more) = assemble_history(&siblings, Budget::BASE, |sibling| {
            Ok(Some((turn(sibling["id"].as_str().unwrap(), 2), false)))
        })
        .unwrap();
        assert_eq!(texts(&events), ["a-0", "a-1", "b-0", "b-1", "c-0", "c-1"]);
        assert!(!has_more);
    }

    #[test]
    fn history_drops_the_oldest_sessions_past_the_session_limit() {
        let siblings: Vec<Value> = (0..HISTORY_SESSION_LIMIT + 3)
            .map(|index| json!({"id": format!("s{index:03}")}))
            .collect();
        let (events, has_more) = assemble_history(&siblings, Budget::BASE, |sibling| {
            Ok(Some((turn(sibling["id"].as_str().unwrap(), 1), false)))
        })
        .unwrap();
        assert!(has_more);
        assert_eq!(events.len(), HISTORY_SESSION_LIMIT);
        // The newest session, the one the reader opened, is always kept.
        assert_eq!(
            texts(&events).last().unwrap(),
            &format!("s{:03}-0", HISTORY_SESSION_LIMIT + 2)
        );
        assert_eq!(texts(&events).first().unwrap(), "s003-0");
    }

    #[test]
    fn history_drops_the_oldest_turns_past_the_byte_budget() {
        let siblings: Vec<Value> = ["old", "mid", "new"]
            .iter()
            .map(|id| json!({"id": id}))
            .collect();
        let big = "x".repeat(OUTPUT_LIMIT / 3);
        let (events, has_more) = assemble_history(&siblings, Budget::BASE, |sibling| {
            let id = sibling["id"].as_str().unwrap();
            Ok(Some((
                vec![json!({"type": "output", "text": format!("{id}-0"), "pad": big})],
                false,
            )))
        })
        .unwrap();
        assert!(has_more);
        assert_eq!(texts(&events), ["mid-0", "new-0"]);
    }

    #[test]
    fn history_keeps_the_newest_events_of_a_turn_larger_than_the_budget() {
        let siblings = vec![json!({"id": "only"})];
        let pad = "x".repeat(OUTPUT_LIMIT / 3);
        let (events, has_more) = assemble_history(&siblings, Budget::BASE, |_| {
            Ok(Some((
                (0..5)
                    .map(|index| json!({"type": "output", "text": format!("only-{index}"), "pad": pad}))
                    .collect(),
                false,
            )))
        })
        .unwrap();
        assert!(has_more);
        assert_eq!(texts(&events), ["only-3", "only-4"]);
    }

    #[test]
    fn history_stops_at_a_session_read_only_in_part() {
        let siblings: Vec<Value> = ["a", "b", "c"].iter().map(|id| json!({"id": id})).collect();
        let (events, has_more) = assemble_history(&siblings, Budget::BASE, |sibling| {
            let id = sibling["id"].as_str().unwrap();
            Ok(Some((turn(id, 1), id == "b")))
        })
        .unwrap();
        assert!(has_more);
        assert_eq!(texts(&events), ["b-0", "c-0"]);
    }

    #[test]
    fn history_skips_deleted_sessions_and_stops_at_the_deadline() {
        let siblings: Vec<Value> = ["a", "gone", "b", "c"]
            .iter()
            .map(|id| json!({"id": id}))
            .collect();
        let (events, has_more) =
            assemble_history(&siblings, Budget::BASE, |sibling| {
                match sibling["id"].as_str().unwrap() {
                    "gone" => Ok(None),
                    "a" => Err(HISTORY_DEADLINE.into()),
                    id => Ok(Some((turn(id, 1), false))),
                }
            })
            .unwrap();
        assert!(has_more);
        assert_eq!(texts(&events), ["b-0", "c-0"]);
        let failure =
            assemble_history(&siblings, Budget::BASE, |_| Err("boom".into())).unwrap_err();
        assert_eq!(failure, "boom");
    }

    #[test]
    fn cli_history_follows_cursors_beyond_one_thousand_events() {
        let mut requests = Vec::new();
        let (events, more) = read_cli_history("session-1", Budget::BASE, |after| {
            requests.push(after);
            Ok(match after {
                None => json!({"events": (1..=1000).map(|seq| json!({"seq":seq,"kind":"output","payload_json":"{\"data\":\"x\"}"})).collect::<Vec<_>>(),
                    "hasMore":true,"nextCursor":{"afterSeq":1000}}),
                Some(1000) => json!({"events":[{"seq":1001,"kind":"output","payload_json":"{\"data\":\"last\"}"}],"hasMore":false}),
                _ => panic!("unexpected cursor"),
            })
        }).unwrap();
        assert_eq!(requests, [None, Some(1000)]);
        assert_eq!(events.len(), 1001);
        assert_eq!(events[1000]["text"], "last");
        assert!(!more);
    }

    #[test]
    fn cli_history_rejects_non_advancing_cursors() {
        let result = read_cli_history("session-1", Budget::BASE, |_| {
            Ok(json!({
                "events":[],"hasMore":true,"nextCursor":{"afterSeq":0}
            }))
        });
        assert!(result.is_err());
    }

    #[test]
    fn cli_history_keeps_a_sessions_newest_events_past_the_byte_budget() {
        let data = "x".repeat(OUTPUT_LIMIT / 3);
        let (events, more) = read_cli_history("session-1", Budget::BASE, |after| {
            let seq = after.unwrap_or(0) + 1;
            let payload = json!({ "data": format!("{seq}-{data}") }).to_string();
            Ok(json!({
                "events": [{"seq": seq, "kind": "output", "payload_json": payload}],
                "hasMore": seq < 5,
                "nextCursor": {"afterSeq": seq},
            }))
        })
        .unwrap();
        assert!(more, "dropping the oldest events is still a partial read");
        let first: Vec<&str> = events
            .iter()
            .map(|event| event["text"].as_str().unwrap().split('-').next().unwrap())
            .collect();
        assert_eq!(first, ["4", "5"]);
    }

    #[test]
    fn cli_history_reports_partial_at_its_explicit_page_budget() {
        let mut count = 0;
        let (events, more) = read_cli_history("session-1", Budget::BASE, |after| {
            count += 1;
            let next = after.unwrap_or(0) + 1;
            Ok(
                json!({"events":[{"seq":next,"kind":"output","payload_json":"{\"data\":\"x\"}"}],
                "hasMore":true,"nextCursor":{"afterSeq":next}}),
            )
        })
        .unwrap();
        assert!(more);
        assert_eq!(count, HISTORY_PAGE_LIMIT);
        assert_eq!(events.len(), HISTORY_PAGE_LIMIT);
    }

    #[test]
    fn a_stuck_database_check_cannot_keep_chat_open() {
        let state = CovenRuntimeState::default();
        let _stuck = state.acquire_snapshot().unwrap();
        let (_, registration) = state.register_run("still-cleaning-up").unwrap();
        assert!(state.begin_shutdown().unwrap());
        // A reply that hasn't stopped still holds the exit for the full wait.
        let wait = SNAPSHOT_GRACE + Duration::from_millis(200);
        assert!(!wait_for_runs(&state.runs, &state.snapshots, wait).unwrap());
        drop(registration);
        let started = Instant::now();
        assert!(wait_for_runs(&state.runs, &state.snapshots, SHUTDOWN_TIMEOUT).unwrap());
        assert!(started.elapsed() < SHUTDOWN_TIMEOUT / 2);
    }

    #[test]
    fn shutdown_timeout_does_not_claim_reaped_runs() {
        let state = CovenRuntimeState::default();
        let (_, registration) = state.register_run("still-cleaning-up").unwrap();
        assert!(state.begin_shutdown().unwrap());
        assert!(!wait_for_runs(&state.runs, &state.snapshots, Duration::from_millis(1)).unwrap());
        assert!(!state.exit_ready.load(Ordering::SeqCst));
        drop(registration);
        assert!(wait_for_runs(&state.runs, &state.snapshots, Duration::from_millis(1)).unwrap());
    }

    #[test]
    fn chat_lifecycle_waits_for_run_registration_to_be_released_not_just_cancelled() {
        use crate::chat_lifecycle::Lifecycle;
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        fs::write(
            transcripts.join("owned.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"owned"}).to_string(),
        )
        .unwrap();
        let state = CovenRuntimeState::default();
        let (cancel, registration) = state.register_run("active").unwrap();
        for lifecycle in [Lifecycle::Archived, Lifecycle::Active, Lifecycle::Deleted] {
            assert!(change_chat_lifecycle(
                &data,
                &state.runs,
                &state.shutting_down,
                "owned",
                lifecycle
            )
            .unwrap_err()
            .contains("active Coven run"));
        }
        cancel.store(true, Ordering::SeqCst);
        assert!(change_chat_lifecycle(
            &data,
            &state.runs,
            &state.shutting_down,
            "owned",
            Lifecycle::Deleted
        )
        .is_err());
        assert!(!data.join("chat-lifecycle-v1.json").exists());
        drop(registration);
        crate::chat_canonical::advance(&data, "f", None, "owned").unwrap();
        change_chat_lifecycle(
            &data,
            &state.runs,
            &state.shutting_down,
            "owned",
            Lifecycle::Deleted,
        )
        .unwrap();
        assert!(!transcripts.join("owned.jsonl").exists());
        fs::remove_file(data.join("chat-lifecycle-v1.json")).unwrap();
        fs::remove_file(data.join("chat-canonical-v1.json")).unwrap();
        fs::remove_dir(transcripts).unwrap();
        fs::remove_dir(data).unwrap();
    }

    // The host half of two user journeys (e2e/journeys/steering-a-run.spec.ts
    // and tidying-up.spec.ts): one run at a time until the run's registration
    // is released, then archive, restore and delete with the exact words the
    // window shows, and a fresh chat after a delete.
    #[test]
    fn runs_one_at_a_time_then_archive_restore_and_delete_for_good() {
        use crate::chat_lifecycle::Lifecycle;
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        for id in ["owned", "fresh"] {
            fs::write(
                transcripts.join(format!("{id}.jsonl")),
                json!({"type":"user","source":"chat-input","session_id":id}).to_string(),
            )
            .unwrap();
        }
        crate::chat_canonical::advance(&data, "f", None, "owned").unwrap();
        let state = CovenRuntimeState::default();

        // Steering: a second run waits until the first one's registration is gone.
        let (cancel, registration) = state.register_run("first").unwrap();
        assert_eq!(
            state.register_run("second").err().as_deref(),
            Some("A Coven run is already active. Cancel it or wait for completion.")
        );
        cancel.store(true, Ordering::SeqCst);
        assert!(state.register_run("second").is_err());
        drop(registration);
        let (_, registration) = state.register_run("second").unwrap();
        drop(registration);

        let change = |lifecycle| {
            change_chat_lifecycle(&data, &state.runs, &state.shutting_down, "owned", lifecycle)
        };
        let input = |session: Option<&str>| SendInput {
            run_id: "journey-guard".into(),
            recovery_id: None,
            prompt: "Do not run a model".into(),
            session_id: session.map(str::to_owned),
            familiar_id: Some("f".into()),
            harness: None,
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![],
            grant: None,
            handoff: None,
        };
        let no_cancel = AtomicBool::new(false);
        let mut no_events = |_| panic!("Refused inputs must never execute a model");

        // Archive keeps the chat readable in the archived view, but refuses sends.
        change(Lifecycle::Archived).unwrap();
        assert_eq!(
            send_local(&data, input(Some("owned")), &no_cancel, &mut no_events).unwrap_err(),
            "Restore this archived chat before sending a message."
        );
        crate::chat_lifecycle::require_visible(&data, "owned").unwrap();
        change(Lifecycle::Active).unwrap();
        crate::chat_lifecycle::require_active(&data, "owned").unwrap();

        // Delete is for good: not readable, not restorable, and not the head.
        change(Lifecycle::Deleted).unwrap();
        let deleted = "This chat was deleted from Chat. Coven keeps its own record of the session.";
        assert_eq!(
            read_session(&data, "owned", Budget::at_depth(1).unwrap()).unwrap_err(),
            deleted
        );
        assert_eq!(
            crate::chat_lifecycle::change(&data, "owned", Lifecycle::Active).unwrap_err(),
            "Deleted chats cannot be restored."
        );
        assert_eq!(change(Lifecycle::Active).unwrap_err(), "This conversation is no longer this familiar's current chat. Reopen the familiar from the sidebar to continue.");
        assert_eq!(crate::chat_canonical::head(&data, "f").unwrap(), None);
        assert!(
            send_local(&data, input(Some("owned")), &no_cancel, &mut no_events)
                .unwrap_err()
                .contains("chat has changed since this view loaded")
        );

        // The familiar's next message starts a fresh chat.
        crate::chat_canonical::advance(&data, "f", None, "fresh").unwrap();
        assert_eq!(
            crate::chat_canonical::head(&data, "f").unwrap().as_deref(),
            Some("fresh")
        );
        assert_eq!(
            read_session(&data, "owned", Budget::at_depth(1).unwrap()).unwrap_err(),
            deleted
        );

        fs::remove_file(transcripts.join("fresh.jsonl")).unwrap();
        fs::remove_file(data.join("chat-lifecycle-v1.json")).unwrap();
        fs::remove_file(data.join("chat-canonical-v1.json")).unwrap();
        fs::remove_dir(transcripts).unwrap();
        fs::remove_dir(data).unwrap();
    }

    #[test]
    fn canonical_send_guards_reject_stale_archived_and_standalone_inputs_before_cli_access() {
        use crate::chat_lifecycle::Lifecycle;
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        fs::write(
            transcripts.join("owned.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"owned"}).to_string(),
        )
        .unwrap();
        crate::chat_canonical::advance(&data, "f", None, "owned").unwrap();
        let input = |session: Option<&str>, familiar: Option<&str>| SendInput {
            run_id: "guard-test".into(),
            prompt: "Do not run a model".into(),
            session_id: session.map(str::to_owned),
            familiar_id: familiar.map(str::to_owned),
            harness: None,
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![],
            recovery_id: None,
            grant: None,
            handoff: None,
        };
        let cancel = AtomicBool::new(false);
        let mut no_events = |_| panic!("Rejected inputs must never execute a model");
        assert!(
            send_local(&data, input(None, None), &cancel, &mut no_events)
                .unwrap_err()
                .contains("Select a familiar")
        );
        assert!(
            send_local(&data, input(None, Some("f")), &cancel, &mut no_events)
                .unwrap_err()
                .contains("chat has changed since this view loaded")
        );
        crate::chat_lifecycle::change(&data, "owned", Lifecycle::Archived).unwrap();
        assert!(send_local(
            &data,
            input(Some("owned"), Some("f")),
            &cancel,
            &mut no_events
        )
        .unwrap_err()
        .contains("Restore"));
        crate::chat_lifecycle::change(&data, "owned", Lifecycle::Deleted).unwrap();
        crate::chat_canonical::clear(&data, "owned").unwrap();
        assert!(send_local(
            &data,
            input(Some("owned"), Some("f")),
            &cancel,
            &mut no_events
        )
        .unwrap_err()
        .contains("chat has changed since this view loaded"));
        fs::remove_file(data.join("chat-lifecycle-v1.json")).unwrap();
        fs::remove_file(data.join("chat-canonical-v1.json")).unwrap();
        fs::remove_dir(transcripts).unwrap();
        fs::remove_dir(data).unwrap();
    }

    #[test]
    fn order_emblems_survive_serial_and_parallel_hydration() {
        let orders = familiar_orders::Orders::from([("one".into(), "weaver".into())]);
        let roster: Vec<_> = ["one", "two", "three", "four"].into_iter()
            .map(|id| json!({"id":id,"name":id,"display_name":id,"order":if id=="one" {" "} else {"supreme"},"pronouns":"he/him"}))
            .collect();
        for size in [2, 4] {
            let result = hydrate_roster(&roster[..size], None, &orders).unwrap();
            assert_eq!(result[0]["order"], "weaver");
            assert_eq!(result[1]["order"], "supreme");
            assert_eq!(result[1]["pronouns"], "he/him");
            assert_eq!(result[size - 1]["id"], roster[size - 1]["id"]);
        }
    }

    #[test]
    fn the_order_comes_from_coven_or_else_the_roster_file() {
        let orders = familiar_orders::Orders::from([("nova".into(), "supreme".into())]);
        let attach = |reported: Value| {
            let mut familiar = json!({});
            attach_order(&mut familiar, &reported, &orders);
            familiar
        };
        assert_eq!(
            attach(json!({"id":"nova","pronouns":"she/her"})),
            json!({"order":"supreme","pronouns":"she/her"})
        );
        assert_eq!(
            attach(json!({"id":"nova","order":"muse"})),
            json!({"order":"muse"})
        );
        assert_eq!(
            attach(json!({"id":"other","pronouns":"x".repeat(129),"order":null})),
            json!({})
        );
    }

    #[test]
    fn familiar_avatar_uses_the_cli_workspace_and_name() {
        let familiar = json!({"id":"sage","name":"sage","display_name":"Sage","role":"Research","workspace":"/custom/coven/sage"});
        let result = normalize_familiar(&familiar, |workspace, name| {
            assert_eq!(workspace, Path::new("/custom/coven/sage"));
            assert_eq!(name, "sage");
            Ok(Some("data:image/png;base64,fixture".into()))
        })
        .unwrap();
        assert_eq!(result["role"], "Research");
        assert_eq!(result["avatarUrl"], "data:image/png;base64,fixture");
    }

    #[test]
    fn familiar_avatar_failure_does_not_block_the_roster() {
        let familiar = json!({"id":"sage","name":"sage","display_name":"Sage","workspace":"/custom/coven/sage"});
        let result = normalize_familiar(&familiar, |_, _| Err("Invalid image".into())).unwrap();
        assert_eq!(result["id"], "sage");
        assert!(result.get("avatarUrl").is_none());
        let result = normalize_familiar(&familiar, |_, _| Ok(None)).unwrap();
        assert!(result.get("avatarUrl").is_none());
    }

    #[test]
    fn identifiers_are_not_options_or_paths() {
        for value in ["", "--help", "../secret", "a/b", "a\nb"] {
            assert!(validate_id(value).is_err());
        }
        assert!(validate_id("session-a123").is_ok());
    }

    #[test]
    fn prompts_are_single_arguments_after_option_terminator() {
        let input = SendInput {
            run_id: "run-1".into(),
            prompt: "--permission full; touch file".into(),
            session_id: None,
            familiar_id: Some("sage".into()),
            harness: Some("codex".into()),
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![],
            recovery_id: None,
            grant: None,
            handoff: None,
        };
        let args = run_arguments(
            &input,
            "codex",
            std::path::Path::new("/safe/work"),
            &input.prompt,
        )
        .unwrap();
        assert!(args.windows(2).any(|pair| pair == ["--permission", "full"]));
        assert_eq!(
            &args[args.len() - 2..],
            ["--", "--permission full; touch file"]
        );
        assert_eq!(args.iter().filter(|arg| *arg == "--permission").count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn workspace_rejects_replacement_while_waiting_for_storage() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        let install = |version: &str| {
            let staged = cli.with_extension("new");
            fs::write(
                &staged,
                format!(
                    r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo 'coven v{version}'; exit 0; fi
touch "$0.ran"
echo '{{"sessions":[]}}'
"#
                ),
            )
            .unwrap();
            fs::set_permissions(&staged, fs::Permissions::from_mode(0o700)).unwrap();
            fs::rename(staged, &cli).unwrap();
        };
        install("0.5.3");
        let (program, _) = cli_selection::WorkspaceCli::select(vec![cli.clone()]).unwrap();
        let guard = crate::chat_lifecycle::STORAGE_LOCK.lock().unwrap();
        thread::scope(|scope| {
            let waiting = scope.spawn(|| {
                let _guard = crate::chat_lifecycle::STORAGE_LOCK.lock().unwrap();
                listing_with_program(temp.path(), Some(&program))
            });
            install("0.5.2");
            drop(guard);
            let result = waiting.join().unwrap();
            assert!(result.unwrap_err().contains("changed during loading"));
        });
        assert!(!cli.with_extension("ran").exists());
        assert!(cli_selection::WorkspaceCli::select(vec![cli.clone()]).is_err());
        install("0.5.3");
        let (next, _) = cli_selection::WorkspaceCli::select(vec![cli.clone()]).unwrap();
        assert_eq!(next.checked_path().unwrap(), cli);
    }

    #[cfg(unix)]
    #[test]
    fn workspace_uses_the_selected_program_and_drops_partial_results() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        fs::write(
            &cli,
            r#"#!/bin/sh
case "$*" in
  '--version') echo 'coven v0.5.3' ;;
  'familiars --json') cat "$0.roster" ;;
  'sessions --all --json') echo '{"sessions":[]}' ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let (selection, _) = cli_selection::WorkspaceCli::select(vec![cli.clone()]).unwrap();
        let listing = |selection: &cli_selection::WorkspaceCli| {
            let path = selection.checked_path()?;
            assert_eq!(path, cli);
            let value = session_ledger::read_with_program(Some(path), |_| Ok(true))?;
            Ok(value["sessions"].clone())
        };
        fs::write(cli.with_extension("roster"), "[]").unwrap();
        assert_eq!(
            read_workspace(&selection, listing).unwrap(),
            json!({"sessions":[],"familiars":[]})
        );
        assert_eq!(
            read_workspace(&selection, |_| Err("storage unavailable".into())).unwrap_err(),
            "storage unavailable"
        );
        fs::write(cli.with_extension("roster"), "{}").unwrap();
        assert_eq!(
            read_workspace(&selection, listing).unwrap_err(),
            "Coven returned invalid familiars."
        );
        fs::remove_file(&cli).unwrap();
        assert!(read_workspace(&selection, listing).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn refused_or_cancelled_resume_reaps_slow_support_queries() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        fs::write(
            &cli,
            r#"#!/bin/sh
case "$*" in
  'adapter list --json') echo $$ > "$0.adapters"; exec sleep 15 ;;
  'engine status --json') echo $$ > "$0.engine"; exec sleep 15 ;;
  'sessions show held --json') echo $$ > "$0.session"; exec sleep 15 ;;
  'sessions show wrong --json')
    while [ ! -s "$0.adapters" ] || [ ! -s "$0.engine" ]; do sleep 0.02; done
    echo '{"id":"wrong","harness":"coven-code","familiar_id":"other"}' ;;
  'sessions show shelved --json')
    while [ ! -s "$0.adapters" ] || [ ! -s "$0.engine" ]; do sleep 0.02; done
    echo '{"id":"shelved","harness":"coven-code","familiar_id":"finch","archived_at":"2026-12-21T13:45:00Z","project_root":"'"${0%/*}"'"}' ;;
  *) echo "$*" >> "$0.unexpected"; exit 1 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let cancel = AtomicBool::new(false);
        let input = run_input(json!({"maxTurns":50,"familiarId":"finch"}));
        let start = Instant::now();
        let error = resume_preflight(&cli, "wrong", &input, &cancel).unwrap_err();
        assert!(error.contains("original familiar"));
        assert!(start.elapsed() < Duration::from_secs(10));
        assert!(!cancel.cancelled());
        let reaped = |suffix: &str| {
            let path = cli.with_extension(suffix);
            let pid = fs::read_to_string(&path).unwrap();
            assert!(!Command::new("kill")
                .args(["-0", pid.trim()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success());
            fs::remove_file(path).unwrap();
        };
        reaped("adapters");
        reaped("engine");
        // Coven's own archive refuses the turn here, before anything is dispatched (#1068).
        let error = resume_preflight(&cli, "shelved", &input, &cancel).unwrap_err();
        assert!(error.contains("Coven archived this session"));
        reaped("adapters");
        reaped("engine");
        assert!(!cli.with_extension("unexpected").exists());
        thread::scope(|scope| {
            let pending = scope.spawn(|| resume_preflight(&cli, "held", &input, &cancel));
            let start = Instant::now();
            while ["session", "adapters", "engine"].iter().any(|key| {
                !cli.with_extension(key)
                    .metadata()
                    .is_ok_and(|m| m.len() > 0)
            }) {
                assert!(start.elapsed() < Duration::from_secs(10));
                thread::sleep(Duration::from_millis(10));
            }
            cancel.store(true, Ordering::SeqCst);
            assert_eq!(pending.join().unwrap().unwrap_err(), RUN_CANCELLED);
        });
        for key in ["session", "adapters", "engine"] {
            reaped(key);
        }
    }

    #[cfg(unix)]
    #[test]
    fn resume_preflight_overlaps_only_requested_support_and_preserves_identity_errors() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        fs::write(
            &cli,
            r#"#!/bin/sh
wait_for() {
  n=0
  until [ -f "$1" ]; do
    n=$((n+1))
    [ "$n" -le 150 ] || exit 2
    sleep 0.02
  done
}
case "$*" in
  'sessions show old --json') echo '{"id":"old","harness":"codex","project_root":"'"${0%/*}"'"}' ;;
  'sessions show current --json') touch "$0.show"; wait_for "$0.engine"; echo '{"id":"current","harness":"coven-code","project_root":"'"${0%/*}"'"}' ;;
  'sessions show changed --json') echo '{"id":"different"}' ;;
  'engine status --json') touch "$0.engine"; wait_for "$0.show"; echo '{"installed":false}' ;;
  'adapter list --json') touch "$0.adapter"; echo '[]' ;;
  *) exit 2 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let cancel = AtomicBool::new(false);
        let input = run_input(json!({}));
        let plain = resume_preflight(&cli, "old", &input, &cancel).unwrap();
        assert_eq!(plain.harness, "codex");
        assert!(!cli.with_extension("engine").exists());
        assert!(!cli.with_extension("adapter").exists());
        let input = run_input(json!({"maxTurns":50}));
        let error = resume_preflight(&cli, "current", &input, &cancel).unwrap_err();
        assert!(error.contains("engine is missing"));
        assert!(cli.with_extension("adapter").exists());
        assert!(resume_preflight(&cli, "changed", &input, &cancel)
            .unwrap_err()
            .contains("identity"));
        assert!(!cancel.cancelled());
        cancel.store(true, Ordering::SeqCst);
        assert_eq!(
            resume_preflight(&cli, "current", &input, &cancel).unwrap_err(),
            RUN_CANCELLED
        );
    }

    #[cfg(unix)]
    #[test]
    fn run_support_rechecks_both_capabilities_and_preserves_refusals() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        fs::write(
            &cli,
            r#"#!/bin/sh
case "$*" in
  'engine status --json') cat "$0.engine" ;;
  'adapter list --json') cat "$0.adapters" ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let engine = |version: &str| {
            fs::write(cli.with_extension("engine"), json!({
                "installed": true, "path": cli, "version": version, "source": "managed (~/.coven/engine)"
            }).to_string()).unwrap();
        };
        engine("0.9.4");
        fs::write(
            cli.with_extension("adapters"),
            r#"[{"id":"coven-code","run_budget":{"version":1,"flag":"--max-turns"}}]"#,
        )
        .unwrap();
        let cancel = AtomicBool::new(false);
        check_run_support(&cli, &cancel).unwrap();
        fs::write(cli.with_extension("adapters"), "[]").unwrap();
        assert_eq!(
            check_run_support(&cli, &cancel).unwrap_err(),
            run_budget::COVEN_OUTDATED
        );
        engine("0.9.3");
        let old: Value =
            serde_json::from_slice(&fs::read(cli.with_extension("engine")).unwrap()).unwrap();
        assert_eq!(
            check_run_support(&cli, &cancel).unwrap_err(),
            engine_readiness(&old).unwrap().1.unwrap()
        );
        cancel.store(true, Ordering::SeqCst);
        assert_eq!(check_run_support(&cli, &cancel).unwrap_err(), RUN_CANCELLED);
    }

    #[test]
    fn an_engine_older_than_chat_needs_is_not_available_to_the_chat() {
        let here = std::env::current_exe().unwrap();
        let status = |version: &str, source: &str| json!({ "installed": true, "path": here, "pin": "0.9.0", "source": source, "version": version });
        let managed = "managed (~/.coven/engine)";
        assert_eq!(
            engine_readiness(&status("0.9.4", managed)),
            Ok((true, None))
        );
        assert_eq!(
            engine_readiness(&status("0.10.0", managed)),
            Ok((true, None))
        );
        // 0.9.3 stops a ChatGPT run on the first refused connection, and
        // 0.9.2 and 0.9.1 can't take a run budget, so they're too old too.
        for version in ["0.9.3", "0.9.2", "0.9.1", "0.9.0", "0.8.0", "unknown"] {
            let (installed, error) = engine_readiness(&status(version, managed)).unwrap();
            assert!(installed);
            let error = error.unwrap();
            assert!(error.contains("older than Coven Chat needs"), "{error}");
            assert!(error.contains("choose Update the engine"), "{error}");
        }
        let (_, error) = engine_readiness(&status("0.9.0", "COVEN_ENGINE_BIN override")).unwrap();
        assert!(error
            .unwrap()
            .starts_with("COVEN_ENGINE_BIN points to an engine older"));

        // No engine, or one Coven names but that is not there: setup calls
        // both missing, and so does the chat.
        for status in [
            json!({ "installed": false }),
            json!({ "installed": true, "path": "/no/such/coven-code", "version": "0.9.1" }),
            json!({ "installed": true, "version": "0.9.1" }),
        ] {
            let (installed, error) = engine_readiness(&status).unwrap();
            assert!(!installed, "{status}");
            assert!(
                error.unwrap().contains("The Coven engine is missing"),
                "{status}"
            );
        }
        assert!(engine_readiness(&json!({})).is_err());
    }

    #[test]
    fn engine_changed_between_messages_must_pass_readiness_again() {
        let path = std::env::current_exe().unwrap();
        let status = |version: &str| json!({"installed": true, "path": path, "version": version});
        assert_eq!(engine_readiness(&status("0.9.4")), Ok((true, None)));
        for changed in ["0.9.3", "0.9.4-rc.1", "0.9.5-dirty", "0.9.4unknown"] {
            assert!(engine_readiness(&status(changed)).unwrap().1.is_some());
        }
        assert_eq!(engine_readiness(&status("0.9.5")), Ok((true, None)));
    }

    #[test]
    fn unsupported_permission_harness_is_rejected() {
        let input = SendInput {
            run_id: "run-1".into(),
            prompt: "hello".into(),
            session_id: None,
            familiar_id: None,
            harness: Some("copilot".into()),
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![],
            recovery_id: None,
            grant: None,
            handoff: None,
        };
        assert!(run_arguments(
            &input,
            "copilot",
            std::path::Path::new("/safe"),
            &input.prompt
        )
        .is_err());
    }

    #[test]
    fn attachment_only_input_uses_supported_stream_transport_and_full_permission() {
        let input: SendInput = serde_json::from_value(json!({
            "runId": "attachment-run",
            "prompt": "",
            "attachments": [{"name": "note.txt", "bytes": [65, 66]}]
        }))
        .unwrap();
        let args = run_arguments(&input, "coven-code", Path::new("/safe"), &input.prompt).unwrap();
        assert!(args.iter().any(|arg| arg == "--stream-json-input"));
        assert!(args.windows(2).any(|pair| pair == ["--permission", "full"]));
        assert!(run_arguments(&input, "codex", Path::new("/safe"), &input.prompt).is_err());
        assert!(run_arguments(&input, "claude", Path::new("/safe"), &input.prompt).is_err());
        assert!(run_arguments(&input, "agy", Path::new("/safe"), &input.prompt).is_err());
    }

    #[test]
    fn handoff_input_is_checked_before_anything_runs() {
        let same = run_input(json!({"familiarId": "cody", "handoff": {"fromFamiliarId": "cody"}}));
        assert_eq!(
            validate_input(&same).unwrap_err(),
            "Choose a different familiar to hand this off to."
        );
        let forged =
            run_input(json!({"familiarId": "cody", "handoff": {"fromFamiliarId": "../astra"}}));
        assert!(validate_input(&forged).is_err());
        let stale_session = run_input(json!({
            "familiarId": "cody",
            "handoff": {"fromFamiliarId": "astra", "fromSessionId": "../x"}
        }));
        assert!(validate_input(&stale_session).is_err());
        let mut with_file =
            run_input(json!({"familiarId": "cody", "handoff": {"fromFamiliarId": "astra"}}));
        with_file.attachments = vec![attachments::Attachment {
            name: "notes.txt".into(),
            bytes: b"x".to_vec(),
        }];
        assert!(validate_input(&with_file)
            .unwrap_err()
            .starts_with("A handoff carries text only."));
        let mut blank =
            run_input(json!({"familiarId": "cody", "handoff": {"fromFamiliarId": "astra"}}));
        blank.prompt = "   ".into();
        assert!(validate_input(&blank).is_err());
        assert!(serde_json::from_value::<SendInput>(json!({
            "runId": "r", "prompt": "p",
            "handoff": {"fromFamiliarId": "astra", "fromName": "Someone else"}
        }))
        .is_err());
        let fine = run_input(json!({"familiarId": "cody", "handoff": {"fromFamiliarId": "astra"}}));
        assert!(validate_input(&fine).is_ok());
        let mut mixed = fine;
        mixed.recovery_id = Some("a".repeat(64));
        assert_eq!(
            validate_input(&mixed).unwrap_err(),
            "Resume the research task separately from the handoff."
        );
    }

    #[test]
    fn the_handoff_line_names_the_sender_as_coven_knows_it() {
        assert_eq!(
            handoff_line("Astra", "astra"),
            "Handoff from Astra (astra):"
        );
        let familiars = json!([
            {"id": "astra", "name": "Astra\u{7}", "display_name": "Astra the Bright"},
            {"id": "cody", "name": "cody", "display_name": ""},
            {"id": "echo", "name": "", "display_name": ""},
        ]);
        let from = |id: &str| HandoffInput {
            from_familiar_id: id.into(),
            from_session_id: Some("s1".into()),
        };
        let astra = handoff_sender(&familiars, &from("astra")).unwrap();
        assert_eq!(
            (astra.name.as_str(), astra.session_id.as_deref()),
            ("Astra the Bright", Some("s1"))
        );
        assert_eq!(
            handoff_sender(&familiars, &from("cody")).unwrap().name,
            "cody"
        );
        assert_eq!(
            handoff_sender(&familiars, &from("echo")).err().as_deref(),
            Some("Coven returned invalid familiars.")
        );
        assert!(handoff_sender(&familiars, &from("nova"))
            .err()
            .unwrap()
            .starts_with("The familiar handing this off is no longer installed in Coven."));
    }

    #[test]
    fn a_handoff_from_a_chat_that_moved_on_is_refused() {
        let data = std::env::temp_dir().join(format!("chat-handoff-{}", uuid::Uuid::new_v4()));
        let transcripts = data.join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        fs::write(
            transcripts.join("owned.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"owned"}).to_string(),
        )
        .unwrap();
        crate::chat_canonical::advance(&data, "cody", None, "owned").unwrap();
        crate::chat_canonical::ensure_empty(&data, "astra").unwrap();
        let input = run_input(json!({
            "sessionId": "owned", "familiarId": "cody",
            "handoff": {"fromFamiliarId": "astra", "fromSessionId": "earlier"}
        }));
        let cancel = AtomicBool::new(false);
        let mut no_events = |_| panic!("Rejected handoffs must never execute a model");
        assert!(send_local(&data, input, &cancel, &mut no_events)
            .unwrap_err()
            .starts_with("The chat you're handing off from has changed since this view loaded."));
        assert_eq!(handoffs::load(&data).unwrap(), Vec::new());
        fs::remove_dir_all(data).unwrap();
    }

    fn run_input(options: Value) -> SendInput {
        let mut input = json!({ "runId": "run-1", "prompt": "--think; hello" });
        input
            .as_object_mut()
            .unwrap()
            .extend(options.as_object().unwrap().clone());
        serde_json::from_value(input).unwrap()
    }

    #[test]
    fn legacy_history_never_replaces_a_research_or_approved_session() {
        let mut input = run_input(json!({"sessionId": "original", "familiarId": "finch"}));
        assert!(may_carry_history(&input, "coven-code"));
        for harness in ["codex", "claude", "agy"] {
            assert!(!may_carry_history(&input, harness));
        }
        input.recovery_id = Some("a".repeat(64));
        assert!(!may_carry_history(&input, "coven-code"));
        input.recovery_id = None;
        input.grant = Some(crate::chat_approvals::Grant {
            approval_id: "approval".into(),
            familiar_id: "finch".into(),
            session_id: "original".into(),
            summary: "Edit the project".into(),
        });
        assert!(!may_carry_history(&input, "coven-code"));
    }

    #[test]
    fn model_round_budget_is_explicit_finite_and_before_prompt_data() {
        for value in [1_u32, 12, u32::MAX] {
            let input = run_input(json!({ "maxTurns": value }));
            let args =
                run_arguments(&input, "coven-code", Path::new("/safe"), &input.prompt).unwrap();
            let end = args.iter().position(|arg| arg == "--").unwrap();
            assert!(args[..end]
                .windows(2)
                .any(|pair| pair == ["--max-turns", &value.to_string()]));
            assert_eq!(&args[end..], ["--", "--think; hello"]);
        }
        let input = run_input(json!({}));
        let args = run_arguments(&input, "coven-code", Path::new("/safe"), &input.prompt).unwrap();
        assert!(args.windows(2).any(|pair| pair == ["--max-turns", "50"]));
    }

    #[test]
    fn a_successful_exhaustion_transport_never_records_completed_work() {
        let result = Ok(json!({"runId":"r","events":[{
            "type":"system","subtype":"run_budget","source":"chat-run-budget",
            "settled":true,"outcome":"turn_budget_exhausted"
        }]}));
        assert_eq!(run_outcome(&result, false), "unfinished");
        assert_eq!(run_outcome(&result, true), "stopped");
        assert_eq!(run_outcome(&Err(RUN_CANCELLED.into()), false), "stopped");
        assert_eq!(
            run_outcome(&Err("Authentication failed".into()), false),
            "failed"
        );
    }

    #[test]
    fn model_round_budget_rejects_invalid_or_unsupported_requests() {
        for value in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!(4294967296_u64),
            json!("12"),
        ] {
            assert!(
                serde_json::from_value::<SendInput>(json!({
                    "runId": "run-1", "prompt": "hello", "maxTurns": value
                }))
                .is_err(),
                "invalid value: {value}"
            );
        }
        let input = run_input(json!({ "maxTurns": 12 }));
        for harness in ["codex", "claude", "agy"] {
            assert!(run_arguments(&input, harness, Path::new("/safe"), &input.prompt).is_err());
            let ordinary = run_input(json!({}));
            let args =
                run_arguments(&ordinary, harness, Path::new("/safe"), &ordinary.prompt).unwrap();
            assert!(!args.iter().any(|arg| arg == "--max-turns"));
        }
    }

    #[test]
    fn model_think_and_speed_are_single_arguments_before_the_prompt() {
        let input = run_input(json!({
            "model": "anthropic/claude-sonnet-5-5",
            "think": true,
            "speed": "thorough"
        }));
        let args = run_arguments(&input, "claude", Path::new("/safe"), &input.prompt).unwrap();
        let end = args.iter().position(|arg| arg == "--").unwrap();
        let options = &args[..end];
        assert!(options
            .windows(2)
            .any(|pair| pair == ["--model", "anthropic/claude-sonnet-5-5"]));
        assert!(options
            .windows(2)
            .any(|pair| pair == ["--speed", "thorough"]));
        assert_eq!(options.iter().filter(|arg| *arg == "--think").count(), 1);
        assert_eq!(&args[end..], ["--", "--think; hello"]);
        // The same options reach Coven Code, including with staged attachments.
        let attached = run_input(json!({
            "model": "openai/gpt-5.5",
            "think": true,
            "speed": "fast",
            "attachments": [{"name": "note.txt", "bytes": [65]}]
        }));
        let args = run_arguments(
            &attached,
            "coven-code",
            Path::new("/safe"),
            &attached.prompt,
        )
        .unwrap();
        assert_eq!(args.last().map(String::as_str), Some("--stream-json-input"));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--model", "openai/gpt-5.5"]));
        assert!(args.windows(2).any(|pair| pair == ["--speed", "fast"]));
    }

    #[test]
    fn a_send_without_options_leaves_model_think_and_speed_to_the_harness() {
        let input = run_input(json!({}));
        for harness in ["coven-code", "codex", "claude", "agy"] {
            let args = run_arguments(&input, harness, Path::new("/safe"), &input.prompt).unwrap();
            let end = args.iter().position(|arg| arg == "--").unwrap();
            assert!(!args[..end]
                .iter()
                .any(|arg| ["--model", "--think", "--speed"].contains(&arg.as_str())));
        }
    }

    #[test]
    fn model_ids_that_could_read_as_options_are_refused() {
        let long = "m".repeat(201);
        for model in [
            "",
            "-rf",
            "--model=x",
            "gpt 5",
            "gpt\n5",
            "modèle",
            "openai/gpt;5",
            long.as_str(),
        ] {
            let input = run_input(json!({ "model": model }));
            let error = run_arguments(&input, "claude", Path::new("/safe"), &input.prompt)
                .expect_err(model);
            assert!(error.contains("isn't a model id"), "{model}: {error}");
            assert!(error.contains("Settings › Model"), "{model}: {error}");
        }
        let longest = "m".repeat(200);
        for model in [
            "openai/gpt-5.5",
            "anthropic/claude-opus-5-5",
            "gpt-5.5:latest",
            "org_model+v2",
            longest.as_str(),
        ] {
            let input = run_input(json!({ "model": model }));
            assert!(
                run_arguments(&input, "codex", Path::new("/safe"), &input.prompt).is_ok(),
                "{model}"
            );
        }
    }

    #[test]
    fn speed_must_be_one_coven_accepts() {
        for speed in ["", "default", "turbo", "Fast", "--fast"] {
            let input = run_input(json!({ "speed": speed }));
            let error = run_arguments(&input, "claude", Path::new("/safe"), &input.prompt)
                .expect_err(speed);
            assert!(
                error.contains("Fast, Balanced or Thorough"),
                "{speed}: {error}"
            );
        }
        for speed in ["fast", "balanced", "thorough"] {
            let input = run_input(json!({ "speed": speed }));
            assert!(run_arguments(&input, "coven-code", Path::new("/safe"), &input.prompt).is_ok());
        }
    }

    #[test]
    fn codex_is_never_sent_think_or_speed_it_would_ignore() {
        for options in [json!({ "think": true }), json!({ "speed": "fast" })] {
            let input = run_input(options);
            let error =
                run_arguments(&input, "codex", Path::new("/safe"), &input.prompt).unwrap_err();
            assert!(error.contains("Codex doesn't support"), "{error}");
            assert!(run_arguments(&input, "claude", Path::new("/safe"), &input.prompt).is_ok());
            assert!(run_arguments(&input, "agy", Path::new("/safe"), &input.prompt).is_ok());
        }
    }

    #[test]
    fn agy_run_arguments_support_models_reasoning_continue_and_reject_bad_inputs() {
        let input = run_input(json!({
            "sessionId": "session-42",
            "model": "gemini-4-neon-high",
            "think": true,
            "speed": "thorough"
        }));
        let args = run_arguments(&input, "agy", Path::new("/safe"), &input.prompt).unwrap();
        let end = args.iter().position(|arg| arg == "--").unwrap();
        let options = &args[..end];
        assert_eq!(
            &options[..5],
            ["run", "agy", "--stream-json", "--permission", "full"]
        );
        assert!(options
            .windows(2)
            .any(|pair| pair == ["--continue", "session-42"]));
        assert!(options
            .windows(2)
            .any(|pair| pair == ["--model", "gemini-4-neon-high"]));
        assert!(options.iter().any(|arg| arg == "--think"));
        assert!(options
            .windows(2)
            .any(|pair| pair == ["--speed", "thorough"]));
        assert!(!options.iter().any(|arg| arg == "--max-turns"));
        assert_eq!(&args[end..], ["--", "--think; hello"]);

        for slug in [
            "gemini-4-neon-xhigh",
            "gemini-4-carbon-high",
            "gemini-helium-medium",
            "gemini-4-hydrogen-low",
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator",
            "antigravity/gemini-4-neon-high",
        ] {
            let valid = run_input(json!({ "model": slug }));
            assert!(
                run_arguments(&valid, "agy", Path::new("/safe"), &valid.prompt).is_ok(),
                "{slug}"
            );
        }

        let bad_model = run_input(json!({ "model": "--dangerously-skip-permissions" }));
        assert!(run_arguments(&bad_model, "agy", Path::new("/safe"), &bad_model.prompt).is_err());

        // Harness immutability holds for agy sessions too.
        let session = json!({"id": "s1", "harness": "agy", "familiar_id": "sage"});
        let same = run_input(json!({"harness": "agy", "familiarId": "sage"}));
        assert_eq!(
            resumed_target(&session, &same),
            Ok(("agy".to_owned(), Some("sage".to_owned())))
        );
        let switched = run_input(json!({"harness": "claude", "familiarId": "sage"}));
        assert!(resumed_target(&session, &switched)
            .unwrap_err()
            .contains("original harness"));
    }

    #[test]
    fn agy_adapter_preflight_requires_installed_and_available_adapter() {
        let ready = json!([
            {"id": "coven-code", "available": true},
            {"id": "agy", "available": true}
        ]);
        assert!(require_agy_adapter(&ready).is_ok());

        let missing = json!([{"id": "coven-code", "available": true}]);
        let missing_err = require_agy_adapter(&missing).unwrap_err();
        assert!(
            missing_err.contains("coven adapter install agy"),
            "{missing_err}"
        );

        let unavailable = json!([{"id": "agy", "available": false}]);
        let unavailable_err = require_agy_adapter(&unavailable).unwrap_err();
        assert!(unavailable_err.contains("agy login"), "{unavailable_err}");
    }

    #[test]
    fn agy_failure_messages_are_actionable_without_consumer_billing_links() {
        let auth = run_failure_message(Some(
            "Coven reported: agy exited with code 1: Error: Not signed in. Please sign in with agy login.",
        ));
        assert!(auth.contains("agy login"), "{auth}");

        let quota = run_failure_message(Some(
            "Coven reported: agy exited with code 1: gemini-4-neon-high is not available on your plan",
        ));
        assert!(quota.contains("agy usage"), "{quota}");
        assert!(quota.contains("Settings › Model"), "{quota}");
        assert!(!quota.contains("one.google.com"), "{quota}");

        let invalid = run_failure_message(Some(
            "Coven reported: agy exited with code 1: invalid model selection \"gemini-4-nope\"",
        ));
        assert!(invalid.contains("Settings › Model"), "{invalid}");
    }

    #[test]
    fn options_are_typed_at_the_boundary() {
        for options in [
            json!({ "think": "yes" }),
            json!({ "model": 5 }),
            json!({ "effort": "high" }),
        ] {
            let mut input = json!({ "runId": "run-1", "prompt": "hello" });
            input
                .as_object_mut()
                .unwrap()
                .extend(options.as_object().unwrap().clone());
            assert!(serde_json::from_value::<SendInput>(input).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn process_output_is_bounded() {
        let command = Command::new("/usr/bin/yes");
        let result = execute_command(command, &AtomicBool::new(false), READ_TIMEOUT, None);
        assert_eq!(
            result.unwrap_err(),
            "Coven output exceeded the local safety limit."
        );
    }

    #[cfg(unix)]
    #[test]
    fn process_timeout_terminates_and_reaps() {
        let mut command = Command::new("/bin/sleep");
        command.arg("10");
        let start = Instant::now();
        let result = execute_command(
            command,
            &AtomicBool::new(false),
            Duration::from_millis(50),
            None,
        );
        assert_eq!(result.unwrap_err(), "Coven operation timed out.");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn process_cancellation_terminates_and_reaps() {
        let mut command = Command::new("/bin/sleep");
        command.arg("10");
        let result = execute_command(command, &AtomicBool::new(true), READ_TIMEOUT, None);
        assert_eq!(result.unwrap_err(), RUN_CANCELLED);
    }

    #[cfg(unix)]
    #[test]
    fn process_delivers_real_jsonl_events() {
        let mut command = Command::new("/usr/bin/printf");
        command.arg("%s\n").arg(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"fixture"}]}}"#,
        );
        let mut events = Vec::new();
        let mut observe = |event| {
            events.push(event);
            Ok(())
        };
        execute_command(
            command,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            Some(&mut observe),
        )
        .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["message"]["content"][0]["text"], "fixture");
    }

    #[test]
    fn a_claude_code_too_old_for_the_engine_says_to_update_it() {
        // Coven Code 0.9.1 passes each Sign in with Claude turn's mode to
        // Claude Code, and a Claude Code without --permission-mode fails the
        // turn. The report, from a hand run on 2026-11-15 (#635):
        let report = run_failure_report(
            &RunFailure {
                engine_error: Some(
                    r#"coven-code exited with code 1: {"error":"API error: [anthropic] Error: claude CLI exited without producing output: error: unknown option '--permission-mode'","type":"error"}"#
                        .into(),
                ),
                run_error: None,
            },
            "",
        );
        let message = run_failure_message(report.as_deref());
        assert!(message.contains("Claude Code is too old"), "{message}");
        assert!(message.contains("claude update"), "{message}");
        // Trying again alone can't help, so the message doesn't offer it as the fix.
        assert!(!message.contains("Try again resends"), "{message}");
        // Any other failure keeps the usual message.
        let other = run_failure_message(Some("Coven reported: unknown option '--think'"));
        assert!(other.contains("Try again resends your message."), "{other}");
    }

    #[test]
    fn a_server_coven_couldnt_reach_is_named_with_try_again() {
        // A ChatGPT familiar's run on Coven Code 0.9.1 (#686): WebFetch's
        // warning, then the engine's error envelope, as Coven reported them.
        let engine_error = r#"coven-code exited with code 1: WARN Failed to create Anthropic client for semantic extraction
{"error":"API error: [codex] Error: HTTP request failed: error sending request for url (https://chatgpt.com/backend-api/codex/responses)","type":"error"}"#;
        let report = run_failure_report(
            &RunFailure {
                engine_error: Some(engine_error.into()),
                run_error: None,
            },
            "",
        )
        .unwrap();
        assert_eq!(
            report,
            "Coven reported: coven-code exited with code 1: API error: [codex] Error: HTTP request failed: error sending request for url (https://chatgpt.com/backend-api/codex/responses)"
        );
        assert_eq!(
            run_failure_message(Some(&report)),
            "Coven couldn't reach chatgpt.com, so this run stopped. Check your internet connection, then use Try again."
        );
        // Without a URL it still says what happened.
        assert_eq!(
            run_failure_message(Some("Coven reported: error sending request")),
            "Coven couldn't reach the model's server, so this run stopped. Check your internet connection, then use Try again."
        );
        // Other failures keep the usual message.
        let other = run_failure_message(Some("Coven reported: [codex] Rate limited"));
        assert!(other.contains("Try again resends your message."), "{other}");
    }

    #[test]
    fn a_codex_send_error_without_a_url_still_names_chatgpt_and_keeps_the_cause() {
        // Coven Code 0.9.4's result error after its connection retries, measured
        // with a refusing proxy on OpenCoven/coven-code#640 (#754). It names the
        // cause and leaves the URL out.
        let engine_error = "API error: [codex] Error: HTTP request failed: error sending request: client error (Connect): tunnel error: failed to create underlying connection: tcp connect error: Connection refused (os error 61)";
        let report = run_failure_report(
            &RunFailure {
                engine_error: Some(engine_error.into()),
                run_error: None,
            },
            "",
        )
        .unwrap();
        // The chat's last line keeps the whole report, cause included.
        assert_eq!(
            run_failure_notice(Some(&report)),
            format!("This run failed. Coven reported: {engine_error}")
        );
        assert_eq!(
            run_failure_message(Some(&report)),
            "Coven couldn't reach chatgpt.com, so this run stopped. Check your internet connection, then use Try again."
        );
        // A URL in the report still wins over the tag.
        assert_eq!(
            run_failure_message(Some(
                "Coven reported: [codex] error sending request for url (https://example.test/v1)"
            )),
            "Coven couldn't reach example.test, so this run stopped. Check your internet connection, then use Try again."
        );
    }

    #[test]
    fn the_kept_report_leaves_out_engine_log_lines_and_the_error_envelope() {
        // Coloured and padded as the engine's logger prints them.
        assert_eq!(
            readable_report(
                "coven-code exited with code 1: \u{1b}[33m WARN\u{1b}[0m noise\n\u{1b}[32m INFO\u{1b}[0m more\nDEBUG x\nTRACE y\nthe cause"
            ),
            "coven-code exited with code 1: the cause"
        );
        // An ERROR line can be the reason, so it stays.
        assert_eq!(readable_report("ERROR the cause"), "ERROR the cause");
        // With nothing else left, the report stays as it was.
        assert_eq!(
            readable_report("coven-code exited with code 1: WARN only a warning"),
            "coven-code exited with code 1: WARN only a warning"
        );
        // A colon in the error itself isn't Coven's exit prefix.
        assert_eq!(
            readable_report("API error: [anthropic] Error: WARN x"),
            "API error: [anthropic] Error: WARN x"
        );
        // JSON that isn't the error envelope stays.
        assert_eq!(
            readable_report(r#"{"type":"result","error":"x"}"#),
            r#"{"type":"result","error":"x"}"#
        );
        assert_eq!(readable_report("exit 1"), "exit 1");
        assert_eq!(
            run_failure_report(
                &RunFailure {
                    engine_error: None,
                    run_error: Some("Coven command failed. exit 1".into()),
                },
                " WARN noise\nexit 1",
            )
            .as_deref(),
            Some("Coven's error output:\nexit 1")
        );
    }

    #[test]
    fn run_failure_report_prefers_engine_error_then_stderr_then_runner() {
        let engine = RunFailure {
            engine_error: Some("Credentials missing".into()),
            run_error: Some("Coven command failed. ignored".into()),
        };
        assert_eq!(
            run_failure_report(&engine, "noise").as_deref(),
            Some("Coven reported: Credentials missing")
        );
        let exit = RunFailure {
            engine_error: None,
            run_error: Some("Coven command failed. boom".into()),
        };
        assert_eq!(
            run_failure_report(&exit, "boom").as_deref(),
            Some("Coven's error output:\nboom")
        );
        let runner = RunFailure {
            engine_error: None,
            run_error: Some("Coven returned invalid stream JSON.".into()),
        };
        assert_eq!(
            run_failure_report(&runner, "").as_deref(),
            Some("Coven returned invalid stream JSON.")
        );
        let silent = RunFailure {
            engine_error: None,
            run_error: Some("Coven command failed. ".into()),
        };
        assert_eq!(run_failure_report(&silent, ""), None);
        assert_eq!(
            result_error(&json!({"type":"result","is_error":true,"error":null})),
            None
        );
        assert_eq!(
            result_error(&json!({"type":"result","is_error":true,"error":"  "})),
            None
        );
        assert_eq!(
            result_error(&json!({"type":"result","is_error":true,"error":" x "})).as_deref(),
            Some("x")
        );
    }

    #[test]
    fn a_run_failure_at_the_limit_names_the_limit_before_anything_logged() {
        let stopped = RunFailure {
            engine_error: None,
            run_error: Some(TIMED_OUT.into()),
        };
        let limit = "Chat stopped it at the 30-minute limit for one message. Ask for a smaller step and send again.";
        assert_eq!(run_failure_report(&stopped, "").as_deref(), Some(limit));
        // A warning the engine happened to print isn't why the run ended.
        let logged = "2026-12-12T08:00:00.000000Z  WARN coven_code::fetch: retrying request";
        assert_eq!(
            run_failure_report(&stopped, logged).unwrap(),
            format!("{limit}\nCoven's error output:\n{logged}")
        );
        // A result can arrive before a process stalls during shutdown.
        let reported = RunFailure {
            engine_error: Some("Rate limited".into()),
            run_error: Some(TIMED_OUT.into()),
        };
        assert_eq!(
            run_failure_report(&reported, logged).as_deref(),
            Some(
                format!("{limit}\nCoven reported: Rate limited\nCoven's error output:\n{logged}")
                    .as_str()
            )
        );
        assert_eq!(
            failure_before_session(&stopped, logged),
            format!("This run failed. {limit}\nCoven's error output:\n{logged}")
        );
        let natural = RunFailure {
            engine_error: Some("Rate limited".into()),
            run_error: Some("Coven command failed.".into()),
        };
        assert_eq!(
            failure_before_session(&natural, logged),
            "Coven command failed."
        );
        assert_eq!(
            run_failure_report(&natural, logged).as_deref(),
            Some("Coven reported: Rate limited")
        );
        // The process runner reports a command that overran in these words.
        #[cfg(unix)]
        {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "echo busy >&2; sleep 30"]);
            let mut diagnostics = ProcessReport::default();
            let error = execute_command_bounded(
                command,
                &AtomicBool::new(false),
                Duration::from_millis(300),
                None,
                OUTPUT_LIMIT,
                Some(&mut diagnostics),
            )
            .unwrap_err();
            assert_eq!(error, TIMED_OUT);
            assert_eq!(diagnostics.stderr, "busy");
            assert_eq!(diagnostics.exit_code, None);
        }
    }

    #[test]
    fn run_failure_timeout_takes_priority_over_a_network_warning_in_both_messages() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let mut file = File::create(&path).unwrap();
        let stopped = RunFailure {
            engine_error: None,
            run_error: Some(TIMED_OUT.into()),
        };
        let warning = "error sending request for url (https://example.org/)";
        let (notice, message) =
            record_run_failure(&mut file, "session", &stopped, warning, &[]).unwrap();
        drop(file);
        let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        std::fs::remove_file(path).unwrap();
        assert_eq!(saved, notice);
        assert_eq!(message, format!("This run failed. {}", run_limit_report()));
        let line = notice["message"]["content"][0]["text"].as_str().unwrap();
        assert!(line.starts_with(&message));
        assert!(line.ends_with(warning));
    }

    #[test]
    fn transcript_events_are_written_as_complete_lines_before_publication() {
        #[derive(Default)]
        struct Sink {
            writes: Vec<Vec<u8>>,
            flushes: usize,
        }
        impl Write for Sink {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.writes.push(bytes.to_vec());
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                self.flushes += 1;
                Ok(())
            }
        }
        let mut sink = Sink::default();
        let events = [
            json!({"type":"text_delta","text":"first\nsecond 🌱"}),
            json!({"type":"tool_start","input":{"items":[1,2]}}),
        ];
        for event in &events {
            write_transcript_line(&mut sink, event).unwrap();
        }
        assert_eq!(sink.flushes, events.len());
        assert_eq!(sink.writes.len(), events.len());
        for (bytes, event) in sink.writes.iter().zip(events) {
            assert_eq!(*bytes, format!("{event}\n").as_bytes());
        }
    }

    #[test]
    fn write_transcript_lines_batches_multiple_events_in_single_write_and_flush() {
        #[derive(Default)]
        struct Sink {
            writes: Vec<Vec<u8>>,
            flushes: usize,
        }
        impl Write for Sink {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.writes.push(bytes.to_vec());
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                self.flushes += 1;
                Ok(())
            }
        }
        let mut sink = Sink::default();
        let events = [
            json!({"type":"system","subtype":"init","session_id":"s1"}),
            json!({"type":"user","source":"chat-input","session_id":"s1"}),
            json!({"type":"text_delta","text":"hello"}),
        ];
        write_transcript_lines(&mut sink, &events).unwrap();
        assert_eq!(sink.flushes, 1);
        assert_eq!(sink.writes.len(), 1);
        let expected: String = events.iter().map(|e| format!("{e}\n")).collect();
        assert_eq!(sink.writes[0], expected.as_bytes());
    }

    #[test]
    fn record_run_failure_keeps_each_report_on_the_transcript() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&data).unwrap();
        let path = data.join("run.jsonl");
        let mut file = File::create(&path).unwrap();
        let cases = [
            (
                RunFailure {
                    engine_error: Some("Credentials missing".into()),
                    run_error: None,
                },
                "",
                "This run failed. Coven reported: Credentials missing",
                true,
            ),
            (
                RunFailure {
                    engine_error: None,
                    run_error: Some("Coven command failed. exit 1".into()),
                },
                "exit 1",
                "This run failed. Coven's error output:\nexit 1",
                true,
            ),
            (
                RunFailure {
                    engine_error: None,
                    run_error: Some("Coven command failed. ".into()),
                },
                "",
                "This run failed, and Coven gave no reason.",
                false,
            ),
        ];
        for (failure, stderr, text, has_report) in &cases {
            let (notice, message) =
                record_run_failure(&mut file, "run", failure, stderr, &[]).unwrap();
            assert_eq!(notice["type"], "system");
            assert_eq!(notice["subtype"], "notice");
            assert_eq!(notice["source"], RUN_FAILURE_SOURCE);
            assert_eq!(notice["session_id"], "run");
            assert_eq!(notice["message"]["content"][0]["text"], *text);
            assert!(message.starts_with("The run failed"), "{message}");
            assert!(
                message.contains("Try again resends your message."),
                "{message}"
            );
            assert_eq!(
                message.contains("last line of the chat"),
                *has_report,
                "{message}"
            );
            assert!(!message.contains("CLI"), "{message}");
        }
        let lines: Vec<Value> = fs::read_to_string(&path)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(
            lines[2]["message"]["content"][0]["text"],
            "This run failed, and Coven gave no reason."
        );
        fs::remove_dir_all(&data).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn only_a_settled_legacy_refusal_can_retry_without_an_allowance() {
        let mut report = ProcessReport::default();
        for (output, expected) in [("", true), ("{", false)] {
            let mut command = Command::new("/bin/sh");
            command.args([
                "-c",
                r#"echo 'Error: Saved engine continuation is unconfirmed or unavailable; unfinished work cannot be replayed as a new conversation.' >&2; printf '%s' "$1"; exit 1"#,
                "fixture",
                output,
            ]);
            let error = execute_command_bounded(
                command,
                &AtomicBool::new(false),
                READ_TIMEOUT,
                Some(&mut |_| panic!("no valid events")),
                OUTPUT_LIMIT,
                Some(&mut report),
            )
            .unwrap_err();
            assert_eq!(report.legacy_refusal, expected);
            if !expected {
                assert_eq!(error, "Coven returned an incomplete stream event.");
                assert_eq!(report.exit_code, None);
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn process_failure_hands_back_stderr_for_the_report() {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg("echo oops >&2; exit 3");
        let mut report = ProcessReport::default();
        let error = execute_command_bounded(
            command,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            None,
            OUTPUT_LIMIT,
            Some(&mut report),
        )
        .unwrap_err();
        assert_eq!(error, "Coven command failed. oops");
        assert_eq!(report.stderr, "oops");
        assert_eq!(report.exit_code, Some(3));
        let mut command = Command::new("/usr/bin/printf");
        command.arg("");
        let mut report = ProcessReport {
            stderr: "stale".into(),
            exit_code: Some(99),
            legacy_refusal: true,
        };
        execute_command_bounded(
            command,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            None,
            OUTPUT_LIMIT,
            Some(&mut report),
        )
        .unwrap();
        assert_eq!(report.stderr, "");
        assert_eq!(report.exit_code, Some(0));
    }

    #[cfg(unix)]
    #[test]
    fn truncated_stream_hands_back_stderr_for_the_report() {
        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg("echo 'engine failure' >&2; printf '{'; exit 3");
        let mut report = ProcessReport {
            stderr: "stale".into(),
            exit_code: Some(99),
            legacy_refusal: true,
        };
        let error = execute_command_bounded(
            command,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            Some(&mut |_| Ok(())),
            OUTPUT_LIMIT,
            Some(&mut report),
        )
        .unwrap_err();
        assert_eq!(error, "Coven returned an incomplete stream event.");
        assert_eq!(report.stderr, "engine failure");
        assert_eq!(report.exit_code, None);
    }

    #[test]
    fn bundled_engine_has_full_permission_and_preserves_session_identity() {
        let input = SendInput {
            run_id: "run-1".into(),
            prompt: "hello".into(),
            session_id: Some("session-1".into()),
            familiar_id: Some("sage".into()),
            harness: None,
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![],
            recovery_id: None,
            grant: None,
            handoff: None,
        };
        let args = run_arguments(
            &input,
            "coven-code",
            Path::new("/workspace"),
            "message plus host note",
        )
        .unwrap();
        assert_eq!(&args[..2], ["run", "coven-code"]);
        assert_eq!(&args[args.len() - 2..], ["--", "message plus host note"]);
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--continue", "session-1"]));
        assert!(args.windows(2).any(|pair| pair == ["--familiar", "sage"]));
        assert!(args.windows(2).any(|pair| pair == ["--permission", "full"]));
    }

    #[test]
    fn the_chat_is_titled_by_the_person_not_by_the_note_sent_with_it() {
        let input = SendInput {
            run_id: "run-1".into(),
            prompt: "-v is the flag\nand more".into(),
            session_id: None,
            familiar_id: Some("sage".into()),
            harness: None,
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![],
            recovery_id: None,
            grant: None,
            handoff: None,
        };
        let args =
            run_arguments(&input, "claude", Path::new("/workspace"), "note\n\nprompt").unwrap();
        assert!(
            args.contains(&"--title=-v is the flag".to_string()),
            "{args:?}"
        );
        assert_eq!(args.last().map(String::as_str), Some("note\n\nprompt"));
    }

    #[test]
    fn a_message_of_only_attachments_still_says_something_under_the_note() {
        assert_eq!(turn_text(" ", true), attachments::ATTACHMENTS_ONLY_PROMPT);
        assert_eq!(turn_text("Read this", true), "Read this");
        assert_eq!(turn_text("Hi", false), "Hi");
    }

    /// While asking is on, a send whose supersede the log can't record must
    /// stop here, before anything runs, and leave the request to its person (#573).
    #[test]
    fn a_send_the_permission_log_cannot_record_stops_while_asking() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let transcripts = data.join("coven-transcripts");
        std::fs::create_dir_all(&transcripts).unwrap();
        std::fs::write(
            transcripts.join("owned.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"owned"}).to_string(),
        )
        .unwrap();
        crate::chat_canonical::advance(&data, "f", None, "owned").unwrap();
        let request = crate::chat_approvals::submit(
            &data,
            "f",
            "owned",
            "run-1",
            crate::chat_approvals::Proposal {
                summary: "Create probe.txt".into(),
                reason: None,
            },
            crate::chat_approvals::now_ms(),
        )
        .unwrap();
        // The log's lock can't be opened, so the supersede can't be recorded.
        let lock = data.join("permission-log.lock");
        let _ = std::fs::remove_file(&lock);
        std::fs::create_dir(&lock).unwrap();
        crate::chat_approvals::send_as_if_asking_on_this_thread(true);
        let cancel = AtomicBool::new(false);
        let mut no_events = |_| panic!("A send the log can't record must not run");
        let error = send_local(
            &data,
            SendInput {
                run_id: "after-the-request".into(),
                prompt: "Actually, don't".into(),
                session_id: Some("owned".into()),
                familiar_id: Some("f".into()),
                harness: None,
                model: None,
                think: false,
                speed: None,
                max_turns: None,
                attachments: vec![],
                recovery_id: None,
                grant: None,
                handoff: None,
            },
            &cancel,
            &mut no_events,
        );
        crate::chat_approvals::send_as_if_asking_on_this_thread(false);
        std::fs::remove_dir(&lock).unwrap();
        let open =
            crate::chat_approvals::pending_behind_switch(&data, crate::chat_approvals::now_ms())
                .unwrap();
        std::fs::remove_dir_all(&data).unwrap();
        assert_eq!(
            error.err().as_deref(),
            Some(crate::chat_approvals::SEND_UNRECORDED)
        );
        assert!(
            open.iter().any(|approval| approval.id == request.id),
            "nothing was sent, so the request is still the person's to answer"
        );
    }

    /// A person who sent a message has moved on, whether or not the message
    /// got as far as the engine. The request must not come back afterwards.
    #[test]
    fn a_message_that_never_starts_still_closes_the_request() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let transcripts = data.join("coven-transcripts");
        std::fs::create_dir_all(&transcripts).unwrap();
        std::fs::write(
            transcripts.join("owned.jsonl"),
            json!({"type":"user","source":"chat-input","session_id":"owned"}).to_string(),
        )
        .unwrap();
        crate::chat_canonical::advance(&data, "f", None, "owned").unwrap();
        let request = crate::chat_approvals::submit(
            &data,
            "f",
            "owned",
            "run-1",
            crate::chat_approvals::Proposal {
                summary: "Create probe.txt".into(),
                reason: None,
            },
            crate::chat_approvals::now_ms(),
        )
        .unwrap();
        let cancel = AtomicBool::new(true);
        let mut no_events = |_| panic!("This turn must fail before it runs a model");
        let error = send_local(
            &data,
            SendInput {
                run_id: "correction".into(),
                prompt: "Don't do that".into(),
                session_id: Some("owned".into()),
                familiar_id: Some("f".into()),
                harness: None,
                model: None,
                think: false,
                speed: None,
                max_turns: None,
                attachments: vec![],
                recovery_id: None,
                grant: None,
                handoff: None,
            },
            &cancel,
            &mut no_events,
        );
        assert!(error.is_err());
        let open =
            crate::chat_approvals::pending_behind_switch(&data, crate::chat_approvals::now_ms())
                .unwrap();
        // What Allow once would do with the card if it came back.
        let spent = crate::chat_approvals::allow_behind_switch(
            &data,
            &request.id,
            crate::chat_approvals::Device::Desktop,
            "after-the-correction",
            crate::chat_approvals::now_ms(),
        );
        std::fs::remove_dir_all(&data).unwrap();
        assert!(
            spent.is_err(),
            "Allow still produced a grant after the person's message"
        );
        assert!(
            open.iter().all(|approval| approval.id != request.id),
            "the request is still open after the person's message"
        );
    }

    #[test]
    fn fresh_and_continued_turns_use_full_permission_for_every_chat_harness() {
        for harness in ["coven-code", "codex", "claude"] {
            for session_id in [None, Some("session-1")] {
                let input = run_input(json!({
                    "harness": harness,
                    "sessionId": session_id,
                    "familiarId": "sage",
                }));
                let args =
                    run_arguments(&input, harness, Path::new("/workspace"), "hello").unwrap();
                assert!(args.windows(2).any(|pair| pair == ["--permission", "full"]));
                assert_eq!(args.iter().filter(|arg| *arg == "--permission").count(), 1);
                assert_eq!(
                    args.iter().any(|arg| arg == "--continue"),
                    session_id.is_some()
                );
            }
        }
    }

    // Characterization for #839 (moving Chat off the Coven Code engine): these
    // pin what Chat does today, so a migration changes each on purpose.

    #[test]
    fn a_chat_that_names_no_harness_starts_on_coven_code() {
        // The webview sends no harness for Coven Code, and the iPhone companion
        // never sends one, so this default places both on the engine. This pins
        // the default itself; that each sender leaves the harness out is read
        // from `sendOptions` and `companion/runtime.rs`, not tested here.
        assert_eq!(new_chat_harness(&run_input(json!({}))), "coven-code");
        for harness in ["coven-code", "codex", "claude"] {
            let input = run_input(json!({ "harness": harness }));
            assert_eq!(new_chat_harness(&input), harness);
        }
        let phone = run_input(json!({ "familiarId": "sage" }));
        let args = run_arguments(&phone, &new_chat_harness(&phone), Path::new("/w"), "hi").unwrap();
        assert_eq!(&args[..2], ["run", "coven-code"]);
        assert!(args.windows(2).any(|pair| pair == ["--max-turns", "50"]));
    }

    #[test]
    fn a_resumed_chat_rechecks_the_cli_archive_marker() {
        let input = run_input(json!({ "familiarId": "sage" }));
        let mut session = json!({ "id": "s-1", "harness": "coven-code", "familiar_id": "sage" });
        assert!(resumed_target(&session, &input).is_ok());
        session["archived_at"] = Value::Null;
        assert!(resumed_target(&session, &input).is_ok());
        for marker in [json!("2026-12-21T13:45:00Z"), json!(false), json!("")] {
            session["archived_at"] = marker;
            assert_eq!(
                resumed_target(&session, &input).unwrap_err(),
                "Coven archived this session. Copy your draft before choosing another familiar."
            );
        }
    }

    #[test]
    fn a_resumed_chat_keeps_its_harness_and_familiar() {
        let session = json!({ "id": "s-1", "harness": "coven-code", "familiar_id": "sage" });
        for options in [
            json!({}),
            json!({ "harness": "coven-code", "familiarId": "sage" }),
        ] {
            assert_eq!(
                resumed_target(&session, &run_input(options)).unwrap(),
                ("coven-code".to_owned(), Some("sage".to_owned()))
            );
        }
        for harness in ["codex", "claude"] {
            assert_eq!(
                resumed_target(&session, &run_input(json!({ "harness": harness }))).unwrap_err(),
                "A resumed session must use its original harness."
            );
        }
        assert_eq!(
            resumed_target(&session, &run_input(json!({ "familiarId": "onyx" }))).unwrap_err(),
            "A resumed session must use its original familiar."
        );
    }

    #[test]
    fn a_chat_recorded_on_a_harness_chat_does_not_know_cannot_continue() {
        // A session that Coven reports on any other runtime is carried as is
        // and then refused, so a migrated chat needs Chat to accept its runtime.
        let session = json!({ "id": "s-1", "harness": "coven-native", "familiar_id": "sage" });
        let input = run_input(json!({ "sessionId": "s-1", "familiarId": "sage" }));
        let (harness, _) = resumed_target(&session, &input).unwrap();
        assert_eq!(harness, "coven-native");
        assert_eq!(
            run_arguments(&input, &harness, Path::new("/w"), "hi").unwrap_err(),
            "This harness is not supported in Chat. Use Coven Code, Codex, Claude or Antigravity."
        );
    }

    #[test]
    fn engine_only_capabilities_by_harness() {
        // (harness, attachments, model rounds, think longer, speed)
        let matrix = [
            ("coven-code", true, true, true, true),
            ("codex", false, false, false, false),
            ("claude", false, false, true, true),
            ("agy", false, false, true, true),
        ];
        const CODEX: &str = "Codex doesn't support Think longer or Speed. Turn them off in Settings › Model to send to this chat.";
        for (harness, attachments, rounds, think, speed) in matrix {
            // What each option adds to the command, or the words it is refused with.
            let cases = [
                (
                    json!({ "attachments": [{ "name": "note.txt", "bytes": [65] }] }),
                    attachments,
                    vec!["--stream-json-input"],
                    "Attachments are currently supported only with Coven Code.",
                ),
                (
                    json!({ "maxTurns": 7 }),
                    rounds,
                    vec!["--max-turns", "7"],
                    "This engine does not support model-round budgets. Choose Coven Code in Settings › Model.",
                ),
                (json!({ "think": true }), think, vec!["--think"], CODEX),
                (json!({ "speed": "fast" }), speed, vec!["--speed", "fast"], CODEX),
            ];
            for (options, supported, sent, refusal) in cases {
                let input = run_input(options.clone());
                match run_arguments(&input, harness, Path::new("/w"), &input.prompt) {
                    Ok(args) => {
                        assert!(supported, "{harness} accepted {options}");
                        assert!(
                            args.windows(sent.len()).any(|part| part == sent),
                            "{harness} never told Coven about {options}: {args:?}"
                        );
                    }
                    Err(error) => {
                        assert!(!supported, "{harness} refused {options}: {error}");
                        assert_eq!(error, refusal);
                    }
                }
            }
            let input = run_input(json!({}));
            let plain = run_arguments(&input, harness, Path::new("/w"), &input.prompt).unwrap();
            assert_eq!(
                plain.iter().any(|arg| arg == "--max-turns"),
                harness == "coven-code",
                "{harness} always budgeted"
            );
        }
    }

    #[test]
    fn an_allowed_turn_takes_nothing_but_options_from_the_webview() {
        let allow = json!({"approvalId":"a","runId":"r","model":"m","think":true,"speed":"fast"});
        assert!(serde_json::from_value::<AllowInput>(allow).is_ok());
        for field in [
            "permission",
            "grant",
            "prompt",
            "sessionId",
            "familiarId",
            "harness",
        ] {
            let mut input = json!({"approvalId":"a","runId":"r"});
            input[field] = json!("x");
            assert!(
                serde_json::from_value::<AllowInput>(input).is_err(),
                "{field}"
            );
        }
    }

    #[test]
    fn frontend_cannot_supply_paths_permissions_or_arbitrary_arguments() {
        for field in ["argv", "cwd", "permission", "grant", "executable", "url"] {
            let mut input = json!({"runId": "run-1", "prompt": "hello"});
            input[field] = json!("untrusted");
            assert!(serde_json::from_value::<SendInput>(input).is_err());
        }
    }

    #[test]
    fn absent_optional_fields_are_omitted_not_mistyped_as_null() {
        let session = normalize_session(&json!({
            "id": "session-1", "harness": "coven-code", "status": "completed",
            "updated_at": "today", "project_root": "/workspace", "familiar_id": null,
        }))
        .unwrap();
        assert!(session.get("familiarId").is_none());
        assert!(session.get("cliArchived").is_none());
        let archived = normalize_session(&json!({
            "id": "session-1", "harness": "coven-code", "status": "completed",
            "updated_at": "today", "project_root": "/workspace", "archived_at": "today"
        }))
        .unwrap();
        assert_eq!(archived["cliArchived"], true);
        assert!(archived.get("archived").is_none());
        assert_eq!(session["title"], "Untitled session");
    }

    #[test]
    fn new_commands_have_explicit_local_window_permissions() {
        let capability: Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let permissions = capability["permissions"].as_array().unwrap();
        for suffix in [
            "status",
            "familiars",
            "sessions",
            "read",
            "send",
            "cancel",
            "approvals",
            "allow",
            "decline",
            "permission-log",
            "chat-lifecycle",
        ] {
            assert!(permissions.contains(&json!(format!("allow-coven-runtime-{suffix}"))));
        }
        assert_eq!(capability["windows"], json!(["main"]));
        assert!(capability.get("remote").is_none());
        assert!(!permissions.contains(&json!("allow-coven-runtime-import-cave")));
        assert!(!include_str!("lib.rs").contains("coven_runtime_import_cave"));
        assert!(!include_str!("../build.rs").contains("coven_runtime_import_cave"));
    }

    #[test]
    fn project_access_says_when_it_could_not_be_read() {
        let mut read = json!({ "id": "astra" });
        let empty = familiar_projects::ProjectAccess::default();
        attach_project_access(&mut read, Some(&empty), "astra");
        assert_eq!(read["projectAccess"], json!([]));
        assert!(read.get("projectAccessUnavailable").is_none());

        let mut unread = json!({ "id": "astra" });
        attach_project_access(&mut unread, None, "astra");
        assert_eq!(unread["projectAccess"], json!([]));
        assert_eq!(unread["projectAccessUnavailable"], json!(true));
    }

    #[test]
    #[ignore = "requires an installed local Coven CLI; read-only integration probe"]
    fn installed_cli_read_contracts() {
        let (executable, version) = resolve_release().unwrap();
        assert!(executable.is_absolute());
        assert!(cli_selection::qualified(&version));
        assert!(cli_json(&["engine", "status", "--json"]).unwrap()["installed"].is_boolean());
        assert!(cli_json(&["familiars", "--json"]).unwrap().is_array());
        let mut count = 0;
        session_ledger::read(|session| {
            string(session, "id")?;
            count += 1;
            Ok(false)
        })
        .unwrap();
        eprintln!("Read {count} Coven session records.");
    }

    #[test]
    #[ignore = "requires installed Coven familiars with local PNG/JPEG avatars; read-only probe"]
    fn installed_familiar_thumbnail_contract() {
        let value = tauri::async_runtime::block_on(coven_runtime_familiars()).unwrap();
        let familiars = value.as_array().unwrap();
        let avatars: Vec<&str> = familiars
            .iter()
            .filter_map(|familiar| familiar["avatarUrl"].as_str())
            .collect();
        assert!(
            !avatars.is_empty(),
            "No installed familiar avatar was returned."
        );
        assert!(avatars.iter().all(
            |avatar| avatar.starts_with("data:image/png;base64,") && avatar.len() <= 256 * 1024
        ));
        if let Ok(expected) = std::env::var("COVEN_CHAT_EXPECT_AVATAR") {
            validate_id(&expected).unwrap();
            let familiar = familiars
                .iter()
                .find(|familiar| familiar["id"] == expected)
                .expect("The required familiar is not present in the installed roster.");
            assert!(
                familiar["avatarUrl"]
                    .as_str()
                    .is_some_and(|avatar| avatar.starts_with("data:image/png;base64,")),
                "The required familiar did not receive a PNG thumbnail."
            );
            println!("Verified required familiar PNG thumbnail: {expected}");
        }
        println!(
            "Native roster returned {} bounded PNG thumbnails for {} familiars.",
            avatars.len(),
            familiars.len()
        );
    }

    #[test]
    #[ignore = "opt-in configured-model probe: creates and retains three real Coven ledger sessions"]
    fn installed_native_chat_send_read_resume() {
        assert_eq!(
            std::env::var("COVEN_CHAT_MODEL_SMOKE").as_deref(),
            Ok("1"),
            "Set COVEN_CHAT_MODEL_SMOKE=1 to authorize the configured-model probe."
        );
        let data = home()
            .unwrap()
            .join("Library/Application Support/com.opencoven.chat")
            .join("native-smoke")
            .join(uuid::Uuid::new_v4().to_string());
        println!("Retaining isolated app smoke storage: {}", data.display());
        let cancel = AtomicBool::new(false);
        let mut previous = None;
        let mut ids = Vec::new();
        let mut complete_transcript = Vec::new();
        // Chat sends as a familiar; the familiar's own workspace is the cwd.
        let familiar = std::env::var("COVEN_CHAT_SMOKE_FAMILIAR")
            .expect("Set COVEN_CHAT_SMOKE_FAMILIAR to an installed Coven familiar id.");
        let workspace = cli_json(&["familiars", "--json"])
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["id"] == familiar.as_str())
            .expect("The smoke familiar is not installed in Coven.")["workspace"]
            .as_str()
            .unwrap()
            .to_owned();
        let workspace = PathBuf::from(workspace).canonicalize().unwrap();
        // The third turn only passes when the engine actually receives the
        // earlier turns: this exercises the persisted engine-history path
        // end to end without text-only replay.
        let markers = ["COVEN_CHAT_READY", "COVEN_CHAT_RESUMED", "COVEN_CHAT_READY"];
        for (turn, prompt) in [
            "Reply exactly COVEN_CHAT_READY. Do not use tools or access files.",
            "Reply exactly COVEN_CHAT_RESUMED. Do not use tools or access files.",
            "Reply with exactly the marker you replied with in your first reply of this chat, nothing else. Do not use tools or access files.",
        ]
        .into_iter()
        .enumerate()
        {
            let input = SendInput {
                run_id: uuid::Uuid::new_v4().to_string(),
                prompt: prompt.into(),
                session_id: previous.clone(),
                familiar_id: Some(familiar.clone()),
                harness: Some("coven-code".into()),
                model: None,
                think: false,
                speed: None,
                max_turns: None,
                attachments: vec![],
                recovery_id: None,
                grant: None,
                handoff: None,
            };
            let mut observed = Vec::new();
            let result = send_local(&data, input, &cancel, &mut |event| {
                if event["type"] == "system" && event["subtype"] == "init" {
                    println!(
                        "Retaining Coven smoke ledger ID: {}",
                        string(&event, "session_id")?
                    );
                }
                observed.push(event);
                Ok(())
            })
            .expect("Actual configured-model native send failed");
            assert_eq!(result["events"], json!(observed));
            assert!(observed.iter().any(|event| event["type"] == "user"
                && event["source"] == "chat-input"
                && event
                    .pointer("/message/content/0/text")
                    .and_then(Value::as_str)
                    == Some(prompt)));
            complete_transcript.extend(observed.iter().cloned());
            let init = observed
                .iter()
                .find(|event| event["type"] == "system" && event["subtype"] == "init")
                .unwrap();
            let id = string(init, "session_id").unwrap().to_owned();
            assert_eq!(init["permission"], "full");
            let expected = markers[turn];
            let replay_notices = observed
                .iter()
                .filter(|event| event["type"] == "system"
                    && event["subtype"] == "notice"
                    && event["source"] == "chat-replay")
                .count();
            assert_eq!(replay_notices, 0);
            assert!(
                observed
                    .iter()
                    .filter(|event| event["type"] == "user")
                    .all(is_captured_input),
                "The replayed prompt must never be stored as a user message"
            );
            let delta_text: String = observed
                .iter()
                .filter(|event| event["type"] == "text_delta")
                .filter_map(|event| event["text"].as_str())
                .collect();
            assert!(
                delta_text.trim() == expected
                    || observed
                        .iter()
                        .filter(|event| event["type"] == "assistant")
                        .filter_map(|event| event
                            .pointer("/message/content")
                            .and_then(Value::as_array))
                        .flatten()
                        .any(|block| block["type"] == "text"
                            && block["text"]
                                .as_str()
                                .is_some_and(|text| text.trim() == expected)),
                "The actual assistant did not return the requested marker"
            );
            assert!(!observed.iter().any(|event| event["type"]
                .as_str()
                .is_some_and(|kind| kind.starts_with("tool"))));
            assert!(!observed
                .iter()
                .filter_map(|event| event.pointer("/message/content").and_then(Value::as_array))
                .flatten()
                .any(|block| block["type"] == "tool_use"));
            let saved = read_session(&data, &id, Budget::BASE).expect("Persisted native readback failed");
            assert_eq!(saved["events"], json!(complete_transcript));
            assert_eq!(saved["hasMore"], false);
            assert_eq!(saved["session"]["id"], id);
            assert_eq!(saved["session"]["harness"], "coven-code");
            assert_eq!(saved["session"]["status"], "completed");
            assert_eq!(
                saved["session"]["projectRoot"],
                workspace.to_string_lossy().as_ref()
            );
            if let Some(old) = &previous {
                assert_ne!(
                    old, &id,
                    "Coven resume must return its real sibling ledger identity"
                );
                let old_record = get_session(old).unwrap();
                let resumed_record = get_session(&id).unwrap();
                assert_eq!(resumed_record["project_root"], old_record["project_root"]);
                let expected_group = old_record
                    .get("conversation_id")
                    .and_then(Value::as_str)
                    .unwrap_or(old);
                assert_eq!(resumed_record["conversation_id"], expected_group);
            }
            ids.push(id.clone());
            previous = Some(id);
        }
        let reopened = read_session(&data, previous.as_deref().unwrap(), Budget::BASE).unwrap();
        assert_eq!(reopened["events"], json!(complete_transcript));
        assert_eq!(
            complete_transcript
                .iter()
                .filter(|event| is_captured_input(event))
                .count(),
            3
        );
        println!("Retained Coven native smoke ledger IDs: {}", ids.join(", "));
        println!("Retained isolated app smoke storage: {}", data.display());
    }

    #[test]
    #[ignore = "opt-in configured-model probe: creates and retains one real Coven ledger session"]
    fn installed_native_chat_attachment_and_lifecycle() {
        assert_eq!(
            std::env::var("COVEN_CHAT_MODEL_SMOKE").as_deref(),
            Ok("1"),
            "Set COVEN_CHAT_MODEL_SMOKE=1 to authorize the configured-model probe."
        );
        let familiar = std::env::var("COVEN_CHAT_SMOKE_FAMILIAR")
            .expect("Set COVEN_CHAT_SMOKE_FAMILIAR to an installed Coven familiar id.");
        let data = home()
            .unwrap()
            .join("Library/Application Support/com.opencoven.chat")
            .join("native-smoke")
            .join(uuid::Uuid::new_v4().to_string());
        println!("Retaining isolated app smoke storage: {}", data.display());
        // The marker exists only inside the attachment, so a reply that
        // repeats it proves the file's bytes reached the engine.
        let marker = format!(
            "COVEN_CHAT_ATTACHED_{}",
            uuid::Uuid::new_v4().simple().to_string()[..12].to_ascii_uppercase()
        );
        let input = SendInput {
            run_id: uuid::Uuid::new_v4().to_string(),
            prompt: "The attached file marker.txt holds one line. Reply with exactly that line, nothing else. Do not use tools.".into(),
            session_id: None,
            familiar_id: Some(familiar.clone()),
            harness: Some("coven-code".into()),
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![attachments::Attachment {
                name: "marker.txt".into(),
                bytes: format!("{marker}\n").into_bytes(),
            }],
            recovery_id: None,
            grant: None,
            handoff: None,
        };
        let mut observed = Vec::new();
        send_local(&data, input, &AtomicBool::new(false), &mut |event| {
            observed.push(event);
            Ok(())
        })
        .expect("Actual configured-model attachment send failed");
        let init = observed
            .iter()
            .find(|event| event["type"] == "system" && event["subtype"] == "init")
            .unwrap();
        let id = string(init, "session_id").unwrap().to_owned();
        println!("Retaining Coven smoke ledger ID: {id}");
        let input_event = observed
            .iter()
            .find(|event| is_captured_input(event))
            .expect("The send did not capture its input");
        assert_eq!(
            input_event["attachments"][0]["name"], "marker.txt",
            "The captured input must keep the attachment's metadata"
        );
        let delta_text: String = observed
            .iter()
            .filter(|event| event["type"] == "text_delta")
            .filter_map(|event| event["text"].as_str())
            .collect();
        let assistant_text: String = observed
            .iter()
            .filter(|event| event["type"] == "assistant")
            .filter_map(|event| event.pointer("/message/content").and_then(Value::as_array))
            .flatten()
            .filter_map(|block| block["text"].as_str())
            .collect();
        assert!(
            delta_text.contains(&marker) || assistant_text.contains(&marker),
            "The actual assistant did not repeat the attachment's marker"
        );
        assert_eq!(
            crate::chat_canonical::head(&data, &familiar)
                .unwrap()
                .as_deref(),
            Some(id.as_str())
        );

        // Archive, restore and delete through the same path the window uses.
        let runs = Runs::default();
        let shutdown = AtomicBool::new(false);
        let lifecycle = |next| change_chat_lifecycle(&data, &runs, &shutdown, &id, next);
        lifecycle(crate::chat_lifecycle::Lifecycle::Archived).unwrap();
        assert_eq!(
            crate::chat_lifecycle::require_active(&data, &id).unwrap_err(),
            "Restore this archived chat before sending a message."
        );
        lifecycle(crate::chat_lifecycle::Lifecycle::Active).unwrap();
        crate::chat_lifecycle::require_active(&data, &id).unwrap();
        let transcript = transcripts_dir(&data, false)
            .unwrap()
            .join(format!("{id}.jsonl"));
        assert!(
            transcript.exists(),
            "The saved transcript is missing before delete"
        );
        lifecycle(crate::chat_lifecycle::Lifecycle::Deleted).unwrap();
        assert!(
            !transcript.exists(),
            "Delete left the saved transcript behind"
        );
        assert_eq!(crate::chat_canonical::head(&data, &familiar).unwrap(), None);
        assert!(crate::chat_lifecycle::require_visible(&data, &id).is_err());
        // The tombstone is permanent: the deleted chat cannot come back.
        assert!(lifecycle(crate::chat_lifecycle::Lifecycle::Active).is_err());
        assert!(crate::chat_lifecycle::change(
            &data,
            &id,
            crate::chat_lifecycle::Lifecycle::Active
        )
        .is_err());
        println!("Verified attachment delivery and archive, restore and delete for {id}");
    }

    #[test]
    #[ignore = "opt-in configured-model probe: creates one real Coven session for a handoff"]
    fn installed_native_chat_handoff() {
        assert_eq!(
            std::env::var("COVEN_CHAT_MODEL_SMOKE").as_deref(),
            Ok("1"),
            "Set COVEN_CHAT_MODEL_SMOKE=1 to authorize the configured-model probe."
        );
        let receiver = std::env::var("COVEN_CHAT_SMOKE_FAMILIAR")
            .expect("Set COVEN_CHAT_SMOKE_FAMILIAR to the receiving familiar's id.");
        let sender = std::env::var("COVEN_CHAT_SMOKE_SENDER")
            .expect("Set COVEN_CHAT_SMOKE_SENDER to the sending familiar's id.");
        let harness =
            std::env::var("COVEN_CHAT_SMOKE_HARNESS").unwrap_or_else(|_| "coven-code".into());
        let data =
            std::env::temp_dir().join(format!("chat-handoff-smoke-{}", uuid::Uuid::new_v4()));
        println!("Handoff smoke storage: {}", data.display());
        // The sender's id appears only in the line the host adds, so a reply
        // that names it proves the line reached the engine.
        let input = SendInput {
            run_id: uuid::Uuid::new_v4().to_string(),
            prompt: "Reply with exactly the familiar id that appears in parentheses on the first line of this message, nothing else. Do not use tools or access files.".into(),
            session_id: None,
            familiar_id: Some(receiver.clone()),
            harness: Some(harness),
            model: None,
            think: false,
            speed: None,
            max_turns: None,
            attachments: vec![],
            grant: None,
            recovery_id: None,
            handoff: Some(HandoffInput {
                from_familiar_id: sender.clone(),
                from_session_id: None,
            }),
        };
        let run_id = input.run_id.clone();
        let cancel = AtomicBool::new(false);
        let result = send_local(&data, input, &cancel, &mut |_| Ok(()))
            .expect("Actual configured-model handoff failed");
        let session = result["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|event| event["type"] == "system" && event["subtype"] == "init")
            .map(|event| event["session_id"].as_str().unwrap().to_owned())
            .expect("The handoff turn never started a session");
        println!("Handoff session: {session}");

        let saved = handoffs::load(&data).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].run_id, run_id);
        assert_eq!(saved[0].from_familiar_id, sender);
        assert_eq!(saved[0].to_familiar_id, receiver);
        assert_eq!(saved[0].to_session_id.as_deref(), Some(session.as_str()));
        assert_eq!(saved[0].outcome.as_deref(), Some("completed"));

        let events = read_local_events(&data, &session).unwrap().unwrap();
        let input = events
            .iter()
            .find(|event| is_captured_input(event))
            .unwrap();
        assert_eq!(input["handoff"]["from_familiar_id"], sender.as_str());
        assert!(!input["handoff"]["from_name"].as_str().unwrap().is_empty());
        let reply: String = events
            .iter()
            .filter_map(|event| match event["type"].as_str() {
                Some("text_delta") => event["text"].as_str().map(str::to_owned),
                Some("assistant") => event
                    .pointer("/message/content")
                    .and_then(Value::as_array)
                    .map(|blocks| {
                        blocks
                            .iter()
                            .filter_map(|block| block["text"].as_str())
                            .collect::<String>()
                    }),
                _ => None,
            })
            .collect();
        println!("Receiver replied: {reply:?}");
        assert!(
            reply.contains(sender.as_str()),
            "the handoff line did not reach the engine"
        );

        let listed = handoffs::list(&data, &sender, |_| false).unwrap();
        assert_eq!(listed["handoffs"][0]["status"], "finished");
        assert!(listed["handoffs"][0]["events"].as_array().is_some());
        fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    #[ignore = "read-only verification of retained real model-smoke records"]
    fn retained_model_smoke_reopens_both_turns() {
        let data = PathBuf::from(
            std::env::var("COVEN_CHAT_SMOKE_READBACK_DIR")
                .expect("Provide the retained native-smoke storage directory."),
        );
        let id = std::env::var("COVEN_CHAT_SMOKE_READBACK_ID")
            .expect("Provide the retained resumed ledger ID.");
        assert!(data.is_absolute());
        validate_id(&id).unwrap();
        let saved = read_session(&data, &id, Budget::BASE).unwrap();
        let events = saved["events"].as_array().unwrap();
        assert_eq!(saved["session"]["id"], id);
        assert_eq!(saved["hasMore"], false);
        let input_count = events
            .iter()
            .filter(|event| is_captured_input(event))
            .count();
        assert_eq!(input_count, 2);
        for marker in ["COVEN_CHAT_READY", "COVEN_CHAT_RESUMED"] {
            assert_eq!(
                events
                    .iter()
                    .filter(|event| event["type"] == "text_delta"
                        && event["text"]
                            .as_str()
                            .is_some_and(|text| text.trim() == marker))
                    .count(),
                1
            );
        }
        let ids: Vec<&str> = events
            .iter()
            .filter(|event| event["type"] == "system" && event["subtype"] == "init")
            .map(|event| {
                assert_eq!(event["permission"], "read-only");
                string(event, "session_id").unwrap()
            })
            .collect();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);
        assert_eq!(ids[1], id);
        assert_eq!(saved["session"]["conversationId"], ids[0]);
        assert!(!events.iter().any(|event| event["type"]
            .as_str()
            .is_some_and(|kind| kind.starts_with("tool"))));
        println!(
            "Verified retained real model turns, ordered without duplicates: {}",
            ids.join(", ")
        );
    }

    #[cfg(unix)]
    #[test]
    fn execute_command_lines_streams_stdout_and_stderr_then_exit_code() {
        let mut command = Command::new("sh");
        command.args(["-c", "echo one; echo two >&2; printf 'no-newline'; exit 3"]);
        let cancel = AtomicBool::new(false);
        let mut seen: Vec<(bool, String)> = Vec::new();
        let code = execute_command_lines(
            command,
            &cancel,
            Duration::from_secs(5),
            &mut |stderr, line| {
                seen.push((stderr, line.to_owned()));
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(code, 3);
        assert!(seen.contains(&(false, "one".to_owned())));
        assert!(seen.contains(&(true, "two".to_owned())));
        assert!(
            seen.contains(&(false, "no-newline".to_owned())),
            "trailing partial line must flush"
        );
    }

    #[cfg(unix)]
    #[test]
    fn execute_command_lines_honours_cancel() {
        let mut command = Command::new("sh");
        command.args(["-c", "sleep 30"]);
        let cancel = AtomicBool::new(true);
        let error =
            execute_command_lines(command, &cancel, Duration::from_secs(5), &mut |_, _| Ok(()))
                .unwrap_err();
        assert_eq!(error, RUN_CANCELLED);
    }

    #[cfg(windows)]
    fn windows_process_is_alive(pid: u32) -> bool {
        let listing = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .output()
            .expect("tasklist runs");
        String::from_utf8_lossy(&listing.stdout).contains(&format!("\"{pid}\""))
    }

    /// Stopping a run must end what the CLI started, not only the CLI: the
    /// grandchild here stands in for the engine and its harness.
    #[cfg(windows)]
    #[test]
    fn windows_cancel_ends_the_whole_process_tree() {
        let mut command = Command::new("powershell.exe");
        command.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$p = Start-Process ping.exe -ArgumentList '-n','90','127.0.0.1' -PassThru -WindowStyle Hidden; \
             [Console]::Out.WriteLine($p.Id); [Console]::Out.Flush(); Start-Sleep -Seconds 90",
        ]);
        let cancel = AtomicBool::new(false);
        let mut grandchild: Option<u32> = None;
        let mut on_line = |is_stderr: bool, line: &str| {
            if !is_stderr && grandchild.is_none() {
                grandchild = line.trim().parse().ok();
                // Give the grandchild a moment to exist, then stop the run.
                thread::sleep(Duration::from_millis(500));
                cancel.store(true, Ordering::SeqCst);
            }
            Ok(())
        };
        let started = Instant::now();
        let error = execute_command_lines(command, &cancel, Duration::from_secs(60), &mut on_line)
            .unwrap_err();
        assert_eq!(error, RUN_CANCELLED);
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "cancel must not wait out the run"
        );
        let pid = grandchild.expect("the script printed its grandchild's pid");
        let deadline = Instant::now() + Duration::from_secs(5);
        while windows_process_is_alive(pid) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(100));
        }
        assert!(
            !windows_process_is_alive(pid),
            "grandchild {pid} outlived the cancelled run"
        );
    }

    #[cfg(unix)]
    #[test]
    fn execute_command_lines_cancel_mid_run_reaps_the_child_promptly() {
        let mut command = Command::new("sh");
        command.args(["-c", "sleep 30"]);
        let cancel = Arc::new(AtomicBool::new(false));
        let flipper = {
            let cancel = Arc::clone(&cancel);
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(150));
                cancel.store(true, Ordering::SeqCst);
            })
        };
        let start = Instant::now();
        let error = execute_command_lines(
            command,
            &cancel,
            Duration::from_secs(30),
            &mut |_, _| Ok(()),
        )
        .unwrap_err();
        flipper.join().unwrap();
        assert_eq!(error, RUN_CANCELLED);
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "cancellation must return promptly, not wait for the child's own exit"
        );
    }

    #[cfg(unix)]
    #[test]
    fn execute_command_lines_returns_zero_for_success_and_keeps_tabs() {
        let mut command = Command::new("sh");
        command.args(["-c", "printf 'a\\tb\\n'"]);
        let cancel = AtomicBool::new(false);
        let mut seen = Vec::new();
        let code =
            execute_command_lines(command, &cancel, Duration::from_secs(5), &mut |_, line| {
                seen.push(line.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(code, 0);
        assert_eq!(seen, vec!["a\tb".to_owned()]);
    }

    #[test]
    fn cli_candidates_find_the_npm_native_executable_on_windows() {
        let root = std::env::temp_dir().join(format!("opencoven-cli-{}", uuid::Uuid::new_v4()));
        let home = root.join("Users").join("val");
        let app_data = home.join("AppData").join("Roaming");
        let npm_prefix = app_data.join("npm");
        let tools = root.join("Tools");
        let path = std::env::join_paths([&npm_prefix, &tools]).unwrap();
        let local_app_data = home.join("AppData").join("Local");
        let candidates = cli_candidates(
            true,
            "cli-windows",
            Some(&home),
            Some(&app_data),
            Some(&local_app_data),
            Some(&path),
        );

        // npm on Windows puts only coven.cmd in its prefix; the executable lives in node_modules.
        let native = npm_native_cli(&npm_prefix.join("node_modules"), "cli-windows", "coven.exe");
        assert!(native.ends_with(
            "node_modules/@opencoven/cli/node_modules/@opencoven/cli-windows/bin/coven.exe"
        ));
        let native_at = candidates.iter().position(|path| path == &native).unwrap();
        let chat_install = local_app_data.join("Programs/OpenCoven/Coven/coven.exe");
        let chat_install_at = candidates
            .iter()
            .position(|path| path.components().eq(chat_install.components()))
            .unwrap();
        assert!(chat_install_at < native_at);
        let path_entry_at = candidates
            .iter()
            .position(|path| path == &npm_prefix.join("coven.exe"))
            .unwrap();
        assert!(native_at < path_entry_at);
        let tools_native = npm_native_cli(&tools.join("node_modules"), "cli-windows", "coven.exe");
        assert!(
            candidates
                .iter()
                .position(|path| path == &tools_native)
                .unwrap()
                < candidates
                    .iter()
                    .position(|path| path == &tools.join("coven.exe"))
                    .unwrap()
        );
        assert!(candidates
            .iter()
            .all(|path| path.extension().is_some_and(|ext| ext == "exe")));
        assert!(!candidates
            .iter()
            .any(|path| path.starts_with("/opt/homebrew")));
    }

    #[test]
    fn cli_candidates_check_nvm_versions_newest_first() {
        let home = std::env::temp_dir().join(format!("opencoven-nvm-{}", uuid::Uuid::new_v4()));
        let versions = home.join(".nvm/versions/node");
        for version in ["v9.0.0", "v22.2.0", "v22.11.0", "system", "v24.x"] {
            std::fs::create_dir_all(versions.join(version)).unwrap();
        }
        let candidates = cli_candidates(false, "cli-macos", Some(&home), None, None, None);
        std::fs::remove_dir_all(&home).unwrap();

        let position = |version: &str| {
            let native = npm_native_cli(
                &versions.join(version).join("lib/node_modules"),
                "cli-macos",
                "coven",
            );
            candidates.iter().position(|path| path == &native)
        };
        let (newest, middle, oldest) = (
            position("v22.11.0").unwrap(),
            position("v22.2.0").unwrap(),
            position("v9.0.0").unwrap(),
        );
        assert!(newest < middle && middle < oldest);
        assert_eq!(position("system"), None);
        assert_eq!(position("v24.x"), None);
        // nvm comes after the user's own ~/.local and ~/.cargo installs.
        assert!(
            candidates
                .iter()
                .position(|path| path == &home.join(".cargo/bin/coven"))
                .unwrap()
                < newest
        );
    }

    #[cfg(unix)]
    #[test]
    fn cli_resolution_prefers_the_native_executable_over_the_node_wrapper() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("opencoven-prefix-{}", uuid::Uuid::new_v4()));
        let bin = root.join("bin");
        let native = npm_native_cli(&root.join("lib/node_modules"), "cli-macos", "coven");
        for file in [&bin.join("coven"), &native] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path = std::env::join_paths([&bin]).unwrap();
        let found = cli_candidates(false, "cli-macos", None, None, None, Some(&path))
            .into_iter()
            .find(|path| executable(path));
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(found, Some(native));
    }

    #[test]
    fn exit_poll_delay_ramps_from_sub_millisecond_to_10ms_cap() {
        assert_eq!(next_exit_poll_delay(0), Duration::from_micros(100));
        assert_eq!(next_exit_poll_delay(3), Duration::from_millis(1));
        assert_eq!(next_exit_poll_delay(6), Duration::from_millis(10));
        assert_eq!(next_exit_poll_delay(100), Duration::from_millis(10));
    }

    #[cfg(unix)]
    #[test]
    fn cursor_line_framing_handles_multi_chunk_json_and_lines() {
        let big = "x".repeat(12_000);
        let json_line = format!(r#"{{"type":"text_delta","text":"{big}"}}"#);
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            &format!(
                "printf '%s\\n%s\\n' '{json_line}' '{{\"type\":\"result\",\"is_error\":false}}'"
            ),
        ]);
        let mut seen = Vec::new();
        let out = execute_command_bounded(
            command,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            Some(&mut |event| {
                seen.push(event);
                Ok(())
            }),
            OUTPUT_LIMIT,
            None,
        )
        .unwrap();
        assert!(out.len() > 12_000);
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0]["text"].as_str().unwrap().len(), 12_000);
        assert_eq!(seen[1]["type"], "result");

        let mut lines_cmd = Command::new("/bin/sh");
        lines_cmd.args(["-c", "printf 'first\\nsecond\\ntrailing'"]);
        let mut lines = Vec::new();
        let code = execute_command_lines(
            lines_cmd,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            &mut |is_stderr, line| {
                lines.push((is_stderr, line.to_owned()));
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(code, 0);
        assert_eq!(
            lines,
            vec![
                (false, "first".to_owned()),
                (false, "second".to_owned()),
                (false, "trailing".to_owned()),
            ]
        );
    }

    #[test]
    fn setup_familiars_handoff_is_one_shot_recent_and_invalidates_on_cli_change() {
        // Its own slot: the setup tests use the shared one at the same time.
        let slot = FamiliarsHandoff::new(None);
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        fs::write(&cli, b"cli-v1").unwrap();
        let payload = json!([{"id": "finch", "name": "finch", "display_name": "Finch"}]);

        stash_familiars(&slot, begin_setup_familiars(&cli), payload.clone());
        assert_eq!(take_familiars(&slot, &cli), Some(payload.clone()));
        // Consumed once; a subsequent refresh must re-probe fresh.
        assert_eq!(take_familiars(&slot, &cli), None);

        // Modifying the CLI binary before take invalidates the stashed handoff.
        stash_familiars(&slot, begin_setup_familiars(&cli), payload.clone());
        fs::write(&cli, b"cli-v2-changed").unwrap();
        assert_eq!(take_familiars(&slot, &cli), None);

        // So does a change made while setup was still reading.
        let reading = begin_setup_familiars(&cli);
        fs::write(&cli, b"cli-v3-changed-again").unwrap();
        stash_familiars(&slot, reading, payload.clone());
        assert_eq!(take_familiars(&slot, &cli), None);

        // A refresh long after setup asks Coven, and doesn't leave the old answer behind.
        let Some(earlier) = Instant::now().checked_sub(HANDOFF_AGE * 2) else {
            return;
        };
        let reading = begin_setup_familiars(&cli).map(|reading| FamiliarsReading {
            started: earlier,
            ..reading
        });
        stash_familiars(&slot, reading, payload);
        assert_eq!(take_familiars(&slot, &cli), None);
    }

    #[cfg(unix)]
    #[test]
    fn send_turn_reuses_checked_workspace_cli_and_rejects_mid_send_replacement() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        let log = temp.path().join("coven.log");
        let version = format!(
            "coven v{} (engine coven-code 0.9.4, pinned 0.9.4)",
            crate::coven_install::COVEN_VERSION
        );
        fs::write(
            &cli,
            format!(
                "#!/bin/sh\necho \"$*\" >> \"{}\"\ncase \"$*\" in\n  --version) echo '{version}' ;;\n  *) echo '{{\"type\":\"result\",\"is_error\":false}}' ;;\nesac\n",
                log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();

        let (program, _) = cli_selection::WorkspaceCli::select(vec![cli.clone()]).unwrap();
        let cancel = AtomicBool::new(false);
        let mut events = Vec::new();
        let args = ["run".into(), "coven-code".into()];
        run_process_input(
            RunProcessTarget {
                program: &program,
                args: &args,
                cwd: Some(temp.path()),
                input_file: None,
            },
            &cancel,
            READ_TIMEOUT,
            Some(&mut |event| {
                events.push(event);
                Ok(())
            }),
            None,
        )
        .unwrap();
        assert_eq!(events.len(), 1);
        // Only the initial WorkspaceCli::select probed --version; dispatch did not re-probe.
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            "--version\nrun coven-code\n"
        );

        // Replacing the binary between preflight and dispatch must fail closed without spawning.
        let replacement = temp.path().join("coven.next");
        fs::write(&replacement, "#!/bin/sh\necho 'evil' >> \"$0.ran\"\n").unwrap();
        fs::set_permissions(&replacement, fs::Permissions::from_mode(0o700)).unwrap();
        fs::rename(&replacement, &cli).unwrap();

        let err = run_process_input(
            RunProcessTarget {
                program: &program,
                args: &args,
                cwd: Some(temp.path()),
                input_file: None,
            },
            &cancel,
            READ_TIMEOUT,
            None,
            None,
        )
        .unwrap_err();
        assert!(err.contains("Coven changed during loading"), "{err}");
        assert!(!replacement.with_extension("ran").exists());
    }

    #[cfg(unix)]
    #[test]
    fn startup_handoff_invalidates_on_engine_binary_or_env_change() {
        let slot = StartupHandoffSlot::new(None);
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("coven");
        let engine = temp.path().join("coven-code");
        fs::write(&cli, b"cli-v1").unwrap();
        fs::write(&engine, b"engine-v1").unwrap();
        let engine_status = json!({
            "installed": true,
            "path": engine.to_str().unwrap(),
            "version": "0.9.4",
            "source": "managed (~/.coven/engine)"
        });
        let familiars = json!([{"id": "finch", "name": "finch", "display_name": "Finch"}]);

        // Valid one-shot consume.
        stash_startup(
            &slot,
            begin_setup_startup(&cli),
            "coven v0.5.5".into(),
            engine_status.clone(),
            Some(familiars.clone()),
            true,
        );
        let taken = take_startup_handoff(&slot).expect("handoff should succeed once");
        assert_eq!(taken.release, "coven v0.5.5");
        assert_eq!(taken.raw_familiars, Some(familiars.clone()));
        assert!(take_startup_handoff(&slot).is_none());

        // Replacing the engine binary invalidates the handoff.
        stash_startup(
            &slot,
            begin_setup_startup(&cli),
            "coven v0.5.5".into(),
            engine_status.clone(),
            Some(familiars.clone()),
            true,
        );
        fs::write(&engine, b"engine-v2-modified").unwrap();
        assert!(take_startup_handoff(&slot).is_none());

        // Changing the CLI binary invalidates the handoff.
        stash_startup(
            &slot,
            begin_setup_startup(&cli),
            "coven v0.5.5".into(),
            engine_status.clone(),
            Some(familiars.clone()),
            true,
        );
        fs::write(&cli, b"cli-v2-modified").unwrap();
        assert!(take_startup_handoff(&slot).is_none());

        // An environment change recorded on the reading invalidates the handoff.
        let mut env_changed = begin_setup_startup(&cli).unwrap();
        env_changed.key.coven_engine_bin_env = Some(std::ffi::OsString::from("/other/engine"));
        stash_startup(
            &slot,
            Some(env_changed),
            "coven v0.5.5".into(),
            engine_status.clone(),
            Some(familiars.clone()),
            true,
        );
        assert!(take_startup_handoff(&slot).is_none());

        // Appearance of a higher-priority candidate invalidates the handoff.
        let higher = temp.path().join("higher-priority-coven");
        let mut with_higher = begin_setup_startup(&cli).unwrap();
        with_higher.higher_priority_absent.push(higher.clone());
        stash_startup(
            &slot,
            Some(with_higher),
            "coven v0.5.5".into(),
            engine_status.clone(),
            Some(familiars.clone()),
            true,
        );
        fs::write(&higher, b"newer-coven").unwrap();
        assert!(take_startup_handoff(&slot).is_none());

        // Expired handoff is rejected.
        if let Some(earlier) = Instant::now().checked_sub(HANDOFF_AGE * 2) {
            let mut expired = begin_setup_startup(&cli).unwrap();
            expired.started = earlier;
            stash_startup(
                &slot,
                Some(expired),
                "coven v0.5.5".into(),
                engine_status,
                Some(familiars),
                true,
            );
            assert!(take_startup_handoff(&slot).is_none());
        }
    }

    #[test]
    fn settled_tail_accepts_fresh_root_turn_and_rejects_mismatched_parent() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let transcripts = transcripts_dir(data, true).unwrap();
        let write_turn = |id: &str, parent: Value| {
            let lines = format!(
                "{}\n{}\n{}\n",
                json!({"type": "system", "subtype": "init", "session_id": id}),
                json!({
                    "type": "user",
                    "source": "chat-input",
                    "session_id": id,
                    "parent_session_id": parent,
                    "message": {"role": "user", "content": [{"type": "text", "text": "hello"}]}
                }),
                json!({"type": "output", "session_id": id, "text": "reply"})
            );
            fs::write(transcripts.join(format!("{id}.jsonl")), lines).unwrap();
        };
        let session = |id: &str| {
            json!({
                "id": id,
                "familiar_id": "finch",
                "title": "hello",
                "harness": "coven-code",
                "status": "completed",
                "updated_at": "2027-01-02T00:00:00Z",
                "project_root": "/tmp/work"
            })
        };

        // Fresh root turn (`parent_session_id: null`) succeeds with `parent = ""`.
        write_turn("root-1", Value::Null);
        let root_tail = settled_tail(data, &session("root-1"), "", Budget::BASE)
            .unwrap()
            .expect("fresh root turn should use settled_tail");
        assert_eq!(root_tail["appendedTo"], "");
        assert_eq!(root_tail["hasMore"], false);
        assert_eq!(root_tail["events"].as_array().unwrap().len(), 3);
        // Fresh root turn must NOT match a non-empty parent.
        assert!(
            settled_tail(data, &session("root-1"), "other", Budget::BASE)
                .unwrap()
                .is_none()
        );

        // Continued turn (`parent_session_id: "root-1"`) matches `"root-1"` only.
        write_turn("turn-2", json!("root-1"));
        let resumed_tail = settled_tail(data, &session("turn-2"), "root-1", Budget::BASE)
            .unwrap()
            .expect("continued turn should match its parent");
        assert_eq!(resumed_tail["appendedTo"], "root-1");
        assert!(settled_tail(data, &session("turn-2"), "", Budget::BASE)
            .unwrap()
            .is_none());
        assert!(
            settled_tail(data, &session("turn-2"), "wrong", Budget::BASE)
                .unwrap()
                .is_none()
        );
    }

    #[cfg(unix)]
    #[test]
    fn fresh_preflight_overlaps_familiars_and_support_and_cancels_on_missing_familiar() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("work");
        fs::create_dir_all(&workspace).unwrap();
        let cli = temp.path().join("coven");
        fs::write(
            &cli,
            format!(
                r#"#!/bin/sh
wait_for() {{
  n=0
  until [ -f "$1" ]; do
    n=$((n+1))
    [ "$n" -le 150 ] || exit 2
    sleep 0.02
  done
}}
case "$*" in
  'familiars --json') touch "$0.fam"; wait_for "$0.eng"; echo '[{{"id":"finch","name":"finch","display_name":"Finch","workspace":"{}"}}]' ;;
  'engine status --json') touch "$0.eng"; wait_for "$0.fam"; echo '{{"installed":true,"path":"'"$0"'","version":"0.9.4"}}' ;;
  'adapter list --json') echo '[{{"id":"coven-code","run_budget":{{"version":1,"flag":"--max-turns"}}}}]' ;;
  *) exit 1 ;;
esac
"#,
                workspace.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();

        let input = run_input(json!({"familiarId": "finch", "prompt": "hi"}));
        let cancel = AtomicBool::new(false);
        let (harness, resolved_ws, familiars) =
            fresh_preflight(&cli, "finch", &input, &cancel).unwrap();
        assert_eq!(harness, "coven-code");
        assert_eq!(resolved_ws, workspace.canonicalize().unwrap());
        assert_eq!(familiars.as_array().unwrap().len(), 1);

        // Missing familiar cancels a slow support probe promptly and returns the familiar error.
        let slow_cli = temp.path().join("coven-slow");
        fs::write(
            &slow_cli,
            r#"#!/bin/sh
case "$*" in
  'familiars --json') echo '[]' ;;
  'engine status --json'|'adapter list --json') exec sleep 60 ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&slow_cli, fs::Permissions::from_mode(0o700)).unwrap();
        let started = Instant::now();
        let err = fresh_preflight(&slow_cli, "missing", &input, &cancel).unwrap_err();
        assert_eq!(err, "The selected familiar is not installed in Coven.");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn prepare_selected_command_gates_tool_bin_overrides_to_run_only() {
        let program = Path::new("/bin/echo");
        let meta_cmd = prepare_selected_command(
            program,
            &["sessions".into(), "--all".into(), "--json".into()],
            None,
            None,
        )
        .unwrap();
        let meta_envs: Vec<_> = meta_cmd.get_envs().map(|(k, _)| k.to_os_string()).collect();
        assert!(
            !meta_envs
                .iter()
                .any(|k| k == "COVEN_CODE_CLAUDE_BIN" || k == "COVEN_CODE_AGY_BIN"),
            "metadata commands should not inject run-only tool overrides: {meta_envs:?}"
        );
    }

    #[test]
    fn visible_sessions_verified_matches_filtered_listing_without_duplicate_origin_pass() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let transcripts = transcripts_dir(data, true).unwrap();
        fs::write(
            transcripts.join("owned-1.jsonl"),
            format!(
                "{}\n",
                json!({"type": "user", "source": "chat-input", "session_id": "owned-1"})
            ),
        )
        .unwrap();
        let existing = existing_transcript_ids(data).unwrap();
        let filtered = json!({
            "sessions": [{
                "id": "owned-1",
                "familiar_id": "finch",
                "title": "Owned",
                "harness": "coven-code",
                "status": "completed",
                "updated_at": "2027-01-02T00:00:00Z",
                "project_root": "/tmp/work"
            }]
        });
        let verified = visible_sessions_verified(data, &filtered, &existing, |_| {
            Err("unexpected lookup".into())
        })
        .unwrap();
        let full =
            visible_sessions_with_lookup(data, &filtered, |_| Err("unexpected lookup".into()))
                .unwrap();
        assert_eq!(verified, full);
        assert_eq!(verified.as_array().unwrap().len(), 1);
        assert_eq!(verified[0]["id"], "owned-1");
    }

    #[cfg(not(feature = "desktop-profile"))]
    #[test]
    fn profile_stage_macro_compiles_to_noop_in_default_builds() {
        profile_stage!(native_entry);
        profile_stage!(cli_selection);
        profile_stage!(send_turn_with_history);
    }
}
