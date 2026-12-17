//! One record per verified Mac. The viewer explicitly asks to save after
//! sign-in. Forget remains available even when a Mac goes offline.

use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};
use tokio::sync::Mutex;
use zeroize::Zeroize;

use super::{registry, Inventory, GONE};
use crate::{keyring::NativeKeyring, screen_relay::ScreenRelayState};

static OPERATIONS: Mutex<()> = Mutex::const_new(());

async fn verify(state: &ScreenRelayState, relay_id: &str, id: &str) -> Result<String, String> {
    let (remote, local) = state.peer_endpoints(relay_id, id).ok_or(GONE)?;
    let inventory = Inventory::read().await?;
    let peer = inventory.endpoints(id, remote, local)?;
    super::confirm(peer, remote).await?;
    if state.peer_endpoints(relay_id, id) != Some((remote, local)) {
        return Err(GONE.into());
    }
    Ok(peer.name().to_owned())
}

pub(super) const LOCKED: &str =
    "Can’t access saved sign-in details. Unlock your system password store and try again.";
const INVALID: &str = "Enter a Mac user name and password of up to 63 bytes each.";

// noVNC encodes each ARD field as 63 bytes followed by NUL.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Credentials {
    username: String,
    password: String,
}

impl Credentials {
    pub(super) fn validate(self) -> Result<Self, String> {
        if [&self.username, &self.password]
            .iter()
            .any(|s| s.is_empty() || s.len() > 63 || s.contains('\0'))
        {
            return Err(INVALID.into());
        }
        Ok(self)
    }
}

impl Drop for Credentials {
    fn drop(&mut self) {
        self.username.zeroize();
        self.password.zeroize();
    }
}

pub(super) enum Action {
    Load,
    Save(Credentials),
    Forget,
}

impl Action {
    pub(super) fn parse(
        id: &str,
        action: &str,
        username: Option<String>,
        password: Option<String>,
    ) -> Result<Self, String> {
        if !registry::valid_id(id) {
            return Err(super::GONE.into());
        }
        match (action, username, password) {
            ("load", None, None) => Ok(Self::Load),
            ("save", Some(username), Some(password)) => {
                Ok(Self::Save(Credentials { username, password }.validate()?))
            }
            ("forget", None, None) => Ok(Self::Forget),
            _ => Err(INVALID.into()),
        }
    }

    async fn consent(&self, window: &WebviewWindow, id: &str, name: &str) -> Result<(), String> {
        let action = match self {
            Self::Load => "Use the saved sign-in for this screen connection?",
            Self::Save(_) => "Save this Mac’s sign-in on this computer?",
            Self::Forget => return Err(GONE.into()),
        };
        // Use a system prompt with host-derived labels. The webview cannot
        // silently read a password by opening its own relay and requesting it.
        let choice = AsyncMessageDialog::new()
            .set_parent(window)
            .set_title("OpenCoven Chat")
            .set_description(format!("{action}\n\n{name} ({})", &id[..8]))
            .set_buttons(MessageButtons::YesNo)
            .show()
            .await;
        if choice != MessageDialogResult::Yes {
            return Err("Saved sign-in cancelled.".into());
        }
        Ok(())
    }

    pub(super) async fn run(
        self,
        window: WebviewWindow,
        id: String,
        relay_id: Option<String>,
    ) -> Result<Option<Credentials>, String> {
        let guard = OPERATIONS.lock().await;
        let state = window.state::<ScreenRelayState>();
        // Forget needs neither Tailscale nor a live relay. Reading or saving
        // requires native confirmation and a fresh check after that prompt.
        let (relay, name) = if matches!(self, Self::Forget) {
            (None, String::new())
        } else {
            let relay = relay_id.ok_or(GONE)?;
            let name = verify(&state, &relay, &id).await?;
            self.consent(&window, &id, &name).await?;
            if verify(&state, &relay, &id).await? != name {
                return Err(GONE.into());
            }
            (Some(relay), name)
        };
        let app = window.app_handle().clone();
        let (id, relay, _guard, result) = tokio::task::spawn_blocking(move || {
            let result = NativeKeyring::with_screen_registry(|index| {
                if let Some(relay) = relay.as_deref() {
                    app.state::<ScreenRelayState>()
                        .peer_endpoints(relay, &id)
                        .ok_or(GONE)?;
                }
                let entry = NativeKeyring::screen_entry(&id).map_err(|_| LOCKED)?;
                registry::apply(index, &entry, &id, &name, self)
            })
            .map_err(|_| LOCKED)??;
            Ok::<_, String>((id, relay, guard, result))
        })
        .await
        .map_err(|_| LOCKED)??;
        // A system unlock prompt can outlive a tailnet or account switch.
        if result.is_some() {
            verify(&state, &relay.ok_or(GONE)?, &id).await?;
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keyring_core::{api::CredentialStoreApi, mock};
    use registry::apply;

    #[test]
    fn rejects_unbound_requests_and_values_that_ard_would_truncate() {
        let id = "b".repeat(64);
        assert!(Action::parse("arbitrary", "forget", None, None).is_err());
        assert!(Action::parse(&id, "load", Some("u".into()), None).is_err());
        assert!(Action::parse(&id, "other", None, None).is_err());
        for password in ["", "a\0b", &"é".repeat(32)] {
            assert!(
                Action::parse(&id, "save", Some("user".into()), Some(password.into())).is_err()
            );
        }
    }

    #[tokio::test]
    async fn missing_or_closed_connection_fails_before_accessing_tailscale_or_keyring() {
        let state = ScreenRelayState::default();
        let id = "a".repeat(64);
        assert_eq!(verify(&state, "closed", &id).await.unwrap_err(), GONE);
    }

    #[test]
    fn explicit_save_round_trip_forget_and_corrupt_record_use_only_mock_entries() {
        let store = mock::Store::new().unwrap();
        let index = store.build("fixture", "registry", None).unwrap();
        let entry = store.build("fixture", "one", None).unwrap();
        let other = store.build("fixture", "two", None).unwrap();
        let id = "b".repeat(64);
        let run = |action| apply(&index, &entry, &id, "mac", action);
        assert!(run(Action::Load).unwrap().is_none());
        let save = Action::parse(&id, "save", Some("user".into()), Some("fake".into())).unwrap();
        assert!(run(save).unwrap().is_none());
        let wire = String::from_utf8(index.get_secret().unwrap()).unwrap();
        assert!(wire.contains("mac") && wire.contains(&id));
        assert!(!wire.contains("user") && !wire.contains("fake"));
        let creds = run(Action::Load).unwrap().unwrap();
        assert_eq!(creds.username, "user");
        assert_eq!(creds.password, "fake");
        assert!(
            apply(&index, &other, &"c".repeat(64), "other", Action::Load)
                .unwrap()
                .is_none()
        );
        entry.set_secret(b"corrupt").unwrap();
        assert_eq!(run(Action::Load).err().as_deref(), Some(LOCKED));
        run(Action::Forget).unwrap();
        run(Action::Forget).unwrap();
        assert!(entry.get_secret().is_err());
        assert!(index.get_secret().is_err());
        assert!(run(Action::Load).unwrap().is_none());
    }
}
