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
    path::Path,
    time::SystemTime,
};

pub(crate) const UNKNOWN: &str = "Coven could not recognize the local audit database. Keep your data in place. Check for updates to Chat and Coven, then retry. If this continues, contact support with code WARD_SCHEMA_UNKNOWN.";
const UNVERIFIED: &str = "Chat could not verify the local database. Keep your data in place. Check folder access and free space, then choose Check again. Support code WARD_UNVERIFIED.";
const INCONSISTENT: &str = "Some records refer to missing audit history. Keep all database files in place and contact support with code WARD_REFERENCES.";
const LIMIT: &str = "The active database is too large to inspect while its write-ahead log is in use. Finish active sessions and try again after closing other Coven apps. Keep all data in place. Support code WARD_SNAPSHOT_LIMIT.";
const BUSY: &str = "The local database changed during the check. Let active work finish, then choose Check again. Keep your existing data. Support code WARD_BUSY.";
const DAMAGED: &str = "The local database appears damaged. Keep the database and its companion files together. Contact support before trying to repair it. Support code WARD_DAMAGED.";
const JOURNAL: &str = "A database recovery journal is present. Keep it with the database. Let any active work finish and check again. If this continues, contact support with code WARD_JOURNAL.";

type Stamp = Option<(u64, SystemTime)>;

fn stamp(path: &Path) -> io::Result<Stamp> {
    match fs::symlink_metadata(path) {
        Ok(info) if info.is_file() => Ok(Some((info.len(), info.modified()?))),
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

fn copy_exact(path: &Path, target: &Path, size: u64) -> io::Result<()> {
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
    let mut out = fs::File::create_new(target)?;
    if io::copy(&mut input.take(size), &mut out)? != size {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(())
}

fn inspect(path: &Path) -> Result<&'static str, &'static str> {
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
    if before[2].is_some_and(|(n, _)| n > 0) {
        return Err(JOURNAL);
    }
    let Some((size, _)) = before[0] else {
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
    let result = if let Some((wal_size, _)) = before[1].filter(|(n, _)| *n > 0) {
        if size.saturating_add(wal_size) > 1024 * 1024 * 1024 {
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
        copy_exact(path, &snapshot, size).map_err(|_| UNVERIFIED)?;
        copy_exact(&wal, &dir.join("coven.sqlite3-wal"), wal_size).map_err(|_| UNVERIFIED)?;
        classify(&snapshot, false)
    } else {
        classify(&root.join("coven.sqlite3"), true)
    };
    if stamps()? != before {
        return Err(BUSY);
    }
    result
}

pub(crate) fn check(program: &Path) -> Result<&'static str, &'static str> {
    let paths = super::selected_json(
        program,
        &["config", "paths", "--json"],
        &std::sync::atomic::AtomicBool::new(false),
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
    inspect(path)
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
