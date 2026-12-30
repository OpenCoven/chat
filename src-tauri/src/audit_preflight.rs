//! Advisory, non-migrating startup check for released CLIs without a compatibility doctor.
//! The CLI remains responsible for migration and all write-time validation.
use coven_threads_core::{
    WARD_AUDIT_SCHEMA_STATE_CURRENT_V020, WARD_AUDIT_SCHEMA_STATE_CURRENT_V030,
    WARD_AUDIT_SCHEMA_STATE_LEGACY_V013, WARD_AUDIT_SCHEMA_STATE_MISSING,
    WARD_AUDIT_SCHEMA_STATE_SQL,
};
use rusqlite::{Connection, OpenFlags};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

pub(crate) const UNKNOWN: &str = "Coven could not recognize the local audit database. Keep your data in place. Check for updates to Chat and Coven, then retry. If this continues, contact support with code WARD_SCHEMA_UNKNOWN.";
const UNVERIFIED: &str = "Chat could not verify the local database. Keep your data in place. Check folder access and free space, then choose Check again. Support code WARD_UNVERIFIED.";
const INCONSISTENT: &str = "Some records refer to missing audit history. Keep all database files in place and contact support with code WARD_REFERENCES.";
const LIMIT: &str = "The active database is too large to inspect while its write-ahead log is in use. Finish active sessions and try again after closing other Coven apps. Keep all data in place. Support code WARD_SNAPSHOT_LIMIT.";
const BUSY: &str = "Coven was still writing to its database while Chat checked it. That can happen while Coven starts. Wait a few seconds, then choose Check again. If it keeps happening, let other Coven work finish first. Chat didn't change anything. Support code WARD_BUSY.";
/// Internal: a database file with nothing in it, as Coven leaves for a moment
/// when it creates one. People see [`UNVERIFIED`] if it stays that way.
const EMPTY: &str = "The local database is empty.";
const DAMAGED: &str = "The local database appears damaged. Keep the database and its companion files together. Contact support before trying to repair it. Support code WARD_DAMAGED.";
const JOURNAL: &str = "A database recovery journal is present. Keep it with the database. Let any active work finish and check again. If this continues, contact support with code WARD_JOURNAL.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: SystemTime,
    // Size and mtime can survive replacement while a snapshot is being made.
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

fn stamp(path: &Path) -> io::Result<Option<Stamp>> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    match fs::symlink_metadata(path) {
        Ok(info) if info.is_file() => Ok(Some(Stamp {
            len: info.len(),
            modified: info.modified()?,
            #[cfg(unix)]
            identity: (info.dev(), info.ino(), info.ctime(), info.ctime_nsec()),
        })),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        _ => Err(io::ErrorKind::InvalidInput.into()),
    }
}

fn classify(path: &Path, immutable: bool) -> Result<&'static str, &'static str> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let db = if immutable {
        let mut uri = url::Url::from_file_path(path).map_err(|_| UNVERIFIED)?;
        uri.set_query(Some("immutable=1"));
        Connection::open_with_flags(uri.as_str(), flags | OpenFlags::SQLITE_OPEN_URI)
    } else {
        Connection::open_with_flags(path, flags)
    }
    .map_err(|_| UNVERIFIED)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
        .map_err(|_| UNVERIFIED)?;
    let state: String = db
        .query_row(WARD_AUDIT_SCHEMA_STATE_SQL, [], |row| row.get(0))
        .map_err(|e| match e.sqlite_error_code() {
            Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt) => {
                DAMAGED
            }
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => BUSY,
            _ => UNVERIFIED,
        })?;
    let label = match state.as_str() {
        WARD_AUDIT_SCHEMA_STATE_MISSING => "not_initialized",
        WARD_AUDIT_SCHEMA_STATE_CURRENT_V020 | WARD_AUDIT_SCHEMA_STATE_LEGACY_V013 => {
            "migration_required"
        }
        WARD_AUDIT_SCHEMA_STATE_CURRENT_V030 => "current",
        _ => return Err(UNKNOWN),
    };
    // Match the CLI's reference guard, limiting the check to tables which
    // declare a foreign key into ward_audit.
    let mut tables = db
        .prepare(
            r#"SELECT DISTINCT m.name FROM sqlite_master m
           JOIN pragma_foreign_key_list(m.name) f
           WHERE m.type='table' AND lower(f."table")='ward_audit'"#,
        )
        .map_err(|_| UNVERIFIED)?;
    let names = tables
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|_| UNVERIFIED)?;
    for name in names {
        let dangling: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check(?1)
             WHERE lower(parent)='ward_audit')",
                [name.map_err(|_| UNVERIFIED)?],
                |r| r.get(0),
            )
            .map_err(|_| UNVERIFIED)?;
        if dangling {
            return Err(INCONSISTENT);
        }
    }
    Ok(label)
}

fn open_source(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let input = options.open(path)?;
    if !input.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(input)
}

#[cfg(target_os = "macos")]
fn clone_exact(path: &Path, target: &Path, size: u64) -> Result<(), &'static str> {
    use std::{
        ffi::CString,
        os::unix::{ffi::OsStrExt, io::AsRawFd},
    };
    let input = open_source(path).map_err(|_| UNVERIFIED)?;
    let dest = CString::new(target.as_os_str().as_bytes()).map_err(|_| UNVERIFIED)?;
    // SAFETY: input and the NUL-terminated destination live through the call.
    // Unlike a general copy, fclonefileat never falls back to streaming bytes.
    if unsafe { libc::fclonefileat(input.as_raw_fd(), libc::AT_FDCWD, dest.as_ptr(), 0) } != 0 {
        return Err(LIMIT);
    }
    if fs::metadata(target).map_err(|_| UNVERIFIED)?.len() != size {
        return Err(BUSY);
    }
    Ok(())
}

fn copy_exact(path: &Path, target: &Path, size: u64) -> io::Result<()> {
    let input = open_source(path)?;
    let mut out = fs::File::create_new(target)?;
    if io::copy(&mut input.take(size), &mut out)? != size {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(())
}

const COPY_BUDGET: u64 = 1 << 30;

fn requires_clone(database: u64, wal: u64) -> bool {
    database.saturating_add(wal) > COPY_BUDGET
}

fn snapshot_file(
    source: &Path,
    target: &Path,
    len: u64,
    clone_only: bool,
) -> Result<(), &'static str> {
    // Try a clone even below the cap: a near-limit sparse file can otherwise
    // consume a full GiB. Only an unavailable clone permits a bounded copy.
    #[cfg(target_os = "macos")]
    match clone_exact(source, target, len) {
        Err(LIMIT) if !clone_only => {}
        result => return result,
    }
    #[cfg(not(target_os = "macos"))]
    if clone_only {
        return Err(LIMIT);
    }
    copy_exact(source, target, len).map_err(|_| UNVERIFIED)
}

fn inspect(path: &Path) -> Result<&'static str, &'static str> {
    inspect_with(path, snapshot_file)
}

fn inspect_with(
    path: &Path,
    mut snapshot_file: impl FnMut(&Path, &Path, u64, bool) -> Result<(), &'static str>,
) -> Result<&'static str, &'static str> {
    let parent = path.parent().ok_or(UNVERIFIED)?;
    let wal = parent.join("coven.sqlite3-wal");
    let journal = parent.join("coven.sqlite3-journal");
    let stamps = || -> Result<_, &'static str> {
        Ok([
            stamp(path).map_err(|_| UNVERIFIED)?,
            stamp(&wal).map_err(|_| UNVERIFIED)?,
            stamp(&journal).map_err(|_| UNVERIFIED)?,
        ])
    };
    let before = stamps()?;
    if before[2].is_some_and(|s| s.len > 0) {
        return Err(JOURNAL);
    }
    let Some(Stamp { len: size, .. }) = before[0] else {
        return if before[1].is_none() {
            Ok("absent")
        } else {
            Err(UNVERIFIED)
        };
    };
    if size == 0 {
        return Err(EMPTY);
    }
    let root = parent.canonicalize().map_err(|_| UNVERIFIED)?;
    // SQLite READONLY alone may create sidecars. Use immutable only when no
    // WAL frames exist, and discard the observation if anything changed.
    let result = if let Some(wal_size) = before[1].map(|s| s.len).filter(|n| *n > 0) {
        let over_budget = requires_clone(size, wal_size);
        #[cfg(not(target_os = "macos"))]
        if over_budget {
            return Err(LIMIT);
        }
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let scratch = builder
            .prefix("chat-audit-")
            .tempdir()
            .map_err(|_| UNVERIFIED)?;
        let dir = scratch.path().canonicalize().map_err(|_| UNVERIFIED)?;
        let snapshot = dir.join("coven.sqlite3");
        let snapshot_wal = dir.join("coven.sqlite3-wal");
        for (source, target, len) in [(path, &snapshot, size), (&wal, &snapshot_wal, wal_size)] {
            // A checkpoint can shorten or remove a file as it is copied.
            snapshot_file(source, target, len, over_budget).map_err(|problem| {
                if problem == UNVERIFIED && stamps().is_ok_and(|now| now != before) {
                    BUSY
                } else {
                    problem
                }
            })?;
        }
        classify(&snapshot, false)
    } else {
        classify(&root.join("coven.sqlite3"), true)
    };
    if stamps()? != before {
        return Err(BUSY);
    }
    result
}

fn ledger_path(
    program: &Path,
    timeout: impl Into<super::CommandBudget>,
) -> Result<PathBuf, &'static str> {
    let paths = super::selected_json_with_timeout(
        program,
        &["config", "paths", "--json"],
        &std::sync::atomic::AtomicBool::new(false),
        timeout,
    )
    .map_err(|_| UNVERIFIED)?;
    if paths["schema"] != "coven.config.paths" || paths["version"] != 1 {
        return Err(UNVERIFIED);
    }
    let path = paths["surfaces"]
        .as_array()
        .and_then(|rows| {
            rows.iter()
                .find(|s| s["id"] == "store.session_ledger" && s["status"] == "resolved")
        })
        .and_then(|s| s["path"].as_str())
        .map(Path::new)
        .filter(|p| p.is_absolute() && p.file_name().is_some_and(|n| n == "coven.sqlite3"))
        .ok_or(UNVERIFIED)?;
    Ok(path.to_owned())
}

#[derive(Debug, PartialEq)]
pub(crate) enum SetupProblem {
    Database(&'static str),
    Daemon(String),
}

// Keep both original handles alive across the wait. A checkpoint may change
// size and timestamps, but a different file at the same path is not a retry.
#[cfg(unix)]
fn file_id(file: &fs::File) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata()?;
    Ok((m.dev(), m.ino()))
}

#[cfg(windows)]
fn file_id(file: &fs::File) -> io::Result<(u64, [u8; 16])> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO,
    };
    let mut id = FILE_ID_INFO::default();
    // SAFETY: the borrowed file holds the handle open and FileIdInfo takes
    // exactly one FILE_ID_INFO output buffer.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&mut id as *mut FILE_ID_INFO).cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok((id.VolumeSerialNumber, id.FileId.Identifier))
}

fn same_file(original: Option<&fs::File>, current: io::Result<fs::File>) -> bool {
    let Some(id) = original.and_then(|file| file_id(file).ok()) else {
        return false;
    };
    current.and_then(|file| file_id(&file)).ok() == Some(id)
}

const RECHECK_WINDOW: Duration = Duration::from_secs(1);

// Only the blocking setup worker gets a retry budget. Never retry a whole
// setup operation, a diagnostic, or any of the post-audit CLI probes.
fn recover_busy(
    first: Result<&str, &'static str>,
    window: Duration,
    mut retry: impl FnMut(Instant) -> Result<(), SetupProblem>,
) -> Result<(), SetupProblem> {
    use SetupProblem::Database;
    // Coven creates its database as an empty file and then writes to it behind
    // a journal, so on a first start either can be there for a moment.
    let may_pass = |problem| [BUSY, JOURNAL, EMPTY].contains(&problem);
    let mut problem = match first {
        Err(problem) if may_pass(problem) => problem,
        other => return other.map(|_| ()).map_err(Database),
    };
    let deadline = Instant::now() + window;
    for delay in [Duration::from_millis(50), Duration::from_millis(150)] {
        if deadline.saturating_duration_since(Instant::now()) <= delay {
            break;
        }
        std::thread::sleep(delay);
        if Instant::now() >= deadline {
            break;
        }
        match retry(deadline) {
            // Busy also means that this look ran out of time, so it can't
            // replace what an earlier one found.
            Err(Database(BUSY)) => continue,
            Err(Database(again)) if may_pass(again) => problem = again,
            Ok(()) if Instant::now() >= deadline => break,
            result => return result,
        }
    }
    Err(lasting(problem))
}

fn lasting(problem: &'static str) -> SetupProblem {
    SetupProblem::Database(if problem == EMPTY {
        UNVERIFIED
    } else {
        problem
    })
}

// The daemon client has its own, longer timeout. A large snapshot can also
// outlast the retry window. Only let an in-process read finish in the
// background, never a subprocess, another retry, or the rest of setup.
fn read_until<T: Send + 'static>(
    deadline: Instant,
    read: impl FnOnce() -> Result<T, SetupProblem> + Send + 'static,
) -> Result<T, SetupProblem> {
    use SetupProblem::Database;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    if Instant::now() >= deadline {
        return Err(Database(BUSY));
    }
    std::thread::Builder::new()
        .spawn(move || {
            if Instant::now() < deadline {
                let _ = tx.send(read());
            }
        })
        .map_err(|_| Database(UNVERIFIED))?;
    match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(result) => result,
        Err(_) if Instant::now() >= deadline => Err(Database(BUSY)),
        Err(_) => Err(Database(UNVERIFIED)),
    }
}

fn snapshot_until(
    deadline: Instant,
    reading: std::sync::Arc<super::SnapshotRead>,
    read: impl FnOnce() -> Result<&'static str, &'static str> + Send + 'static,
) -> Result<(), SetupProblem> {
    read_until(deadline, move || {
        let _reading = reading;
        read().map(|_| ()).map_err(SetupProblem::Database)
    })
}

/// The program as it was when Chat found it. Some can't be pinned: one that
/// may be run but not read, or one on a drive that has no file identity.
/// Setup still works with those, without a second look at a busy database.
pub(crate) struct PinnedCli {
    file: fs::File,
    stamp: Stamp,
}

impl PinnedCli {
    pub(crate) fn open(program: &Path) -> Option<Self> {
        let path = program.canonicalize().ok()?;
        let file = open_source(&path).ok()?;
        file_id(&file).ok()?;
        Some(Self {
            file,
            stamp: stamp(&path).ok()??,
        })
    }

    fn matches(&self, program: &Path) -> bool {
        Self::open(program).is_some_and(|current| self.same(current))
    }

    fn same(&self, current: Self) -> bool {
        self.stamp == current.stamp && same_file(Some(&self.file), Ok(current.file))
    }
}

const CLI_CHANGED: &str = "Coven changed while Chat was checking it, which can happen during an update. Wait for the update to finish, then choose Check again. Chat didn't change anything.";

pub(crate) fn check_setup(
    state: &super::CovenRuntimeState,
    program: &Path,
    release: &str,
    pinned: Option<PinnedCli>,
) -> Result<(), SetupProblem> {
    verify_setup(
        state,
        program,
        release,
        pinned,
        RECHECK_WINDOW,
        inspect,
        super::cli_selection::daemon_preflight,
    )
}

fn verify_setup(
    state: &super::CovenRuntimeState,
    program: &Path,
    release: &str,
    pinned: Option<PinnedCli>,
    window: Duration,
    first_inspection: impl FnOnce(&Path) -> Result<&'static str, &'static str>,
    daemon: fn() -> Result<(), String>,
) -> Result<(), SetupProblem> {
    profile_stage!(database_audit);
    use super::{cli_selection, CommandBudget::SetupRecheck};
    use SetupProblem::{Daemon, Database};
    if let (Some(cli), Some(current)) = (&pinned, PinnedCli::open(program)) {
        if !cli.same(current) {
            return Err(Database(CLI_CHANGED));
        }
    }
    let path = ledger_path(program, super::READ_TIMEOUT).map_err(Database)?;
    let ledger = open_source(&path).ok();
    let reading = state
        .acquire_snapshot()
        .map_err(|()| Database(UNVERIFIED))?;
    let first = first_inspection(&path);
    // Coven may have made the database just now. Without a way to tell that
    // the program and the database are still the same ones, don't look again.
    let ledger = ledger
        .or_else(|| open_source(&path).ok())
        .filter(|file| file_id(file).is_ok());
    let (Some(cli), Some(ledger)) = (pinned, ledger) else {
        return recover_busy(first, Duration::ZERO, |_| {
            unreachable!("no time to look again")
        });
    };
    let unchanged = || {
        if !cli.matches(program) {
            return Err(Database(CLI_CHANGED));
        }
        if !same_file(Some(&ledger), open_source(&path)) {
            return Err(Database(UNVERIFIED));
        }
        Ok(())
    };
    recover_busy(first, window, |deadline| {
        let check_time = || {
            if Instant::now() >= deadline {
                Err(Database(BUSY))
            } else {
                Ok(())
            }
        };
        read_until(deadline, move || daemon().map_err(Daemon))?;
        unchanged()?;
        let version = cli_selection::version(program, SetupRecheck(deadline));
        check_time()?;
        if !version
            .as_deref()
            .is_some_and(|v| v.trim() == release && cli_selection::qualified(v))
        {
            return Err(Database(CLI_CHANGED));
        }
        unchanged()?;
        let resolved = ledger_path(program, SetupRecheck(deadline));
        check_time()?;
        if resolved.map_err(Database)? != path {
            return Err(Database(UNVERIFIED));
        }
        unchanged()?;
        let retry_path = path.clone();
        snapshot_until(deadline, reading.clone(), move || inspect(&retry_path))?;
        unchanged()
    })
}

fn inspect_diagnostic(
    state: &super::CovenRuntimeState,
    path: &Path,
) -> Result<&'static str, &'static str> {
    let _reading = state.acquire_snapshot().map_err(|()| UNVERIFIED)?;
    inspect(path)
}

pub(crate) fn support_state(state: &super::CovenRuntimeState) -> &'static str {
    match super::resolve_cli()
        .map_err(|_| UNVERIFIED)
        .and_then(|program| ledger_path(&program, super::READ_TIMEOUT))
        .and_then(|path| inspect_diagnostic(state, &path))
    {
        Ok(state) => state,
        Err(UNKNOWN) => "unknown",
        Err(DAMAGED) => "damaged",
        Err(INCONSISTENT) => "inconsistent",
        Err(BUSY) => "busy",
        Err(JOURNAL) => "journal_present",
        Err(LIMIT) => "snapshot_limit",
        Err(_) => "unverified",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use coven_threads_core::WARD_AUDIT_SCHEMA_SQL;

    #[cfg(unix)]
    #[test]
    fn setup_requalifies_before_reading_again_and_fails_closed_on_change() {
        use std::os::unix::fs::PermissionsExt;
        use SetupProblem::{Daemon, Database};
        let home = tempfile::tempdir().unwrap();
        let cli = home.path().join("coven");
        let log = home.path().join("calls");
        let path = home.path().join("coven.sqlite3");
        Connection::open(&path)
            .unwrap()
            .execute_batch(WARD_AUDIT_SCHEMA_SQL)
            .unwrap();
        let release = format!("coven v{}", crate::coven_install::COVEN_VERSION);
        let fixture = format!(
            r#"#!/bin/sh
cd "${{0%/*}}" || exit 2
echo "$*" >>calls
case "$*" in
  --version)
    if test -f overflow; then trap "" TERM; printf '%2048s' x; exec sleep 10; fi
    if test -f slow; then trap "" TERM; exec sleep 10; fi
    if test -f swap; then mv swap "$0"; fi
    echo '{release}' ;;
  'config paths --json')
    echo '{{"schema":"coven.config.paths","version":1,"surfaces":[{{"id":"store.session_ledger","status":"resolved","path":"'"$PWD"'/coven.sqlite3"}}]}}' ;;
  *) exit 1 ;;
esac
"#
        );
        fs::write(&cli, &fixture).unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        // Only the slow case is about the limit. The others get plenty, so a
        // busy test machine can't run out of it.
        let verify_in = |window, during: fn(&Path), daemon: fn() -> Result<(), String>| {
            fs::write(&log, "").unwrap();
            verify_setup(
                &Default::default(),
                &cli,
                &release,
                PinnedCli::open(&cli),
                window,
                |ledger| {
                    assert_eq!(ledger, path);
                    during(home.path());
                    Err(BUSY)
                },
                daemon,
            )
        };
        let verify = |during, daemon| verify_in(Duration::from_secs(60), during, daemon);
        let config = "config paths --json\n";
        assert_eq!(verify(|_| {}, || Ok(())), Ok(()));
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            format!("{config}--version\n{config}")
        );
        assert_eq!(
            verify(|_| {}, || Err("daemon changed".into())),
            Err(Daemon("daemon changed".into()))
        );
        assert_eq!(fs::read_to_string(&log).unwrap(), config);
        let started = Instant::now();
        assert_eq!(
            verify_in(
                RECHECK_WINDOW,
                |root| fs::write(root.join("slow"), "").unwrap(),
                || Ok(())
            ),
            Err(Database(BUSY))
        );
        assert!(started.elapsed() < RECHECK_WINDOW + Duration::from_secs(2));
        fs::remove_file(home.path().join("slow")).unwrap();
        assert_eq!(
            verify(
                |root| fs::write(root.join("overflow"), "").unwrap(),
                || Ok(())
            ),
            Err(Database(CLI_CHANGED))
        );
        fs::remove_file(home.path().join("overflow")).unwrap();
        assert_eq!(
            verify(
                |root| {
                    fs::rename(root.join("coven.sqlite3"), root.join("prior")).unwrap();
                    fs::copy(root.join("prior"), root.join("coven.sqlite3")).unwrap();
                },
                || Ok(())
            ),
            Err(Database(UNVERIFIED))
        );
        assert_eq!(fs::read_to_string(&log).unwrap(), config);
        assert_eq!(
            verify(
                |root| {
                    fs::copy(root.join("coven"), root.join("swap")).unwrap();
                },
                || Ok(())
            ),
            Err(Database(CLI_CHANGED))
        );
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            format!("{config}--version\n")
        );
        let original = PinnedCli::open(&cli);
        fs::write(&cli, format!("{fixture}\n# changed")).unwrap();
        assert_eq!(
            check_setup(&Default::default(), &cli, &release, original),
            Err(Database(CLI_CHANGED))
        );
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            format!("{config}--version\n")
        );
    }

    #[cfg(unix)]
    #[test]
    fn setup_works_when_the_program_or_database_cannot_be_pinned() {
        use std::os::unix::fs::PermissionsExt;
        use SetupProblem::Database;
        let home = tempfile::tempdir().unwrap();
        let cli = home.path().join("coven");
        let path = home.path().join("coven.sqlite3");
        let release = format!("coven v{}", crate::coven_install::COVEN_VERSION);
        fs::write(
            &cli,
            format!(
                r#"#!/bin/sh
cd "${{0%/*}}" || exit 2
case "$*" in
  --version) echo '{release}' ;;
  *) echo '{{"schema":"coven.config.paths","version":1,"surfaces":[{{"id":"store.session_ledger","status":"resolved","path":"'"$PWD"'/coven.sqlite3"}}]}}' ;;
esac
"#
            ),
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let check = |pinned, first: &dyn Fn() -> Result<&'static str, &'static str>| {
            verify_setup(
                &Default::default(),
                &cli,
                &release,
                pinned,
                Duration::from_secs(60),
                |_| first(),
                || Ok(()),
            )
        };
        let make = || {
            Connection::open(&path)
                .unwrap()
                .execute_batch(WARD_AUDIT_SCHEMA_SQL)
                .unwrap()
        };
        // No identity: a quiet database is fine, a busy one isn't read again.
        assert_eq!(check(None, &|| Ok("current")), Ok(()));
        assert_eq!(check(None, &|| Err(BUSY)), Err(Database(BUSY)));
        // No database yet, and none made during the check: nothing to compare.
        let pinned = || PinnedCli::open(&cli);
        assert_eq!(check(pinned(), &|| Ok("absent")), Ok(()));
        assert_eq!(check(pinned(), &|| Err(BUSY)), Err(Database(BUSY)));
        // Coven makes the database during the first look: the second passes.
        let made = check(pinned(), &|| {
            make();
            Err(BUSY)
        });
        assert_eq!(made, Ok(()));
    }

    #[test]
    fn a_failed_copy_is_busy_only_when_the_database_changed_under_it() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        let fails = |problem: &'static str, change: &str| {
            inspect_with(&path, |_, _, _, _| {
                db.execute_batch(change).unwrap();
                Err(problem)
            })
        };
        assert_eq!(fails(UNVERIFIED, ""), Err(UNVERIFIED));
        assert_eq!(fails(UNVERIFIED, "CREATE TABLE a(b);"), Err(BUSY));
        assert_eq!(fails(LIMIT, "CREATE TABLE c(d);"), Err(LIMIT));
    }

    #[test]
    fn setup_rechecks_a_changed_wal_from_scratch() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        for (sql, expected) in [
            ("CREATE TABLE writer(id INTEGER);", Ok(())),
            (
                "ALTER TABLE ward_audit ADD COLUMN future TEXT;",
                Err(SetupProblem::Database(UNKNOWN)),
            ),
        ] {
            let first = inspect_with(&path, |source, target, len, mode| {
                snapshot_file(source, target, len, mode)?;
                if source != path {
                    db.execute_batch(sql).unwrap();
                }
                Ok(())
            });
            assert_eq!(first, Err(BUSY));
            let mut retries = 0;
            let result = recover_busy(first, Duration::from_secs(60), |_| {
                retries += 1;
                inspect(&path).map(|_| ()).map_err(SetupProblem::Database)
            });
            assert_eq!(result, expected);
            assert_eq!(retries, 1);
        }
    }

    #[test]
    fn setup_only_rechecks_busy_and_stops_at_the_first_definitive_result() {
        use SetupProblem::{Daemon, Database};
        assert_eq!(
            recover_busy(Ok("current"), Duration::from_secs(60), |_| unreachable!()),
            Ok(())
        );
        for error in [UNKNOWN, UNVERIFIED, DAMAGED, LIMIT, INCONSISTENT] {
            assert_eq!(
                recover_busy(Err(error), Duration::from_secs(60), |_| unreachable!()),
                Err(Database(error))
            );
            assert_eq!(
                recover_busy(Err(BUSY), Duration::from_secs(60), |_| Err(Database(error))),
                Err(Database(error))
            );
        }
        let mut calls = 0;
        let busy = recover_busy(Err(BUSY), Duration::from_secs(60), |_| {
            calls += 1;
            Err(Database(BUSY))
        });
        assert_eq!(busy, Err(Database(BUSY)));
        assert_eq!(calls, 2);
        let incompatible = Daemon("incompatible".into());
        assert_eq!(
            recover_busy(Err(BUSY), Duration::from_secs(60), |_| Err(Daemon(
                "incompatible".into()
            ))),
            Err(incompatible)
        );
    }

    #[test]
    fn setup_looks_again_while_coven_creates_its_database() {
        use SetupProblem::Database;
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let journal = home.path().join("coven.sqlite3-journal");
        let look = |change: &mut dyn FnMut()| {
            recover_busy(inspect(&path), Duration::from_secs(60), |_| {
                change();
                inspect(&path).map(|_| ()).map_err(Database)
            })
        };
        // Coven opens the file, then writes to it behind a journal.
        fs::write(&path, []).unwrap();
        let made = look(&mut || {
            Connection::open(&path)
                .unwrap()
                .execute_batch(WARD_AUDIT_SCHEMA_SQL)
                .unwrap()
        });
        assert_eq!(made, Ok(()));
        fs::write(&journal, b"pending").unwrap();
        assert_eq!(look(&mut || fs::remove_file(&journal).unwrap()), Ok(()));

        // Whatever stays is still a problem, with the message it had before.
        fs::write(&journal, b"pending").unwrap();
        assert_eq!(look(&mut || {}), Err(Database(JOURNAL)));
        fs::remove_file(&journal).unwrap();
        fs::write(&path, []).unwrap();
        assert_eq!(look(&mut || {}), Err(Database(UNVERIFIED)));
        // With no time to look again, an empty database still reads as before.
        let at_once = recover_busy(Err(EMPTY), Duration::ZERO, |_| unreachable!());
        assert_eq!(at_once, Err(Database(UNVERIFIED)));
        // Running out of time on a journal doesn't turn it into a busy database.
        let late = recover_busy(Err(JOURNAL), Duration::from_secs(60), |_| {
            Err(Database(BUSY))
        });
        assert_eq!(late, Err(Database(JOURNAL)));
        // Damage found behind the journal is reported as damage.
        let damaged = recover_busy(Err(JOURNAL), Duration::from_secs(60), |_| {
            Err(Database(DAMAGED))
        });
        assert_eq!(damaged, Err(Database(DAMAGED)));
    }

    #[test]
    fn expired_reads_cannot_release_setup_or_start_another_attempt() {
        let (release, hold) = std::sync::mpsc::channel::<()>();
        let result = read_until(Instant::now() + Duration::from_millis(25), move || {
            let _ = hold.recv_timeout(Duration::from_secs(5));
            Ok(())
        });
        let _ = release.send(());
        assert_eq!(result, Err(SetupProblem::Database(BUSY)));
        assert_eq!(
            read_until::<()>(Instant::now(), || unreachable!()),
            Err(SetupProblem::Database(BUSY))
        );
    }

    #[test]
    fn shutdown_waits_for_an_expired_snapshot_to_remove_its_files() {
        use super::super::{wait_for_runs, CovenRuntimeState};
        let state = CovenRuntimeState::default();
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        let wal = path.with_file_name("coven.sqlite3-wal");
        let original = (fs::read(&path).unwrap(), fs::read(&wal).unwrap());
        let ledger = path.clone();
        let (started, files) = std::sync::mpsc::channel();
        let (release, hold) = std::sync::mpsc::channel();
        let result = snapshot_until(
            Instant::now() + Duration::from_millis(1500),
            state.acquire_snapshot().unwrap(),
            move || {
                inspect_with(&ledger, |source, target, len, clone_only| {
                    snapshot_file(source, target, len, clone_only)?;
                    if target.ends_with("coven.sqlite3-wal") {
                        started.send(target.parent().unwrap().to_owned()).unwrap();
                        hold.recv_timeout(Duration::from_secs(10)).unwrap();
                    }
                    Ok(())
                })
            },
        );
        assert_eq!(result, Err(SetupProblem::Database(BUSY)));
        let scratch = files.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(scratch.join("coven.sqlite3").is_file());
        assert!(scratch.join("coven.sqlite3-wal").is_file());
        assert!(state.begin_update().is_err());
        assert!(state.begin_shutdown().unwrap());
        assert_eq!(inspect_diagnostic(&state, &path), Err(UNVERIFIED));
        assert!(!wait_for_runs(&state.runs, &state.snapshots, Duration::ZERO).unwrap());
        release.send(()).unwrap();
        assert!(wait_for_runs(&state.runs, &state.snapshots, Duration::from_secs(5)).unwrap());
        assert!(!scratch.exists());
        assert_eq!(original, (fs::read(&path).unwrap(), fs::read(wal).unwrap()));
        let restarting = CovenRuntimeState::default();
        restarting.begin_update().unwrap();
        assert_eq!(inspect_diagnostic(&restarting, &path), Err(UNVERIFIED));
        restarting.end_update();
        assert_eq!(inspect_diagnostic(&restarting, &path), Ok("current"));
    }

    #[test]
    fn setup_distinguishes_checkpoint_from_replacement_and_cli_edits() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        fs::write(&path, b"original").unwrap();
        let pinned = open_source(&path).unwrap();
        let before = PinnedCli::open(&path).unwrap();
        fs::write(&path, b"changed in place").unwrap();
        assert!(same_file(Some(&pinned), open_source(&path)));
        assert!(!before.matches(&path));
        fs::rename(&path, home.path().join("previous")).unwrap();
        assert!(!same_file(Some(&pinned), open_source(&path)));
        fs::write(&path, b"original").unwrap();
        assert!(!same_file(Some(&pinned), open_source(&path)));
        assert!(!same_file(None, open_source(&path)));
    }

    #[test]
    fn copy_budget_counts_both_files_and_never_wraps() {
        assert!(!requires_clone(COPY_BUDGET - 2, 1));
        assert!(!requires_clone(COPY_BUDGET - 1, 1));
        assert!(requires_clone(COPY_BUDGET - 1, 2));
        assert!(requires_clone(1, u64::MAX));
        #[cfg(not(target_os = "macos"))]
        assert_eq!(
            snapshot_file(Path::new("missing"), Path::new("unused"), 1, true),
            Err(LIMIT)
        );
    }

    #[test]
    fn orphan_wal_and_empty_store_cannot_pass_as_absent() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        fs::write(home.path().join("coven.sqlite3-wal"), b"pending").unwrap();
        assert_eq!(inspect(&path), Err(UNVERIFIED));
        fs::write(&path, []).unwrap();
        assert_eq!(inspect(&path), Err(EMPTY));
        assert_eq!(lasting(EMPTY), SetupProblem::Database(UNVERIFIED));
    }

    #[test]
    fn discard_snapshots_changed_by_a_writer_or_checkpoint() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        for sql in [
            "CREATE TABLE concurrent(value INTEGER);",
            "PRAGMA wal_checkpoint(TRUNCATE);",
        ] {
            let result = inspect_with(&path, |source, target, len, mode| {
                snapshot_file(source, target, len, mode)?;
                if source != path {
                    db.execute_batch(sql).unwrap();
                }
                Ok(())
            });
            assert_eq!(result, Err(BUSY));
        }
        assert_eq!(inspect(&path), Ok("current"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn replacement_with_matching_size_and_timestamp_invalidates_snapshot() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let other = home.path().join("replacement");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        let result = inspect_with(&path, |source, target, len, mode| {
            snapshot_file(source, target, len, mode)?;
            if source == path {
                let modified = fs::metadata(source).unwrap().modified().unwrap();
                fs::write(&other, vec![42; len as usize]).unwrap();
                fs::File::options()
                    .write(true)
                    .open(&other)
                    .unwrap()
                    .set_modified(modified)
                    .unwrap();
                fs::rename(&other, source).unwrap();
            }
            Ok(())
        });
        assert_eq!(result, Err(BUSY));
    }

    #[cfg(unix)]
    #[test]
    fn large_active_store_respects_wal_and_copy_budget() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        // Sparse padding crosses the copy budget without allocating a GiB.
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(1 << 30)
            .unwrap();
        let sidecars = || {
            ["coven.sqlite3-wal", "coven.sqlite3-shm"]
                .map(|name| fs::read(home.path().join(name)).unwrap())
        };
        let before = sidecars();
        let original = stamp(&path).unwrap();
        #[cfg(target_os = "macos")]
        assert_eq!(inspect(&path), Ok("current"));
        #[cfg(not(target_os = "macos"))]
        assert_eq!(inspect(&path), Err(LIMIT));
        assert_eq!(stamp(&path).unwrap(), original);
        assert_eq!(sidecars(), before);
        #[cfg(target_os = "macos")]
        {
            // Fail the second clone after the database clone succeeds.
            let mut temporary = None;
            let result = inspect_with(&path, |source, target, len, mode| {
                assert!(mode);
                if source != path {
                    temporary = Some(target.parent().unwrap().to_owned());
                    fs::write(target, b"occupied").unwrap();
                }
                snapshot_file(source, target, len, mode)
            });
            assert_eq!(result, Err(LIMIT));
            assert!(!temporary.unwrap().exists());
            assert_eq!(sidecars(), before);
            // A failed clone must never trigger an unbounded byte copy.
            let occupied = home.path().join("occupied");
            fs::write(&occupied, b"keep").unwrap();
            assert_eq!(clone_exact(&path, &occupied, 1 << 30), Err(LIMIT));
            assert_eq!(fs::read(&occupied).unwrap(), b"keep");
            db.execute_batch("ALTER TABLE ward_audit ADD COLUMN future TEXT;")
                .unwrap();
            let before = sidecars();
            assert_eq!(inspect(&path), Err(UNKNOWN));
            assert_eq!(sidecars(), before);
        }
    }

    #[test]
    fn cold_store_inspection_neither_migrates_nor_creates_sidecars() {
        let home = tempfile::tempdir().unwrap();
        #[cfg(not(windows))]
        let dir = home.path().join("data #1 %?");
        #[cfg(windows)]
        let dir = home.path().join("data #1 %");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("coven.sqlite3");
        assert_eq!(inspect(&path), Ok("absent"));
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        drop(db);
        let before = fs::read(&path).unwrap();
        assert_eq!(inspect(&path), Ok("current"));
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[test]
    fn committed_wal_drift_blocks_setup_and_preserves_bytes() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        db.execute_batch(
            "PRAGMA wal_checkpoint(TRUNCATE); ALTER TABLE ward_audit ADD COLUMN future TEXT;",
        )
        .unwrap();
        let bytes = || {
            ["coven.sqlite3", "coven.sqlite3-wal", "coven.sqlite3-shm"]
                .map(|name| fs::read(home.path().join(name)).unwrap())
        };
        let before = bytes();
        assert_eq!(inspect(&path), Err(UNKNOWN));
        assert_eq!(bytes(), before);
        drop(db);
        assert_eq!(inspect(&path), Err(UNKNOWN));
    }

    #[test]
    fn missing_audit_reference_blocks_an_otherwise_current_schema() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(WARD_AUDIT_SCHEMA_SQL).unwrap();
        db.execute_batch("PRAGMA foreign_keys=OFF; CREATE TABLE fixture(ref INTEGER REFERENCES ward_audit(id)); INSERT INTO fixture VALUES(1);").unwrap();
        drop(db);
        assert_eq!(inspect(&path), Err(INCONSISTENT));
    }

    #[test]
    fn damage_is_distinct_from_pending_recovery() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        fs::write(&path, [42; 1024]).unwrap();
        assert_eq!(inspect(&path), Err(DAMAGED));
        fs::write(home.path().join("coven.sqlite3-journal"), b"pending").unwrap();
        assert_eq!(inspect(&path), Err(JOURNAL));
    }

    #[test]
    #[ignore = "requires checksum-verified released CLI paths"]
    fn published_store_preflight() {
        let home = tempfile::tempdir().unwrap();
        let profile = home.path().join(".coven");
        let path = profile.join("coven.sqlite3");
        for (var, expected) in [
            ("CHAT_TEST_OLD_CLI", "migration_required"),
            ("CHAT_TEST_CURRENT_CLI", "current"),
        ] {
            let binary = std::env::var_os(var).unwrap();
            assert!(std::process::Command::new(binary)
                .arg("status")
                .current_dir(home.path())
                .env("HOME", home.path())
                .env("COVEN_HOME", &profile)
                .env("USERPROFILE", home.path())
                .output()
                .unwrap()
                .status
                .success());
            let before = fs::read(&path).unwrap();
            assert_eq!(inspect(&path), Ok(expected));
            assert_eq!(fs::read(&path).unwrap(), before);
        }
    }
}
