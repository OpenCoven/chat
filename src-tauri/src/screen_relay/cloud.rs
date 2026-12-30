//! Optional cloud screens. The renderer may select an opaque handle but cannot
//! choose a service origin, attach headers, or obtain provider or login tokens.
mod login;
mod service;

use super::{ScreenRelayState, Upstream};
use crate::keyring::{CredentialCustody, NativeKeyring, StoredSession};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
use tokio::sync::{mpsc, watch, Mutex};
use zeroize::Zeroizing;

const LOCKED: &str = "Unlock your system keyring and try again.";
const CHANGED: &str = "Your account changed. Refresh your cloud machines.";
const EXPIRED: &str = "Your session ended. Sign in again to view cloud machines.";
const UNAVAILABLE: &str = "Couldn’t reach cloud machines. Check your connection and refresh.";
const DISABLED: &str =
    "Cloud sign-in isn’t configured in this build. You can still use My devices.";
const DENIED: &str =
    "This account doesn’t have access to that desktop. Refresh your cloud machines.";

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    account_id: String,
    email: String,
    subscribed: bool,
    machines: Vec<Machine>,
}
#[derive(Serialize, Deserialize)]
struct Machine {
    #[serde(default, rename = "canControl")]
    can_control: bool,
    #[serde(skip_serializing)]
    generation: u64,
    id: String,
    name: String,
    status: Status,
}
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Ready,
    Starting,
    Sleeping,
    Headless,
    Unavailable,
}

fn valid_text(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}

impl Account {
    fn validate(mut self) -> Result<Self, String> {
        if !valid_text(&self.account_id) || !valid_text(&self.email) || self.machines.len() > 500 {
            return Err(UNAVAILABLE.into());
        }
        if !self.subscribed {
            self.machines.clear();
        }
        let mut ids = std::collections::HashSet::new();
        for machine in &self.machines {
            if !valid_text(&machine.id) || !valid_text(&machine.name) || !ids.insert(&machine.id) {
                return Err(UNAVAILABLE.into());
            }
        }
        Ok(self)
    }
    fn handle(&self, id: &str, generation: u64) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!("{}\0{id}\0{generation}", self.account_id))
        )
    }
    fn public(mut self) -> Self {
        let mut machines = std::mem::take(&mut self.machines);
        for machine in &mut machines {
            machine.id = self.handle(&machine.id, machine.generation);
        }
        self.machines = machines;
        self
    }
    fn ready(&self, handle: &str) -> Result<&Machine, String> {
        self.machines
            .iter()
            .find(|m| {
                self.subscribed
                    && m.status == Status::Ready
                    && self.handle(&m.id, m.generation) == handle
            })
            .ok_or_else(|| DENIED.to_owned())
    }
}

#[derive(Default)]
pub(super) struct Cloud {
    // Serializes rotating refresh tokens and keyring writes, never browser interaction.
    mutation: Mutex<()>,
    login: Mutex<()>,
    cancel: watch::Sender<u64>,
    identity: watch::Sender<u64>,
}

async fn keyring<T: Send + 'static>(
    op: impl FnOnce(&NativeKeyring) -> Result<T, crate::keyring::KeyringError> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || op(&NativeKeyring::default()))
        .await
        .map_err(|_| LOCKED)?
        .map_err(|_| LOCKED.to_string())
}

async fn read() -> Result<Option<StoredSession>, String> {
    keyring(|keys| keys.read_session()).await
}

async fn store(
    previous: Option<StoredSession>,
    next: StoredSession,
) -> Result<StoredSession, String> {
    let saved = keyring(move |keys| {
        keys.write_session(previous.as_ref(), &next)
            .map(|ok| ok.then_some(next))
    })
    .await?;
    saved.ok_or_else(|| CHANGED.into())
}

impl Cloud {
    fn invalidate(&self) {
        self.identity
            .send_modify(|generation| *generation = generation.wrapping_add(1));
    }
    async fn session(&self, api: &service::Service) -> Result<Option<StoredSession>, String> {
        let _guard = self.mutation.lock().await;
        let Some(session) = read().await? else {
            return Ok(None);
        };
        if session.expires_at > now() + 90 {
            return Ok(Some(session));
        }
        let next = match api.refresh(&session).await {
            Ok(next) => next,
            Err(reason) if reason == EXPIRED => {
                self.invalidate();
                keyring(move |keys| keys.delete_session_if_matches(&session)).await?;
                return Ok(None);
            }
            Err(reason) => return Err(reason),
        };
        store(Some(session), next).await.map(Some)
    }

    async fn list(
        &self,
        api: &service::Service,
        session: &StoredSession,
    ) -> Result<Account, String> {
        match api.account(session).await {
            Err(reason) if reason == EXPIRED => {
                let _guard = self.mutation.lock().await;
                let old = session.clone();
                if keyring(move |keys| keys.delete_session_if_matches(&old)).await? {
                    self.invalidate();
                }
                Err(reason)
            }
            result => result,
        }
    }
}

// Distinguish a local-only build from an available sign-in without
// exposing any provider configuration to the renderer.
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum AccountState {
    LocalOnly { configured: bool },
    Enabled(Option<Account>),
}

#[tauri::command]
pub(crate) async fn coven_screen_account(
    state: State<'_, ScreenRelayState>,
) -> Result<AccountState, String> {
    let Some(api) = service::Service::configured()? else {
        return Ok(AccountState::LocalOnly { configured: false });
    };
    let changed = state.cloud.identity.subscribe();
    let Some(session) = state.cloud.session(&api).await? else {
        return Ok(AccountState::Enabled(None));
    };
    let account = state.cloud.list(&api, &session).await?;
    if changed.has_changed().unwrap_or(true) {
        return Err(CHANGED.into());
    }
    Ok(AccountState::Enabled(Some(account.public())))
}

#[tauri::command]
pub(crate) async fn coven_screen_sign_in(
    window: tauri::WebviewWindow,
    state: State<'_, ScreenRelayState>,
) -> Result<Account, String> {
    let api = service::Service::configured()?.ok_or(DISABLED)?;
    let cloud = &state.cloud;
    let _attempt = cloud
        .login
        .try_lock()
        .map_err(|_| "Sign-in is already in progress.")?;
    let mut cancel = cloud.cancel.subscribe();
    let browser_attempt = cancel.clone();
    let login = async {
        let previous = read().await?;
        let response = login::authorize(api.client_id).await;
        if response.is_ok() && !browser_attempt.has_changed().unwrap_or(true) {
            let _ = window.set_focus();
        }
        let (code, verifier) = response?;
        let session = api.exchange(&code, &verifier).await?;
        let account = api.account(&session).await?;
        Ok::<_, String>((previous, session, account))
    };
    let (previous, session, account) = tokio::select! {
        biased;
        _=cancel.changed()=>return Err("Sign-in cancelled.".into()),
        result=login=>result?,
    };
    let _guard = cloud.mutation.lock().await;
    if cancel.has_changed().unwrap_or(true) {
        return Err("Sign-in cancelled.".into());
    }
    let saved = store(previous, session).await?;
    cloud.invalidate();
    if cancel.has_changed().unwrap_or(true) {
        keyring(move |keys| keys.delete_session_if_matches(&saved)).await?;
        return Err("Sign-in cancelled.".into());
    }
    Ok(account.public())
}

#[tauri::command]
pub(crate) fn coven_screen_cancel_sign_in(state: State<'_, ScreenRelayState>) {
    state.cloud.cancel.send_modify(|n| *n = n.wrapping_add(1));
}

#[tauri::command]
pub(crate) async fn coven_screen_sign_out(
    state: State<'_, ScreenRelayState>,
) -> Result<(), String> {
    let cloud = &state.cloud;
    cloud.cancel.send_modify(|n| *n = n.wrapping_add(1));
    cloud.invalidate();
    let previous = {
        let _guard = cloud.mutation.lock().await;
        service::Service::configured()?.ok_or(DISABLED)?;
        let old = match read().await {
            Ok(Some(previous)) => {
                let matched = keyring(move |keys| {
                    keys.delete_session_if_matches(&previous)
                        .map(|ok| ok.then_some(previous))
                })
                .await?;
                Some(matched.ok_or(CHANGED)?)
            }
            Ok(None) => None,
            Err(_) => {
                // Explicit sign-out can clear a corrupt record in this build's namespace.
                keyring(|keys| keys.delete_session()).await?;
                None
            }
        };
        cloud.invalidate();
        old
    };
    if let Some(previous) = previous {
        service::logout(&previous).await?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn coven_screen_subscription() -> Result<(), String> {
    let _ = service::Service::configured()?.ok_or(DISABLED)?;
    let origin = option_env!("OPENCOVEN_SCREEN_ACCOUNT_ORIGIN").ok_or(DISABLED)?;
    let url = service::https_origin(origin)?
        .join("/account")
        .map_err(|_| DISABLED)?;
    crate::link_opener::open_reviewed_link(url.into()).await
}

pub(super) struct Lease {
    cloud: Arc<Cloud>,
    revoked: watch::Receiver<u64>,
    api: service::Service,
    subject: String,
    account_id: String,
    machine: String,
    generation: u64,
    permission: &'static str,
    expires: u64,
}

impl Lease {
    pub(super) async fn open(
        cloud: Arc<Cloud>,
        handle: &str,
    ) -> Result<(reqwest::Upgraded, Self), String> {
        let revoked = cloud.identity.subscribe();
        let api = service::Service::configured()?.ok_or(DISABLED)?;
        let session = cloud.session(&api).await?.ok_or(EXPIRED)?;
        let account = cloud.list(&api, &session).await?;
        let (permission, handle) = match handle.strip_prefix("control:") {
            Some(id) => ("control", id),
            None => ("view", handle),
        };
        let target = account.ready(handle)?;
        if permission == "control" && !target.can_control {
            return Err(DENIED.into());
        }
        let generation = target.generation;
        let machine = target.id.clone();
        let grant = api
            .grant(
                &session,
                &account.account_id,
                &machine,
                generation,
                permission,
            )
            .await?;
        let socket = super::upgrade(api.stream()?, Some(&grant)).await?;
        if revoked.has_changed().unwrap_or(true) {
            return Err(CHANGED.into());
        }
        let lease = Self {
            cloud,
            revoked,
            api,
            subject: session.subject.clone(),
            account_id: account.account_id,
            machine,
            generation,
            permission,
            expires: session.expires_at,
        };
        Ok((socket, lease))
    }
    pub(super) async fn maintain(mut self, sender: mpsc::UnboundedSender<Upstream>) -> String {
        let mut revoked = self.revoked.clone();
        let renew = async {
            loop {
                let delay = self.expires.saturating_sub(now() + 60).clamp(1, 180);
                tokio::time::sleep(Duration::from_secs(delay)).await;
                let session = self.cloud.session(&self.api).await?.ok_or(EXPIRED)?;
                if self.subject != session.subject {
                    return Err(CHANGED.to_owned());
                }
                let grant = self
                    .api
                    .grant(
                        &session,
                        &self.account_id,
                        &self.machine,
                        self.generation,
                        self.permission,
                    )
                    .await?;
                let frame = Zeroizing::new(
                    serde_json::to_vec(&serde_json::json!({"grant":grant.as_str()}))
                        .map_err(|_| UNAVAILABLE)?,
                );
                sender.send(Upstream::Renew(frame)).map_err(|_| CHANGED)?;
                self.expires = session.expires_at;
            }
        };
        tokio::select! {
            _=revoked.changed()=>CHANGED.to_owned(),
            result=renew=>result.unwrap_or_else(|problem:String|problem)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_only_does_not_offer_an_unavailable_login() {
        assert_eq!(
            serde_json::to_value(AccountState::LocalOnly { configured: false }).unwrap(),
            serde_json::json!({"configured":false})
        );
        assert_eq!(
            serde_json::to_value(AccountState::Enabled(None)).unwrap(),
            serde_json::Value::Null
        );
        assert!(matches!(
            serde_json::from_str::<Status>(r#""headless""#),
            Ok(Status::Headless)
        ));
    }

    #[test]
    fn listed_desktops_are_scoped_to_the_current_subscriber_and_readiness() {
        let sample = |id: &str, subscribed: bool, status: Status| {
            Account {
                account_id: id.into(),
                email: "subscriber@example.test".into(),
                subscribed,
                machines: vec![Machine {
                    can_control: false,
                    generation: 1,
                    id: "desktop".into(),
                    name: "Desktop".into(),
                    status,
                }],
            }
            .validate()
            .unwrap()
        };
        let account = sample("one", true, Status::Ready);
        let handle = account.handle("desktop", 1);
        assert_eq!(account.ready(&handle).unwrap().id, "desktop");
        assert_ne!(handle, "desktop");
        assert!(account.ready(&account.handle("desktop", 2)).is_err());
        assert_eq!(account.public().machines[0].id, handle);
        assert!(sample("two", true, Status::Ready).ready(&handle).is_err());
        assert!(sample("one", false, Status::Ready).machines.is_empty());
        for status in [
            Status::Sleeping,
            Status::Starting,
            Status::Headless,
            Status::Unavailable,
        ] {
            assert!(sample("one", true, status).ready(&handle).is_err());
        }
    }
}
