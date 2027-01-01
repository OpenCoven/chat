//! The index contains display names and opaque handles only. Keep it in a
//! separate OS keyring entry so discovery never has to fetch passwords.

use keyring_core::{Entry, Error};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::credentials::{Action, Credentials, LOCKED};
use crate::keyring::NativeKeyring;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SavedDevice {
    id: String,
    name: String,
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

const TOO_LARGE: &str = "The saved device list is full. Forget a Mac before saving another.";
#[cfg(windows)]
const LIMIT: usize = 2560;
#[cfg(not(windows))]
const LIMIT: usize = 64 * 1024;

fn read(index: &Entry) -> Result<Vec<SavedDevice>, String> {
    let raw = match index.get_secret() {
        Ok(bytes) => Zeroizing::new(bytes),
        Err(Error::NoEntry) => return Ok(vec![]),
        Err(_) => return Err(LOCKED.into()),
    };
    if raw.len() > LIMIT {
        return Err(LOCKED.into());
    }
    let rows: Vec<SavedDevice> = serde_json::from_slice(&raw).map_err(|_| LOCKED)?;
    if rows.iter().any(|row| {
        !valid_id(&row.id)
            || row.name.is_empty()
            || row.name.len() > 63
            || !row
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) {
        return Err(LOCKED.into());
    }
    Ok(rows)
}

fn write(index: &Entry, rows: &[SavedDevice]) -> Result<(), String> {
    if rows.is_empty() {
        return forget(index);
    }
    let bytes = Zeroizing::new(serde_json::to_vec(rows).map_err(|_| LOCKED)?);
    if bytes.len() > LIMIT {
        return Err(TOO_LARGE.into());
    }
    index.set_secret(&bytes).map_err(|_| LOCKED.into())
}

fn forget(entry: &Entry) -> Result<(), String> {
    match entry.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(_) => Err(LOCKED.into()),
    }
}

pub(super) async fn saved_devices() -> Result<Vec<SavedDevice>, String> {
    tokio::task::spawn_blocking(|| {
        // Read the single index entry directly. Listing should not create a
        // credential mutation lock on disk or touch any password entries.
        let index = NativeKeyring::screen_entry("registry").map_err(|_| LOCKED)?;
        let mut rows = read(&index)?;
        // Distinguish saved Macs with the same name or from different tailnets.
        for row in &mut rows {
            row.name.push_str(&format!(" ({})", &row.id[..8]));
        }
        rows.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(rows)
    })
    .await
    .map_err(|_| LOCKED)?
}

pub(super) fn apply(
    index: &Entry,
    entry: &Entry,
    id: &str,
    name: &str,
    action: Action,
) -> Result<Option<Credentials>, String> {
    let mut rows = read(index)?;
    match action {
        Action::Load => {
            if !rows.iter().any(|row| row.id == id) {
                return Ok(None);
            }
            let bytes = match entry.get_secret() {
                Ok(raw) => Zeroizing::new(raw),
                Err(Error::NoEntry) => return Ok(None),
                Err(_) => return Err(LOCKED.into()),
            };
            if bytes.len() > 1024 {
                return Err(LOCKED.into());
            }
            let creds: Credentials = serde_json::from_slice(&bytes).map_err(|_| LOCKED)?;
            return Ok(Some(creds.validate()?));
        }
        Action::Save(credentials) => {
            // Index first, then persist. An interruption can leave a forgettable
            // marker, but must never leave an unlisted password.
            let bytes = Zeroizing::new(serde_json::to_vec(&credentials).map_err(|_| LOCKED)?);
            rows.retain(|row| row.id != id);
            rows.push(SavedDevice {
                id: id.to_owned(),
                name: name.to_owned(),
            });
            write(index, &rows)?;
            entry.set_secret(&bytes).map_err(|_| LOCKED)?;
        }
        Action::Forget => {
            forget(entry)?;
            rows.retain(|row| row.id != id);
            write(index, &rows)?;
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use keyring_core::{api::CredentialStoreApi, mock};

    #[test]
    fn failed_index_write_never_creates_a_password_and_failed_delete_remains_listed() {
        let store = mock::Store::new().unwrap();
        let index = store.build("fixture", "registry", None).unwrap();
        let entry = store.build("fixture", "device", None).unwrap();
        let id = "d".repeat(64);
        let run = |action| apply(&index, &entry, &id, "studio", action);
        let save = || Action::parse(&id, "save", Some("user".into()), Some("fake".into())).unwrap();
        index.set_secret(b"corrupt").unwrap();
        assert!(run(save()).is_err());
        assert!(entry.get_secret().is_err());
        index.delete_credential().unwrap();
        run(save()).unwrap();
        let fake = entry.as_any().downcast_ref::<mock::Cred>().unwrap();
        fake.set_error(Error::NoDefaultStore);
        assert!(run(Action::Forget).is_err());
        assert_eq!(read(&index).unwrap()[0].id, id);
        run(Action::Forget).unwrap();
        assert!(read(&index).unwrap().is_empty());
    }

    #[test]
    fn stale_marker_can_be_forgotten_and_keeps_other_macs_listed() {
        let store = mock::Store::new().unwrap();
        let index = store.build("fixture", "registry", None).unwrap();
        for c in ["a", "b"] {
            let id = c.repeat(64);
            let entry = store.build("fixture", c, None).unwrap();
            let save =
                Action::parse(&id, "save", Some("user".into()), Some("fake".into())).unwrap();
            apply(&index, &entry, &id, "studio", save).unwrap();
        }
        let first = store.build("fixture", "a", None).unwrap();
        first.delete_credential().unwrap();
        apply(&index, &first, &"a".repeat(64), "", Action::Forget).unwrap();
        let rows = read(&index).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "b".repeat(64));
    }
}
