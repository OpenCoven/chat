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
    sync::{LazyLock, Mutex},
    time::SystemTime,
};

pub(crate) const UNKNOWN: &str = "Coven could not recognize the local audit database. Keep your data in place. Check for updates to Chat and Coven, then retry. If this continues, contact support with code WARD_SCHEMA_UNKNOWN.";
const UNVERIFIED: &str = "Chat could not verify the local database. Keep your data in place. Check folder access and free space, then choose Check again. Support code WARD_UNVERIFIED.";
const INCONSISTENT: &str = "Some records refer to missing audit history. Keep all database files in place and contact support with code WARD_REFERENCES.";
const LIMIT: &str = "The active database is too large to inspect while its write-ahead log is in use. Finish active sessions and try again after closing other Coven apps. Keep all data in place. Support code WARD_SNAPSHOT_LIMIT.";
const BUSY: &str = "The local database changed during the check. Let active work finish, then choose Check again. Keep your existing data. Support code WARD_BUSY.";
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

const CACHE_CAPACITY: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq)]
struct StorePathKey {
    program: PathBuf,
    stamp: Option<Stamp>,
    coven_home: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
}

static STORE_PATH_CACHE: LazyLock<Mutex<Vec<(StorePathKey, PathBuf)>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

#[derive(Clone, Debug, PartialEq, Eq)]
struct InspectKey {
    path: PathBuf,
    stamps: [Option<Stamp>; 3],
}

type InspectResult = Result<&'static str, &'static str>;

static INSPECT_CACHE: LazyLock<Mutex<Vec<(InspectKey, InspectResult)>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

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

fn store_stamps(path: &Path) -> Result<[Option<Stamp>; 3], &'static str> {
    let parent = path.parent().ok_or(UNVERIFIED)?;
    let wal = parent.join("coven.sqlite3-wal");
    let journal = parent.join("coven.sqlite3-journal");
    Ok([
        stamp(path).map_err(|_| UNVERIFIED)?,
        stamp(&wal).map_err(|_| UNVERIFIED)?,
        stamp(&journal).map_err(|_| UNVERIFIED)?,
    ])
}

fn inspect(path: &Path) -> Result<&'static str, &'static str> {
    if let Ok(before) = store_stamps(path) {
        let key = InspectKey {
            path: path.to_path_buf(),
            stamps: before,
        };
        if let Ok(cache) = INSPECT_CACHE.lock() {
            if let Some((_, cached)) = cache.iter().find(|(k, _)| *k == key) {
                return *cached;
            }
        }
        let result = inspect_with(path, snapshot_file);
        // Only cache stable observations whose stamps did not move during the check.
        if store_stamps(path).ok().as_ref() == Some(&before) {
            if let Ok(mut cache) = INSPECT_CACHE.lock() {
                if let Some(slot) = cache.iter_mut().find(|(k, _)| k.path == key.path) {
                    *slot = (key, result);
                } else {
                    if cache.len() >= CACHE_CAPACITY {
                        let _ = cache.remove(0);
                    }
                    cache.push((key, result));
                }
            }
        }
        return result;
    }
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
        return Err(UNVERIFIED);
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
            snapshot_file(source, target, len, over_budget)?;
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

fn store_path_key(program: &Path) -> StorePathKey {
    let canonical = fs::canonicalize(program).unwrap_or_else(|_| program.to_path_buf());
    StorePathKey {
        stamp: stamp(&canonical).ok().flatten(),
        program: canonical,
        coven_home: std::env::var_os("COVEN_HOME"),
        home: std::env::var_os("HOME"),
    }
}

fn query_store_path(program: &Path, key: StorePathKey) -> Result<PathBuf, &'static str> {
    let result = (|| {
        let paths = super::selected_json(
            program,
            &["config", "paths", "--json"],
            &std::sync::atomic::AtomicBool::new(false),
        )
        .map_err(|_| UNVERIFIED)?;
        if paths["schema"] != "coven.config.paths" || paths["version"] != 1 {
            return Err(UNVERIFIED);
        }
        paths["surfaces"]
            .as_array()
            .and_then(|rows| {
                rows.iter()
                    .find(|s| s["id"] == "store.session_ledger" && s["status"] == "resolved")
            })
            .and_then(|s| s["path"].as_str())
            .map(Path::new)
            .filter(|p| p.is_absolute() && p.file_name().is_some_and(|n| n == "coven.sqlite3"))
            .map(Path::to_path_buf)
            .ok_or(UNVERIFIED)
    })();
    if let Ok(mut cache) = STORE_PATH_CACHE.lock() {
        match &result {
            Ok(path) => {
                if let Some(slot) = cache.iter_mut().find(|(k, _)| *k == key) {
                    slot.1 = path.clone();
                } else {
                    if cache.len() >= CACHE_CAPACITY {
                        cache.remove(0);
                    }
                    cache.push((key, path.clone()));
                }
            }
            Err(_) => {
                cache.retain(|(k, _)| *k != key);
            }
        }
    }
    result
}

fn resolve_store_path(program: &Path) -> Result<PathBuf, &'static str> {
    let key = store_path_key(program);
    if let Ok(cache) = STORE_PATH_CACHE.lock() {
        if let Some((_, path)) = cache.iter().find(|(k, _)| *k == key) {
            return Ok(path.clone());
        }
    }
    query_store_path(program, key)
}

pub(crate) fn check(program: &Path) -> Result<&'static str, &'static str> {
    // Always probe `config paths --json` live during setup/audit preflight so
    // path-resolution failures immediately block startup and evict any cached path.
    let key = store_path_key(program);
    let path = query_store_path(program, key)?;
    inspect(&path)
}

/// Returns the verified `coven.sqlite3` store path if and only if `audit_preflight`
/// confirms the store is in schema state `"current"` (`WARD_AUDIT_SCHEMA_STATE_CURRENT_V030`).
/// Returns `None` on `absent`, `migration_required`, or any verification error so callers
/// fall back cleanly to the Coven CLI.
pub(crate) fn verified_current_store(program: &Path) -> Option<PathBuf> {
    let path = resolve_store_path(program).ok()?;
    if inspect(&path).ok()? == "current" {
        Some(path)
    } else {
        None
    }
}

/// Runs a read-only SQLite query against a verified `coven.sqlite3` store without
/// migrating or creating sidecars.
///
/// - Cold store (no `-wal` or 0-byte `-wal`): opens via `?immutable=1` + `SQLITE_OPEN_NOFOLLOW`
///   and verifies pre/post file stamps (guaranteed zero `-wal`/`-shm` creation).
/// - Active WAL (`-wal` > 0): if `-shm` already exists as a regular file, opens directly with
///   `SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NOFOLLOW` + `PRAGMA query_only=ON; busy_timeout=500`;
///   otherwise clones/copies DB+WAL into a `0o700` temp dir using `snapshot_file` (APFS CoW
///   clone on macOS) and verifies pre/post stamps.
/// - Returns `None` on recovery journal, symlink, stamp mismatch, `BUSY`, or any SQLite error
///   so callers fall back seamlessly to the Coven CLI.
pub(crate) fn with_readonly_store<T>(
    path: &Path,
    read: impl FnOnce(&Connection) -> Result<T, rusqlite::Error>,
) -> Option<T> {
    let parent = path.parent()?;
    let wal = parent.join("coven.sqlite3-wal");
    let shm = parent.join("coven.sqlite3-shm");
    let before = store_stamps(path).ok()?;
    if before[2].is_some_and(|s| s.len > 0) {
        return None;
    }
    let Stamp { len: size, .. } = before[0]?;
    if size == 0 {
        return None;
    }
    let root = parent.canonicalize().ok()?;
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let wal_size = before[1].map(|s| s.len).filter(|n| *n > 0);

    if let Some(wal_len) = wal_size {
        if stamp(&shm).ok().flatten().is_some() {
            let db = Connection::open_with_flags(root.join("coven.sqlite3"), flags).ok()?;
            db.execute_batch(
                "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=500;",
            )
            .ok()?;
            return read(&db).ok();
        }
        let over_budget = requires_clone(size, wal_len);
        #[cfg(not(target_os = "macos"))]
        if over_budget {
            return None;
        }
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let scratch = builder.prefix("chat-ledger-").tempdir().ok()?;
        let dir = scratch.path().canonicalize().ok()?;
        let snapshot = dir.join("coven.sqlite3");
        let snapshot_wal = dir.join("coven.sqlite3-wal");
        for (source, target, len) in [(path, &snapshot, size), (&wal, &snapshot_wal, wal_len)] {
            snapshot_file(source, target, len, over_budget).ok()?;
        }
        let db = Connection::open_with_flags(&snapshot, flags).ok()?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
            .ok()?;
        let value = read(&db).ok()?;
        if store_stamps(path).ok()? != before {
            return None;
        }
        return Some(value);
    }

    let mut uri = url::Url::from_file_path(root.join("coven.sqlite3")).ok()?;
    uri.set_query(Some("immutable=1"));
    let db = Connection::open_with_flags(uri.as_str(), flags | OpenFlags::SQLITE_OPEN_URI).ok()?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
        .ok()?;
    let value = read(&db).ok()?;
    if store_stamps(path).ok()? != before {
        return None;
    }
    Some(value)
}

pub(crate) fn support_state() -> &'static str {
    match super::resolve_cli()
        .map_err(|_| UNVERIFIED)
        .and_then(|program| check(&program))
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
        assert_eq!(inspect(&path), Err(UNVERIFIED));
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
