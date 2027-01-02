use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

use crate::chat_lifecycle::{self, Lifecycle};
use serde_json::{json, Value};

const FILE: &str = "chat-canonical-v1.json";
const LIMIT: usize = 2 * 1024 * 1024;
const ENTRY_LIMIT: usize = 10_000;
type Heads = BTreeMap<String, Option<String>>;

#[derive(Clone, Debug, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    unix: (u64, u64, i64, i64),
}

fn file_stamp(metadata: &fs::Metadata) -> FileStamp {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    FileStamp {
        len: metadata.len(),
        modified: metadata.modified().ok(),
        #[cfg(unix)]
        unix: (
            metadata.dev(),
            metadata.ino(),
            metadata.ctime(),
            metadata.ctime_nsec(),
        ),
    }
}

struct CachedHeads {
    path: PathBuf,
    stamp: FileStamp,
    heads: Heads,
}

static CANONICAL_CACHE: Mutex<Option<CachedHeads>> = Mutex::new(None);

pub(crate) fn load(data: &Path) -> Result<Heads, String> {
    let path = data.join(FILE);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Heads::new()),
        Err(_) => {
            return Err(
                "Chat's record of which chat belongs to each familiar could not be checked.".into(),
            )
        }
    };
    if !metadata.is_file() || metadata.len() > LIMIT as u64 {
        return Err("Chat's record of which chat belongs to each familiar is unreadable or larger than 2 MiB; it was left unchanged.".into());
    }
    let stamp = file_stamp(&metadata);
    if let Ok(guard) = CANONICAL_CACHE.lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.path == path && cached.stamp == stamp {
                return Ok(cached.heads.clone());
            }
        }
    }
    let mut bytes = Vec::new();
    File::open(&path)
        .map_err(|_| "Chat's record of which chat belongs to each familiar could not be opened.")?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Chat's record of which chat belongs to each familiar could not be read.")?;
    if bytes.len() > LIMIT {
        return Err(
            "Chat's record of which chat belongs to each familiar is larger than 2 MiB.".into(),
        );
    }
    let heads: Heads = serde_json::from_slice(&bytes).map_err(|_| {
        "Chat's record of which chat belongs to each familiar is unreadable; it was left unchanged."
    })?;
    validate(&heads)?;
    if let Ok(after) = fs::symlink_metadata(&path) {
        if after.is_file() && file_stamp(&after) == stamp {
            if let Ok(mut guard) = CANONICAL_CACHE.lock() {
                *guard = Some(CachedHeads {
                    path,
                    stamp,
                    heads: heads.clone(),
                });
            }
        }
    }
    Ok(heads)
}

fn validate(heads: &Heads) -> Result<(), String> {
    if heads.len() > ENTRY_LIMIT {
        return Err("Chat's record of which chat belongs to each familiar lists more than 10,000 familiars.".into());
    }
    for (familiar, head) in heads {
        crate::coven_runtime::validate_id(familiar)?;
        if let Some(head) = head {
            crate::coven_runtime::validate_id(head)?;
        }
    }
    Ok(())
}

fn save(data: &Path, heads: &Heads) -> Result<(), String> {
    validate(heads)?;
    let bytes = serde_json::to_vec(heads)
        .map_err(|_| "Chat's record of which chat belongs to each familiar could not be saved.")?;
    let result = chat_lifecycle::persist(data, FILE, &bytes);
    if result.is_ok() {
        let path = data.join(FILE);
        let refreshed = fs::symlink_metadata(&path)
            .ok()
            .filter(|metadata| metadata.is_file())
            .map(|metadata| CachedHeads {
                path,
                stamp: file_stamp(&metadata),
                heads: heads.clone(),
            });
        if let Ok(mut guard) = CANONICAL_CACHE.lock() {
            *guard = refreshed;
        }
    }
    result
}

pub(crate) fn head(data: &Path, familiar: &str) -> Result<Option<String>, String> {
    crate::coven_runtime::validate_id(familiar)?;
    visible_head(data, load(data)?.remove(familiar).flatten())
}

// The caller holds STORAGE_LOCK through discovery and reservation. The ledger
// can only add unclaimed Chat transcripts or deleted sessions (see project).
pub(crate) fn prepare_send(
    data: &Path,
    familiar: &str,
    reconcile: impl FnOnce() -> Result<(), String>,
) -> Result<Option<String>, String> {
    profile_stage!(prepare_send);
    crate::coven_runtime::validate_id(familiar)?;
    let mut heads = load(data)?;
    if let Some(id) = heads.remove(familiar) {
        return visible_head(data, id);
    }
    if needs_discovery(data, &heads)? {
        reconcile()?;
        ensure_empty(data, familiar)?;
        return head(data, familiar);
    }
    heads.insert(familiar.to_owned(), None);
    save(data, &heads)?;
    Ok(None)
}

fn needs_discovery(data: &Path, heads: &Heads) -> Result<bool, String> {
    if chat_lifecycle::load(data)?
        .values()
        .any(|state| *state == Lifecycle::Deleted)
    {
        return Ok(true);
    }
    let directory = crate::coven_runtime::transcripts_dir(data, false)?;
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Ok(true),
    };
    let claimed: HashSet<_> = heads.values().flatten().map(String::as_str).collect();
    for entry in entries {
        let Ok(entry) = entry else { return Ok(true) };
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".jsonl")) else {
            return Ok(true);
        };
        // On case-insensitive volumes a filename alone cannot prove which
        // session the transcript names. Check its bounded origin marker.
        if !claimed.contains(id) || !crate::chat_origin::has_chat_origin(data, id)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn visible_head(data: &Path, head: Option<String>) -> Result<Option<String>, String> {
    match head {
        Some(id) if chat_lifecycle::state(data, &id)? != Lifecycle::Deleted => Ok(Some(id)),
        _ => Ok(None),
    }
}

// Callers serialize every canonical transaction with STORAGE_LOCK.
pub(crate) fn project(
    data: &Path,
    sessions: &[Value],
    mut lookup: impl FnMut(&str) -> Option<Value>,
) -> Result<Vec<Value>, String> {
    let mut heads = load(data)?;
    let before = heads.clone();
    let claimed: HashSet<&str> = heads.values().filter_map(|id| id.as_deref()).collect();
    let mut newest: BTreeMap<&str, &Value> = BTreeMap::new();
    for session in sessions {
        let Some(familiar) = session["familiarId"].as_str() else {
            continue;
        };
        crate::coven_runtime::validate_id(familiar)?;
        if heads.contains_key(familiar)
            || session["id"]
                .as_str()
                .is_some_and(|id| claimed.contains(id))
        {
            continue;
        }
        let candidate = newest.entry(familiar).or_insert(session);
        if (session["updatedAt"].as_str(), session["id"].as_str())
            > (candidate["updatedAt"].as_str(), candidate["id"].as_str())
        {
            *candidate = session;
        }
    }
    for (familiar, session) in newest {
        let id = session["id"]
            .as_str()
            .ok_or("Coven listed a chat without a usable identifier.")?;
        heads.insert(familiar.to_owned(), Some(id.to_owned()));
    }
    if heads != before {
        save(data, &heads)?;
    }
    let states = chat_lifecycle::load(data)?;
    let mut by_key: HashMap<(&str, &str), &Value> = HashMap::with_capacity(sessions.len());
    for session in sessions {
        if let (Some(id), Some(familiar)) = (session["id"].as_str(), session["familiarId"].as_str())
        {
            by_key.entry((id, familiar)).or_insert(session);
        }
    }
    let mut result = Vec::new();
    for (familiar, id) in heads {
        let Some(id) = id else { continue };
        if states.get(&id) == Some(&Lifecycle::Deleted) {
            continue;
        }
        let matches_head = |session: &Value| {
            session["id"].as_str() == Some(&id) && session["familiarId"].as_str() == Some(&familiar)
        };
        // Check the exact identity before reporting a missing head. Keep an
        // unavailable head visible so it cannot be mistaken for a fresh chat.
        let mut session = by_key
            .get(&(id.as_str(), familiar.as_str()))
            .copied()
            .cloned()
            .or_else(|| lookup(&id).filter(matches_head))
            .unwrap_or_else(|| {
                json!({"id":id,"familiarId":familiar,"title":"Unavailable chat","unavailable":true})
            });
        session["archived"] = Value::Bool(states.get(&id) == Some(&Lifecycle::Archived));
        result.push(session);
    }
    result.sort_by(|a, b| b["updatedAt"].as_str().cmp(&a["updatedAt"].as_str()));
    Ok(result)
}

pub(crate) fn require_current(data: &Path, id: &str) -> Result<String, String> {
    load(data)?
        .into_iter()
        .find_map(|(familiar, head)| (head.as_deref() == Some(id)).then_some(familiar))
        .ok_or_else(|| {
            "This conversation is no longer this familiar's current chat. Reopen the familiar from the sidebar to continue.".into()
        })
}

pub(crate) fn ensure_empty(data: &Path, familiar: &str) -> Result<(), String> {
    let mut heads = load(data)?;
    if !heads.contains_key(familiar) {
        heads.insert(familiar.to_owned(), None);
        save(data, &heads)?;
    }
    Ok(())
}

pub(crate) fn advance(
    data: &Path,
    familiar: &str,
    parent: Option<&str>,
    id: &str,
) -> Result<(), String> {
    crate::coven_runtime::validate_id(familiar)?;
    let mut heads = load(data)?;
    let visible = match heads.get(familiar).and_then(|value| value.as_deref()) {
        Some(current) if chat_lifecycle::state(data, current)? != Lifecycle::Deleted => {
            Some(current)
        }
        _ => None,
    };
    if visible != parent {
        return Err(
            "This familiar's chat has changed since the run started, so the run cannot save its reply here."
                .into(),
        );
    }
    crate::chat_origin::require_chat_origin(data, id)?;
    chat_lifecycle::require_active(data, id)?;
    // Starting over after a crash must not inherit the previous chat's
    // refinements. Normal deletion clears this entry after removing Recall.
    if parent.is_none() && heads.get(familiar).is_some_and(Option::is_some) {
        crate::coven_runtime::recall::forget(data, familiar)?;
    }
    heads.insert(familiar.to_owned(), Some(id.to_owned()));
    save(data, &heads)
}

pub(crate) fn clear(data: &Path, id: &str) -> Result<(), String> {
    let mut heads = load(data)?;
    let familiar = heads
        .iter()
        .find_map(|(familiar, head)| (head.as_deref() == Some(id)).then(|| familiar.clone()))
        .ok_or_else(|| {
            "This conversation is no longer this familiar's current chat. Reopen the familiar from the sidebar to continue.".to_owned()
        })?;
    // An explicit empty head is a durable reset, not permission to rediscover an older chat.
    heads.insert(familiar, None);
    save(data, &heads)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn captured(data: &Path, id: &str, date: &str) -> Value {
        fs::create_dir_all(data.join("coven-transcripts")).unwrap();
        fs::write(
            data.join("coven-transcripts").join(format!("{id}.jsonl")),
            json!({"type":"user","source":"chat-input","session_id":id}).to_string(),
        )
        .unwrap();
        json!({"id":id,"familiarId":"f","updatedAt":date,"title":id,
            "harness":"coven-code","status":"completed","projectRoot":"/work"})
    }

    fn cleanup(data: &Path, ids: &[&str]) {
        for id in ids {
            let path = data.join("coven-transcripts").join(format!("{id}.jsonl"));
            if path.exists() {
                fs::remove_file(path).unwrap();
            }
        }
        for file in [FILE, "chat-lifecycle-v1.json"] {
            if data.join(file).exists() {
                fs::remove_file(data.join(file)).unwrap();
            }
        }
        if data.join("coven-transcripts").exists() {
            fs::remove_dir(data.join("coven-transcripts")).unwrap();
        }
        fs::remove_dir(data).unwrap();
    }

    #[test]
    fn first_send_only_skips_discovery_when_no_other_head_is_possible() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let unexpected = || panic!("unexpected session listing");
        assert_eq!(prepare_send(&data, "f", unexpected).unwrap(), None);
        captured(&data, "one", "2026-12-01");
        advance(&data, "f", None, "one").unwrap();
        assert_eq!(prepare_send(&data, "g", unexpected).unwrap(), None);
        fs::write(data.join("coven-transcripts/one.jsonl"), b"{}").unwrap();
        assert_eq!(
            prepare_send(&data, "h", || Err("missing origin".into())).unwrap_err(),
            "missing origin"
        );
        captured(&data, "one", "2026-12-01");
        let orphan = owned_by(&data, "h", "two", "2026-12-02");
        assert_eq!(
            prepare_send(&data, "h", || {
                project(&data, &[orphan], |_| None)?;
                Ok(())
            })
            .unwrap()
            .as_deref(),
            Some("two")
        );
        assert_eq!(
            prepare_send(&data, "h", unexpected).unwrap().as_deref(),
            Some("two")
        );
        fs::write(data.join("chat-lifecycle-v1.json"), r#"{"gone":"deleted"}"#).unwrap();
        assert_eq!(
            prepare_send(&data, "i", || Err("listing failed".into())).unwrap_err(),
            "listing failed"
        );
        assert!(!load(&data).unwrap().contains_key("i"));
        cleanup(&data, &["one", "two"]);
    }

    #[test]
    fn newest_owned_head_is_chosen_once_and_only_explicit_resume_advances_it() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let old = captured(&data, "old", "2026-09-01");
        let current = captured(&data, "current", "2026-09-02");
        let initial = vec![old.clone(), current.clone()];
        assert_eq!(
            project(&data, &initial, |_| None).unwrap()[0]["id"],
            "current"
        );
        let newer = captured(&data, "newer-unrelated", "2026-09-03");
        let all = vec![old, current.clone(), newer.clone()];
        assert_eq!(project(&data, &all, |_| None).unwrap()[0]["id"], "current");
        assert!(advance(&data, "f", Some("old"), "newer-unrelated").is_err());
        advance(&data, "f", Some("current"), "newer-unrelated").unwrap();
        assert_eq!(
            head(&data, "f").unwrap().as_deref(),
            Some("newer-unrelated")
        );
        assert_eq!(
            project(&data, &all, |_| None).unwrap()[0]["id"],
            "newer-unrelated"
        );
        assert!(require_current(&data, "current").is_err());
        let missing = project(&data, &[current], |_| None).unwrap();
        assert_eq!(missing[0]["id"], "newer-unrelated");
        assert_eq!(missing[0]["unavailable"], true);
        assert_eq!(
            head(&data, "f").unwrap().as_deref(),
            Some("newer-unrelated")
        );
        cleanup(&data, &["old", "current", "newer-unrelated"]);
    }

    #[test]
    fn delete_remains_cleared_after_crash_reload_and_newer_unrelated_history() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let old = captured(&data, "old", "2026-09-01");
        let selected = captured(&data, "selected", "2026-09-02");
        let all = vec![old, selected];
        project(&data, &all, |_| None).unwrap();
        let old_bytes = fs::read(data.join("coven-transcripts/old.jsonl")).unwrap();
        fs::create_dir_all(data.join("cave-imports")).unwrap();
        fs::write(
            data.join("cave-imports/existing.json"),
            "retained import data",
        )
        .unwrap();
        chat_lifecycle::change(&data, "selected", Lifecycle::Archived).unwrap();
        assert_eq!(project(&data, &all, |_| None).unwrap()[0]["archived"], true);
        chat_lifecycle::change(&data, "selected", Lifecycle::Active).unwrap();
        chat_lifecycle::change(&data, "selected", Lifecycle::Deleted).unwrap();
        // Simulate interruption between the tombstone and explicit empty-head commits.
        assert!(project(&data, &all, |_| None).unwrap().is_empty());
        assert_eq!(head(&data, "f").unwrap(), None);
        clear(&data, "selected").unwrap();
        let unrelated = captured(&data, "unrelated", "2026-09-04");
        let mut all = all;
        all.push(unrelated);
        assert!(project(&data, &all, |_| None).unwrap().is_empty());
        assert_eq!(load(&data).unwrap().get("f"), Some(&None));
        assert_eq!(
            fs::read(data.join("coven-transcripts/old.jsonl")).unwrap(),
            old_bytes
        );
        let fresh = captured(&data, "fresh", "2026-09-05");
        advance(&data, "f", None, "fresh").unwrap();
        all.push(fresh);
        assert_eq!(project(&data, &all, |_| None).unwrap()[0]["id"], "fresh");
        assert_eq!(
            fs::read_to_string(data.join("cave-imports/existing.json")).unwrap(),
            "retained import data"
        );
        fs::remove_file(data.join("cave-imports/existing.json")).unwrap();
        fs::remove_dir(data.join("cave-imports")).unwrap();
        cleanup(&data, &["old", "selected", "unrelated", "fresh"]);
    }

    /// Like `captured`, for a named familiar.
    fn owned_by(data: &Path, familiar: &str, id: &str, date: &str) -> Value {
        let mut session = captured(data, id, date);
        session["familiarId"] = json!(familiar);
        session
    }

    // The host half of two user journeys (e2e/journeys/first-run.spec.ts and
    // several-familiars.spec.ts): a familiar's first message starts its one
    // chat, later messages resume only that chat, and two familiars never
    // share or take over each other's.
    #[test]
    fn each_familiar_starts_one_chat_and_resumes_only_its_own() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let changed = "This familiar's chat has changed since the run started";
        for familiar in ["astra", "sol"] {
            ensure_empty(&data, familiar).unwrap();
            assert_eq!(head(&data, familiar).unwrap(), None);
        }

        // First messages: nothing to resume, so each run's session becomes the head.
        let astra = owned_by(&data, "astra", "astra-first", "2026-12-01");
        let sol = owned_by(&data, "sol", "sol-first", "2026-12-02");
        advance(&data, "astra", None, "astra-first").unwrap();
        advance(&data, "sol", None, "sol-first").unwrap();
        assert_eq!(
            head(&data, "astra").unwrap().as_deref(),
            Some("astra-first")
        );
        assert_eq!(head(&data, "sol").unwrap().as_deref(), Some("sol-first"));
        assert_eq!(require_current(&data, "astra-first").unwrap(), "astra");
        assert_eq!(require_current(&data, "sol-first").unwrap(), "sol");

        // A run that started from no chat, or from the other familiar's, can't save here.
        owned_by(&data, "astra", "astra-second", "2026-12-03");
        assert!(advance(&data, "astra", None, "astra-second")
            .unwrap_err()
            .contains(changed));
        assert!(advance(&data, "astra", Some("sol-first"), "astra-second")
            .unwrap_err()
            .contains(changed));
        // Only history Chat wrote can become a head.
        assert_eq!(
            advance(&data, "sol", Some("sol-first"), "from-the-cli").unwrap_err(),
            "This session was not created in Chat. Only app-owned familiar threads can be opened."
        );
        assert_eq!(head(&data, "sol").unwrap().as_deref(), Some("sol-first"));

        // The list shows each familiar's one chat.
        let listed = project(&data, &[astra.clone(), sol.clone()], |_| None).unwrap();
        let mut pairs: Vec<(&str, &str)> = listed
            .iter()
            .map(|session| {
                (
                    session["familiarId"].as_str().unwrap(),
                    session["id"].as_str().unwrap(),
                )
            })
            .collect();
        pairs.sort_unstable();
        assert_eq!(pairs, [("astra", "astra-first"), ("sol", "sol-first")]);
        assert!(listed.iter().all(|session| session["archived"] == false));

        // The next message resumes Astra's chat; Sol's stays as it was.
        advance(&data, "astra", Some("astra-first"), "astra-second").unwrap();
        assert_eq!(
            require_current(&data, "astra-first").unwrap_err(),
            "This conversation is no longer this familiar's current chat. Reopen the familiar from the sidebar to continue."
        );
        assert_eq!(require_current(&data, "astra-second").unwrap(), "astra");
        assert_eq!(head(&data, "sol").unwrap().as_deref(), Some("sol-first"));
        cleanup(&data, &["astra-first", "astra-second", "sol-first"]);
    }

    #[test]
    fn invalid_full_or_corrupt_mapping_is_not_replaced() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&data).unwrap();
        for source in [
            "{invalid".to_owned(),
            " ".repeat(LIMIT + 1),
            r#"{"../invalid":null}"#.to_owned(),
        ] {
            fs::write(data.join(FILE), &source).unwrap();
            assert!(load(&data).is_err());
            assert!(ensure_empty(&data, "f").is_err());
            assert_eq!(fs::read_to_string(data.join(FILE)).unwrap(), source);
        }
        let heads: Heads = (0..=ENTRY_LIMIT)
            .map(|index| (format!("f-{index}"), None))
            .collect();
        assert!(save(&data, &heads).unwrap_err().contains("10,000"));
        cleanup(&data, &[]);
    }

    #[test]
    fn advance_single_load_preserves_error_order_and_refreshes_cache() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        captured(&data, "first", "2026-12-01");
        captured(&data, "second", "2026-12-02");
        captured(&data, "deleted-target", "2026-12-03");
        chat_lifecycle::change(&data, "deleted-target", Lifecycle::Deleted).unwrap();

        // Wrong parent fails before origin/lifecycle checks.
        assert!(advance(&data, "f", Some("wrong"), "not-owned")
            .unwrap_err()
            .contains("changed since the run started"));

        // Missing origin fails cleanly.
        assert_eq!(
            advance(&data, "f", None, "not-owned").unwrap_err(),
            "This session was not created in Chat. Only app-owned familiar threads can be opened."
        );

        // Deleted target fails cleanly without modifying heads.
        assert!(advance(&data, "f", None, "deleted-target").is_err());
        assert_eq!(head(&data, "f").unwrap(), None);

        // Valid advance updates on disk and refreshes CANONICAL_CACHE immediately.
        advance(&data, "f", None, "first").unwrap();
        assert_eq!(head(&data, "f").unwrap().as_deref(), Some("first"));
        advance(&data, "f", Some("first"), "second").unwrap();
        assert_eq!(head(&data, "f").unwrap().as_deref(), Some("second"));

        // External on-disk replacement still invalidates CANONICAL_CACHE via FileStamp.
        let external = json!({"f": "first"}).to_string();
        let tmp = data.join("chat-canonical-v1.external");
        fs::write(&tmp, &external).unwrap();
        fs::rename(&tmp, data.join(FILE)).unwrap();
        assert_eq!(head(&data, "f").unwrap().as_deref(), Some("first"));

        // Clear uses single load and updates both disk and cache.
        clear(&data, "first").unwrap();
        assert_eq!(head(&data, "f").unwrap(), None);
        cleanup(&data, &["first", "second", "deleted-target"]);
    }
}
