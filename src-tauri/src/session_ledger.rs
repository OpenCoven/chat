use std::{
    cell::Cell,
    fmt,
    io::{self, BufReader, Read, Write},
    path::Path,
    process::Command,
    sync::atomic::AtomicBool,
    thread,
};

use rusqlite::{params_from_iter, OptionalExtension as _};
use serde::{
    de::{self, DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor},
    Deserializer as _,
};
use serde_json::{json, Value};

use super::{execute_command_output, prepare_runtime_command, OUTPUT_LIMIT, READ_TIMEOUT};

const CLOSED: &str = "Coven session listing reader closed.";
const INVALID: &str = "Coven returned invalid sessions.";
const OVERSIZED: &str = "A Coven session record exceeded the local safety limit.";

const SESSION_COLUMNS: &str = "id, project_root, harness, title, status, exit_code, archived_at, created_at, updated_at, conversation_id, familiar_id, execution_binding_json, labels, visibility, external, transcript_path";
const SQLITE_IN_CHUNK: usize = 500;

fn row_to_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let id: String = row.get(0)?;
    let project_root: String = row.get(1)?;
    let harness: String = row.get(2)?;
    let title: String = row.get(3)?;
    let status: String = row.get(4)?;
    let exit_code: Option<i64> = row.get(5)?;
    let archived_at: Option<String> = row.get(6)?;
    let created_at: String = row.get(7)?;
    let updated_at: String = row.get(8)?;
    let conversation_id: Option<String> = row.get(9)?;
    let familiar_id: Option<String> = row.get(10)?;
    let execution_binding_json: Option<String> = row.get(11)?;
    let labels_raw: Option<String> = row.get(12)?;
    let visibility: String = row.get(13)?;
    let external: i64 = row.get(14)?;
    let transcript_path: Option<String> = row.get(15)?;

    let execution_binding: Value = match execution_binding_json {
        Some(raw) if !raw.is_empty() => serde_json::from_str(&raw).unwrap_or(Value::Null),
        _ => Value::Null,
    };
    let labels: Value = match labels_raw {
        Some(raw) if !raw.is_empty() => match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Array(items)) => Value::Array(items),
            _ => Value::Array(Vec::new()),
        },
        _ => Value::Array(Vec::new()),
    };

    Ok(json!({
        "id": id,
        "project_root": project_root,
        "harness": harness,
        "title": title,
        "status": status,
        "exit_code": exit_code,
        "archived_at": archived_at,
        "created_at": created_at,
        "updated_at": updated_at,
        "conversation_id": conversation_id,
        "familiar_id": familiar_id,
        "execution_binding": execution_binding,
        "labels": labels,
        "visibility": visibility,
        "external": external != 0,
        "transcript_path": transcript_path,
    }))
}

/// Direct read-only lookup of a single session row from a schema-verified `coven.sqlite3`.
/// Returns `None` if the row is absent or on any SQLite/snapshot error so callers fall back
/// to `coven sessions show <id> --json`.
pub(super) fn read_session_sqlite(store: &Path, id: &str) -> Option<Value> {
    let sql = format!("SELECT {SESSION_COLUMNS} FROM sessions WHERE id = ?1");
    super::audit_preflight::with_readonly_store(store, |db| {
        db.query_row(&sql, [id], row_to_session).optional()
    })?
}

/// Direct read-only listing of Chat-owned and tombstoned sessions from a schema-verified
/// `coven.sqlite3`, querying only `candidate_ids` in bounded `IN (...)` chunks instead of
/// scanning unrelated CLI/Cave rows.
/// Returns `Ok(None)` on any SQLite/snapshot error so callers fall back to the Coven CLI.
pub(super) fn list_sessions_sqlite(
    store: &Path,
    candidate_ids: &[String],
    mut retain: impl FnMut(&Value) -> Result<bool, String>,
) -> Result<Option<Value>, String> {
    let Some(rows) = super::audit_preflight::with_readonly_store(store, |db| {
        let mut found = Vec::new();
        if candidate_ids.is_empty() {
            // Confirm the sessions table and expected columns exist before returning empty.
            let check_sql = format!("SELECT {SESSION_COLUMNS} FROM sessions LIMIT 0");
            let _ = db.prepare(&check_sql)?;
            return Ok(found);
        }
        for chunk in candidate_ids.chunks(SQLITE_IN_CHUNK) {
            let placeholders = (1..=chunk.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(",");
            let sql =
                format!("SELECT {SESSION_COLUMNS} FROM sessions WHERE id IN ({placeholders})");
            let mut stmt = db.prepare(&sql)?;
            let mapped = stmt.query_map(params_from_iter(chunk.iter()), row_to_session)?;
            for item in mapped {
                found.push(item?);
            }
        }
        Ok(found)
    }) else {
        return Ok(None);
    };

    let mut sessions = Vec::with_capacity(rows.len());
    for row in rows {
        if retain(&row)? {
            sessions.push(row);
        }
    }
    sessions.sort_by(|a, b| {
        let a_created = a["created_at"].as_str().unwrap_or_default();
        let b_created = b["created_at"].as_str().unwrap_or_default();
        b_created.cmp(a_created).then_with(|| {
            a["id"]
                .as_str()
                .unwrap_or_default()
                .cmp(b["id"].as_str().unwrap_or_default())
        })
    });
    Ok(Some(json!({ "sessions": sessions })))
}

/// Direct read-only lookup of a conversation's sibling sessions for legacy history assembly.
pub(super) fn list_conversation_sqlite(
    store: &Path,
    selected_id: &str,
    group: &str,
    workspace: &str,
    harness: &str,
) -> Option<Value> {
    let sql = format!(
        "SELECT {SESSION_COLUMNS} FROM sessions \
         WHERE (id = ?1 OR id = ?2 OR conversation_id = ?2) \
           AND project_root = ?3 AND harness = ?4 \
         ORDER BY created_at DESC"
    );
    let rows = super::audit_preflight::with_readonly_store(store, |db| {
        let mut stmt = db.prepare(&sql)?;
        let mapped = stmt.query_map([selected_id, group, workspace, harness], row_to_session)?;
        let mut out = Vec::new();
        for item in mapped {
            out.push(item?);
        }
        Ok(out)
    })?;
    Some(json!({ "sessions": rows }))
}

pub(super) fn read(
    retain: impl FnMut(&Value) -> Result<bool, String> + Send,
) -> Result<Value, String> {
    read_with_program(None, retain)
}

pub(super) fn read_with_program(
    program: Option<&std::path::Path>,
    retain: impl FnMut(&Value) -> Result<bool, String> + Send,
) -> Result<Value, String> {
    let args = ["sessions", "--all", "--json"].map(str::to_owned);
    let command = match program {
        Some(path) => super::prepare_selected_command(path, &args, None, None)?,
        None => prepare_runtime_command(&args, None, None)?,
    };
    read_command(command, retain).map(|sessions| {
        Value::Object(
            [("sessions".into(), Value::Array(sessions))]
                .into_iter()
                .collect(),
        )
    })
}

fn read_command(
    command: Command,
    mut retain: impl FnMut(&Value) -> Result<bool, String> + Send,
) -> Result<Vec<Value>, String> {
    let (reader, mut writer) = io::pipe().map_err(|_| "Cannot open Coven session listing.")?;
    thread::scope(|scope| {
        let parser = thread::Builder::new()
            .spawn_scoped(scope, move || parse(BufReader::new(reader), &mut retain))
            .map_err(|_| "Cannot start Coven session listing reader.")?;
        let execution = execute_command_output(
            command,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            None,
            None,
            |bytes| writer.write_all(bytes).map_err(|_| CLOSED.to_owned()),
        );
        drop(writer);
        let listing = parser.join().map_err(|_| CLOSED)?;
        match execution {
            Err(error) if error != CLOSED => Err(error),
            result => {
                let sessions = listing?;
                result?;
                Ok(sessions)
            }
        }
    })
}

fn parse(
    reader: impl Read,
    retain: &mut dyn FnMut(&Value) -> Result<bool, String>,
) -> Result<Vec<Value>, String> {
    let remaining = Cell::new(OUTPUT_LIMIT);
    let exceeded = Cell::new(false);
    let mut reader = serde_json::Deserializer::from_reader(RecordReader {
        reader,
        remaining: &remaining,
        exceeded: &exceeded,
    });
    let mut selection_error = None;
    let parsed = reader
        .deserialize_map(Ledger {
            remaining: &remaining,
            retain,
            selection_error: &mut selection_error,
        })
        .and_then(|sessions| {
            reader.end()?;
            Ok(sessions)
        });
    parsed.map_err(|_| {
        if exceeded.get() {
            OVERSIZED.to_owned()
        } else {
            selection_error.unwrap_or_else(|| INVALID.to_owned())
        }
    })
}

// serde_json reads through the meter one byte at a time. Buffer the pipe
// underneath it and reset the budget after each completed array element.
struct RecordReader<'a, R> {
    reader: R,
    remaining: &'a Cell<usize>,
    exceeded: &'a Cell<bool>,
}

impl<R: Read> Read for RecordReader<'_, R> {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if output.is_empty() {
            return Ok(0);
        }
        let allowed = self.remaining.get().min(output.len());
        if allowed == 0 {
            if self.reader.read(&mut output[..1])? == 0 {
                return Ok(0);
            }
            self.exceeded.set(true);
            return Err(io::Error::other(OVERSIZED));
        }
        let read = self.reader.read(&mut output[..allowed])?;
        self.remaining.set(self.remaining.get() - read);
        Ok(read)
    }
}

struct Ledger<'a> {
    remaining: &'a Cell<usize>,
    retain: &'a mut dyn FnMut(&Value) -> Result<bool, String>,
    selection_error: &'a mut Option<String>,
}

impl<'de> DeserializeSeed<'de> for Ledger<'_> {
    type Value = Vec<Value>;

    fn deserialize<D: de::Deserializer<'de>>(
        self,
        deserializer: D,
    ) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for Ledger<'_> {
    type Value = Vec<Value>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an object containing a sessions array")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut sessions = None;
        while let Some(key) = map.next_key::<String>()? {
            if key == "sessions" {
                if sessions.is_some() {
                    return Err(de::Error::duplicate_field("sessions"));
                }
                sessions = Some(map.next_value_seed(Ledger {
                    remaining: self.remaining,
                    retain: &mut *self.retain,
                    selection_error: &mut *self.selection_error,
                })?);
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        sessions.ok_or_else(|| de::Error::missing_field("sessions"))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut sessions = Vec::new();
        while let Some(session) = seq.next_element::<Value>()? {
            self.remaining.set(OUTPUT_LIMIT);
            match (self.retain)(&session) {
                Ok(true) => sessions.push(session),
                Ok(false) => {}
                Err(error) => {
                    *self.selection_error = Some(error);
                    return Err(de::Error::custom(INVALID));
                }
            }
        }
        Ok(sessions)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(unix)]
    #[test]
    fn reads_past_the_old_aggregate_limit_and_preserves_the_tail() {
        let unused = json!({"id":"unrelated","title":"x".repeat(1024 * 1024)}).to_string();
        let kept = json!({"id":"archived","archived_at":"2026-12-09"});
        let input = format!(r#"{{"sessions":[{}{}]}}"#, (unused + ",").repeat(17), kept);
        assert!(input.len() > 16 * 1024 * 1024);
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::write(&path, input).unwrap();
        let mut command = Command::new("/bin/cat");
        command.arg(&path);
        let sessions = read_command(command, |row| Ok(row["id"] == "archived"));
        std::fs::remove_file(path).unwrap();
        assert_eq!(sessions.unwrap(), vec![kept]);
    }

    #[test]
    fn rejects_invalid_incomplete_and_oversized_output() {
        for malformed in [
            r#"{}"#,
            r#"{"sessions":{} }"#,
            r#"{"sessions":[],"sessions":[]}"#,
            r#"{"sessions":[{}"#,
            r#"{"sessions":[]} trailing"#,
        ] {
            assert_eq!(
                parse(malformed.as_bytes(), &mut |_| Ok(true)).unwrap_err(),
                INVALID
            );
        }
        let oversized = json!({"sessions":[{"id":"x".repeat(OUTPUT_LIMIT)}]}).to_string();
        assert_eq!(
            parse(oversized.as_bytes(), &mut |_| Ok(false)).unwrap_err(),
            OVERSIZED
        );
    }

    fn create_v030_store(path: &Path, wal: bool) -> rusqlite::Connection {
        let db = rusqlite::Connection::open(path).unwrap();
        if wal {
            db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
                .unwrap();
        }
        db.execute_batch(coven_threads_core::WARD_AUDIT_SCHEMA_SQL)
            .unwrap();
        db.execute_batch(
            r#"CREATE TABLE sessions (
                id TEXT PRIMARY KEY NOT NULL,
                project_root TEXT NOT NULL,
                harness TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                exit_code INTEGER,
                archived_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                conversation_id TEXT,
                labels TEXT,
                visibility TEXT NOT NULL DEFAULT 'private',
                familiar_id TEXT,
                execution_binding_json TEXT,
                external INTEGER NOT NULL DEFAULT 0,
                transcript_path TEXT,
                transcript_indexed_at TEXT
            );"#,
        )
        .unwrap();
        db
    }

    #[test]
    fn cold_store_direct_sqlite_reads_create_zero_sidecars_and_match_json_shape() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        {
            let db = create_v030_store(&path, false);
            db.execute(
                "INSERT INTO sessions(id,project_root,harness,title,status,created_at,updated_at,familiar_id) \
                 VALUES ('s1','/tmp/w','coven-code','T1','completed','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z','f1')",
                [],
            )
            .unwrap();
            db.execute(
                "INSERT INTO sessions(id,project_root,harness,title,status,created_at,updated_at,familiar_id) \
                 VALUES ('unrelated','/tmp/w','coven-code','Other','completed','2026-09-02T00:00:00Z','2026-09-02T00:00:00Z','f2')",
                [],
            )
            .unwrap();
        }
        assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 1);
        let row = read_session_sqlite(&path, "s1").expect("direct lookup");
        assert_eq!(
            row,
            json!({
                "id": "s1",
                "project_root": "/tmp/w",
                "harness": "coven-code",
                "title": "T1",
                "status": "completed",
                "exit_code": null,
                "archived_at": null,
                "created_at": "2026-09-01T00:00:00Z",
                "updated_at": "2026-09-01T00:00:00Z",
                "conversation_id": null,
                "familiar_id": "f1",
                "execution_binding": null,
                "labels": [],
                "visibility": "private",
                "external": false,
                "transcript_path": null,
            })
        );
        assert!(read_session_sqlite(&path, "missing").is_none());
        let listed = list_sessions_sqlite(&path, &["s1".into()], |_| Ok(true))
            .unwrap()
            .expect("direct list");
        assert_eq!(listed["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(listed["sessions"][0]["id"], "s1");
        // Cold store read must never leave -wal or -shm sidecars behind.
        assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 1);
    }

    #[test]
    fn active_wal_direct_sqlite_reads_work_with_and_without_shm() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("coven.sqlite3");
        let db = create_v030_store(&path, true);
        db.execute(
            "INSERT INTO sessions(id,project_root,harness,title,status,created_at,updated_at,familiar_id,conversation_id) \
             VALUES ('wal-1','/tmp/w','coven-code','Live','completed','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z','f1','grp-1')",
            [],
        )
        .unwrap();
        // With live WAL + -shm open:
        let live = read_session_sqlite(&path, "wal-1").expect("live wal read");
        assert_eq!(live["id"], "wal-1");
        let conv = list_conversation_sqlite(&path, "wal-1", "grp-1", "/tmp/w", "coven-code")
            .expect("live conversation read");
        assert_eq!(conv["sessions"].as_array().unwrap().len(), 1);
        // Simulate uncheckpointed WAL without -shm (tests CoW / temp snapshot path):
        let shm = home.path().join("coven.sqlite3-shm");
        if shm.exists() {
            let wal_bytes = std::fs::read(home.path().join("coven.sqlite3-wal")).unwrap();
            let db_bytes = std::fs::read(&path).unwrap();
            drop(db);
            let isolated = tempfile::tempdir().unwrap();
            let iso_db = isolated.path().join("coven.sqlite3");
            std::fs::write(&iso_db, db_bytes).unwrap();
            std::fs::write(isolated.path().join("coven.sqlite3-wal"), wal_bytes).unwrap();
            let snap = read_session_sqlite(&iso_db, "wal-1").expect("snapshot wal read");
            assert_eq!(snap["id"], "wal-1");
            assert!(!isolated.path().join("coven.sqlite3-shm").exists());
        }
    }

    #[test]
    fn missing_or_incompatible_store_falls_back_cleanly() {
        let home = tempfile::tempdir().unwrap();
        let missing = home.path().join("coven.sqlite3");
        assert!(read_session_sqlite(&missing, "s1").is_none());
        assert!(list_sessions_sqlite(&missing, &["s1".into()], |_| Ok(true))
            .unwrap()
            .is_none());

        // Legacy DB without expected sessions columns falls back cleanly.
        let legacy = home.path().join("legacy.sqlite3");
        {
            let db = rusqlite::Connection::open(&legacy).unwrap();
            db.execute_batch("CREATE TABLE sessions(id TEXT PRIMARY KEY);")
                .unwrap();
        }
        assert!(read_session_sqlite(&legacy, "s1").is_none());
        assert!(list_sessions_sqlite(&legacy, &["s1".into()], |_| Ok(true))
            .unwrap()
            .is_none());
    }
}
