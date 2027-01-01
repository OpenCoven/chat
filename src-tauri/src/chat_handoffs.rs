//! Handoffs (#782): a turn Chat starts in one familiar's chat on behalf of
//! another. The turn itself is an ordinary send (see `HandoffInput` in
//! `coven_runtime.rs`); this module keeps the small index that lets the
//! sender's side find it again after a restart.
//!
//! The index holds identifiers and outcomes only. The brief and the reply stay
//! in the receiver's transcript, where every other turn's text lives, and are
//! read from there when the window asks.

use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
    sync::Mutex,
};

use super::{read_budgeted_events, validate_id, TOO_LARGE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub(crate) const FILE: &str = "chat-handoffs-v1.json";
/// The index never needs more than this; anything larger was not written by Chat.
const LIMIT: usize = 256 * 1024;
/// Entries kept, newest last. Older handoffs stay readable in their chats.
const KEEP: usize = 200;
/// Handoffs returned to the window for one familiar, newest first.
const LISTED: usize = 20;
/// One shared budget for all transcript reads and one for the returned event arrays.
const EVENTS_LIMIT: usize = 512 * 1024;

pub(crate) const UNREADABLE: &str =
    "Chat couldn't read its handoff records. Open Handoffs to review recovery options.";
const UNAVAILABLE: &str = "Chat's handoff records are unavailable.";
const NOT_SAVED: &str = "Chat couldn't save its handoff record, so the handoff wasn't sent.";

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Entry {
    pub(crate) run_id: String,
    pub(crate) from_familiar_id: String,
    pub(crate) from_session_id: Option<String>,
    pub(crate) to_familiar_id: String,
    /// Set when the receiver's session starts.
    pub(crate) to_session_id: Option<String>,
    pub(crate) started_ms: u64,
    /// `run_outcome`'s word once the turn has ended.
    pub(crate) outcome: Option<String>,
}

fn validate(entry: &Entry) -> Result<(), String> {
    for id in [
        &entry.run_id,
        &entry.from_familiar_id,
        &entry.to_familiar_id,
    ] {
        validate_id(id).map_err(|_| UNREADABLE)?;
    }
    for id in [&entry.from_session_id, &entry.to_session_id]
        .into_iter()
        .flatten()
    {
        validate_id(id).map_err(|_| UNREADABLE)?;
    }
    if let Some(outcome) = &entry.outcome {
        if !matches!(
            outcome.as_str(),
            "completed" | "unfinished" | "stopped" | "failed"
        ) {
            return Err(UNREADABLE.into());
        }
    }
    Ok(())
}

/// Every recorded handoff, oldest first. A missing index is an empty one; an
/// index Chat can't read is an error, never an empty list.
pub(crate) fn load(data: &Path) -> Result<Vec<Entry>, String> {
    match inspect(data)? {
        Index::Ready(entries) => Ok(entries),
        Index::Damaged(_) => Err(UNREADABLE.into()),
    }
}

enum Index {
    Ready(Vec<Entry>),
    Damaged(String),
}

// Only offer recovery for bytes we could actually read. Never move an
// inaccessible file, directory or link, even if the window asks us to.
fn inspect(data: &Path) -> Result<Index, String> {
    let path = data.join(FILE);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Index::Ready(Vec::new()))
        }
        _ => return Err(UNAVAILABLE.into()),
    };
    let mut bytes = Vec::new();
    File::open(&path)
        .map_err(|_| UNAVAILABLE)?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() <= LIMIT {
        if let Ok(entries) = serde_json::from_slice::<Vec<Entry>>(&bytes) {
            if entries.len() <= KEEP && entries.iter().all(|entry| validate(entry).is_ok()) {
                return Ok(Index::Ready(entries));
            }
        }
    }
    let token = Sha256::new()
        .chain_update(metadata.len().to_le_bytes())
        .chain_update(&bytes)
        .finalize();
    Ok(Index::Damaged(format!("{token:x}")))
}

pub(crate) fn reset(data: &Path, token: &str) -> Result<Value, String> {
    let _guard = LOCK.lock().map_err(|_| UNAVAILABLE)?;
    if !matches!(inspect(data)?, Index::Damaged(current) if current == token) {
        return Err("The records changed. Try again to check them first.".into());
    }
    let backup = format!("chat-handoffs-{}.bak", uuid::Uuid::new_v4());
    move_aside(data, &backup)?;
    Ok(json!({"backup":backup}))
}

fn move_aside(data: &Path, backup: &str) -> Result<(), String> {
    fs::rename(data.join(FILE), data.join(backup))
        .map_err(|_| "Chat couldn't back up the handoff records. Nothing was reset.".into())
}

fn persist(data: &Path, entries: &[Entry]) -> Result<(), String> {
    let bytes = serde_json::to_vec(entries).map_err(|_| NOT_SAVED)?;
    if bytes.len() > LIMIT {
        return Err(NOT_SAVED.into());
    }
    fs::create_dir_all(data).map_err(|_| NOT_SAVED)?;
    let temporary = data.join(format!("chat-handoffs-{}.tmp", uuid::Uuid::new_v4()));
    let write = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|_| NOT_SAVED)?;
        file.write_all(&bytes).map_err(|_| NOT_SAVED)?;
        file.sync_all().map_err(|_| NOT_SAVED)?;
        fs::rename(&temporary, data.join(FILE)).map_err(|_| NOT_SAVED)?;
        Ok::<_, String>(())
    })();
    if write.is_err() && temporary.exists() {
        if let Err(error) = fs::remove_file(&temporary) {
            eprintln!("Cannot clean incomplete handoff record: {error}");
        }
    }
    write
}

fn update(data: &Path, change: impl FnOnce(&mut Vec<Entry>)) -> Result<(), String> {
    let _guard = LOCK.lock().map_err(|_| UNAVAILABLE)?;
    let mut entries = load(data)?;
    change(&mut entries);
    if entries.len() > KEEP {
        let excess = entries.len() - KEEP;
        entries.drain(..excess);
    }
    persist(data, &entries)
}

/// Records a handoff before its turn starts, so a handoff Chat can't record is
/// never sent.
pub(crate) fn record_start(data: &Path, entry: Entry) -> Result<(), String> {
    validate(&entry)?;
    update(data, |entries| {
        entries.retain(|existing| existing.run_id != entry.run_id);
        entries.push(entry);
    })
}

/// Names the receiver's session once the engine reports it.
pub(crate) fn record_session(data: &Path, run_id: &str, session_id: &str) -> Result<(), String> {
    validate_id(session_id)?;
    update(data, |entries| {
        for entry in entries.iter_mut().filter(|entry| entry.run_id == run_id) {
            entry
                .to_session_id
                .get_or_insert_with(|| session_id.to_owned());
        }
    })
}

/// Records how the turn ended. An outcome already recorded is kept.
pub(crate) fn record_outcome(data: &Path, run_id: &str, outcome: &str) -> Result<(), String> {
    update(data, |entries| {
        for entry in entries.iter_mut().filter(|entry| entry.run_id == run_id) {
            entry.outcome.get_or_insert_with(|| outcome.to_owned());
        }
    })
}

/// What the window shows for one handoff. `active` says whether the turn is the
/// run in progress right now.
pub(crate) fn status(entry: &Entry, active: bool, deleted: bool) -> &'static str {
    if active {
        return "working";
    }
    if deleted {
        return "gone";
    }
    match entry.outcome.as_deref() {
        Some("completed") => "finished",
        Some("unfinished") => "unfinished",
        Some("stopped") => "stopped",
        Some("failed") => "failed",
        _ => "interrupted",
    }
}

/// The handoffs `familiar` sent or received, newest first, each with its saved
/// turn when Chat still has it.
pub(crate) fn list(
    data: &Path,
    familiar: &str,
    is_active: impl Fn(&str) -> bool,
) -> Result<Value, String> {
    validate_id(familiar)?;
    let entries = {
        let _guard = LOCK.lock().map_err(|_| UNAVAILABLE)?;
        match inspect(data)? {
            Index::Ready(entries) => entries,
            Index::Damaged(token) => return Ok(json!({"resetToken":token})),
        }
    };
    let mut remaining = EVENTS_LIMIT;
    let mut payload = EVENTS_LIMIT;
    let lifecycle = crate::chat_lifecycle::load(data)?;
    let mut listed = Vec::new();
    for entry in entries
        .iter()
        .rev()
        .filter(|entry| entry.from_familiar_id == familiar || entry.to_familiar_id == familiar)
        .take(LISTED)
    {
        let deleted = entry.to_session_id.as_ref().is_some_and(|id| {
            lifecycle.get(id) == Some(&crate::chat_lifecycle::Lifecycle::Deleted)
        });
        let active = is_active(&entry.run_id);
        let mut item = json!({
            "runId": entry.run_id,
            "fromFamiliarId": entry.from_familiar_id,
            "fromSessionId": entry.from_session_id,
            "toFamiliarId": entry.to_familiar_id,
            "toSessionId": entry.to_session_id,
            "startedMs": entry.started_ms,
            "status": status(entry, active, deleted),
        });
        if let (Some(session), false) = (&entry.to_session_id, deleted) {
            match read_budgeted_events(data, session, &mut remaining) {
                Ok(Some(events)) => {
                    let size = serde_json::to_vec(&events).map_or(usize::MAX, |bytes| bytes.len());
                    if size > payload {
                        item["tooLarge"] = json!(true);
                    } else {
                        payload -= size;
                        item["events"] = Value::Array(events);
                    }
                }
                Ok(None) if active => (),
                Ok(None) => item["missing"] = json!(true),
                Err(reason) if reason == TOO_LARGE => item["tooLarge"] = json!(true),
                Err(_) => item["unreadable"] = json!(true),
            }
        }
        listed.push(item);
    }
    Ok(json!({ "handoffs": listed }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Scratch(PathBuf);
    impl Scratch {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn scratch() -> Scratch {
        let path = std::env::temp_dir().join(format!("chat-handoffs-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Scratch(path)
    }

    fn entry(run: &str, from: &str, to: &str) -> Entry {
        Entry {
            run_id: run.into(),
            from_familiar_id: from.into(),
            from_session_id: Some("from-session".into()),
            to_familiar_id: to.into(),
            to_session_id: None,
            started_ms: 1,
            outcome: None,
        }
    }

    #[test]
    fn a_missing_index_is_empty_and_an_unreadable_one_is_an_error() {
        let data = scratch();
        assert_eq!(load(data.path()).unwrap(), Vec::new());
        fs::write(data.path().join(FILE), b"not json").unwrap();
        assert_eq!(load(data.path()).unwrap_err(), UNREADABLE);
        assert!(list(data.path(), "astra", |_| false).unwrap()["resetToken"].is_string());
    }

    #[test]
    fn records_start_session_and_outcome_once() {
        let data = scratch();
        record_start(data.path(), entry("run-1", "astra", "cody")).unwrap();
        record_session(data.path(), "run-1", "cody-session").unwrap();
        record_session(data.path(), "run-1", "other-session").unwrap();
        record_outcome(data.path(), "run-1", "completed").unwrap();
        record_outcome(data.path(), "run-1", "failed").unwrap();
        let saved = load(data.path()).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].to_session_id.as_deref(), Some("cody-session"));
        assert_eq!(saved[0].outcome.as_deref(), Some("completed"));
    }

    #[test]
    fn keeps_the_newest_entries_only() {
        let data = scratch();
        for index in 0..KEEP + 5 {
            record_start(data.path(), entry(&format!("run-{index}"), "astra", "cody")).unwrap();
        }
        let saved = load(data.path()).unwrap();
        assert_eq!(saved.len(), KEEP);
        assert_eq!(saved[0].run_id, "run-5");
    }

    #[test]
    fn refuses_entries_and_outcomes_it_did_not_write() {
        let data = scratch();
        let mut bad = entry("run-1", "astra", "cody");
        bad.outcome = Some("exploded".into());
        assert_eq!(record_start(data.path(), bad).unwrap_err(), UNREADABLE);
        let mut forged = entry("run-1", "../astra", "cody");
        forged.outcome = None;
        assert_eq!(record_start(data.path(), forged).unwrap_err(), UNREADABLE);
    }

    #[test]
    fn status_reads_the_active_run_first_then_deletion_then_the_outcome() {
        let mut item = entry("run-1", "astra", "cody");
        assert_eq!(status(&item, true, false), "working");
        assert_eq!(status(&item, false, false), "interrupted");
        item.outcome = Some("completed".into());
        assert_eq!(status(&item, false, false), "finished");
        assert_eq!(status(&item, false, true), "gone");
        for (outcome, shown) in [
            ("unfinished", "unfinished"),
            ("stopped", "stopped"),
            ("failed", "failed"),
        ] {
            item.outcome = Some(outcome.into());
            assert_eq!(status(&item, false, false), shown);
        }
    }

    #[test]
    fn lists_both_directions_newest_first_with_the_receivers_turn() {
        let data = scratch();
        let transcripts = data.path().join("coven-transcripts");
        fs::create_dir_all(&transcripts).unwrap();
        fs::write(
            transcripts.join("cody-session.jsonl"),
            "{\"type\":\"user\",\"source\":\"chat-input\",\"session_id\":\"cody-session\"}\n",
        )
        .unwrap();
        record_start(data.path(), entry("run-1", "astra", "cody")).unwrap();
        record_session(data.path(), "run-1", "cody-session").unwrap();
        record_outcome(data.path(), "run-1", "completed").unwrap();
        record_start(data.path(), entry("run-2", "cody", "astra")).unwrap();
        record_start(data.path(), entry("run-3", "sage", "nova")).unwrap();

        let listed = list(data.path(), "astra", |run| run == "run-2").unwrap();
        let handoffs = listed["handoffs"].as_array().unwrap();
        assert_eq!(handoffs.len(), 2);
        assert_eq!(handoffs[0]["runId"], "run-2");
        assert_eq!(handoffs[0]["status"], "working");
        assert_eq!(handoffs[1]["status"], "finished");
        assert_eq!(handoffs[1]["events"][0]["source"], "chat-input");
    }

    #[test]
    fn a_deleted_receiver_chat_is_gone_and_its_turn_is_not_read() {
        let data = scratch();
        record_start(data.path(), entry("run-1", "astra", "cody")).unwrap();
        record_session(data.path(), "run-1", "cody-session").unwrap();
        record_outcome(data.path(), "run-1", "completed").unwrap();
        fs::write(
            data.path().join("chat-lifecycle-v1.json"),
            "{\"cody-session\":\"deleted\"}",
        )
        .unwrap();
        let listed = list(data.path(), "astra", |_| false).unwrap();
        assert_eq!(listed["handoffs"][0]["status"], "gone");
        assert!(listed["handoffs"][0].get("events").is_none());
    }

    #[test]
    fn missing_transcript_preserves_the_outcome() {
        let data = scratch();
        record_start(data.path(), entry("run-1", "astra", "cody")).unwrap();
        record_session(data.path(), "run-1", "missing-session").unwrap();
        record_outcome(data.path(), "run-1", "completed").unwrap();
        let listed = list(data.path(), "cody", |_| false).unwrap();
        assert_eq!(listed["handoffs"][0]["status"], "finished");
        assert_eq!(listed["handoffs"][0]["missing"], true);
        for outcome in ["stopped", "failed"] {
            record_start(data.path(), entry("other", "astra", "cody")).unwrap();
            record_session(data.path(), "other", "missing").unwrap();
            record_outcome(data.path(), "other", outcome).unwrap();
            assert_eq!(
                list(data.path(), "astra", |_| false).unwrap()["handoffs"][0]["status"],
                outcome
            );
        }
    }

    #[test]
    fn reset_only_moves_the_damaged_index_that_was_reviewed() {
        let data = scratch();
        let path = data.path().join(FILE);
        let mut newer = json!([entry("run", "astra", "cody")]);
        newer[0]["futureField"] = json!(true);
        let bytes = serde_json::to_vec(&newer).unwrap();
        fs::write(&path, &bytes).unwrap();
        let result = list(data.path(), "astra", |_| false).unwrap();
        let token = result["resetToken"].as_str().unwrap();
        assert!(move_aside(data.path(), "missing/backup").is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        fs::write(&path, b"[]").unwrap();
        assert!(reset(data.path(), token).is_err());
        fs::write(&path, &bytes).unwrap();
        let moved = reset(data.path(), token).unwrap();
        assert_eq!(
            fs::read(data.path().join(moved["backup"].as_str().unwrap())).unwrap(),
            bytes
        );
        assert!(reset(data.path(), token).is_err());
        fs::create_dir(&path).unwrap();
        assert!(list(data.path(), "astra", |_| false).is_err());
        assert!(reset(data.path(), token).is_err());
        fs::remove_dir(&path).unwrap();
        record_start(data.path(), entry("new", "astra", "cody")).unwrap();
        assert_eq!(load(data.path()).unwrap()[0].run_id, "new");
    }

    #[test]
    fn twenty_large_turns_share_one_read_and_response_budget() {
        let data = scratch();
        let dir = data.path().join("coven-transcripts");
        fs::create_dir_all(&dir).unwrap();
        let line = format!("{{\"text\":\"{}\"}}\n", "x".repeat(250 * 1024));
        for n in 0..LISTED {
            let id = format!("run-{n}");
            record_start(data.path(), entry(&id, "astra", "cody")).unwrap();
            record_session(data.path(), &id, &id).unwrap();
            fs::write(dir.join(format!("{id}.jsonl")), &line).unwrap();
        }
        let result = list(data.path(), "astra", |_| false).unwrap();
        let rows = result["handoffs"].as_array().unwrap();
        assert_eq!(rows.len(), 20);
        assert_eq!(rows.iter().filter(|r| r["tooLarge"] == true).count(), 18);
        let returned = serde_json::to_vec(&result).unwrap().len();
        eprintln!(
            "20 turns: {} bytes on disk, {returned} bytes returned",
            line.len() * LISTED
        );
        assert!(returned < EVENTS_LIMIT);
    }
}
