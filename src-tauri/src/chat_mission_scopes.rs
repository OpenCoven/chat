//! What a mission may read (#967).
//!
//! Coven launches a mission only when it names the files and folders the
//! familiar may read, and serves exactly those. Chat sends the list the person
//! reviewed, unchanged: it refuses an item Coven could not take, and never
//! trims, widens or replaces one. The rules here are the ones Coven 0.5.3
//! applies (`scoped_read/scope.rs`), plus Chat's own: each item
//! exists, is no link, is a file Coven's reader opens, and is not one that
//! usually holds secrets.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const SCOPE_LIMIT: usize = 32;
const PATH_BYTES: usize = 4096;
const DEPTH_LIMIT: usize = 32;
/// The largest file Coven's reader opens.
const FILE_BYTES: u64 = 1024 * 1024;
/// Entries one folder listing returns. A longer folder says it was cut.
const LISTING_LIMIT: usize = 500;
/// Entries read from one folder before Chat stops, whatever they are.
const SCAN_LIMIT: usize = 10_000;

/// One file, or one folder with everything beneath it, relative to the
/// mission's project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReadScope {
    pub(super) path: String,
    pub(super) recursive: bool,
}

impl ReadScope {
    /// The scope as Coven's contract spells it. Chat asks for nothing but
    /// reading, and only inside the project.
    pub(super) fn payload(&self) -> Value {
        json!({
            "kind": "filesystem",
            "root": "project",
            "path": self.path,
            "access": "read",
            "recursive": self.recursive,
        })
    }

    /// A scope in Coven's view of a mission. Anything that is not a read of
    /// the project is refused, so Chat never shows a wider one as a narrow one.
    pub(super) fn from_view(value: &Value) -> Option<Self> {
        let scope = Self {
            path: value
                .get("path")?
                .as_str()
                .filter(|path| !path.is_empty() && path.len() <= PATH_BYTES)?
                .to_owned(),
            recursive: value.get("recursive")?.as_bool()?,
        };
        (*value == scope.payload()).then_some(scope)
    }
}

/// Names Windows opens as devices whatever their extension or case. Coven
/// refuses them everywhere, so Chat never offers one.
fn device_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|digit| {
            let mut digits = digit.chars();
            matches!(digits.next(), Some('0'..='9' | '¹' | '²' | '³')) && digits.next().is_none()
        })
    })
}

/// Whether Coven can be asked for a path with this name in it.
fn askable(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && !name.contains("..")
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|c| matches!(c, '/' | '\\' | ':' | '*') || c.is_control())
        && !device_name(name)
}

/// Files that usually hold a project's secrets, and Git's own folder. Coven
/// leaves them out of a folder; Chat doesn't send one by name either.
fn secret(name: &str) -> bool {
    let name = name.to_lowercase();
    name == ".git" || name == ".env" || name.starts_with(".env.")
}

/// Whether a folder `depth` names deep can be read whole.
fn whole_folder(depth: usize) -> bool {
    depth >= 2
}

/// The path of `text` under `project`, if every name in it is a real file or
/// folder there and none is a link.
fn resolve(project: &Path, text: &str) -> Result<(PathBuf, fs::Metadata, usize), String> {
    let names: Vec<&str> = text.split('/').collect();
    if text.len() > PATH_BYTES || names.len() > DEPTH_LIMIT || !names.iter().all(|n| askable(n)) {
        return Err(format!(
            "Coven can't take “{text}”. Use a path inside the project, such as docs/guide.md, with no “..”, “*”, “\\” or “:”."
        ));
    }
    if names.iter().any(|name| secret(name)) {
        return Err(format!(
            "“{text}” may hold secrets, so Chat won't send it. Remove it from the list."
        ));
    }
    let mut path = project.to_path_buf();
    let mut found = None;
    for name in &names {
        path.push(name);
        let metadata = fs::symlink_metadata(&path).map_err(|_| {
            format!("“{text}” isn't in this project any more. Remove it, or choose it again.")
        })?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "“{text}” goes through a link, and Coven doesn't follow links. Choose the file or folder it points to."
            ));
        }
        found = Some(metadata);
    }
    let found = found.ok_or("Choose a file or folder in the project.")?;
    Ok((path, found, names.len()))
}

/// Refuses a file Coven's reader would not open, so a mission isn't sent only
/// to learn that.
fn openable(text: &str, found: &fs::Metadata) -> Result<(), String> {
    if found.len() > FILE_BYTES {
        return Err(format!(
            "“{text}” is larger than 1 MB, and Coven won't read it. Remove it from the list."
        ));
    }
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(found) > 1 {
        return Err(format!(
            "“{text}” is stored under more than one name (a hard link), and Coven won't read it. Remove it from the list, or choose a copy."
        ));
    }
    Ok(())
}

/// The reviewed list in Coven's form, or why Coven could not take it.
/// `project` is the canonical project folder.
pub(super) fn payload(project: &Path, scopes: &[ReadScope]) -> Result<Vec<Value>, String> {
    if scopes.is_empty() {
        return Err(
            "Choose at least one file or folder the mission may read. Coven won't start one without it.".into(),
        );
    }
    if scopes.len() > SCOPE_LIMIT {
        return Err(format!(
            "Choose at most {SCOPE_LIMIT} files and folders. A folder includes everything inside it."
        ));
    }
    scopes
        .iter()
        .map(|scope| {
            let (_, found, depth) = resolve(project, &scope.path)?;
            match (found.is_dir(), scope.recursive) {
                (true, true) if !whole_folder(depth) => Err(format!(
                    "Coven doesn't let a mission read all of a top-level folder. Choose files or folders inside “{}”.",
                    scope.path
                )),
                (true, true) => Ok(scope.payload()),
                (false, false) if found.is_file() => {
                    openable(&scope.path, &found)?;
                    Ok(scope.payload())
                }
                // The item changed kind since the person chose it.
                _ => Err(format!(
                    "“{}” changed since you chose it. Remove it, then choose it again.",
                    scope.path
                )),
            }
        })
        .collect()
}

/// A file or folder the person can choose.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadableEntry {
    name: String,
    path: String,
    folder: bool,
    /// Whether the entry can go on the list. A top-level folder can't, but
    /// can be opened.
    selectable: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadableFolder {
    path: String,
    entries: Vec<ReadableEntry>,
    /// The folder holds more than Chat lists.
    more: bool,
}

/// The names in one folder of `project`: folders first, then files. Links,
/// secrets and names Coven can't take are left out. No file is opened.
pub(super) fn list(project: &Path, folder: &str) -> Result<ReadableFolder, String> {
    let (path, depth) = if folder.is_empty() {
        (project.to_path_buf(), 0)
    } else {
        let (path, found, depth) = resolve(project, folder)?;
        if !found.is_dir() {
            return Err(format!("“{folder}” isn't a folder."));
        }
        (path, depth)
    };
    let read = fs::read_dir(&path)
        .map_err(|_| "Chat couldn't list this folder. Check that you can open it.".to_owned())?;
    let mut entries = Vec::new();
    let mut scanned = 0;
    for entry in read {
        scanned += 1;
        if scanned > SCAN_LIMIT {
            break;
        }
        let Ok(entry) = entry else { continue };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if !askable(&name) || secret(&name) || !(kind.is_dir() || kind.is_file()) {
            continue;
        }
        let path = if folder.is_empty() {
            name.clone()
        } else {
            format!("{folder}/{name}")
        };
        if path.len() > PATH_BYTES || depth + 1 > DEPTH_LIMIT {
            continue;
        }
        entries.push(ReadableEntry {
            selectable: kind.is_file() || whole_folder(depth + 1),
            folder: kind.is_dir(),
            name,
            path,
        });
    }
    entries.sort_by(|a, b| {
        b.folder
            .cmp(&a.folder)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let more = scanned > SCAN_LIMIT || entries.len() > LISTING_LIMIT;
    entries.truncate(LISTING_LIMIT);
    Ok(ReadableFolder {
        path: folder.to_owned(),
        entries,
        more,
    })
}
