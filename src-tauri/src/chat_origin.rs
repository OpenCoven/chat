use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

use serde_json::Value;

/// Chat writes its provenance marker as the second transcript line, straight
/// after the engine's `system/init` event, so this much prefix always covers it.
const ORIGIN_PROBE_LIMIT: u64 = 256 * 1024;
const ORIGIN_CACHE_CAPACITY: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(not(unix))]
    created: Option<SystemTime>,
    #[cfg(unix)]
    unix: (u64, u64, i64, i64),
}

fn file_stamp(metadata: &fs::Metadata) -> FileStamp {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    FileStamp {
        len: metadata.len(),
        modified: metadata.modified().ok(),
        #[cfg(not(unix))]
        created: metadata.created().ok(),
        #[cfg(unix)]
        unix: (
            metadata.dev(),
            metadata.ino(),
            metadata.ctime(),
            metadata.ctime_nsec(),
        ),
    }
}

struct CachedOrigin {
    id: String,
    stamp: FileStamp,
    input: Option<Arc<Value>>,
    last_used: u64,
}

#[derive(Default)]
struct OriginCache {
    tick: u64,
    entries: HashMap<PathBuf, CachedOrigin>,
}

impl OriginCache {
    fn get(&mut self, path: &Path, id: &str, stamp: &FileStamp) -> Option<Option<Arc<Value>>> {
        let entry = self.entries.get_mut(path)?;
        if entry.id == id && entry.stamp == *stamp {
            self.tick = self.tick.wrapping_add(1);
            entry.last_used = self.tick;
            return Some(entry.input.clone());
        }
        None
    }

    fn insert(&mut self, path: PathBuf, id: String, stamp: FileStamp, input: Option<Arc<Value>>) {
        if !self.entries.contains_key(&path) && self.entries.len() >= ORIGIN_CACHE_CAPACITY {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(key, _)| key.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.tick = self.tick.wrapping_add(1);
        self.entries.insert(
            path,
            CachedOrigin {
                id,
                stamp,
                input,
                last_used: self.tick,
            },
        );
    }

    fn remove(&mut self, path: &Path) {
        self.entries.remove(path);
    }
}

static ORIGIN_CACHE: Mutex<Option<OriginCache>> = Mutex::new(None);

fn is_chat_input_event(event: &Value, id: &str) -> bool {
    event["type"] == "user"
        && event["source"] == "chat-input"
        && event["session_id"].as_str() == Some(id)
}

fn cache_lookup(path: &Path, id: &str, stamp: &FileStamp) -> Option<Option<Arc<Value>>> {
    let mut guard = ORIGIN_CACHE.lock().ok()?;
    guard.as_mut()?.get(path, id, stamp)
}

fn cache_insert(path: PathBuf, id: String, stamp: FileStamp, input: Option<Arc<Value>>) {
    if let Ok(mut guard) = ORIGIN_CACHE.lock() {
        guard
            .get_or_insert_with(OriginCache::default)
            .insert(path, id, stamp, input);
    }
}

fn cache_remove(path: &Path) {
    if let Ok(mut guard) = ORIGIN_CACHE.lock() {
        if let Some(cache) = guard.as_mut() {
            cache.remove(path);
        }
    }
}

/// Prime the stat-keyed origin cache immediately after Chat finishes syncing
/// a newly written transcript so `chat_canonical::advance` does not re-open
/// and re-parse the file it just persisted. Any subsequent file change alters
/// `FileStamp` and forces a fresh disk read.
pub(crate) fn prime_captured_input(data: &Path, id: &str, event: &Value) {
    if crate::coven_runtime::validate_id(id).is_err() || !is_chat_input_event(event, id) {
        return;
    }
    let Ok(dir) = crate::coven_runtime::transcripts_dir(data, false) else {
        return;
    };
    let transcript = dir.join(format!("{id}.jsonl"));
    let Ok(metadata) = fs::symlink_metadata(&transcript) else {
        return;
    };
    if !metadata.is_file() {
        return;
    }
    cache_insert(
        transcript,
        id.to_owned(),
        file_stamp(&metadata),
        Some(Arc::new(event.clone())),
    );
}

pub(crate) fn has_chat_origin(data: &Path, id: &str) -> Result<bool, String> {
    Ok(captured_input_arc(data, id)?.is_some())
}

/// The input event Chat saved for session `id`, which also names the session
/// it continued (`parent_session_id`). `None` when the transcript is missing
/// or Chat did not create it. Only the first two lines are read.
pub(crate) fn captured_input(data: &Path, id: &str) -> Result<Option<Value>, String> {
    Ok(captured_input_arc(data, id)?.map(|event| (*event).clone()))
}

fn captured_input_arc(data: &Path, id: &str) -> Result<Option<Arc<Value>>, String> {
    crate::coven_runtime::validate_id(id)?;
    let transcript =
        crate::coven_runtime::transcripts_dir(data, false)?.join(format!("{id}.jsonl"));
    let metadata = match fs::symlink_metadata(&transcript) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            cache_remove(&transcript);
            return Ok(None);
        }
        Err(_) => return Err("Cannot inspect saved Coven transcript.".into()),
    };
    if !metadata.is_file() {
        cache_remove(&transcript);
        return Err("Saved Coven transcript is invalid.".into());
    }
    let stamp = file_stamp(&metadata);
    if let Some(cached) = cache_lookup(&transcript, id, &stamp) {
        return Ok(cached);
    }
    let file = File::open(&transcript).map_err(|_| "Cannot read saved Coven transcript.")?;
    let mut reader = BufReader::new(file.take(ORIGIN_PROBE_LIMIT));
    let mut line = Vec::new();
    let mut lines = 0;
    let mut found = None;
    while lines < 2 {
        line.clear();
        let read = reader
            .read_until(b'\n', &mut line)
            .map_err(|_| "Cannot read saved Coven transcript.")?;
        if read == 0 {
            break;
        }
        let text = line.strip_suffix(b"\n").unwrap_or(&line);
        if text.is_empty() {
            continue;
        }
        lines += 1;
        let Ok(event) = serde_json::from_slice::<Value>(text) else {
            continue;
        };
        if is_chat_input_event(&event, id) {
            found = Some(Arc::new(event));
            break;
        }
    }
    if let Ok(after) = fs::symlink_metadata(&transcript) {
        if after.is_file() && file_stamp(&after) == stamp {
            cache_insert(transcript, id.to_owned(), stamp, found.clone());
        }
    }
    Ok(found)
}

pub(crate) fn require_chat_origin(data: &Path, id: &str) -> Result<(), String> {
    if has_chat_origin(data, id)? {
        Ok(())
    } else {
        Err(
            "This session was not created in Chat. Only app-owned familiar threads can be opened."
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn only_exact_app_input_proves_origin() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let directory = data.join("coven-transcripts");
        fs::create_dir_all(&directory).unwrap();
        for (source, session, accepted) in [
            ("cli", "one", false),
            ("chat_input", "one", false),
            ("chat-input", "other", false),
            ("chat-input", "one", true),
        ] {
            fs::write(
                directory.join("one.jsonl"),
                json!({"type":"user","source":source,"session_id":session}).to_string(),
            )
            .unwrap();
            assert_eq!(has_chat_origin(&data, "one").unwrap(), accepted);
        }
        // The marker is always the second transcript line, so origin must be
        // decided from a bounded prefix: listing hundreds of sessions must not
        // parse every full transcript, and an oversized history still proves
        // origin without being loaded.
        let mut oversized = String::new();
        oversized
            .push_str(&json!({"type":"system","subtype":"init","session_id":"one"}).to_string());
        oversized.push('\n');
        oversized
            .push_str(&json!({"type":"user","source":"chat-input","session_id":"one"}).to_string());
        oversized.push('\n');
        let filler = json!({"type":"assistant","text":"x".repeat(4096)}).to_string();
        while oversized.len() <= crate::coven_runtime::TRANSCRIPT_LIMIT {
            oversized.push_str(&filler);
            oversized.push('\n');
        }
        oversized.push_str("{not json");
        fs::write(directory.join("one.jsonl"), oversized).unwrap();
        assert!(has_chat_origin(&data, "one").unwrap());
        assert!(crate::coven_runtime::read_local_events(&data, "one").is_err());
        assert!(!has_chat_origin(&data, "missing").unwrap());
        assert!(has_chat_origin(&data, "../escape").is_err());
        fs::remove_file(directory.join("one.jsonl")).unwrap();
        fs::remove_dir(directory).unwrap();
        fs::remove_dir(data).unwrap();
    }

    #[test]
    fn origin_cache_invalidates_on_file_replace_or_truncation() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let directory = data.join("coven-transcripts");
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("cached.jsonl");
        let valid = json!({"type":"user","source":"chat-input","session_id":"cached","parent_session_id":null});
        fs::write(&path, format!("{valid}\n")).unwrap();

        assert_eq!(
            captured_input(&data, "cached").unwrap(),
            Some(valid.clone())
        );
        assert!(has_chat_origin(&data, "cached").unwrap());

        // Atomic replace with a new file lacking Chat origin must miss cache.
        let replacement = directory.join("cached.tmp");
        let cli = json!({"type":"user","source":"cli","session_id":"cached","extra":"changed-len"});
        fs::write(&replacement, format!("{cli}\n")).unwrap();
        fs::rename(&replacement, &path).unwrap();
        assert!(!has_chat_origin(&data, "cached").unwrap());
        assert_eq!(captured_input(&data, "cached").unwrap(), None);

        // Prime cache for a valid file, then truncate it to zero bytes.
        fs::write(&path, format!("{valid}\n")).unwrap();
        prime_captured_input(&data, "cached", &valid);
        assert_eq!(
            captured_input(&data, "cached").unwrap(),
            Some(valid.clone())
        );
        fs::write(&path, "").unwrap();
        assert!(!has_chat_origin(&data, "cached").unwrap());

        // Non-origin event passed to prime_captured_input must be ignored.
        fs::write(&path, format!("{cli}\n")).unwrap();
        prime_captured_input(&data, "cached", &cli);
        assert!(!has_chat_origin(&data, "cached").unwrap());

        // Removing the file must evict and return None.
        fs::remove_file(&path).unwrap();
        assert!(!has_chat_origin(&data, "cached").unwrap());

        // Replacing with a symlink must still fail closed.
        #[cfg(unix)]
        {
            let target = data.join("outside.jsonl");
            fs::write(&target, format!("{valid}\n")).unwrap();
            std::os::unix::fs::symlink(&target, &path).unwrap();
            assert!(has_chat_origin(&data, "cached").is_err());
            fs::remove_file(&path).unwrap();
            fs::remove_file(&target).unwrap();
        }

        // Bounded LRU eviction: inserting > ORIGIN_CACHE_CAPACITY entries stays bounded.
        for i in 0..(ORIGIN_CACHE_CAPACITY + 16) {
            let id = format!("lru-{i}");
            let entry_path = directory.join(format!("{id}.jsonl"));
            let ev = json!({"type":"user","source":"chat-input","session_id":id});
            fs::write(&entry_path, format!("{ev}\n")).unwrap();
            assert!(has_chat_origin(&data, &id).unwrap());
        }
        {
            let guard = ORIGIN_CACHE.lock().unwrap();
            assert!(guard.as_ref().unwrap().entries.len() <= ORIGIN_CACHE_CAPACITY);
        }
        for i in 0..(ORIGIN_CACHE_CAPACITY + 16) {
            fs::remove_file(directory.join(format!("lru-{i}.jsonl"))).unwrap();
        }
        fs::remove_dir(directory).unwrap();
        fs::remove_dir(data).unwrap();
    }
}
