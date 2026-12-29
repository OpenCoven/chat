//! The ledger proves ownership, the captured parent links prove membership and
//! the original transcript supplies every excerpt. No runtime resume calls.
use super::{blocking, read_local_events, CovenRuntimeState};
use crate::{chat_canonical, chat_lifecycle, chat_origin};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    ops::{Deref, DerefMut},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};

#[path = "recall_labels.rs"]
mod labels;

const STALE: &str = "History changed. Refresh local data and try Recall again.";
const STORE: &str = "Cannot update Recall. Check available disk space and try again.";
type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
pub(super) struct Catalog {
    rows: HashMap<String, Record>,
    generation: String,
}
#[derive(Deserialize, serde::Serialize, PartialEq)]
struct Record {
    id: String,
    familiar_id: String,
    project_root: String,
    harness: String,
    conversation_id: Option<String>,
    created_at: String,
}
impl Record {
    fn group(&self) -> &str {
        self.conversation_id.as_deref().unwrap_or(&self.id)
    }
}
impl Catalog {
    // Captured-history assembly needs ownership metadata only. The head
    // remains a fresh CLI read and the normal lineage checks still apply.
    pub(super) fn metadata(&self, id: &str) -> Option<Value> {
        self.rows.get(id).map(|record| json!(record))
    }
    // Called with the storage lock after a fresh current_session read. Only a
    // new root or direct continuation can extend the Recall generation.
    pub(super) fn append_successor(
        &mut self,
        data: &Path,
        selected: &Value,
        parent: &str,
    ) -> Result<()> {
        let next = Record::deserialize(selected).map_err(|_| STALE)?;
        if selected["status"] != "completed" || self.rows.contains_key(&next.id) {
            return Err(STALE.into());
        }
        chat_lifecycle::require_active(data, &next.id)?;
        let input = chat_origin::captured_input(data, &next.id)?.ok_or(STALE)?;
        if parent.is_empty() {
            if next.group() != next.id || input.get("parent_session_id") != Some(&Value::Null) {
                return Err(STALE.into());
            }
        } else {
            let previous = self.rows.get(parent).ok_or(STALE)?;
            if previous.familiar_id != next.familiar_id
                || previous.project_root != next.project_root
                || previous.harness != next.harness
                || previous.group() != next.group()
                || input["parent_session_id"] != parent
            {
                return Err(STALE.into());
            }
            chat_lifecycle::require_active(data, parent)?;
            chat_origin::require_chat_origin(data, parent)?;
        }
        self.rows.insert(next.id.clone(), next);
        Ok(())
    }

    pub(super) fn refresh(&mut self, listing: &Value) {
        let mut rows = HashMap::new();
        let mut ambiguous = std::collections::HashSet::new();
        for row in listing["sessions"].as_array().into_iter().flatten() {
            if let Ok(record) = Record::deserialize(row) {
                if rows.get(&record.id).is_some_and(|prior| prior != &record) {
                    ambiguous.insert(record.id.clone());
                }
                rows.insert(record.id.clone(), record);
            }
        }
        rows.retain(|id, _| !ambiguous.contains(id));
        // An unchanged or appended ledger keeps the in-process chain proof.
        // A restart, removal or changed owner forces a new authorization walk.
        if self.generation.is_empty()
            || rows.len() < self.rows.len()
            || self.rows.iter().any(|(id, row)| rows.get(id) != Some(row))
        {
            self.generation = uuid::Uuid::new_v4().to_string();
        }
        self.rows = rows;
    }
}

fn path(data: &Path, familiar: &str) -> PathBuf {
    data.join(format!(
        "recall-{:x}.sqlite",
        Sha256::digest(familiar.as_bytes())
    ))
}

/// Which file a path names now. Its size and times change with Chat's own writes.
#[cfg(unix)]
fn file_identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = fs::symlink_metadata(path).ok()?;
    meta.is_file().then(|| (meta.dev(), meta.ino()))
}

/// Windows doesn't let a file be replaced while a connection to it is open.
#[cfg(not(unix))]
fn file_identity(path: &Path) -> Option<(u64, u64)> {
    fs::symlink_metadata(path)
        .is_ok_and(|meta| meta.is_file())
        .then_some((0, 0))
}

struct OpenLibrary {
    path: PathBuf,
    identity: (u64, u64),
    conn: Connection,
}

static CACHED_DB: Mutex<Option<OpenLibrary>> = Mutex::new(None);

fn evict_cached_db(target: &Path) {
    if let Ok(mut guard) = CACHED_DB.lock() {
        if guard.as_ref().is_some_and(|open| open.path == target) {
            *guard = None;
        }
    }
}

#[cfg(test)]
fn evict_cached_under(root: &Path) {
    if let Ok(mut guard) = CACHED_DB.lock() {
        if guard
            .as_ref()
            .is_some_and(|open| open.path.starts_with(root))
        {
            *guard = None;
        }
    }
}

struct CachedConnection(Option<OpenLibrary>);

impl Deref for CachedConnection {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.0.as_ref().expect("Recall connection active").conn
    }
}

impl DerefMut for CachedConnection {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.0.as_mut().expect("Recall connection active").conn
    }
}

impl Drop for CachedConnection {
    fn drop(&mut self) {
        if let Some(open) = self.0.take() {
            if file_identity(&open.path) == Some(open.identity) {
                if let Ok(mut guard) = CACHED_DB.lock() {
                    *guard = Some(open);
                }
            }
        }
    }
}

pub(crate) fn forget(data: &Path, familiar: &str) -> Result<()> {
    let db = path(data, familiar);
    // An open connection would keep the deleted file, and Windows wouldn't remove it.
    evict_cached_db(&db);
    for file in [db.with_extension("sqlite-journal"), db] {
        match fs::remove_file(file) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("Could not remove Recall. Retry Delete chat.".into()),
        }
    }
    Ok(())
}

fn open_cached(data: &Path, familiar: &str) -> Result<CachedConnection> {
    let path = path(data, familiar);
    if let Some(identity) = file_identity(&path) {
        if let Ok(mut guard) = CACHED_DB.lock() {
            if let Some(open) = guard.take_if(|open| open.path == path) {
                // A backup or a sync tool can put another file in this one's place.
                if open.identity == identity {
                    return Ok(CachedConnection(Some(open)));
                }
            }
        }
    }
    let conn = open(data, familiar)?;
    let identity = file_identity(&path).ok_or(STORE)?;
    Ok(CachedConnection(Some(OpenLibrary {
        path,
        identity,
        conn,
    })))
}

fn open(data: &Path, familiar: &str) -> Result<Connection> {
    let file = path(data, familiar);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if let Err(e) = options.open(&file) {
        if e.kind() != std::io::ErrorKind::AlreadyExists
            || !fs::symlink_metadata(&file).is_ok_and(|m| m.is_file())
        {
            return Err(STORE.into());
        }
    }
    let db = Connection::open(file).map_err(|_| STORE)?;
    db.execute_batch("PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON; PRAGMA max_page_count=131072; PRAGMA cache_size=-4096;").map_err(|_|STORE)?;
    let version = db
        .query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))
        .map_err(|_| STORE)?;
    match version {
        0 => db
            .execute_batch(include_str!("recall.sql"))
            .map_err(|_| STORE)?,
        1 | 2 => (),
        3 => return Ok(db),
        _ => return Err("This Recall library requires a newer Chat version.".into()),
    }
    if version < 2 {
        sql(db.execute_batch(include_str!("recall_v2.sql")))?;
    }
    sql(db.execute_batch(include_str!("recall_v3.sql")))?;
    Ok(db)
}

fn digest(events: &[Value]) -> String {
    let mut hash = Sha256::new();
    let mut buf = Vec::with_capacity(4096);
    for event in events {
        buf.clear();
        serde_json::to_writer(&mut buf, event).expect("JSON value");
        hash.update(&buf);
    }
    format!("{:x}", hash.finalize())
}

#[derive(Debug)]
struct Passage {
    start: usize,
    end: usize,
    role: &'static str,
    text: String,
}
fn passages(events: &[Value]) -> Vec<Passage> {
    let mut out: Vec<Passage> = vec![];
    for (i, e) in events.iter().enumerate() {
        let role = match e["type"].as_str() {
            Some("user") if e["source"] == "chat-input" => "user",
            Some("assistant" | "text_delta" | "output") => "assistant",
            _ => continue,
        };
        let text = if e["type"] == "text_delta" || e["type"] == "output" {
            e["text"].as_str().unwrap_or_default().to_owned()
        } else {
            e["message"]["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|b| b["type"] == "text")
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        };
        if text.is_empty() {
            continue;
        }
        if e["type"] == "text_delta" && i > 0 && events[i - 1]["type"] == "text_delta" {
            if let Some(last) = out.last_mut().filter(|x| x.end + 1 == i) {
                last.end = i;
                last.text.push_str(&text);
                continue;
            }
        }
        out.push(Passage {
            start: i,
            end: i,
            role,
            text,
        });
    }
    out.retain_mut(|part| {
        if part.role == "assistant" {
            part.text = crate::chat_approvals::strip_requests(&part.text);
        }
        !part.text.is_empty()
    });
    out
}

fn replace(db: &Connection, row: &Record, hash: &str, parts: &[Passage]) -> rusqlite::Result<()> {
    db.execute("DELETE FROM passage WHERE session=?", [&row.id])?;
    let mut insert = db.prepare_cached(
        "INSERT INTO passage(session,first,last,role,day,suggestion) VALUES(?,?,?,?,?,?)",
    )?;
    let mut index = db.prepare_cached("INSERT INTO words(rowid,body) VALUES(?,?)")?;
    let mut label = db.prepare_cached("INSERT INTO label VALUES(?,?,?)")?;
    let mut projects = parts
        .iter()
        .flat_map(|part| labels::projects(&part.text))
        .take(24)
        .collect::<std::collections::BTreeSet<_>>();
    if projects.is_empty() {
        projects.insert("Ungrouped".to_owned());
    }
    for part in parts {
        insert.execute(params![
            row.id,
            part.start,
            part.end,
            part.role,
            row.created_at,
            labels::suggestion(&part.text, part.role)
        ])?;
        let id = db.last_insert_rowid();
        index.execute(params![id, part.text])?;
        for topic in labels::topics(&part.text) {
            label.execute(params![id, "topic", topic])?;
        }
        for repo in &projects {
            label.execute(params![id, "project", repo])?;
        }
    }
    db.execute(
        "INSERT OR REPLACE INTO source(session,hash) VALUES(?,?)",
        params![row.id, hash],
    )?;
    Ok(())
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Request {
    familiar: String,
    head: String,
    action: String,
    session: String,
    hash: String,
    first: usize,
    query: String,
    after: String,
    before: String,
    offset: u32,
    topic: String,
    project: String,
    view: String,
    kind: String,
    body: String,
    state: String,
    subject: String,
    expires: String,
}

const CHECK_DATES: &str = "Shorten the search or check the dates.";

/// One end of a date filter, ready to compare with the ledger's UTC timestamps
/// as text. The window sends the instant its local day starts, as JavaScript's
/// `toISOString` writes it (`2026-12-07T08:00:00.000Z`); a plain date still
/// means that UTC day. An instant is compared without its fraction, because the
/// ledger's fractions vary in length and a local day starts on a whole second.
fn date_bound(value: &str) -> Result<&str> {
    let shape = |pattern: &str| {
        value.len() == pattern.len()
            && value.bytes().zip(pattern.bytes()).all(|(b, p)| {
                if p == b'0' {
                    b.is_ascii_digit()
                } else {
                    b == p
                }
            })
    };
    if value.is_empty() || shape("0000-00-00") {
        Ok(value)
    } else if shape("0000-00-00T00:00:00.000Z") {
        Ok(&value[..19])
    } else {
        Err(CHECK_DATES.into())
    }
}

struct Library<'a> {
    data: &'a Path,
    db: CachedConnection,
    catalog: &'a Catalog,
    head: &'a Record,
    epoch: String,
}

// Choose a UTF-8 safe neighborhood rather than always quoting the first
// sentence of a long reply. Return only text that occurred in the source.
fn excerpt(text: &str, query: &str) -> String {
    let needle = query.split_whitespace().next().unwrap_or("");
    let pos = if needle.is_empty() {
        0
    } else {
        text.find(needle)
            .or_else(|| text.to_ascii_lowercase().find(&needle.to_ascii_lowercase()))
            .unwrap_or(0)
    };
    let start = text[..pos]
        .char_indices()
        .rev()
        .nth(89)
        .map_or(0, |(i, _)| i);
    text[start..].chars().take(320).collect()
}

fn sql<T>(result: rusqlite::Result<T>) -> Result<T> {
    result.map_err(|_| STORE.into())
}

impl<'a> Library<'a> {
    fn load(data: &'a Path, catalog: &'a Catalog, q: &Request) -> Result<Self> {
        let current = chat_canonical::head(data, &q.familiar)?.ok_or(STALE)?;
        if current != q.head {
            // The runtime publishes its next head at system/init. The window
            // keeps the last completed session until the stream settles.
            // Only permit that immediate, captured parent in the gap before
            // a refreshed ledger. Never index the in-flight transcript.
            if catalog.rows.contains_key(&current)
                || chat_origin::captured_input(data, &current)?
                    .is_none_or(|input| input["parent_session_id"] != q.head)
            {
                return Err(STALE.into());
            }
            chat_lifecycle::require_active(data, &q.head)?;
        }
        chat_origin::require_chat_origin(data, &q.head)?;
        let head = catalog
            .rows
            .get(&q.head)
            .filter(|h| h.familiar_id == q.familiar)
            .ok_or(STALE)?;
        let db = open_cached(data, &q.familiar)?;
        let mut epoch = format!("{}:{}", catalog.generation, head.id);
        if let Some(prior) = sql(db
            .query_row(
                "SELECT generation FROM progress WHERE head=?",
                [&head.id],
                |r| r.get::<_, String>(0),
            )
            .optional())?
        {
            if prior
                .split_once(':')
                .is_some_and(|(key, _)| key == catalog.generation)
            {
                epoch = prior;
            }
        }
        Ok(Self {
            data,
            db,
            catalog,
            head,
            epoch,
        })
    }

    // Re-authorize newest first after a ledger refresh. Only this walk can
    // mark sources readable. A transaction includes its next parent cursor.
    fn step(&mut self, rebuild: bool) -> Result<Value> {
        let lifecycle = chat_lifecycle::load(self.data)?;
        let tx = sql(self.db.transaction())?;
        if rebuild {
            sql(tx.execute_batch("DELETE FROM passage; DELETE FROM source; DELETE FROM progress; DELETE FROM group_count;"))?;
        }
        let previous: Option<(Option<String>, bool)> = sql(tx
            .query_row(
                "SELECT cursor,partial FROM progress WHERE head=? AND generation=?",
                params![self.head.id, self.epoch],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional())?;
        let first_batch = previous.is_none();
        let mut verified = Vec::new();
        let (mut cursor, mut partial) = previous.unwrap_or((Some(self.head.id.clone()), false));
        let start = std::time::Instant::now();
        for _ in 0..128 {
            let Some(id) = cursor.take() else { break };
            let Some(row) = self.catalog.rows.get(&id) else {
                partial = true;
                break;
            };
            if lifecycle.get(&id) == Some(&chat_lifecycle::Lifecycle::Deleted) {
                break;
            }
            let Some(input) = chat_origin::captured_input(self.data, &id)? else {
                partial = true;
                break;
            };
            let metadata = fs::symlink_metadata(
                super::transcripts_dir(self.data, false)?.join(format!("{id}.jsonl")),
            )
            .map_err(|_| STALE)?;
            if !metadata.is_file() {
                return Err(STALE.into());
            }
            let stamp = format!(
                "{}:{:?}:{}",
                metadata.len(),
                metadata.modified().map_err(|_| STALE)?,
                row.created_at
            );
            let old: Option<(String, Option<String>, Option<String>)> = sql(tx
                .query_row(
                    "SELECT hash,verified,stamp FROM source WHERE session=?",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional())?;
            if old.as_ref().and_then(|(_, v, _)| v.as_ref()) == Some(&self.epoch) {
                partial = true;
                break;
            }
            if old.as_ref().and_then(|(_, _, s)| s.as_ref()) != Some(&stamp) {
                let events = read_local_events(self.data, &id)?.ok_or(STALE)?;
                if !events.iter().take(2).any(|e| *e == input) {
                    return Err(STALE.into());
                }
                let hash = digest(&events);

                sql(replace(&tx, row, &hash, &passages(&events)))?;
            }
            sql(tx.execute(
                "UPDATE source SET verified=?,stamp=? WHERE session=?",
                params![self.epoch, stamp, id],
            ))?;
            verified.push(id.clone());
            let Some(parent) = input["parent_session_id"].as_str() else {
                partial |= !input["parent_session_id"].is_null();
                break;
            };
            let Some(previous) = self.catalog.rows.get(parent) else {
                partial = true;
                break;
            };
            let group = match input["legacy_parent_group"].as_str() {
                Some(group) if row.id == row.group() && row.harness == "coven-code" => group,
                Some(_) => {
                    partial = true;
                    break;
                }
                None => row.group(),
            };
            if previous.familiar_id != self.head.familiar_id
                || previous.project_root != self.head.project_root
                || previous.harness != self.head.harness
                || previous.group() != group
            {
                partial = true;
                break;
            }
            if id == self.head.id
                && lifecycle.get(parent) != Some(&chat_lifecycle::Lifecycle::Deleted)
            {
                // The same running process finished this exact parent. Reuse
                // its verified prefix only after all boundary checks above.
                let prior = sql(tx.query_row("SELECT generation FROM progress WHERE head=? AND cursor IS NULL AND partial=0", [parent], |r| r.get::<_,String>(0)).optional())?;
                if let Some(key) = prior.filter(|key| {
                    key.split_once(':')
                        .is_some_and(|(generation, _)| generation == self.catalog.generation)
                }) {
                    sql(tx.execute(
                        "UPDATE source SET verified=? WHERE session=?",
                        params![key, id],
                    ))?;
                    self.epoch = key;
                    break;
                }
            }
            cursor = Some(parent.to_owned());
            if start.elapsed().as_millis() >= 15 {
                break;
            }
        }
        if first_batch {
            sql(tx.execute("DELETE FROM group_count WHERE generation<>?", [&self.epoch]))?;
        }
        {
            let mut add = sql(tx.prepare_cached(
                "INSERT INTO group_count
                 SELECT ?1,l.axis,l.name,1,max(p.day)
                 FROM passage p JOIN label l ON p.id=l.passage
                 WHERE p.session=?2 GROUP BY l.axis,l.name
                 ON CONFLICT(generation,axis,name) DO UPDATE SET
                   sessions=sessions+1, latest=max(latest,excluded.latest)",
            ))?;
            for id in verified {
                sql(add.execute(params![self.epoch, id]))?;
            }
        }
        sql(tx.execute("DELETE FROM progress", []))?;
        sql(tx.execute(
            "INSERT INTO progress VALUES(?,?,?,?)",
            params![self.head.id, self.epoch, cursor, partial],
        ))?;
        sql(tx.commit())?;
        Ok(json!({"more":cursor.is_some(),"partial":partial}))
    }

    fn verified_events(&self, id: &str, hash: &str) -> Result<Vec<Value>> {
        let events = read_local_events(self.data, id)?.ok_or(STALE)?;
        if digest(&events) != hash {
            return Err(STALE.into());
        }
        Ok(events)
    }

    fn evidence(&self, id: &str, hash: &str, first: usize) -> Result<(Vec<Value>, Passage)> {
        let valid:bool=sql(self.db.query_row("SELECT EXISTS(SELECT 1 FROM source JOIN passage USING(session) WHERE session=? AND hash=? AND verified=? AND first=?)",params![id,hash,self.epoch,first],|r|r.get(0)))?;
        if !valid {
            return Err(STALE.into());
        }
        chat_lifecycle::require_visible(self.data, id)?;
        let events = self.verified_events(id, hash)?;
        let part = passages(&events)
            .into_iter()
            .find(|p| p.start == first)
            .ok_or(STALE)?;
        Ok((events, part))
    }

    fn search(&self, q: &Request) -> Result<Value> {
        let tokens = q.query.split_whitespace().take(12).collect::<Vec<_>>();
        let prefix = tokens.iter().any(|w| w.ends_with('*'));
        let terms = tokens
            .iter()
            .map(|word| {
                let (token, suffix) = word
                    .strip_suffix('*')
                    .map_or((*word, ""), |stem| (stem, "*"));
                format!("\"{}\"{}", token.replace('"', "\"\""), suffix)
            })
            .collect::<Vec<_>>()
            .join(" AND ");
        let note_tokens = tokens
            .iter()
            .map(|w| w.trim_end_matches('*'))
            .collect::<Vec<_>>();
        // For dense matches visit the date index first and stop after a
        // page. This avoids ranking every occurrence of a common word.
        let dense = !terms.is_empty()
            && q.view != "Memory"
            && sql(self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM words WHERE words MATCH ? LIMIT 1 OFFSET 255)",
                [&terms],
                |r| r.get::<_, bool>(0),
            ))?;
        // A wildcard expands a posting list. Materialize it once instead
        // of asking FTS5 to expand it again for every candidate passage.
        let wildcard_filter = if dense && prefix {
            "AND p.id IN (SELECT rowid FROM words WHERE words MATCH :terms)"
        } else {
            ""
        };
        let (join, order) = if dense && prefix {
            ("", "")
        } else if dense {
            (
                "CROSS JOIN words ON words.rowid=p.id AND words MATCH :terms",
                "",
            )
        } else if terms.is_empty() {
            ("", "")
        } else if q.view == "Memory" {
            // Rank matches on explicit notes above lexical suggestions. A
            // corrected note is searched by its current wording only.
            ("JOIN (
                SELECT rowid AS pid,rank AS score FROM words WHERE words MATCH :terms
                UNION ALL
                SELECT m.id AS pid, -1e6 AS score FROM knowledge n
                JOIN passage m ON m.session=n.session AND m.first=n.first
                JOIN source z ON z.session=m.session AND z.hash=n.hash
                WHERE n.state IN ('pinned','corrected') AND NOT EXISTS (
                    SELECT 1 FROM json_each(:tokens) WHERE instr(lower(n.subject||' '||n.body),lower(value))=0
                )
            ) matches ON matches.pid=p.id","matches.score,")
        } else {
            (
                "JOIN words ON words.rowid=p.id AND words MATCH :terms",
                "rank,",
            )
        };
        let note_filter = if !terms.is_empty() && q.view == "Memory" {
            "AND ((matches.score=-1e6 AND k.state IS NOT NULL) OR (matches.score!=-1e6 AND k.state IS NULL))"
        } else {
            "AND (:tokens IS NOT NULL)"
        };
        let source = if dense {
            "passage p INDEXED BY by_time CROSS JOIN source s USING(session)"
        } else {
            "passage p JOIN source s USING(session)"
        };
        let query=format!("SELECT p.session,s.hash,p.first,p.day,k.kind,k.body,CASE WHEN k.expires!='' AND k.expires<date('now') AND k.state IN ('pinned','corrected') THEN 'expired' ELSE k.state END,k.changed,p.suggestion,k.subject,k.expires,p.id FROM {source} {join}
            LEFT JOIN knowledge k ON k.session=p.session AND k.hash=s.hash AND k.first=p.first
            WHERE s.verified=:epoch AND p.day>=:after AND p.day<:until AND (:terms='' OR 1)
            AND (:topic='' OR EXISTS(SELECT 1 FROM groups_view WHERE passage=p.id AND axis='topic' AND name=:topic))
            AND (:project='' OR EXISTS(SELECT 1 FROM groups_view WHERE passage=p.id AND axis='project' AND name=:project))
            AND (:kind='' OR COALESCE(k.kind,p.suggestion)=:kind)
            AND (:memory=0 OR (k.state IN ('pinned','corrected') AND (k.expires='' OR k.expires>=date('now'))) OR (k.state IS NULL AND p.suggestion IS NOT NULL AND NOT EXISTS(SELECT 1 FROM knowledge prior WHERE prior.session=p.session AND prior.first=p.first)))
            {wildcard_filter} {note_filter} ORDER BY {order} p.day DESC,p.id DESC LIMIT 21 OFFSET :offset");
        let mut stmt = sql(self.db.prepare_cached(&query))?;
        let after = date_bound(&q.after)?;
        // `before` as a date includes that whole day; as an instant it is the
        // first moment the range leaves out.
        let until = match date_bound(&q.before)? {
            "" => "~".to_owned(),
            day if day.len() == 10 => format!("{day}~"),
            instant => instant.to_owned(),
        };
        let mut rows=sql(stmt.query(rusqlite::named_params!{":terms":terms,":tokens":json!(note_tokens).to_string(),":epoch":self.epoch,":after":after,":until":until,":offset":q.offset,":topic":q.topic,":project":q.project,":kind":q.kind,":memory":q.view=="Memory"}))?;
        // STORAGE_LOCK covers this page. The query has already joined the
        // exact passage and source at this epoch. Recheck lifecycle once
        // per page and the original bytes once per adjacent group of hits.
        // Never retain transcript data across requests or cache a whole page.
        let lifecycle = chat_lifecycle::load(self.data)?;
        let mut previous: Option<(String, String, Vec<Passage>)> = None;
        let mut hits = vec![];
        let mut hit_passage_ids: Vec<i64> = Vec::new();
        let mut stale = false;
        let mut more = false;
        let mut count = 0;
        while let Some(row) = sql(rows.next())? {
            if count == 20 {
                more = true;
                break;
            }
            count += 1;
            let id: String = sql(row.get(0))?;
            let hash: String = sql(row.get(1))?;
            let first: usize = sql(row.get(2))?;
            if lifecycle.get(&id) == Some(&chat_lifecycle::Lifecycle::Deleted) {
                stale = true;
                continue;
            }
            if previous
                .as_ref()
                .is_none_or(|(session, digest, _)| session != &id || digest != &hash)
            {
                previous = None;
                let Ok(events) = self.verified_events(&id, &hash) else {
                    stale = true;
                    continue;
                };
                previous = Some((id.clone(), hash.clone(), passages(&events)));
            }
            let Some(part) = previous.as_ref().and_then(|(_, _, parts)| {
                parts
                    .binary_search_by_key(&first, |p| p.start)
                    .ok()
                    .map(|i| &parts[i])
            }) else {
                stale = true;
                continue;
            };
            let mut hit = json!({"session":id,"hash":hash,"first":first,"last":part.end,"role":part.role,"day":sql(row.get::<_,String>(3))?,"excerpt":excerpt(&part.text,&q.query)});
            if let Some(kind) = sql(row.get::<_, Option<String>>(4))? {
                hit["memory"] = json!({"kind":kind,"body":sql(row.get::<_,String>(5))?,"state":sql(row.get::<_,String>(6))?,"changed":sql(row.get::<_,String>(7))?,"subject":sql(row.get::<_,String>(9))?,"expires":sql(row.get::<_,String>(10))?});
            }
            if hit["memory"].is_null() {
                hit["suggestion"] = json!(sql(row.get::<_, Option<String>>(8))?);
            }
            if q.view == "Topics" {
                hit_passage_ids.push(sql(row.get::<_, i64>(11))?);
            }
            hits.push(hit);
        }
        drop(rows);
        if q.view == "Topics" && !hit_passage_ids.is_empty() {
            let placeholders = std::iter::repeat_n("?", hit_passage_ids.len())
                .collect::<Vec<_>>()
                .join(",");
            let topic_sql = format!(
                "SELECT DISTINCT passage, name FROM groups_view WHERE axis='topic' AND name!='' AND passage IN ({placeholders}) ORDER BY passage, name"
            );
            let mut topic_stmt = sql(self.db.prepare(&topic_sql))?;
            let topic_rows = sql(topic_stmt
                .query_map(rusqlite::params_from_iter(hit_passage_ids.iter()), |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                }))?;
            let mut by_passage: HashMap<i64, Vec<String>> = HashMap::new();
            for item in topic_rows {
                let (pid, name) = sql(item)?;
                by_passage.entry(pid).or_default().push(name);
            }
            for (hit, pid) in hits.iter_mut().zip(hit_passage_ids) {
                hit["topics"] = json!(by_passage.remove(&pid).unwrap_or_default());
            }
        }
        Ok(json!({"hits":hits,"more":more,"stale":stale,"workspace":self.head.project_root}))
    }

    fn groups(&self, axis: &str) -> Result<Value> {
        // A merge may combine two labels on the same exchange. Recount
        // distinct sessions only when that axis has manual refinements.
        let refined = sql(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM refinement WHERE axis=?)",
            [axis],
            |r| r.get::<_, bool>(0),
        ))?;
        let query = if !refined {
            "SELECT name,sessions,latest FROM group_count WHERE generation=? AND axis=? ORDER BY sessions DESC,latest DESC,name LIMIT 80"
        } else {
            "SELECT name,count(DISTINCT p.session),max(p.day) FROM groups_view g JOIN passage p ON p.id=g.passage JOIN source s USING(session) WHERE s.verified=? AND g.axis=? AND name!='' GROUP BY name ORDER BY count(DISTINCT p.session) DESC,max(p.day) DESC,name LIMIT 80"
        };
        let mut stmt = sql(self.db.prepare(query))?;
        let rows=sql(stmt.query_map(params![self.epoch,axis],|r|Ok(json!({"name":r.get::<_,String>(0)?,"count":r.get::<_,u32>(1)?,"day":r.get::<_,String>(2)?}))))?;
        Ok(Value::Array(sql(rows.collect())?))
    }

    fn execute(&mut self, q: &Request) -> Result<Value> {
        match q.action.as_str() {
            "step" | "rebuild" => self.step(q.action == "rebuild"),
            "search" => self.search(q),
            "groups" => {
                let mut stmt = sql(self.db.prepare("SELECT axis,original,replacement FROM refinement WHERE EXISTS (SELECT 1 FROM label l JOIN passage p ON p.id=l.passage JOIN source s USING(session) WHERE l.axis=refinement.axis AND l.name=original AND s.verified=?) ORDER BY axis,original LIMIT 80"))?;
                let rows = sql(stmt.query_map([&self.epoch], |r| Ok(json!({"axis":r.get::<_,String>(0)?,"original":r.get::<_,String>(1)?,"replacement":r.get::<_,String>(2)?}))))?;
                let refinements = sql(rows.collect::<rusqlite::Result<Vec<_>>>())?;
                Ok(
                    json!({"topics":self.groups("topic")?,"projects":self.groups("project")?,"refinements":refinements}),
                )
            }
            "split" => {
                sql(self.db.execute(
                    "DELETE FROM refinement WHERE axis=? AND original=?",
                    params![q.kind, q.query],
                ))?;
                Ok(json!(true))
            }
            "refine" => {
                if !matches!(q.kind.as_str(), "topic" | "project")
                    || q.body.len() > 100
                    || q.query.is_empty()
                {
                    return Err("Choose a group and a shorter name.".into());
                }
                let tx = sql(self.db.transaction())?;
                sql(tx.execute(
                    "UPDATE refinement SET replacement=? WHERE axis=? AND replacement=?",
                    params![q.body, q.kind, q.query],
                ))?;
                sql(tx.execute(
                    "INSERT OR REPLACE INTO refinement VALUES(?,?,?)",
                    params![q.kind, q.query, q.body],
                ))?;
                sql(tx.commit())?;
                Ok(json!(true))
            }
            "window" => {
                let (events, part) = self.evidence(&q.session, &q.hash, q.first)?;
                Ok(json!({"events":events,"first":part.start,"last":part.end}))
            }
            "remember" => {
                self.evidence(&q.session, &q.hash, q.first)?;
                if !matches!(
                    q.state.as_str(),
                    "pinned" | "corrected" | "dismissed" | "retracted" | "superseded"
                ) || !matches!(
                    q.kind.as_str(),
                    "Decision"
                        | "Preference"
                        | "Commitment"
                        | "Constraint"
                        | "Question"
                        | "Fact"
                        | "Solution"
                ) || q.body.len() > 4096
                    || q.subject.len() > 128
                    || q.expires.len() > 10
                {
                    return Err("Choose a memory type and a shorter note.".into());
                }
                let body = if matches!(q.state.as_str(), "dismissed" | "retracted") {
                    ""
                } else {
                    &q.body
                };
                let tx = sql(self.db.transaction())?;
                let subject = if body.is_empty() {
                    ""
                } else {
                    q.subject.trim()
                };
                if !q.expires.is_empty()
                    && !sql(tx.query_row("SELECT date(?1) IS ?1", [&q.expires], |r| {
                        r.get::<_, bool>(0)
                    }))?
                {
                    return Err("Choose a valid expiration date.".into());
                }
                if !subject.is_empty() && matches!(q.state.as_str(), "pinned" | "corrected") {
                    // A shared subject is an explicit choice. Never infer that
                    // two decisions conflict from similar words alone.
                    sql(tx.execute("UPDATE knowledge SET state='superseded',changed=datetime('now') WHERE kind=? AND subject=? COLLATE NOCASE AND state IN ('pinned','corrected')",params![q.kind,subject]))?;
                }
                sql(tx.execute("INSERT OR REPLACE INTO knowledge(session,hash,first,kind,body,state,changed,subject,expires) VALUES(?,?,?,?,?,?,datetime('now'),?,?)",params![q.session,q.hash,q.first,q.kind,body,q.state,subject,q.expires]))?;
                sql(tx.commit())?;
                Ok(json!(true))
            }
            _ => Err(STALE.into()),
        }
    }
}

#[tauri::command]
pub(crate) async fn coven_runtime_recall(
    app: AppHandle,
    state: State<'_, CovenRuntimeState>,
    request: Request,
) -> Result<Value> {
    if request.query.len() > 512 {
        return Err(CHECK_DATES.into());
    }
    date_bound(&request.after)?;
    date_bound(&request.before)?;
    let data = app.path().app_local_data_dir().map_err(|_| STORE)?;
    let catalog = state.recall.clone();
    blocking(move || {
        let _guard = chat_lifecycle::STORAGE_LOCK.lock().map_err(|_| STORE)?;
        let records = catalog.lock().map_err(|_| STALE)?;
        let mut library = Library::load(&data, &records, &request)?;
        library.execute(&request)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        root: PathBuf,
        catalog: Catalog,
        q: Request,
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            evict_cached_under(&self.root);
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    impl Fixture {
        fn new(n: usize) -> Self {
            let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            let dir = root.join("coven-transcripts");
            fs::create_dir_all(&dir).unwrap();
            let mut catalog = Catalog::default();
            let mut sessions = vec![];
            for i in 1..=n {
                let id = i.to_string();
                sessions.push(json!({"id":id,"familiar_id":"fox","project_root":"/repo","harness":"codex","conversation_id":"1","created_at":format!("2026-01-{:02}T00:00:00Z",1+i%28)}));
                let parent = (i > 1).then(|| (i - 1).to_string());
                let events = [
                    json!({"type":"system","subtype":"init","session_id":id}),
                    json!({"type":"user","source":"chat-input","session_id":id,"parent_session_id":parent,"message":{"content":[{"type":"text","text":format!("Find the original decision for repository Atlas issue ticket{i}")}]}}),
                    json!({"type":"text_delta","text":"We decided to "}),
                    json!({"type":"text_delta","text":"keep the workspace local."}),
                    json!({"type":"tool_result","content":"hiddenSecret"}),
                    json!({"type":"assistant","message":{"content":[{"type":"text","text":"Which repository?"}]}}),
                    json!({"type":"output","text":"Review complete."}),
                ];
                fs::write(
                    dir.join(format!("{id}.jsonl")),
                    events
                        .iter()
                        .map(Value::to_string)
                        .collect::<Vec<_>>()
                        .join("\n"),
                )
                .unwrap();
            }
            catalog.refresh(&json!({"sessions":sessions}));
            fs::write(
                root.join("chat-canonical-v1.json"),
                json!({"fox":n.to_string()}).to_string(),
            )
            .unwrap();
            Self {
                root,
                catalog,
                q: Request {
                    head: n.to_string(),
                    familiar: "fox".into(),
                    ..Default::default()
                },
            }
        }
        fn library(&self) -> Library<'_> {
            Library::load(&self.root, &self.catalog, &self.q).unwrap()
        }
        fn sync(&self) {
            while self.library().step(false).unwrap()["more"] == true {}
        }
        fn find(&self, query: &str) -> Value {
            self.library()
                .search(&Request {
                    query: query.into(),
                    ..Default::default()
                })
                .unwrap()
        }
    }
    #[test]
    fn excerpt_finds_a_late_decision_without_cutting_utf8() {
        let text = format!("{}Decision: Atlas stays local.", "⚒".repeat(30000));
        assert!(excerpt(&text, "atlas").contains("Decision: Atlas stays local."));
    }

    #[test]
    fn restart_rebuild_and_exact_evidence() {
        let f = Fixture::new(150);
        assert_eq!(f.library().step(false).unwrap()["more"], true);
        f.sync();
        let before = f.find("ticket100");
        let hit = &before["hits"][0];
        assert_eq!(hit["session"], "100");
        assert_eq!(f.find("hiddenSecret")["hits"], json!([]));
        assert_eq!(
            f.find("decided")["hits"][0]["excerpt"],
            "We decided to keep the workspace local."
        );
        let mut q = Request {
            action: "remember".into(),
            session: "100".into(),
            hash: hit["hash"].as_str().unwrap().into(),
            first: 1,
            kind: "Decision".into(),
            state: "corrected".into(),
            body: "Use Atlas".into(),
            ..Default::default()
        };
        f.library().execute(&q).unwrap();
        assert_eq!(
            f.find("ticket100")["hits"][0]["memory"]["body"],
            "Use Atlas"
        );
        q.state = "retracted".into();
        f.library().execute(&q).unwrap();
        f.library().step(true).unwrap();
        f.sync();
        let after = f.find("ticket100");
        assert_eq!(after["hits"].as_array().unwrap().len(), 1);
        assert_eq!(after["hits"][0]["memory"]["state"], "retracted");
        assert_eq!(after["hits"][0]["memory"]["body"], "");
        q.action = "window".into();
        assert_eq!(
            f.library().execute(&q).unwrap()["events"][1]["session_id"],
            "100"
        );
        let p = f.root.join("coven-transcripts/100.jsonl");
        fs::copy(f.root.join("coven-transcripts/101.jsonl"), &p).unwrap();
        assert!(f.library().execute(&q).is_err());
        assert_eq!(f.find("ticket100")["stale"], true);
        fs::remove_file(p).unwrap();
        assert!(f.library().execute(&q).is_err());
    }

    #[test]
    fn ownership_and_tombstones_bound_the_walk() {
        for case in 0..3 {
            let mut f = Fixture::new(3);
            let row = f.catalog.rows.get_mut("2").unwrap();
            match case {
                0 => row.project_root = "/elsewhere".into(),
                1 => row.familiar_id = "owl".into(),
                _ => {
                    fs::write(f.root.join("chat-lifecycle-v1.json"), r#"{"2":"deleted"}"#).unwrap()
                }
            }
            f.sync();
            assert_eq!(f.find("ticket1")["hits"], json!([]));
            assert_eq!(f.find("ticket2")["hits"], json!([]));
            assert_eq!(f.find("ticket3")["hits"][0]["session"], "3");
            forget(&f.root, "fox").unwrap();
            assert!(!path(&f.root, "fox").exists());
            fs::write(f.root.join("chat-lifecycle-v1.json"), r#"{"3":"deleted"}"#).unwrap();
            assert!(Library::load(&f.root, &f.catalog, &f.q).is_err());
        }
    }

    #[test]
    fn only_an_original_turn_can_be_added_without_a_parent() {
        let mut f = Fixture::new(2);
        let session = |id: &str| {
            let mut entry = f.catalog.metadata(id).unwrap();
            entry["status"] = json!("completed");
            entry
        };
        let first = session("1");
        let second = session("2");
        f.catalog.refresh(&json!({"sessions":[]}));
        assert!(f.catalog.append_successor(&f.root, &second, "").is_err());
        let mut unrelated = first.clone();
        unrelated["conversation_id"] = json!("another");
        assert!(f.catalog.append_successor(&f.root, &unrelated, "").is_err());
        f.catalog.append_successor(&f.root, &first, "").unwrap();
        f.catalog.append_successor(&f.root, &second, "1").unwrap();
        f.sync();
    }

    #[test]
    fn only_a_verified_successor_extends_recall() {
        let mut f = Fixture::new(3);
        let generation = f.catalog.generation.clone();
        let mut head = f.catalog.metadata("3").unwrap();
        head["status"] = json!("completed");
        f.catalog.rows.remove("3");
        assert!(f.catalog.append_successor(&f.root, &head, "1").is_err());
        for field in [
            "familiar_id",
            "project_root",
            "harness",
            "conversation_id",
            "status",
        ] {
            let mut changed = head.clone();
            changed[field] = json!("other");
            assert!(f.catalog.append_successor(&f.root, &changed, "2").is_err());
        }
        assert!(f.catalog.metadata("3").is_none());
        f.catalog.append_successor(&f.root, &head, "2").unwrap();
        assert_eq!(f.catalog.generation, generation);
        assert!(f.catalog.append_successor(&f.root, &head, "2").is_err());
        f.sync();
    }

    #[test]
    fn refreshing_after_a_failed_send_keeps_visible_results_but_rejects_changed_ownership() {
        let mut f = Fixture::new(3);
        f.sync();
        let previous = f.find("ticket1")["hits"][0].clone();
        let mut ledger = f
            .catalog
            .rows
            .values()
            .map(|r| json!(r))
            .collect::<Vec<_>>();
        ledger.reverse();
        f.catalog.refresh(&json!({"sessions":ledger}));
        let hash = previous["hash"].as_str().unwrap();
        assert!(f.library().evidence("1", hash, 1).is_ok());
        ledger.iter_mut().find(|r| r["id"] == "2").unwrap()["familiar_id"] = json!("owl");
        f.catalog.refresh(&json!({"sessions":ledger}));
        assert!(f.library().evidence("1", hash, 1).is_err());
        f.sync();
        assert_eq!(f.find("ticket1")["hits"], json!([]));
    }

    #[test]
    fn streaming_child_only_allows_its_completed_parent() {
        let mut f = Fixture::new(3);
        let newest = f.catalog.rows.remove("3").unwrap();
        f.q.head = "2".into();
        f.sync();
        assert_eq!(f.find("ticket1")["hits"][0]["session"], "1");
        assert_eq!(f.find("ticket3")["hits"], json!([]));
        f.q.head = "1".into();
        assert!(Library::load(&f.root, &f.catalog, &f.q).is_err());
        f.q.head = "2".into();
        let mut ledger = f
            .catalog
            .rows
            .values()
            .map(|r| json!(r))
            .collect::<Vec<_>>();
        ledger.push(json!(newest));
        let previous_epoch = f.library().epoch;
        f.catalog.refresh(&json!({"sessions":ledger}));
        assert_eq!(f.catalog.rows.len(), 3);
        assert!(Library::load(&f.root, &f.catalog, &f.q).is_err());
        f.q.head = "3".into();
        f.sync();
        assert_eq!(f.library().epoch, previous_epoch);
        assert_eq!(f.find("ticket1")["hits"][0]["session"], "1");
        assert_eq!(f.find("ticket3")["hits"][0]["session"], "3");
        let mut duplicate = json!(newest);
        duplicate["project_root"] = json!("/other");
        ledger.push(duplicate);
        f.catalog.refresh(&json!({"sessions":ledger}));
        assert!(Library::load(&f.root, &f.catalog, &f.q).is_err());
    }

    #[test]
    fn broad_search_and_groups_keep_dates_and_counts_across_rebuild() {
        let f = Fixture::new(300);
        f.sync();
        assert_eq!(f.find("ticket1")["hits"].as_array().unwrap().len(), 1);
        assert_eq!(f.find("ticket*")["more"], true);
        let page = f.find("repository");
        assert_eq!(page["hits"].as_array().unwrap().len(), 20);
        assert!(page["hits"][0]["day"]
            .as_str()
            .unwrap()
            .starts_with("2026-01-28"));
        let before = f.library().groups("project").unwrap();
        assert_eq!(before[0]["count"], 300);
        f.library().step(true).unwrap();
        f.sync();
        assert_eq!(f.library().groups("project").unwrap(), before);
    }

    #[test]
    fn adjacent_hits_keep_exact_sources_and_revalidate_on_the_next_search() {
        let f = Fixture::new(300);
        f.sync();
        let lib = f.library();
        let q = Request {
            query: "repository".into(),
            ..Default::default()
        };
        let page = lib.search(&q).unwrap();
        let hits = page["hits"].as_array().unwrap();
        assert_eq!(hits.len(), 20);
        for pair in hits.chunks_exact(2) {
            assert_eq!(pair[0]["session"], pair[1]["session"]);
            assert_eq!(pair[0]["first"], 5);
            assert_eq!(pair[1]["first"], 1);
            assert_eq!(pair[0]["role"], "assistant");
            assert_eq!(pair[1]["role"], "user");
        }
        let removed = hits[0]["session"].as_str().unwrap();
        let changed = hits[2]["session"].as_str().unwrap();
        let archived = hits[4]["session"].as_str().unwrap();
        fs::write(
            f.root.join("chat-lifecycle-v1.json"),
            json!({(removed):"deleted",(archived):"archived"}).to_string(),
        )
        .unwrap();
        fs::write(
            f.root.join(format!("coven-transcripts/{changed}.jsonl")),
            "{}",
        )
        .unwrap();
        let again = lib.search(&q).unwrap();
        assert_eq!(again["stale"], true);
        assert_eq!(again["hits"].as_array().unwrap(), &hits[4..]);
    }

    #[test]
    fn interrupted_delete_retries_cleanup_even_without_a_ledger_record() {
        let f = Fixture::new(3);
        f.sync();
        let file = path(&f.root, "fox");
        assert!(file.exists());
        fs::write(f.root.join("chat-lifecycle-v1.json"), r#"{"3":"deleted"}"#).unwrap();
        assert!(Library::load(&f.root, &f.catalog, &f.q).is_err());
        chat_lifecycle::sweep_deleted_leftovers(&f.root, &json!({"sessions":[]})).unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn delete_during_index_and_stale_requests() {
        use chat_lifecycle::{change, Lifecycle};
        let f = Fixture::new(130);
        assert_eq!(f.library().step(false).unwrap()["more"], true);
        change(&f.root, "130", Lifecycle::Archived).unwrap();
        assert_eq!(f.find("ticket130")["hits"][0]["session"], "130");
        change(&f.root, "130", Lifecycle::Active).unwrap();
        change(&f.root, "130", Lifecycle::Deleted).unwrap();
        assert!(!path(&f.root, "fox").exists());
        assert!(Library::load(&f.root, &f.catalog, &f.q).is_err());
        assert!(!path(&f.root, "fox").exists());
        assert!(change(&f.root, "130", Lifecycle::Active).is_err());
    }

    #[test]
    fn memory_subject_and_expiry_preserve_the_original_evidence() {
        let f = Fixture::new(3);
        f.sync();
        let mut library = f.library();
        for i in 1..=3 {
            let hit = &f.find(&format!("ticket{i}"))["hits"][0];
            library
                .execute(&Request {
                    action: "remember".into(),
                    session: i.to_string(),
                    first: 1,
                    hash: hit["hash"].as_str().unwrap().into(),
                    kind: "Decision".into(),
                    body: format!("Milestone {i}"),
                    state: "pinned".into(),
                    subject: if i == 3 { "Other" } else { "Release" }.into(),
                    expires: if i == 3 { "2000-01-01" } else { "" }.into(),
                    ..Default::default()
                })
                .unwrap();
        }
        assert_eq!(
            f.find("ticket1")["hits"][0]["memory"]["state"],
            "superseded"
        );
        assert_eq!(f.find("ticket3")["hits"][0]["memory"]["state"], "expired");
        let memory = library
            .search(&Request {
                view: "Memory".into(),
                query: "Milestone".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(memory["hits"].as_array().unwrap().len(), 1);
        assert_eq!(memory["hits"][0]["session"], "2");
    }

    #[test]
    fn labeled_discovery() {
        let examples = [
            (
                "Decision: keep the Atlas schema migration reversible for OpenCoven/chat",
                "atlas reversible",
                Some("Decision"),
            ),
            (
                "I prefer short notes on OpenCoven/chat reviews",
                "short reviews",
                Some("Preference"),
            ),
            (
                "The fix was to rebuild the Atlas cache for OpenCoven/coven",
                "atlas cache",
                Some("Solution"),
            ),
            (
                "Open question: is Atlas a project or a familiar?",
                "atlas familiar",
                Some("Question"),
            ),
            (
                "I will verify the inspector in December",
                "inspector december",
                Some("Commitment"),
            ),
            (
                "Never write drafts to browser storage",
                "drafts storage",
                Some("Constraint"),
            ),
            (
                "Project fact: the ledger spans two years",
                "ledger years",
                Some("Fact"),
            ),
            (
                "Read the older decision from last winter about Atlas",
                "winter atlas",
                None,
            ),
            (
                "Atlas also appears in the other repository OpenCoven/coven",
                "other repository",
                None,
            ),
            (
                "The migration discussion resumed after six months",
                "migration months",
                None,
            ),
        ];
        let mut f = Fixture::new(examples.len());
        for (i, (text, _, _)) in examples.iter().enumerate() {
            let id = (i + 1).to_string();
            f.catalog.rows.get_mut(&id).unwrap().created_at =
                format!("2026-{:02}-01T00:00:00Z", i + 1);
            let path = f.root.join(format!("coven-transcripts/{id}.jsonl"));
            let mut event = chat_origin::captured_input(&f.root, &id).unwrap().unwrap();
            event["message"]["content"][0]["text"] = json!(text);
            fs::write(path, event.to_string()).unwrap();
        }
        f.sync();
        let mut matched = 0;
        let mut reciprocal = 0.;
        for (i, (_, query, kind)) in examples.iter().enumerate() {
            let page = f.find(query);
            let hits = page["hits"].as_array().unwrap();
            let expected = (i + 1).to_string();
            if let Some(rank) = hits.iter().take(5).position(|h| h["session"] == expected) {
                matched += 1;
                reciprocal += 1. / (rank + 1) as f64;
                assert_eq!(hits[rank]["suggestion"].as_str(), *kind);
            }
        }
        println!("top5={matched}/10 MRR={}", reciprocal / 10.);
        assert!(matched >= 9 && reciprocal >= 8.);
        let mut lib = f.library();
        let groups = lib.groups("project").unwrap();
        assert_eq!(groups.as_array().unwrap().len(), 3);
        let mut q = Request {
            project: "opencoven/chat".into(),
            ..Default::default()
        };
        assert_eq!(lib.search(&q).unwrap()["hits"].as_array().unwrap().len(), 2);
        q.after = "2026-02-01".into();
        assert_eq!(lib.search(&q).unwrap()["hits"].as_array().unwrap().len(), 1);
        q.action = "refine".into();
        q.kind = "project".into();
        q.query = q.project.clone();
        q.body = "Chat".into();
        lib.execute(&q).unwrap();
        q.kind.clear();
        q.project = q.body.clone();
        q.query.clear();
        assert_eq!(lib.search(&q).unwrap()["hits"][0]["session"], "2");
        q.action = "groups".into();
        assert_eq!(
            lib.execute(&q).unwrap()["refinements"][0]["original"],
            "opencoven/chat"
        );
        q.action = "split".into();
        q.kind = "project".into();
        q.query = "opencoven/chat".into();
        lib.execute(&q).unwrap();
        q.kind.clear();
        q.query.clear();
        q.project = "opencoven/chat".into();
        q.view = "Topics".into();
        assert!(!lib.search(&q).unwrap()["hits"][0]["topics"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    #[ignore = "creates a disposable 25k session corpus"]
    fn recall_scale() {
        use std::time::Instant;
        let n = std::env::var("RECALL_SESSIONS").map_or(25000, |s| s.parse::<usize>().unwrap());
        assert!((25000..=100000).contains(&n));
        let mut f = Fixture::new(n + 1);
        let last = f.catalog.rows.remove(&(n + 1).to_string()).unwrap();
        f.q.head = n.to_string();
        let start = Instant::now();
        let mut index = f.library();
        let cold = start.elapsed();
        while index.step(false).unwrap()["more"] == true {}
        let elapsed = start.elapsed();
        let count: i64 = index
            .db
            .query_row("SELECT count(*) FROM passage", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, n as i64 * 4);
        let disk = fs::metadata(path(&f.root, "fox")).unwrap().len();
        let mut search = vec![];
        let mut jump = vec![];
        for i in 0..100 {
            let session = (n - i * 37).to_string();
            let q = Request {
                query: format!("ticket{session}"),
                ..Default::default()
            };
            let t = Instant::now();
            let result = index.search(&q).unwrap();
            search.push(t.elapsed());
            let hit = &result["hits"][0];
            assert_eq!(hit["session"], session);
            let t = Instant::now();
            let window = index
                .execute(&Request {
                    action: "window".into(),
                    session: session.clone(),
                    hash: hit["hash"].as_str().unwrap().into(),
                    first: 1,
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(window["events"][1]["session_id"], session);
            jump.push(t.elapsed());
        }
        search.sort();
        jump.sort();
        let mut broad = vec![];
        for _ in 0..20 {
            let t = Instant::now();
            assert_eq!(
                index
                    .search(&Request {
                        query: "repository".into(),
                        ..Default::default()
                    })
                    .unwrap()["more"],
                true
            );
            broad.push(t.elapsed());
        }
        broad.sort();
        let t = Instant::now();
        index.groups("topic").unwrap();
        let groups = t.elapsed();
        drop(index);
        f.q.head.clone_from(&last.id);
        f.catalog.rows.insert(last.id.clone(), last);
        let t = Instant::now();
        let mut updated = f.library();
        assert_eq!(updated.step(false).unwrap()["more"], false);
        let incremental = t.elapsed();
        assert_eq!(f.find("ticket1*")["more"], true);
        let originals: u64 = fs::read_dir(f.root.join("coven-transcripts"))
            .unwrap()
            .map(|e| e.unwrap().metadata().unwrap().len())
            .sum();
        println!(
            "originals={originals} broad_p95={:?} groups={groups:?} incremental={incremental:?}",
            broad[18]
        );
        println!("sessions={n} messages={count} cold={cold:?} index={elapsed:?} db_bytes={disk} search_p95={:?} jump_p95={:?}",search[94],jump[94]);
    }

    #[test]
    fn a_date_filter_matches_the_readers_day_to_the_moment() {
        let mut f = Fixture::new(4);
        // Around one day at UTC-8, with the fraction lengths the ledger holds.
        for (id, at) in [
            ("1", "2026-12-07T07:59:59.999999999Z"),
            ("2", "2026-12-07T08:00:00Z"),
            ("3", "2026-12-08T07:59:59.999Z"),
            ("4", "2026-12-08T08:00:00.000Z"),
        ] {
            f.catalog.rows.get_mut(id).unwrap().created_at = at.into();
        }
        f.sync();
        let found = |after: &str, before: &str| {
            f.library()
                .search(&Request {
                    after: after.into(),
                    before: before.into(),
                    ..Default::default()
                })
                .unwrap()["hits"]
                .as_array()
                .unwrap()
                .iter()
                .map(|hit| hit["session"].as_str().unwrap().to_owned())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect::<Vec<_>>()
        };
        let (start, end) = ("2026-12-07T08:00:00.000Z", "2026-12-08T08:00:00.000Z");
        assert_eq!(found(start, end), ["2", "3"]);
        assert_eq!(found(start, ""), ["2", "3", "4"]);
        assert_eq!(found("", end), ["1", "2", "3"]);
        // A plain date is still that whole UTC day.
        assert_eq!(found("2026-12-07", "2026-12-07"), ["1", "2"]);
        assert_eq!(found("", ""), ["1", "2", "3", "4"]);
    }

    #[test]
    fn a_date_filter_refuses_anything_but_a_date_or_an_instant() {
        for value in ["", "2026-12-07", "2026-12-07T08:00:00.000Z"] {
            assert!(date_bound(value).is_ok(), "{value}");
        }
        for value in [
            "2026-12-7",
            "12026-12-07",
            "2026-12-07T08:00:00Z",
            "2026-12-07T08:00:00.000+01:00",
            "2026-12-07 OR 1=1--------",
            "\u{2026}\u{2026}\u{2026}2",
        ] {
            assert_eq!(date_bound(value).unwrap_err(), CHECK_DATES, "{value}");
        }
    }

    #[test]
    fn a_forgotten_library_starts_empty_and_no_write_ahead_log_keeps_old_text() {
        let f = Fixture::new(3);
        f.sync();
        let db = path(&f.root, "fox");
        assert!(db.is_file());
        for sidecar in ["sqlite-journal", "sqlite-wal", "sqlite-shm"] {
            assert!(!db.with_extension(sidecar).exists(), "{sidecar}");
        }
        forget(&f.root, "fox").unwrap();
        assert!(!db.exists());
        // The connection kept from before the deletion must not answer for the new file.
        let fresh = open_cached(&f.root, "fox").unwrap();
        let passages: i64 = fresh
            .query_row("SELECT count(*) FROM passage", [], |row| row.get(0))
            .unwrap();
        assert_eq!(passages, 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_library_replaced_on_disk_is_opened_again() {
        let f = Fixture::new(3);
        f.sync();
        let count = |table: &str| {
            open_cached(&f.root, "fox")
                .unwrap()
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap()
        };
        assert!(count("passage") > 0);

        // A backup or a sync tool puts another library in this one's place.
        let other = f.root.join("other");
        fs::create_dir_all(&other).unwrap();
        drop(open(&other, "fox").unwrap());
        fs::rename(path(&other, "fox"), path(&f.root, "fox")).unwrap();

        assert_eq!(count("passage"), 0);
        open_cached(&f.root, "fox")
            .unwrap()
            .execute("INSERT INTO refinement VALUES('topic','a','b')", [])
            .unwrap();
        assert_eq!(count("refinement"), 1);
    }
}
