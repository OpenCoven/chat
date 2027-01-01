#[cfg(unix)]
use std::{
    env, fs,
    sync::MutexGuard,
    time::{Duration, Instant},
};

#[cfg(any(windows, test))]
use std::marker::PhantomData;
#[cfg(any(unix, feature = "phase1-conformance"))]
use std::sync::Mutex;
use std::sync::OnceLock;

#[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
use security_framework::{item, os::macos::keychain::SecKeychain};
use sha2::{Digest, Sha256};

#[cfg(unix)]
use fs2::FileExt;
use keyring_core::{Entry, Error as KeyringBackendError};
use serde::{Deserialize, Serialize};
use url::{Host, Url};
use uuid::{Uuid, Variant, Version};
use zeroize::{Zeroize, Zeroizing};

use crate::cave::NativeDiagnostic;

const SERVICE: &str = "ai.opencoven.chat";
#[cfg(feature = "phase1-conformance")]
const CONFORMANCE_SERVICE_ENV: &str = "OPENCOVEN_PHASE1_CONFORMANCE_KEYRING_SERVICE";
#[cfg(feature = "phase1-conformance")]
pub(crate) const CONFORMANCE_SERVICE_PREFIX: &str = "ai.opencoven.chat.phase1.";
pub(crate) const CREDENTIAL_ACCOUNT_PREFIX: &str = "cave-client-v1";
pub(crate) const INSTALLATION_ID_ACCOUNT: &str = "installation-id-v1";
pub(crate) const SESSION_ACCOUNT: &str = "workos-session-v1";
const MAX_SESSION_RECORD_BYTES: usize = 4 * 1024;
#[cfg(unix)]
const CREDENTIAL_LOCK_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_CREDENTIAL_RECORD_BYTES: usize = 4 * 1024;
#[cfg(feature = "phase1-conformance")]
const CONFORMANCE_CLEANUP_SERVICE: &str = "ai.opencoven.chat.conformance-cleanup";
#[cfg(feature = "phase1-conformance")]
const CONFORMANCE_CLEANUP_ACCOUNT_PREFIX: &str = "cleanup-reservation-v1";
#[cfg(feature = "phase1-conformance")]
const CONFORMANCE_HARNESS_IDENTITY: &str = "phase1-native-rpc-v1";
#[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
const CONFORMANCE_TEST_KEYCHAIN_ENV: &str = "PHASE1_TEST_KEYCHAIN";
#[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
const CONFORMANCE_TEST_KEYCHAIN_ISOLATED_ENV: &str = "OPENCOVEN_PHASE1_TEST_KEYCHAIN_ISOLATED";

static STORE_INITIALIZED: OnceLock<()> = OnceLock::new();

#[cfg(feature = "phase1-conformance")]
fn conformance_service_name_from_value(value: Option<&str>) -> Result<String, KeyringError> {
    let service = value.ok_or(KeyringError::Unavailable)?;
    if service
        .strip_prefix(CONFORMANCE_SERVICE_PREFIX)
        .is_some_and(|suffix| {
            suffix.len() == 32
                && suffix
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
    {
        Ok(service.to_owned())
    } else {
        Err(KeyringError::Unavailable)
    }
}

#[cfg(feature = "phase1-conformance")]
fn configured_conformance_service() -> Result<String, KeyringError> {
    match std::env::var(CONFORMANCE_SERVICE_ENV) {
        Ok(value) => conformance_service_name_from_value(Some(&value)),
        Err(std::env::VarError::NotPresent) => conformance_service_name_from_value(None),
        Err(std::env::VarError::NotUnicode(_)) => Err(KeyringError::Unavailable),
    }
}

#[derive(Debug)]
pub(crate) enum KeyringError {
    NotFound,
    Unavailable,
    #[cfg(feature = "phase1-conformance")]
    InstallationUnavailable(InstallationStage),
    #[cfg(feature = "phase1-conformance")]
    CustodyInstallationUnsupported,
    Failure,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantRejected,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantServiceUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantProcessSecretUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantRandomUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerHomeUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerDirectoryCreateUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerDirectoryOpenUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerDirectoryMetadataUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerDirectoryTrustUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerSyncUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerIdentityUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantMarkerPublishUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupGrantCollisionExhausted,
    #[cfg(feature = "phase1-conformance")]
    CleanupBackendUnavailable,
    #[cfg(all(feature = "phase1-conformance", not(unix)))]
    CleanupLockUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupLockProcessUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupLockPathUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupLockFileUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupLockContended,
    #[cfg(feature = "phase1-conformance")]
    CleanupInstallationDeleteUnavailable,
    #[cfg(feature = "phase1-conformance")]
    CleanupCredentialDeleteUnavailable,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum InstallationStage {
    Lock,
    Entry,
    Read,
    Write,
    Persistence,
}

impl InstallationStage {
    fn classify(self, error: KeyringError) -> KeyringError {
        #[cfg(feature = "phase1-conformance")]
        if matches!(error, KeyringError::Unavailable) {
            return KeyringError::InstallationUnavailable(self);
        }
        error
    }
}

impl KeyringError {
    pub(crate) const fn diagnostic(&self) -> NativeDiagnostic {
        match self {
            Self::NotFound => NativeDiagnostic::new("credential_missing", true),
            Self::Unavailable => NativeDiagnostic::new("secure_store_unavailable", true),
            #[cfg(feature = "phase1-conformance")]
            Self::InstallationUnavailable(stage) => NativeDiagnostic::new(
                match stage {
                    InstallationStage::Lock => "installation_lock_unavailable",
                    InstallationStage::Entry => "installation_entry_unavailable",
                    InstallationStage::Read => "installation_read_unavailable",
                    InstallationStage::Write => "installation_write_unavailable",
                    InstallationStage::Persistence => "installation_persistence_unavailable",
                },
                true,
            ),
            #[cfg(feature = "phase1-conformance")]
            Self::CustodyInstallationUnsupported => {
                NativeDiagnostic::new("installation_custody_unsupported", true)
            }
            Self::Failure => NativeDiagnostic::new("keychain_failure", true),
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantRejected => NativeDiagnostic::new("cleanup_grant_rejected", false),
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantServiceUnavailable => {
                NativeDiagnostic::new("cleanup_grant_service_unavailable", false)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantProcessSecretUnavailable => {
                NativeDiagnostic::new("cleanup_grant_process_secret_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantRandomUnavailable => {
                NativeDiagnostic::new("cleanup_grant_random_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerHomeUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_home_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerDirectoryCreateUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_directory_create_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerDirectoryOpenUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_directory_open_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerDirectoryMetadataUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_directory_metadata_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerDirectoryTrustUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_directory_trust_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerSyncUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_sync_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerIdentityUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_identity_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantMarkerPublishUnavailable => {
                NativeDiagnostic::new("cleanup_grant_marker_publish_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupGrantCollisionExhausted => {
                NativeDiagnostic::new("cleanup_grant_collision_exhausted", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupBackendUnavailable => {
                NativeDiagnostic::new("cleanup_backend_unavailable", true)
            }
            #[cfg(all(feature = "phase1-conformance", not(unix)))]
            Self::CleanupLockUnavailable => NativeDiagnostic::new("cleanup_lock_unavailable", true),
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupLockProcessUnavailable => {
                NativeDiagnostic::new("cleanup_lock_process_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupLockPathUnavailable => {
                NativeDiagnostic::new("cleanup_lock_path_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupLockFileUnavailable => {
                NativeDiagnostic::new("cleanup_lock_file_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupLockContended => NativeDiagnostic::new("cleanup_lock_contended", true),
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupInstallationDeleteUnavailable => {
                NativeDiagnostic::new("cleanup_installation_delete_unavailable", true)
            }
            #[cfg(feature = "phase1-conformance")]
            Self::CleanupCredentialDeleteUnavailable => {
                NativeDiagnostic::new("cleanup_credential_delete_unavailable", true)
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct Credential {
    pub(crate) bearer: String,
    pub(crate) credential_id: String,
    pub(crate) origin: String,
}

impl Credential {
    pub(crate) fn is_same_identity(&self, other: &Self) -> bool {
        self.bearer == other.bearer
            && self.credential_id == other.credential_id
            && self.origin == other.origin
    }
}

impl Drop for Credential {
    fn drop(&mut self) {
        self.bearer.zeroize();
    }
}

/// The WorkOS session the app holds for the signed-in person. Tokens never
/// leave native code; the webview only ever receives a derived status.
///
/// `deny_unknown_fields` makes the shape a one-way door: adding a field
/// means bumping the account name to `workos-session-v2`, not extending
/// `v1`.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StoredSession {
    pub(crate) access_token: String,
    pub(crate) refresh_token: String,
    /// Unix seconds; copied from the access token's `exp`.
    pub(crate) expires_at: u64,
    /// Unix seconds of the last successful exchange or refresh.
    pub(crate) checked_at: u64,
    pub(crate) subject: String,
    pub(crate) email: String,
}

impl Drop for StoredSession {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
        self.subject.zeroize();
        self.email.zeroize();
    }
}

#[allow(dead_code)]
/// The one field invariant for a stored session. Reads and writes share it so
/// a write cannot persist a record that every later read rejects.
fn session_fields_are_complete(session: &StoredSession) -> bool {
    !session.access_token.is_empty()
        && !session.refresh_token.is_empty()
        && !session.subject.is_empty()
        && !session.email.is_empty()
}

fn serialize_session(session: &StoredSession) -> Result<Zeroizing<Vec<u8>>, KeyringError> {
    if !session_fields_are_complete(session) {
        return Err(KeyringError::Failure);
    }
    let bytes = Zeroizing::new(serde_json::to_vec(session).map_err(|_| KeyringError::Failure)?);
    if bytes.len() > MAX_SESSION_RECORD_BYTES {
        return Err(KeyringError::Failure);
    }
    Ok(bytes)
}

#[allow(dead_code)]
fn parse_stored_session(raw: &[u8]) -> Result<StoredSession, KeyringError> {
    if raw.len() > MAX_SESSION_RECORD_BYTES {
        return Err(KeyringError::Failure);
    }
    let session: StoredSession = serde_json::from_slice(raw).map_err(|_| KeyringError::Failure)?;
    if !session_fields_are_complete(&session) {
        return Err(KeyringError::Failure);
    }
    Ok(session)
}

#[derive(Serialize, Deserialize)]
struct StoredCredential {
    bearer: String,
    credential_id: String,
    origin: String,
}

impl Drop for StoredCredential {
    fn drop(&mut self) {
        self.bearer.zeroize();
    }
}

#[derive(Clone)]
pub(crate) enum CredentialSlot {
    Missing,
    Current(Credential),
    Stale(Credential),
}

pub(crate) trait CredentialCustody: Send + Sync {
    // A custody implementation that does not override this is a distinct
    // condition from an unavailable secure store; keep them separable.
    fn installation_id(&self) -> Result<String, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        return Err(KeyringError::CustodyInstallationUnsupported);
        #[cfg(not(feature = "phase1-conformance"))]
        return Err(KeyringError::Unavailable);
    }

    /// `Ok(None)` when no session is stored. An unreadable record is an
    /// error and is left in place so the person can decide what to do.
    #[allow(dead_code)]
    fn read_session(&self) -> Result<Option<StoredSession>, KeyringError> {
        Err(KeyringError::Unavailable)
    }

    /// Compare-and-swap. `expected` is the session the caller read. `Ok(false)`
    /// means another writer won and nothing was written; the caller re-reads.
    /// `Err` is reserved for real faults (backend, corrupt record, oversize).
    #[allow(dead_code)]
    fn write_session(
        &self,
        expected: Option<&StoredSession>,
        next: &StoredSession,
    ) -> Result<bool, KeyringError> {
        let _ = (expected, next);
        Err(KeyringError::Unavailable)
    }

    /// Compare-and-delete. `Ok(false)` means the stored record is not the one
    /// the caller read, so a stale sign-out cannot remove a newer session.
    #[allow(dead_code)]
    fn delete_session_if_matches(&self, expected: &StoredSession) -> Result<bool, KeyringError> {
        let _ = expected;
        Err(KeyringError::Unavailable)
    }

    /// Unconditional removal, for explicit force-cleanup paths only. Prefer
    /// `delete_session_if_matches` wherever the caller has read the record.
    #[allow(dead_code)]
    fn delete_session(&self) -> Result<(), KeyringError> {
        Err(KeyringError::Unavailable)
    }

    fn read(&self, instance_id: &str, origin: &str) -> Result<Credential, KeyringError>;
    fn read_for_pairing_update(
        &self,
        instance_id: &str,
        origin: &str,
    ) -> Result<CredentialSlot, KeyringError>;
    fn store_if_current(
        &self,
        instance_id: &str,
        origin: &str,
        expected_credential: Option<&Credential>,
        bearer: &str,
        credential_id: &str,
    ) -> Result<bool, KeyringError>;
    fn replace_stale_if_current(
        &self,
        instance_id: &str,
        origin: &str,
        expected_stale_credential: &Credential,
        bearer: &str,
        credential_id: &str,
    ) -> Result<bool, KeyringError>;
    fn delete_if_matches(
        &self,
        instance_id: &str,
        origin: &str,
        expected_credential: &Credential,
    ) -> Result<bool, KeyringError>;
}

#[derive(Clone, Default)]
pub(crate) struct NativeKeyring {
    #[cfg(feature = "phase1-conformance")]
    provider_preset: Option<NativeProviderPreset>,
    #[cfg(feature = "phase1-conformance")]
    conformance_service: Option<String>,
    #[cfg(feature = "phase1-conformance")]
    reservation_required: bool,
    #[cfg(feature = "phase1-conformance")]
    prepared_instance: std::sync::Arc<std::sync::Mutex<Option<String>>>,
    #[cfg(feature = "phase1-conformance")]
    prepared_cleanup: std::sync::Arc<std::sync::Mutex<Option<ConformanceCleanupReservation>>>,
    #[cfg(feature = "phase1-conformance")]
    cleanup_process_secret: std::sync::Arc<OnceLock<Zeroizing<[u8; 32]>>>,
    #[cfg(feature = "phase1-conformance")]
    issued_cleanup_grants: std::sync::Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
}

#[cfg(feature = "phase1-conformance")]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConformanceCleanupReservation {
    pub(crate) reservation_handle: String,
    pub(crate) capability: String,
    pub(crate) owner_token: String,
}

#[cfg(feature = "phase1-conformance")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ConformanceCleanupOutcome {
    Deleted,
    Transferred,
}

#[cfg(feature = "phase1-conformance")]
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConformanceCleanupMarker {
    version: u8,
    store_schema_version: u8,
    run_id: String,
    harness_identity: String,
    instance_id: String,
    target_account: String,
    capability_sha256: String,
    owner_token: String,
    pending_owner_token: Option<String>,
}

#[cfg(feature = "phase1-conformance")]
fn conformance_sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(feature = "phase1-conformance")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NativeProviderPreset {
    MissingKeychainTrust,
}

#[cfg(feature = "phase1-conformance")]
impl NativeKeyring {
    pub(crate) fn with_provider_preset(preset: NativeProviderPreset) -> Self {
        Self {
            provider_preset: Some(preset),
            ..Self::default()
        }
    }

    pub(crate) fn for_conformance() -> Self {
        Self {
            reservation_required: true,
            ..Self::default()
        }
    }

    pub(crate) fn for_schema_v2() -> Result<Self, KeyringError> {
        Ok(Self {
            conformance_service: Some(configured_conformance_service()?),
            ..Self::default()
        })
    }

    fn reject_provider_if_configured(&self) -> Result<(), KeyringError> {
        match self.provider_preset {
            Some(NativeProviderPreset::MissingKeychainTrust) => Err(KeyringError::Unavailable),
            None => Ok(()),
        }
    }

    fn service_name(&self) -> &str {
        self.conformance_service.as_deref().unwrap_or(SERVICE)
    }

    fn cleanup_process_secret(&self, create: bool) -> Result<&[u8; 32], KeyringError> {
        if self.cleanup_process_secret.get().is_none() && create {
            let mut secret = Zeroizing::new([0_u8; 32]);
            getrandom::fill(secret.as_mut())
                .map_err(|_| KeyringError::CleanupGrantProcessSecretUnavailable)?;
            let _ = self.cleanup_process_secret.set(secret);
        }
        self.cleanup_process_secret
            .get()
            .map(|secret| &**secret)
            .ok_or(KeyringError::CleanupGrantRejected)
    }

    fn conformance_reservation_entry(handle: &str) -> Result<Entry, KeyringError> {
        validate_installation_id(handle)?;
        Self::entry_for(
            CONFORMANCE_CLEANUP_SERVICE,
            &format!("{CONFORMANCE_CLEANUP_ACCOUNT_PREFIX}:{handle}"),
        )
    }

    pub(crate) fn prepare_conformance_cleanup(
        &self,
        instance_id: &str,
    ) -> Result<ConformanceCleanupReservation, KeyringError> {
        self.reject_provider_if_configured()?;
        validate_installation_id(instance_id)?;
        let _guard = acquire_mutation_lock()?;
        match Self::credential_entry_for_service(self.service_name(), instance_id)?.get_secret() {
            Err(KeyringBackendError::NoEntry) => {}
            Ok(mut value) => {
                value.zeroize();
                return Err(KeyringError::Failure);
            }
            Err(error) => return Err(map_keyring_error(error)),
        }
        if self
            .prepared_instance
            .lock()
            .map_err(|_| KeyringError::Failure)?
            .is_some()
        {
            return Err(KeyringError::Failure);
        }
        let handle = Uuid::new_v4().to_string();
        let capability = Uuid::new_v4().to_string();
        let owner_token = Uuid::new_v4().to_string();
        let entry = Self::conformance_reservation_entry(&handle)?;
        match entry.get_secret() {
            Err(KeyringBackendError::NoEntry) => {}
            Ok(mut value) => {
                value.zeroize();
                return Err(KeyringError::Failure);
            }
            Err(error) => return Err(map_keyring_error(error)),
        }
        let marker = ConformanceCleanupMarker {
            version: 2,
            store_schema_version: 1,
            run_id: handle.clone(),
            harness_identity: CONFORMANCE_HARNESS_IDENTITY.to_owned(),
            instance_id: instance_id.to_owned(),
            target_account: format!("{CREDENTIAL_ACCOUNT_PREFIX}:{instance_id}"),
            capability_sha256: conformance_sha256_hex(capability.as_bytes()),
            owner_token: owner_token.clone(),
            pending_owner_token: None,
        };
        let bytes = Zeroizing::new(serde_json::to_vec(&marker).map_err(|_| KeyringError::Failure)?);
        entry
            .set_secret(bytes.as_slice())
            .map_err(map_keyring_error)?;
        let reservation = ConformanceCleanupReservation {
            reservation_handle: handle,
            capability,
            owner_token,
        };
        *self
            .prepared_cleanup
            .lock()
            .map_err(|_| KeyringError::Failure)? = Some(reservation.clone());
        *self
            .prepared_instance
            .lock()
            .map_err(|_| KeyringError::Failure)? = Some(instance_id.to_owned());
        Ok(reservation)
    }

    pub(crate) fn cleanup_conformance_credential(
        &self,
        handle: &str,
        capability: &str,
        owner_token: &str,
    ) -> Result<ConformanceCleanupOutcome, KeyringError> {
        self.reject_provider_if_configured()?;
        validate_installation_id(handle)?;
        validate_installation_id(capability)?;
        validate_installation_id(owner_token)?;
        let _guard = acquire_mutation_lock()?;
        let marker_entry = Self::conformance_reservation_entry(handle)?;
        let marker_bytes = match marker_entry.get_secret() {
            Ok(value) => Zeroizing::new(value),
            Err(KeyringBackendError::NoEntry) => return Err(KeyringError::NotFound),
            Err(error) => return Err(map_keyring_error(error)),
        };
        let marker: ConformanceCleanupMarker =
            serde_json::from_slice(marker_bytes.as_slice()).map_err(|_| KeyringError::Failure)?;
        validate_installation_id(&marker.instance_id)?;
        validate_installation_id(&marker.owner_token)?;
        if marker.version != 2
            || marker.store_schema_version != 1
            || marker.run_id != handle
            || marker.harness_identity != CONFORMANCE_HARNESS_IDENTITY
            || marker.target_account
                != format!("{CREDENTIAL_ACCOUNT_PREFIX}:{}", marker.instance_id)
            || marker.capability_sha256 != conformance_sha256_hex(capability.as_bytes())
        {
            return Err(KeyringError::Failure);
        }
        if marker.owner_token != owner_token {
            return Ok(ConformanceCleanupOutcome::Transferred);
        }
        let target = Self::credential_entry_for_service(self.service_name(), &marker.instance_id)?;
        match target.delete_credential() {
            Ok(()) | Err(KeyringBackendError::NoEntry) => {}
            Err(error) => return Err(map_keyring_error(error)),
        }
        match target.get_secret() {
            Err(KeyringBackendError::NoEntry) => {}
            Ok(mut value) => {
                value.zeroize();
                return Err(KeyringError::Failure);
            }
            Err(error) => return Err(map_keyring_error(error)),
        }
        marker_entry
            .delete_credential()
            .map_err(map_keyring_error)?;
        match marker_entry.get_secret() {
            Err(KeyringBackendError::NoEntry) => {
                *self
                    .prepared_instance
                    .lock()
                    .map_err(|_| KeyringError::Failure)? = None;
                let mut prepared_cleanup = self
                    .prepared_cleanup
                    .lock()
                    .map_err(|_| KeyringError::Failure)?;
                if prepared_cleanup
                    .as_ref()
                    .is_some_and(|prepared| prepared.reservation_handle == handle)
                {
                    *prepared_cleanup = None;
                }
                Ok(ConformanceCleanupOutcome::Deleted)
            }

            Ok(mut value) => {
                value.zeroize();
                Err(KeyringError::Failure)
            }
            Err(error) => Err(map_keyring_error(error)),
        }
    }

    pub(crate) fn begin_adopt_conformance_cleanup(
        &self,
        handle: &str,
        capability: &str,
        owner_token: &str,
        successor_owner_token: &str,
    ) -> Result<ConformanceCleanupReservation, KeyringError> {
        self.reject_provider_if_configured()?;
        validate_installation_id(handle)?;
        validate_installation_id(capability)?;
        validate_installation_id(owner_token)?;
        validate_installation_id(successor_owner_token)?;
        let _guard = acquire_mutation_lock()?;
        let marker_entry = Self::conformance_reservation_entry(handle)?;
        let marker_bytes = match marker_entry.get_secret() {
            Ok(value) => Zeroizing::new(value),
            Err(KeyringBackendError::NoEntry) => return Err(KeyringError::NotFound),
            Err(error) => return Err(map_keyring_error(error)),
        };
        let mut marker: ConformanceCleanupMarker =
            serde_json::from_slice(marker_bytes.as_slice()).map_err(|_| KeyringError::Failure)?;
        validate_installation_id(&marker.instance_id)?;
        validate_installation_id(&marker.owner_token)?;
        if marker.version != 2
            || marker.store_schema_version != 1
            || marker.run_id != handle
            || marker.harness_identity != CONFORMANCE_HARNESS_IDENTITY
            || marker.target_account
                != format!("{CREDENTIAL_ACCOUNT_PREFIX}:{}", marker.instance_id)
            || marker.capability_sha256 != conformance_sha256_hex(capability.as_bytes())
            || marker.owner_token != owner_token
        {
            return Err(KeyringError::Failure);
        }
        if let Some(pending) = marker.pending_owner_token.as_deref() {
            if pending == successor_owner_token {
                return Ok(ConformanceCleanupReservation {
                    reservation_handle: handle.to_owned(),
                    capability: capability.to_owned(),
                    owner_token: successor_owner_token.to_owned(),
                });
            }
            return Err(KeyringError::Failure);
        }
        match Self::credential_entry_for_service(self.service_name(), &marker.instance_id)?
            .get_secret()
        {
            Ok(mut value) => value.zeroize(),
            Err(error) => return Err(map_keyring_error(error)),
        }
        marker.pending_owner_token = Some(successor_owner_token.to_owned());
        let bytes = Zeroizing::new(serde_json::to_vec(&marker).map_err(|_| KeyringError::Failure)?);
        marker_entry
            .set_secret(bytes.as_slice())
            .map_err(map_keyring_error)?;
        Ok(ConformanceCleanupReservation {
            reservation_handle: handle.to_owned(),
            capability: capability.to_owned(),
            owner_token: successor_owner_token.to_owned(),
        })
    }

    pub(crate) fn commit_adopt_conformance_cleanup(
        &self,
        handle: &str,
        capability: &str,
        owner_token: &str,
        successor_owner_token: &str,
    ) -> Result<(), KeyringError> {
        self.reject_provider_if_configured()?;
        for value in [handle, capability, owner_token, successor_owner_token] {
            validate_installation_id(value)?;
        }
        let _guard = acquire_mutation_lock()?;
        let entry = Self::conformance_reservation_entry(handle)?;
        let bytes = match entry.get_secret() {
            Ok(value) => Zeroizing::new(value),
            Err(error) => return Err(map_keyring_error(error)),
        };
        let mut marker: ConformanceCleanupMarker =
            serde_json::from_slice(bytes.as_slice()).map_err(|_| KeyringError::Failure)?;
        if marker.capability_sha256 != conformance_sha256_hex(capability.as_bytes()) {
            return Err(KeyringError::Failure);
        }
        let already_committed =
            marker.owner_token == successor_owner_token && marker.pending_owner_token.is_none();
        if !already_committed {
            if marker.owner_token != owner_token
                || marker.pending_owner_token.as_deref() != Some(successor_owner_token)
            {
                return Err(KeyringError::Failure);
            }
            marker.owner_token = successor_owner_token.to_owned();
            marker.pending_owner_token = None;
            let bytes =
                Zeroizing::new(serde_json::to_vec(&marker).map_err(|_| KeyringError::Failure)?);
            entry
                .set_secret(bytes.as_slice())
                .map_err(map_keyring_error)?;
        }
        let reservation = ConformanceCleanupReservation {
            reservation_handle: handle.to_owned(),
            capability: capability.to_owned(),
            owner_token: successor_owner_token.to_owned(),
        };
        *self
            .prepared_cleanup
            .lock()
            .map_err(|_| KeyringError::Failure)? = Some(reservation);
        *self
            .prepared_instance
            .lock()
            .map_err(|_| KeyringError::Failure)? = Some(marker.instance_id);
        Ok(())
    }

    pub(crate) fn abort_adopt_conformance_cleanup(
        &self,
        handle: &str,
        capability: &str,
        owner_token: &str,
        successor_owner_token: &str,
    ) -> Result<(), KeyringError> {
        self.reject_provider_if_configured()?;
        for value in [handle, capability, owner_token, successor_owner_token] {
            validate_installation_id(value)?;
        }
        let _guard = acquire_mutation_lock()?;
        let entry = Self::conformance_reservation_entry(handle)?;
        let bytes = match entry.get_secret() {
            Ok(value) => Zeroizing::new(value),
            Err(KeyringBackendError::NoEntry) => return Ok(()),
            Err(error) => return Err(map_keyring_error(error)),
        };
        let mut marker: ConformanceCleanupMarker =
            serde_json::from_slice(bytes.as_slice()).map_err(|_| KeyringError::Failure)?;
        if marker.capability_sha256 != conformance_sha256_hex(capability.as_bytes()) {
            return Err(KeyringError::Failure);
        }
        if marker.owner_token == successor_owner_token && marker.pending_owner_token.is_none() {
            return Ok(());
        }
        if marker.owner_token != owner_token {
            return Err(KeyringError::Failure);
        }
        if marker.pending_owner_token.as_deref() == Some(successor_owner_token) {
            marker.pending_owner_token = None;
            let bytes =
                Zeroizing::new(serde_json::to_vec(&marker).map_err(|_| KeyringError::Failure)?);
            entry
                .set_secret(bytes.as_slice())
                .map_err(map_keyring_error)?;
        }
        Ok(())
    }

    pub(crate) fn cancel_prepared_conformance_cleanup(&self) -> Result<(), KeyringError> {
        self.reject_provider_if_configured()?;
        let prepared = self
            .prepared_cleanup
            .lock()
            .map_err(|_| KeyringError::Failure)?
            .clone();
        match prepared {
            Some(reservation) => self.cleanup_conformance_credential(
                &reservation.reservation_handle,
                &reservation.capability,
                &reservation.owner_token,
            ),
            None => Ok(ConformanceCleanupOutcome::Deleted),
        }
        .map(|_| ())
    }

    pub(crate) fn conformance_state(
        &self,
        instance_ids: &[String],
    ) -> Result<(&'static str, bool, String), KeyringError> {
        let service = self.service_name();
        self.reject_provider_if_configured()?;
        if service == SERVICE && !instance_ids.is_empty() {
            return Err(KeyringError::Failure);
        }
        let accounts = canonical_conformance_cleanup_accounts(instance_ids)?;
        let _guard = acquire_mutation_lock()?;
        Self::conformance_state_for_accounts(service, &accounts)
    }

    pub(crate) fn issue_conformance_cleanup_grant(
        &self,
        instance_ids: &[String],
    ) -> Result<String, KeyringError> {
        let service = self.service_name();
        self.reject_provider_if_configured()?;
        if service == SERVICE {
            return Err(KeyringError::CleanupGrantServiceUnavailable);
        }
        let accounts = canonical_conformance_cleanup_accounts(instance_ids)?;
        let grant =
            crate::cleanup_grant::issue(service, &accounts, self.cleanup_process_secret(true)?)?;
        let grant_identity = crate::cleanup_grant::grant_identity(&grant)?;
        let mut issued = self
            .issued_cleanup_grants
            .lock()
            .map_err(|_| KeyringError::Failure)?;
        if !issued.insert(grant_identity) {
            return Err(KeyringError::Failure);
        }
        Ok(grant)
    }

    pub(crate) fn redeem_conformance_cleanup_grant(
        &self,
        grant: &str,
    ) -> Result<(&'static str, bool, String), KeyringError> {
        let service = self.service_name();
        self.reject_provider_if_configured()?;
        if service == SERVICE {
            return Err(KeyringError::Unavailable);
        }
        let grant_identity = crate::cleanup_grant::grant_identity(grant)?;
        let process_secret = self.cleanup_process_secret(false)?;
        let mut backend =
            NativeCleanupBackend::new().map_err(|_| KeyringError::CleanupBackendUnavailable)?;
        run_cleanup_transaction(
            &self.issued_cleanup_grants,
            &grant_identity,
            acquire_cleanup_mutation_lock,
            || crate::cleanup_grant::prepare(grant, service, process_secret),
            &mut backend,
        )
    }

    fn conformance_state_for_accounts(
        service: &str,
        accounts: &[String],
    ) -> Result<(&'static str, bool, String), KeyringError> {
        validate_conformance_cleanup_accounts(accounts)?;
        let mut occupied = false;
        for account in accounts {
            occupied |= Self::conformance_entry_present(&Self::entry_for(service, account)?)?;
        }
        let digest = Sha256::digest(if occupied {
            b"phase1-native-custody-occupied-v1".as_slice()
        } else {
            b"phase1-native-custody-empty-v1".as_slice()
        });
        Ok((native_keyring_backend(), !occupied, format!("{digest:x}")))
    }

    fn require_prepared_instance(&self, instance_id: &str) -> Result<(), KeyringError> {
        if !self.reservation_required {
            return Ok(());
        }
        match self
            .prepared_instance
            .lock()
            .map_err(|_| KeyringError::Failure)?
            .as_deref()
        {
            Some(prepared) if prepared == instance_id => Ok(()),
            _ => Err(KeyringError::Failure),
        }
    }
}

#[cfg(feature = "phase1-conformance")]
trait CleanupGrantRedemption {
    fn scope(&self) -> &crate::cleanup_grant::CleanupGrantScope;
    fn consume(self) -> Result<(), KeyringError>;
}

#[cfg(feature = "phase1-conformance")]
impl CleanupGrantRedemption for crate::cleanup_grant::PreparedCleanupGrant {
    fn scope(&self) -> &crate::cleanup_grant::CleanupGrantScope {
        crate::cleanup_grant::PreparedCleanupGrant::scope(self)
    }

    fn consume(self) -> Result<(), KeyringError> {
        crate::cleanup_grant::PreparedCleanupGrant::consume(self)
    }
}

#[cfg(feature = "phase1-conformance")]
trait CleanupBackend {
    fn present(&mut self, service: &str, account: &str) -> Result<bool, KeyringError>;
    fn delete(&mut self, service: &str, account: &str) -> Result<(), KeyringError>;
}

#[cfg(feature = "phase1-conformance")]
struct NativeCleanupBackend {
    #[cfg(target_os = "macos")]
    keychain: SecKeychain,
}

#[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
fn validate_conformance_macos_keychain_path(
    isolated: Option<&std::ffi::OsStr>,
    home: Option<&std::ffi::OsStr>,
    path: Option<&std::ffi::OsStr>,
) -> Result<std::path::PathBuf, KeyringError> {
    use std::os::unix::fs::MetadataExt;

    if isolated != Some(std::ffi::OsStr::new("1")) {
        return Err(KeyringError::Unavailable);
    }
    let home = std::path::PathBuf::from(home.ok_or(KeyringError::Unavailable)?);
    let path = std::path::PathBuf::from(path.ok_or(KeyringError::Unavailable)?);
    if !home.is_absolute()
        || path
            != home
                .join("Library")
                .join("Keychains")
                .join("phase1.keychain-db")
    {
        return Err(KeyringError::Unavailable);
    }
    let effective_uid = unsafe { libc::geteuid() };
    let library = home.join("Library");
    let keychains = library.join("Keychains");
    for directory in [&home, &library, &keychains] {
        let metadata = fs::symlink_metadata(directory).map_err(|_| KeyringError::Unavailable)?;
        if !metadata.file_type().is_dir()
            || metadata.file_type().is_symlink()
            || metadata.mode() & 0o077 != 0
            || metadata.uid() != effective_uid
        {
            return Err(KeyringError::Unavailable);
        }
    }
    let metadata = fs::symlink_metadata(&path).map_err(|_| KeyringError::Unavailable)?;
    if !metadata.file_type().is_file()
        || metadata.file_type().is_symlink()
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != effective_uid
        || metadata.nlink() != 1
    {
        return Err(KeyringError::Unavailable);
    }
    Ok(path)
}

#[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
fn conformance_macos_keychain() -> Result<SecKeychain, KeyringError> {
    use std::os::unix::fs::MetadataExt;

    let path = validate_conformance_macos_keychain_path(
        env::var_os(CONFORMANCE_TEST_KEYCHAIN_ISOLATED_ENV).as_deref(),
        env::var_os("HOME").as_deref(),
        env::var_os(CONFORMANCE_TEST_KEYCHAIN_ENV).as_deref(),
    )?;
    let before = fs::symlink_metadata(&path).map_err(|_| KeyringError::Unavailable)?;
    let keychain = SecKeychain::open(&path).map_err(|_| KeyringError::Unavailable)?;
    let after = fs::symlink_metadata(&path).map_err(|_| KeyringError::Unavailable)?;
    if before.dev() != after.dev()
        || before.ino() != after.ino()
        || before.nlink() != 1
        || after.nlink() != 1
    {
        return Err(KeyringError::Unavailable);
    }
    Ok(keychain)
}

#[cfg(feature = "phase1-conformance")]
impl NativeCleanupBackend {
    fn new() -> Result<Self, KeyringError> {
        #[cfg(target_os = "macos")]
        {
            Ok(Self {
                keychain: conformance_macos_keychain()?,
            })
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(Self {})
        }
    }
}

#[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
fn delete_conformance_macos_entry(
    keychain: &SecKeychain,
    service: &str,
    account: &str,
) -> Result<(), KeyringError> {
    let mut options = item::ItemSearchOptions::new();
    options
        .keychains(std::slice::from_ref(keychain))
        .class(item::ItemClass::generic_password())
        .service(service)
        .account(account);
    match options.delete() {
        Ok(()) => Ok(()),
        Err(error) if error.code() == -25300 => Ok(()),
        Err(_) => Err(KeyringError::Unavailable),
    }
}

#[cfg(feature = "phase1-conformance")]
impl CleanupBackend for NativeCleanupBackend {
    fn present(&mut self, service: &str, account: &str) -> Result<bool, KeyringError> {
        #[cfg(target_os = "macos")]
        {
            let mut options = item::ItemSearchOptions::new();
            options
                .keychains(std::slice::from_ref(&self.keychain))
                .class(item::ItemClass::generic_password())
                .service(service)
                .account(account);
            // A successful search proves presence even when no data is requested.
            match options.search() {
                Ok(_) => Ok(true),
                Err(error) if error.code() == -25300 => Ok(false),
                Err(_) => Err(KeyringError::Unavailable),
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            NativeKeyring::conformance_entry_present(&NativeKeyring::entry_for(service, account)?)
        }
    }

    fn delete(&mut self, service: &str, account: &str) -> Result<(), KeyringError> {
        #[cfg(target_os = "macos")]
        {
            delete_conformance_macos_entry(&self.keychain, service, account)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let entry = NativeKeyring::entry_for(service, account)?;
            match entry.delete_credential() {
                Ok(()) | Err(KeyringBackendError::NoEntry) => Ok(()),
                Err(error) => Err(map_keyring_error(error)),
            }
        }
    }
}

#[cfg(feature = "phase1-conformance")]
fn run_cleanup_transaction<Guard, Redemption, Acquire, Prepare, Backend>(
    issued_cleanup_grants: &Mutex<std::collections::HashSet<String>>,
    grant_identity: &str,
    acquire_lock: Acquire,
    prepare: Prepare,
    backend: &mut Backend,
) -> Result<(&'static str, bool, String), KeyringError>
where
    Acquire: FnOnce() -> Result<Guard, KeyringError>,
    Prepare: FnOnce() -> Result<Redemption, KeyringError>,
    Redemption: CleanupGrantRedemption,
    Backend: CleanupBackend,
{
    let _mutation_guard = acquire_lock()?;
    let mut issued = issued_cleanup_grants
        .lock()
        .map_err(|_| KeyringError::CleanupGrantRejected)?;
    if !issued.contains(grant_identity) {
        return Err(KeyringError::CleanupGrantRejected);
    }

    let redemption = prepare()?;
    let scope = redemption.scope();
    validate_conformance_cleanup_accounts(&scope.accounts)?;
    for account in &scope.accounts {
        backend.delete(&scope.service, account).map_err(|_| {
            if account == INSTALLATION_ID_ACCOUNT {
                KeyringError::CleanupInstallationDeleteUnavailable
            } else {
                KeyringError::CleanupCredentialDeleteUnavailable
            }
        })?;
    }

    // Verify the entire scope after all deletes, while retaining the mutation lock.
    // Failed or inconclusive cleanup must leave the grant available for retry.
    for account in &scope.accounts {
        let present = backend
            .present(&scope.service, account)
            .map_err(|_| KeyringError::CleanupBackendUnavailable)?;
        if present {
            return Err(if account == INSTALLATION_ID_ACCOUNT {
                KeyringError::CleanupInstallationDeleteUnavailable
            } else {
                KeyringError::CleanupCredentialDeleteUnavailable
            });
        }
    }

    let digest = Sha256::digest(b"phase1-native-custody-empty-v1");
    redemption.consume()?;
    if !issued.remove(grant_identity) {
        return Err(KeyringError::Failure);
    }
    Ok((native_keyring_backend(), true, format!("{digest:x}")))
}

#[cfg(feature = "phase1-conformance")]
fn canonical_conformance_cleanup_accounts(
    instance_ids: &[String],
) -> Result<Vec<String>, KeyringError> {
    let mut instance_ids = instance_ids.to_vec();
    for instance_id in &instance_ids {
        validate_installation_id(instance_id)?;
    }
    instance_ids.sort();
    instance_ids.dedup();
    let mut accounts = Vec::with_capacity(instance_ids.len() + 1);
    accounts.push(INSTALLATION_ID_ACCOUNT.to_owned());
    accounts.extend(
        instance_ids
            .into_iter()
            .map(|instance_id| format!("{CREDENTIAL_ACCOUNT_PREFIX}:{instance_id}")),
    );
    validate_conformance_cleanup_accounts(&accounts)?;
    Ok(accounts)
}

#[cfg(feature = "phase1-conformance")]
pub(crate) fn validate_conformance_cleanup_accounts(
    accounts: &[String],
) -> Result<(), KeyringError> {
    if accounts.is_empty() || accounts.len() > 9 || accounts[0] != INSTALLATION_ID_ACCOUNT {
        return Err(KeyringError::Failure);
    }
    let prefix = format!("{CREDENTIAL_ACCOUNT_PREFIX}:");
    let mut previous: Option<&str> = None;
    for account in &accounts[1..] {
        let instance_id = account.strip_prefix(&prefix).ok_or(KeyringError::Failure)?;
        validate_installation_id(instance_id)?;
        if previous.is_some_and(|previous| previous >= account.as_str()) {
            return Err(KeyringError::Failure);
        }
        previous = Some(account);
    }
    Ok(())
}

#[cfg(unix)]
fn mutation_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(unix)]
struct CredentialMutationGuard {
    _process: MutexGuard<'static, ()>,
    _file: fs::File,
}

#[cfg(unix)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MutationLockFailure {
    ProcessUnavailable,
    PathUnavailable,
    FileUnavailable,
    Contended,
}

#[cfg(unix)]
impl From<MutationLockFailure> for KeyringError {
    fn from(error: MutationLockFailure) -> Self {
        match error {
            MutationLockFailure::ProcessUnavailable => Self::Failure,
            MutationLockFailure::PathUnavailable
            | MutationLockFailure::FileUnavailable
            | MutationLockFailure::Contended => Self::Unavailable,
        }
    }
}

#[cfg(all(unix, any(not(feature = "phase1-conformance"), test)))]
fn default_credential_lock_root(home: &std::path::Path) -> std::path::PathBuf {
    home.join(".coven").join("chat")
}

#[cfg(unix)]
fn credential_lock_path_for_root(
    root: &std::path::Path,
) -> Result<std::path::PathBuf, MutationLockFailure> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    if !root.is_absolute() {
        return Err(MutationLockFailure::PathUnavailable);
    }
    fs::create_dir_all(root).map_err(|_| MutationLockFailure::PathUnavailable)?;
    fs::set_permissions(root, fs::Permissions::from_mode(0o700))
        .map_err(|_| MutationLockFailure::PathUnavailable)?;
    let metadata = fs::symlink_metadata(root).map_err(|_| MutationLockFailure::PathUnavailable)?;
    if metadata.file_type().is_symlink()
        || !metadata.is_dir()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
    {
        return Err(MutationLockFailure::PathUnavailable);
    }
    Ok(root.join("credential-mutation.lock"))
}

#[cfg(unix)]
fn credential_lock_path() -> Result<std::path::PathBuf, MutationLockFailure> {
    #[cfg(all(feature = "phase1-conformance", not(test)))]
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    #[cfg(feature = "phase1-conformance")]
    if let Some(path) = env::var_os("OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT") {
        return credential_lock_path_for_root(&std::path::PathBuf::from(path));
    }
    let home = env::var_os("HOME").ok_or(MutationLockFailure::PathUnavailable)?;
    let home = std::path::PathBuf::from(home);
    #[cfg(all(feature = "phase1-conformance", not(test)))]
    {
        let home_metadata =
            fs::symlink_metadata(&home).map_err(|_| MutationLockFailure::PathUnavailable)?;
        if home_metadata.file_type().is_symlink()
            || !home_metadata.is_dir()
            || home_metadata.uid() != unsafe { libc::geteuid() }
            || home_metadata.mode() & 0o777 != 0o700
        {
            return Err(MutationLockFailure::PathUnavailable);
        }
        let mut current = home;
        for component in [".coven", "chat"] {
            current.push(component);
            match fs::create_dir(&current) {
                Ok(()) => fs::set_permissions(&current, fs::Permissions::from_mode(0o700))
                    .map_err(|_| MutationLockFailure::PathUnavailable)?,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(_) => return Err(MutationLockFailure::PathUnavailable),
            }
            let metadata =
                fs::symlink_metadata(&current).map_err(|_| MutationLockFailure::PathUnavailable)?;
            if metadata.file_type().is_symlink()
                || !metadata.is_dir()
                || metadata.uid() != unsafe { libc::geteuid() }
                || metadata.mode() & 0o777 != 0o700
            {
                return Err(MutationLockFailure::PathUnavailable);
            }
        }
        Ok(current.join("credential-mutation.lock"))
    }
    #[cfg(any(not(feature = "phase1-conformance"), test))]
    credential_lock_path_for_root(&default_credential_lock_root(&home))
}

#[cfg(unix)]
fn acquire_mutation_lock() -> Result<CredentialMutationGuard, KeyringError> {
    acquire_mutation_lock_with_timeout(CREDENTIAL_LOCK_TIMEOUT)
}

#[cfg(all(unix, feature = "phase1-conformance"))]
fn acquire_cleanup_mutation_lock() -> Result<CredentialMutationGuard, KeyringError> {
    acquire_mutation_lock_detailed_with_timeout_at(CREDENTIAL_LOCK_TIMEOUT, None).map_err(|error| {
        match error {
            MutationLockFailure::ProcessUnavailable => KeyringError::CleanupLockProcessUnavailable,
            MutationLockFailure::PathUnavailable => KeyringError::CleanupLockPathUnavailable,
            MutationLockFailure::FileUnavailable => KeyringError::CleanupLockFileUnavailable,
            MutationLockFailure::Contended => KeyringError::CleanupLockContended,
        }
    })
}

#[cfg(unix)]
fn acquire_mutation_lock_with_timeout(
    timeout: Duration,
) -> Result<CredentialMutationGuard, KeyringError> {
    acquire_mutation_lock_with_timeout_at(timeout, None)
}

#[cfg(unix)]
fn acquire_mutation_lock_with_timeout_at(
    timeout: Duration,
    explicit_root: Option<&std::path::Path>,
) -> Result<CredentialMutationGuard, KeyringError> {
    acquire_mutation_lock_detailed_with_timeout_at(timeout, explicit_root).map_err(Into::into)
}

#[cfg(unix)]
fn acquire_mutation_lock_detailed_with_timeout_at(
    timeout: Duration,
    explicit_root: Option<&std::path::Path>,
) -> Result<CredentialMutationGuard, MutationLockFailure> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

    let deadline = Instant::now() + timeout;
    let process = loop {
        match mutation_lock().try_lock() {
            Ok(guard) => break guard,
            Err(std::sync::TryLockError::Poisoned(_)) => {
                return Err(MutationLockFailure::ProcessUnavailable);
            }
            Err(std::sync::TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(std::sync::TryLockError::WouldBlock) => {
                return Err(MutationLockFailure::Contended);
            }
        }
    };
    let path = match explicit_root {
        Some(root) => credential_lock_path_for_root(root)?,
        None => credential_lock_path()?,
    };
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&path)
        .map_err(|_| MutationLockFailure::FileUnavailable)?;
    let metadata = file
        .metadata()
        .map_err(|_| MutationLockFailure::FileUnavailable)?;
    if !metadata.is_file()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
    {
        return Err(MutationLockFailure::FileUnavailable);
    }
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
        .map_err(|_| MutationLockFailure::FileUnavailable)?;
    loop {
        match file.try_lock_exclusive() {
            Ok(()) => break,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted
                ) && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted
                ) =>
            {
                return Err(MutationLockFailure::Contended);
            }
            Err(_) => return Err(MutationLockFailure::FileUnavailable),
        }
    }
    Ok(CredentialMutationGuard {
        _process: process,
        _file: file,
    })
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy)]
enum WindowsMutexWait {
    Acquired,
    Abandoned,
    TimedOut,
    Failed,
}

#[cfg(any(windows, test))]
trait WindowsMutexApi {
    type Handle;

    fn create(&self, name: &str) -> Result<Self::Handle, KeyringError>;
    fn wait(&self, handle: &Self::Handle) -> WindowsMutexWait;
    fn release(&self, handle: &Self::Handle);
    fn close(&self, handle: Self::Handle);
}

#[cfg(any(windows, test))]
struct WindowsMutexGuard<'a, Api: WindowsMutexApi> {
    api: &'a Api,
    handle: Option<Api::Handle>,
    _scope: PhantomData<&'a ()>,
}

#[cfg(any(windows, test))]
impl<Api: WindowsMutexApi> Drop for WindowsMutexGuard<'_, Api> {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take() {
            self.api.release(&handle);
            self.api.close(handle);
        }
    }
}

#[cfg(any(windows, test))]
fn acquire_windows_mutex<'a, Api: WindowsMutexApi>(
    api: &'a Api,
    name: &str,
) -> Result<WindowsMutexGuard<'a, Api>, KeyringError> {
    let handle = api.create(name)?;
    match api.wait(&handle) {
        WindowsMutexWait::Acquired | WindowsMutexWait::Abandoned => Ok(WindowsMutexGuard {
            api,
            handle: Some(handle),
            _scope: PhantomData,
        }),
        WindowsMutexWait::TimedOut | WindowsMutexWait::Failed => {
            api.close(handle);
            Err(KeyringError::Unavailable)
        }
    }
}

#[cfg(windows)]
struct NativeWindowsMutexApi;

#[cfg(windows)]
struct LegacyWindowsMutexApi;

#[cfg(windows)]
impl WindowsMutexApi for NativeWindowsMutexApi {
    type Handle = windows_sys::Win32::Foundation::HANDLE;

    fn create(&self, name: &str) -> Result<Self::Handle, KeyringError> {
        use std::os::windows::ffi::OsStrExt;

        use windows_sys::Win32::{
            Foundation::{CloseHandle, LocalFree, ERROR_SUCCESS, HANDLE, HLOCAL},
            Security::{
                Authorization::{
                    GetExplicitEntriesFromAclW, GetSecurityInfo, SetEntriesInAclW,
                    EXPLICIT_ACCESS_W, GRANT_ACCESS, SE_KERNEL_OBJECT, TRUSTEE_IS_SID,
                    TRUSTEE_IS_USER,
                },
                EqualSid, GetLengthSid, GetTokenInformation, InitializeSecurityDescriptor,
                SetSecurityDescriptorDacl, SetSecurityDescriptorOwner, TokenUser,
                DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
                SECURITY_ATTRIBUTES, SECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER,
            },
            System::Threading::{
                CreateMutexW, GetCurrentProcess, OpenProcessToken, MUTEX_ALL_ACCESS,
            },
        };

        struct OwnedHandle(HANDLE);

        impl Drop for OwnedHandle {
            fn drop(&mut self) {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }

        struct LocalAllocation(HLOCAL);

        impl Drop for LocalAllocation {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe {
                        LocalFree(self.0);
                    }
                }
            }
        }

        let mut token = std::ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) } == 0 {
            return Err(KeyringError::Unavailable);
        }
        let token = OwnedHandle(token);
        let mut token_length = 0;
        unsafe {
            GetTokenInformation(
                token.0,
                TokenUser,
                std::ptr::null_mut(),
                0,
                &raw mut token_length,
            );
        }
        if token_length < std::mem::size_of::<TOKEN_USER>() as u32 {
            return Err(KeyringError::Unavailable);
        }
        let word_size = std::mem::size_of::<usize>();
        let mut token_buffer = vec![0_usize; (token_length as usize).div_ceil(word_size)];
        if unsafe {
            GetTokenInformation(
                token.0,
                TokenUser,
                token_buffer.as_mut_ptr().cast(),
                token_length,
                &raw mut token_length,
            )
        } == 0
        {
            return Err(KeyringError::Unavailable);
        }
        let current_sid = unsafe { (*(token_buffer.as_ptr().cast::<TOKEN_USER>())).User.Sid };
        let sid_length = unsafe { GetLengthSid(current_sid) };
        if sid_length == 0 {
            return Err(KeyringError::Unavailable);
        }

        let mut wide = std::ffi::OsStr::new(name).encode_wide().collect::<Vec<_>>();
        wide.push(0);

        let mut access = EXPLICIT_ACCESS_W::default();
        access.grfAccessPermissions = MUTEX_ALL_ACCESS;
        access.grfAccessMode = GRANT_ACCESS;
        access.grfInheritance = 0;
        access.Trustee.TrusteeForm = TRUSTEE_IS_SID;
        access.Trustee.TrusteeType = TRUSTEE_IS_USER;
        access.Trustee.ptstrName = current_sid.cast();
        let mut acl = std::ptr::null_mut();
        let acl_status =
            unsafe { SetEntriesInAclW(1, &raw const access, std::ptr::null(), &raw mut acl) };
        let acl_allocation = LocalAllocation(acl.cast());
        if acl_status != ERROR_SUCCESS || acl.is_null() {
            return Err(KeyringError::Unavailable);
        }
        let mut descriptor = SECURITY_DESCRIPTOR::default();
        if unsafe {
            InitializeSecurityDescriptor((&raw mut descriptor).cast(), 1) == 0
                || SetSecurityDescriptorOwner((&raw mut descriptor).cast(), current_sid, 0) == 0
                || SetSecurityDescriptorDacl((&raw mut descriptor).cast(), 1, acl, 0) == 0
        } {
            return Err(KeyringError::Unavailable);
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: (&raw mut descriptor).cast(),
            bInheritHandle: 0,
        };
        let handle = unsafe { CreateMutexW(&raw const attributes, 0, wide.as_ptr()) };
        drop(acl_allocation);
        if handle.is_null() {
            return Err(KeyringError::Unavailable);
        }
        let handle = OwnedHandle(handle);

        let mut owner: PSID = std::ptr::null_mut();
        let mut dacl = std::ptr::null_mut();
        let mut security_descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        let security_status = unsafe {
            GetSecurityInfo(
                handle.0,
                SE_KERNEL_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &raw mut owner,
                std::ptr::null_mut(),
                &raw mut dacl,
                std::ptr::null_mut(),
                &raw mut security_descriptor,
            )
        };
        let descriptor_allocation = LocalAllocation(security_descriptor.cast());
        if security_status != ERROR_SUCCESS
            || owner.is_null()
            || dacl.is_null()
            || security_descriptor.is_null()
            || unsafe { EqualSid(owner, current_sid) } == 0
        {
            return Err(KeyringError::Unavailable);
        }
        let mut entry_count = 0;
        let mut entries = std::ptr::null_mut();
        let entries_status =
            unsafe { GetExplicitEntriesFromAclW(dacl, &raw mut entry_count, &raw mut entries) };
        let entries_allocation = LocalAllocation(entries.cast());
        if entries_status != ERROR_SUCCESS || entry_count != 1 || entries.is_null() {
            return Err(KeyringError::Unavailable);
        }
        let entry = unsafe { &*entries };
        // Reconstructed SID ACEs may report TRUSTEE_IS_UNKNOWN; the exact SID
        // comparison below is the authoritative trustee identity check.
        if entry.grfAccessPermissions != MUTEX_ALL_ACCESS
            || entry.grfAccessMode != GRANT_ACCESS
            || entry.grfInheritance != 0
            || !entry.Trustee.pMultipleTrustee.is_null()
            || entry.Trustee.TrusteeForm != TRUSTEE_IS_SID
            || entry.Trustee.ptstrName.is_null()
            || unsafe { EqualSid(entry.Trustee.ptstrName.cast(), current_sid) } == 0
        {
            return Err(KeyringError::Unavailable);
        }
        drop(entries_allocation);
        drop(descriptor_allocation);

        let raw = handle.0;
        std::mem::forget(handle);
        Ok(raw)
    }

    fn wait(&self, handle: &Self::Handle) -> WindowsMutexWait {
        use windows_sys::Win32::{
            Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT},
            System::Threading::WaitForSingleObject,
        };

        match unsafe { WaitForSingleObject(*handle, 5_000) } {
            WAIT_OBJECT_0 => WindowsMutexWait::Acquired,
            WAIT_ABANDONED => WindowsMutexWait::Abandoned,
            WAIT_TIMEOUT => WindowsMutexWait::TimedOut,
            _ => WindowsMutexWait::Failed,
        }
    }

    fn release(&self, handle: &Self::Handle) {
        unsafe {
            windows_sys::Win32::System::Threading::ReleaseMutex(*handle);
        }
    }

    fn close(&self, handle: Self::Handle) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(handle);
        }
    }
}

#[cfg(windows)]
impl WindowsMutexApi for LegacyWindowsMutexApi {
    type Handle = windows_sys::Win32::Foundation::HANDLE;

    fn create(&self, name: &str) -> Result<Self::Handle, KeyringError> {
        use std::os::windows::ffi::OsStrExt;

        let mut wide = std::ffi::OsStr::new(name).encode_wide().collect::<Vec<_>>();
        wide.push(0);
        let handle = unsafe {
            windows_sys::Win32::System::Threading::CreateMutexW(std::ptr::null(), 0, wide.as_ptr())
        };
        if handle.is_null() {
            Err(KeyringError::Unavailable)
        } else {
            Ok(handle)
        }
    }

    fn wait(&self, handle: &Self::Handle) -> WindowsMutexWait {
        use windows_sys::Win32::Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT};

        match unsafe { windows_sys::Win32::System::Threading::WaitForSingleObject(*handle, 5_000) }
        {
            WAIT_OBJECT_0 => WindowsMutexWait::Acquired,
            WAIT_ABANDONED => WindowsMutexWait::Abandoned,
            WAIT_TIMEOUT => WindowsMutexWait::TimedOut,
            _ => WindowsMutexWait::Failed,
        }
    }

    fn release(&self, handle: &Self::Handle) {
        unsafe {
            windows_sys::Win32::System::Threading::ReleaseMutex(*handle);
        }
    }

    fn close(&self, handle: Self::Handle) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(handle);
        }
    }
}

#[cfg(windows)]
struct CredentialMutationGuard {
    _global: WindowsMutexGuard<'static, NativeWindowsMutexApi>,
    _legacy: WindowsMutexGuard<'static, LegacyWindowsMutexApi>,
}

#[cfg(windows)]
fn acquire_mutation_lock() -> Result<CredentialMutationGuard, KeyringError> {
    static GLOBAL_MUTEX: NativeWindowsMutexApi = NativeWindowsMutexApi;
    static LEGACY_MUTEX: LegacyWindowsMutexApi = LegacyWindowsMutexApi;

    let identity =
        crate::cave::current_windows_user_identity().map_err(|_| KeyringError::Unavailable)?;
    let global = acquire_windows_mutex(&GLOBAL_MUTEX, &windows_mutex_name(&identity))?;
    let legacy = acquire_windows_mutex(&LEGACY_MUTEX, &legacy_windows_mutex_name(&identity))?;
    Ok(CredentialMutationGuard {
        _global: global,
        _legacy: legacy,
    })
}

#[cfg(all(windows, feature = "phase1-conformance"))]
fn acquire_cleanup_mutation_lock() -> Result<CredentialMutationGuard, KeyringError> {
    acquire_mutation_lock().map_err(|_| KeyringError::CleanupLockUnavailable)
}

#[cfg(any(windows, test))]
fn windows_mutex_name(identity: &str) -> String {
    let scope = format!("{SERVICE}:{CREDENTIAL_ACCOUNT_PREFIX}:{identity}");
    format!(
        "Global\\OpenCoven.Chat.{:x}",
        Sha256::digest(scope.as_bytes())
    )
}

#[cfg(any(windows, test))]
fn legacy_windows_mutex_name(identity: &str) -> String {
    windows_mutex_name(identity).replacen("Global\\", "Local\\", 1)
}

#[cfg(all(not(unix), not(windows)))]
fn acquire_mutation_lock() -> Result<(), KeyringError> {
    Err(KeyringError::Unavailable)
}

#[cfg(all(not(unix), not(windows), feature = "phase1-conformance"))]
fn acquire_cleanup_mutation_lock() -> Result<(), KeyringError> {
    Err(KeyringError::CleanupLockUnavailable)
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WindowsPersistenceAction {
    Accept,
    Migrate,
    Reject,
}

#[cfg(any(windows, test))]
fn windows_persistence_action(value: Option<&str>) -> WindowsPersistenceAction {
    match value {
        Some("Local") => WindowsPersistenceAction::Accept,
        Some("Enterprise") => WindowsPersistenceAction::Migrate,
        _ => WindowsPersistenceAction::Reject,
    }
}

#[cfg(windows)]
fn ensure_windows_local_persistence(entry: &Entry, value: &[u8]) -> Result<(), KeyringError> {
    let attributes = entry.get_attributes().map_err(map_keyring_error)?;
    match windows_persistence_action(attributes.get("persistence").map(String::as_str)) {
        WindowsPersistenceAction::Accept => Ok(()),
        WindowsPersistenceAction::Migrate => entry.set_secret(value).map_err(map_keyring_error),
        WindowsPersistenceAction::Reject => Err(KeyringError::Unavailable),
    }
}

#[cfg(not(windows))]
fn ensure_windows_local_persistence(_entry: &Entry, _value: &[u8]) -> Result<(), KeyringError> {
    Ok(())
}

#[cfg(any(windows, test))]
fn decode_legacy_windows_password(value: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeyringError> {
    if value.is_empty()
        || !value.len().is_multiple_of(2)
        || value.len() > MAX_CREDENTIAL_RECORD_BYTES * 2
    {
        return Err(KeyringError::Failure);
    }
    let units = Zeroizing::new(
        value
            .chunks_exact(2)
            .map(|unit| u16::from_le_bytes([unit[0], unit[1]]))
            .collect::<Vec<_>>(),
    );
    let decoded =
        Zeroizing::new(String::from_utf16(units.as_slice()).map_err(|_| KeyringError::Failure)?);
    Ok(Zeroizing::new(decoded.as_bytes().to_vec()))
}

// Keep installation operations injectable without replacing the process-global store.
trait InstallationEntry {
    fn get_secret(&self) -> Result<Vec<u8>, KeyringBackendError>;
    fn set_secret(&self, value: &[u8]) -> Result<(), KeyringBackendError>;
    fn ensure_local_persistence(&self, value: &[u8]) -> Result<(), KeyringError>;
}

impl InstallationEntry for Entry {
    fn get_secret(&self) -> Result<Vec<u8>, KeyringBackendError> {
        Entry::get_secret(self)
    }

    fn set_secret(&self, value: &[u8]) -> Result<(), KeyringBackendError> {
        Entry::set_secret(self, value)
    }

    fn ensure_local_persistence(&self, value: &[u8]) -> Result<(), KeyringError> {
        ensure_windows_local_persistence(self, value)
    }
}

fn parse_installation_id_entry(
    entry: &impl InstallationEntry,
    value: &[u8],
) -> Result<String, KeyringError> {
    if let Ok(installation_id) = std::str::from_utf8(value) {
        if validate_installation_id(installation_id).is_ok() {
            entry
                .ensure_local_persistence(value)
                .map_err(|error| InstallationStage::Persistence.classify(error))?;
            return Ok(installation_id.to_owned());
        }
    }

    #[cfg(windows)]
    {
        let decoded = decode_legacy_windows_password(value)?;
        let installation_id =
            std::str::from_utf8(decoded.as_slice()).map_err(|_| KeyringError::Failure)?;
        validate_installation_id(installation_id)?;
        entry
            .set_secret(decoded.as_slice())
            .map_err(|error| InstallationStage::Write.classify(map_keyring_error(error)))?;
        entry
            .ensure_local_persistence(decoded.as_slice())
            .map_err(|error| InstallationStage::Persistence.classify(error))?;
        return Ok(installation_id.to_owned());
    }

    #[cfg(not(windows))]
    Err(KeyringError::Failure)
}

fn parse_stored_credential_entry(
    entry: &Entry,
    value: &[u8],
) -> Result<StoredCredential, KeyringError> {
    if let Ok(stored) = parse_stored_credential(value) {
        ensure_windows_local_persistence(entry, value)?;
        return Ok(stored);
    }

    #[cfg(windows)]
    {
        let decoded = decode_legacy_windows_password(value)?;
        let stored = parse_stored_credential(decoded.as_slice())?;
        entry
            .set_secret(decoded.as_slice())
            .map_err(map_keyring_error)?;
        ensure_windows_local_persistence(entry, decoded.as_slice())?;
        return Ok(stored);
    }

    #[cfg(not(windows))]
    Err(KeyringError::Failure)
}

fn installation_id_from_entry(entry: &impl InstallationEntry) -> Result<String, KeyringError> {
    match entry.get_secret() {
        Ok(bytes) => {
            let bytes = Zeroizing::new(bytes);
            parse_installation_id_entry(entry, bytes.as_slice())
        }
        Err(KeyringBackendError::NoEntry) => {
            let installation_id = Uuid::new_v4().to_string();
            entry
                .set_secret(installation_id.as_bytes())
                .map_err(|error| InstallationStage::Write.classify(map_keyring_error(error)))?;
            entry
                .ensure_local_persistence(installation_id.as_bytes())
                .map_err(|error| InstallationStage::Persistence.classify(error))?;
            Ok(installation_id)
        }
        Err(error) => Err(InstallationStage::Read.classify(map_keyring_error(error))),
    }
}

impl CredentialCustody for NativeKeyring {
    fn installation_id(&self) -> Result<String, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        self.reject_provider_if_configured()?;
        #[cfg(feature = "phase1-conformance")]
        let service = self.service_name();
        #[cfg(not(feature = "phase1-conformance"))]
        let service = SERVICE;
        let _guard =
            acquire_mutation_lock().map_err(|error| InstallationStage::Lock.classify(error))?;
        let entry = Self::installation_id_entry_for_service(service)
            .map_err(|error| InstallationStage::Entry.classify(error))?;
        installation_id_from_entry(&entry)
    }

    fn read(&self, instance_id: &str, origin: &str) -> Result<Credential, KeyringError> {
        match self.read_for_pairing_update(instance_id, origin)? {
            CredentialSlot::Current(credential) => Ok(credential),
            CredentialSlot::Missing | CredentialSlot::Stale(_) => Err(KeyringError::NotFound),
        }
    }

    fn read_for_pairing_update(
        &self,
        instance_id: &str,
        origin: &str,
    ) -> Result<CredentialSlot, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        self.reject_provider_if_configured()?;
        #[cfg(feature = "phase1-conformance")]
        let service = self.service_name();
        #[cfg(not(feature = "phase1-conformance"))]
        let service = SERVICE;
        validate_credential_origin(origin)?;
        let _guard = acquire_mutation_lock()?;
        let entry = Self::credential_entry_for_service(service, instance_id)?;
        let raw = entry.get_secret();
        let stored = match raw {
            Ok(raw) => {
                let raw = Zeroizing::new(raw);
                parse_stored_credential_entry(&entry, raw.as_slice())?
            }
            Err(KeyringBackendError::NoEntry) => return Ok(CredentialSlot::Missing),
            Err(error) => return Err(map_keyring_error(error)),
        };
        let mut stored = stored;
        let credential = Credential {
            bearer: std::mem::take(&mut stored.bearer),
            credential_id: std::mem::take(&mut stored.credential_id),
            origin: std::mem::take(&mut stored.origin),
        };
        if credential.origin == origin {
            Ok(CredentialSlot::Current(credential))
        } else {
            Ok(CredentialSlot::Stale(credential))
        }
    }

    fn store_if_current(
        &self,
        instance_id: &str,
        origin: &str,
        expected_credential: Option<&Credential>,
        bearer: &str,
        credential_id: &str,
    ) -> Result<bool, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        {
            self.reject_provider_if_configured()?;
            self.require_prepared_instance(instance_id)?;
        }
        #[cfg(feature = "phase1-conformance")]
        let service = self.service_name();
        #[cfg(not(feature = "phase1-conformance"))]
        let service = SERVICE;
        validate_credential_origin(origin)?;
        if let Some(expected_credential) = expected_credential {
            validate_credential_origin(&expected_credential.origin)?;
        }
        if bearer.is_empty() || credential_id.is_empty() {
            return Err(KeyringError::Failure);
        }
        let _guard = acquire_mutation_lock()?;
        let entry = Self::credential_entry_for_service(service, instance_id)?;
        let current = match entry.get_secret() {
            Ok(value) => {
                let value = Zeroizing::new(value);
                Some(parse_stored_credential_entry(&entry, value.as_slice())?)
            }
            Err(KeyringBackendError::NoEntry) => None,
            Err(error) => return Err(map_keyring_error(error)),
        };
        let matches_expected = match (current.as_ref(), expected_credential) {
            (None, None) => true,
            (Some(stored), Some(expected)) => {
                stored.origin == origin
                    && stored.bearer == expected.bearer
                    && stored.credential_id == expected.credential_id
                    && stored.origin == expected.origin
            }
            _ => false,
        };
        if !matches_expected {
            return Ok(false);
        }
        let value = Zeroizing::new(
            serde_json::to_vec(&StoredCredential {
                bearer: bearer.to_owned(),
                credential_id: credential_id.to_owned(),
                origin: origin.to_owned(),
            })
            .map_err(|_| KeyringError::Failure)?,
        );
        entry
            .set_secret(value.as_slice())
            .map_err(map_keyring_error)
            .and_then(|()| ensure_windows_local_persistence(&entry, value.as_slice()))
            .map(|()| true)
    }

    fn replace_stale_if_current(
        &self,
        instance_id: &str,
        origin: &str,
        expected_stale_credential: &Credential,
        bearer: &str,
        credential_id: &str,
    ) -> Result<bool, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        {
            self.reject_provider_if_configured()?;
            self.require_prepared_instance(instance_id)?;
        }
        #[cfg(feature = "phase1-conformance")]
        let service = self.service_name();
        #[cfg(not(feature = "phase1-conformance"))]
        let service = SERVICE;
        validate_credential_origin(origin)?;
        validate_credential_origin(&expected_stale_credential.origin)?;
        if bearer.is_empty()
            || credential_id.is_empty()
            || expected_stale_credential.origin == origin
        {
            return Err(KeyringError::Failure);
        }
        let _guard = acquire_mutation_lock()?;
        let entry = Self::credential_entry_for_service(service, instance_id)?;
        let stored = match entry.get_secret() {
            Ok(value) => {
                let value = Zeroizing::new(value);
                parse_stored_credential_entry(&entry, value.as_slice())?
            }
            Err(KeyringBackendError::NoEntry) => return Ok(false),
            Err(error) => return Err(map_keyring_error(error)),
        };
        if stored.origin == origin
            || stored.bearer != expected_stale_credential.bearer
            || stored.credential_id != expected_stale_credential.credential_id
            || stored.origin != expected_stale_credential.origin
        {
            return Ok(false);
        }
        let replacement = Zeroizing::new(
            serde_json::to_vec(&StoredCredential {
                bearer: bearer.to_owned(),
                credential_id: credential_id.to_owned(),
                origin: origin.to_owned(),
            })
            .map_err(|_| KeyringError::Failure)?,
        );
        entry
            .set_secret(replacement.as_slice())
            .map_err(map_keyring_error)
            .and_then(|()| ensure_windows_local_persistence(&entry, replacement.as_slice()))
            .map(|()| true)
    }

    fn delete_if_matches(
        &self,
        instance_id: &str,
        origin: &str,
        expected_credential: &Credential,
    ) -> Result<bool, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        self.reject_provider_if_configured()?;
        #[cfg(feature = "phase1-conformance")]
        let service = self.service_name();
        #[cfg(not(feature = "phase1-conformance"))]
        let service = SERVICE;
        validate_credential_origin(origin)?;
        validate_credential_origin(&expected_credential.origin)?;
        let _guard = acquire_mutation_lock()?;
        let entry = Self::credential_entry_for_service(service, instance_id)?;
        let stored = match entry.get_secret() {
            Ok(value) => {
                let value = Zeroizing::new(value);
                parse_stored_credential_entry(&entry, value.as_slice())?
            }
            Err(KeyringBackendError::NoEntry) => return Ok(false),
            Err(error) => return Err(map_keyring_error(error)),
        };
        if stored.origin != origin
            || stored.bearer != expected_credential.bearer
            || stored.credential_id != expected_credential.credential_id
            || stored.origin != expected_credential.origin
        {
            return Ok(false);
        }
        match entry.delete_credential() {
            Ok(()) | Err(KeyringBackendError::NoEntry) => Ok(true),
            Err(error) => Err(map_keyring_error(error)),
        }
    }

    /// `Ok(None)` when no session is stored. An unreadable record is an
    /// error and is left in place so the person can decide what to do.
    fn read_session(&self) -> Result<Option<StoredSession>, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        self.reject_provider_if_configured()?;
        let _guard = acquire_mutation_lock()?;
        let entry = self.session_entry()?;
        match entry.get_secret() {
            Ok(bytes) => {
                let bytes = Zeroizing::new(bytes);
                // Parse first. Migrating persistence rewrites the entry, and an
                // unreadable record must surface as an error with its bytes
                // left alone rather than being migrated on the way out.
                let session = parse_stored_session(bytes.as_slice())?;
                ensure_windows_local_persistence(&entry, bytes.as_slice())?;
                Ok(Some(session))
            }
            Err(KeyringBackendError::NoEntry) => Ok(None),
            Err(error) => Err(map_keyring_error(error)),
        }
    }

    /// Compare-and-swap. `expected` is the session the caller read. `Ok(false)`
    /// means another writer won and nothing was written; the caller re-reads.
    /// `Err` is reserved for real faults (backend, corrupt record, oversize).
    fn write_session(
        &self,
        expected: Option<&StoredSession>,
        next: &StoredSession,
    ) -> Result<bool, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        self.reject_provider_if_configured()?;
        let _guard = acquire_mutation_lock()?;
        let entry = self.session_entry()?;
        let current = match entry.get_secret() {
            Ok(bytes) => Some(Zeroizing::new(bytes)),
            Err(KeyringBackendError::NoEntry) => None,
            Err(error) => return Err(map_keyring_error(error)),
        };
        let expected_bytes = expected.map(serialize_session).transpose()?;
        if current.as_deref().map(Vec::as_slice) != expected_bytes.as_deref().map(Vec::as_slice) {
            return Ok(false);
        }
        let bytes = serialize_session(next)?;
        entry.set_secret(&bytes).map_err(map_keyring_error)?;
        ensure_windows_local_persistence(&entry, &bytes)?;
        Ok(true)
    }

    /// Compare-and-delete. `Ok(false)` means the stored record changed after
    /// the caller read it, so a stale sign-out or cleanup cannot remove the
    /// session a concurrent refresh just wrote.
    fn delete_session_if_matches(&self, expected: &StoredSession) -> Result<bool, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        self.reject_provider_if_configured()?;
        let _guard = acquire_mutation_lock()?;
        let entry = self.session_entry()?;
        let current = match entry.get_secret() {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(KeyringBackendError::NoEntry) => return Ok(false),
            Err(error) => return Err(map_keyring_error(error)),
        };
        let expected_bytes = serialize_session(expected)?;
        if current.as_slice() != expected_bytes.as_slice() {
            return Ok(false);
        }
        match entry.delete_credential() {
            Ok(()) | Err(KeyringBackendError::NoEntry) => Ok(true),
            Err(error) => Err(map_keyring_error(error)),
        }
    }

    fn delete_session(&self) -> Result<(), KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        self.reject_provider_if_configured()?;
        let _guard = acquire_mutation_lock()?;
        let entry = self.session_entry()?;
        match entry.delete_credential() {
            Ok(()) | Err(KeyringBackendError::NoEntry) => Ok(()),
            Err(error) => Err(map_keyring_error(error)),
        }
    }
}

pub(crate) fn validate_installation_id(installation_id: &str) -> Result<(), KeyringError> {
    if installation_id.len() != 36 {
        return Err(KeyringError::Failure);
    }
    let parsed = Uuid::parse_str(installation_id).map_err(|_| KeyringError::Failure)?;
    if parsed.get_version() != Some(Version::Random)
        || parsed.get_variant() != Variant::RFC4122
        || parsed.to_string() != installation_id
    {
        return Err(KeyringError::Failure);
    }
    Ok(())
}

fn parse_stored_credential(raw: impl AsRef<[u8]>) -> Result<StoredCredential, KeyringError> {
    let raw = raw.as_ref();
    if raw.len() > MAX_CREDENTIAL_RECORD_BYTES {
        return Err(KeyringError::Failure);
    }
    let stored =
        serde_json::from_slice::<StoredCredential>(raw).map_err(|_| KeyringError::Failure)?;
    if stored.bearer.is_empty() || stored.credential_id.is_empty() || stored.origin.is_empty() {
        return Err(KeyringError::Failure);
    }
    validate_credential_origin(&stored.origin)?;
    Ok(stored)
}

pub(crate) fn validate_credential_origin(origin: &str) -> Result<(), KeyringError> {
    let url = Url::parse(origin).map_err(|_| KeyringError::Failure)?;
    let is_loopback = match url.host() {
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        Some(Host::Domain(_)) | None => false,
    };
    if !is_loopback
        || url.scheme() != "http"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || url.as_str() != origin
    {
        return Err(KeyringError::Failure);
    }
    Ok(())
}

impl NativeKeyring {
    fn ensure_store_initialized() -> Result<(), KeyringError> {
        if STORE_INITIALIZED.get().is_none() {
            if !initialize_store() {
                return Err(KeyringError::Unavailable);
            }
            let _ = STORE_INITIALIZED.set(());
        }
        Ok(())
    }

    /// Serialize the screen registry and its per-device records across
    /// application processes. Never hold this lock across a network or UI wait.
    pub(crate) fn with_screen_registry<T>(
        operation: impl FnOnce(&Entry) -> T,
    ) -> Result<T, KeyringError> {
        let _guard = acquire_mutation_lock()?;
        let registry = Self::screen_entry("registry")?;
        Ok(operation(&registry))
    }

    pub(crate) fn screen_entry(id: &str) -> Result<Entry, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        let service = configured_conformance_service()?;
        #[cfg(not(feature = "phase1-conformance"))]
        let service = SERVICE.to_owned();
        Self::entry_for(&service, &format!("screen-v1:{id}"))
    }

    fn entry_for(service: &str, account: &str) -> Result<Entry, KeyringError> {
        Self::ensure_store_initialized()?;
        #[cfg(windows)]
        {
            return Entry::new_with_modifiers(
                service,
                account,
                &std::collections::HashMap::from([("persistence", "Local")]),
            )
            .map_err(map_keyring_error);
        }
        #[cfg(not(windows))]
        {
            Entry::new(service, account).map_err(map_keyring_error)
        }
    }

    fn installation_id_entry_for_service(service: &str) -> Result<Entry, KeyringError> {
        Self::entry_for(service, INSTALLATION_ID_ACCOUNT)
    }

    fn credential_entry_for_service(
        service: &str,
        instance_id: &str,
    ) -> Result<Entry, KeyringError> {
        if instance_id.is_empty() || instance_id.len() > 128 {
            return Err(KeyringError::Failure);
        }
        Self::entry_for(
            service,
            &format!("{CREDENTIAL_ACCOUNT_PREFIX}:{instance_id}"),
        )
    }

    fn session_account(client: &str, gateway: &str) -> Result<String, KeyringError> {
        let origin = Url::parse(gateway)
            .map_err(|_| KeyringError::Unavailable)?
            .origin()
            .ascii_serialization();
        Ok(format!(
            "{SESSION_ACCOUNT}:{:x}",
            Sha256::digest(format!("{client}\0{origin}"))
        ))
    }

    fn session_entry(&self) -> Result<Entry, KeyringError> {
        #[cfg(feature = "phase1-conformance")]
        let service = configured_conformance_service()?;
        #[cfg(not(feature = "phase1-conformance"))]
        let service = SERVICE.to_owned();
        let account = Self::session_account(
            option_env!("OPENCOVEN_SCREEN_WORKOS_CLIENT_ID").ok_or(KeyringError::Unavailable)?,
            option_env!("OPENCOVEN_SCREEN_GATEWAY").ok_or(KeyringError::Unavailable)?,
        )?;
        Self::entry_for(&service, &account)
    }

    #[cfg(feature = "phase1-conformance")]
    fn conformance_entry_present(entry: &Entry) -> Result<bool, KeyringError> {
        match entry.get_secret() {
            Ok(mut value) => {
                value.zeroize();
                Ok(true)
            }
            Err(KeyringBackendError::NoEntry) => Ok(false),
            Err(error) => Err(map_keyring_error(error)),
        }
    }
}

#[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
const fn native_keyring_backend() -> &'static str {
    "macos-keychain"
}

#[cfg(all(feature = "phase1-conformance", target_os = "linux"))]
const fn native_keyring_backend() -> &'static str {
    "linux-keyring"
}

#[cfg(all(feature = "phase1-conformance", target_os = "windows"))]
const fn native_keyring_backend() -> &'static str {
    "windows-credential-manager"
}

#[cfg(all(
    feature = "phase1-conformance",
    not(any(target_os = "macos", target_os = "linux", target_os = "windows"))
))]
const fn native_keyring_backend() -> &'static str {
    "unsupported"
}

fn initialize_store() -> bool {
    #[cfg(target_os = "macos")]
    {
        return apple_native_keyring_store::keychain::Store::new()
            .map(|store| keyring_core::set_default_store(store))
            .is_ok();
    }
    #[cfg(target_os = "linux")]
    {
        return zbus_secret_service_keyring_store::Store::new()
            .map(|store| keyring_core::set_default_store(store))
            .is_ok();
    }
    #[cfg(target_os = "windows")]
    {
        return windows_native_keyring_store::Store::new()
            .map(|store| keyring_core::set_default_store(store))
            .is_ok();
    }
    #[allow(unreachable_code)]
    false
}

fn map_keyring_error(error: KeyringBackendError) -> KeyringError {
    match error {
        KeyringBackendError::NoEntry => KeyringError::NotFound,
        KeyringBackendError::NoDefaultStore
        | KeyringBackendError::NoStorageAccess(_)
        | KeyringBackendError::PlatformFailure(_) => KeyringError::Unavailable,
        KeyringBackendError::BadEncoding(mut bytes)
        | KeyringBackendError::BadDataFormat(mut bytes, _) => {
            bytes.zeroize();
            KeyringError::Failure
        }
        _ => KeyringError::Failure,
    }
}

#[cfg(test)]
mod tests {
    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn installation_operations_classify_failures_at_the_executed_boundary() {
        use std::cell::RefCell;
        struct FaultEntry {
            stored: Option<Vec<u8>>,
            fail: &'static str,
            calls: RefCell<Vec<&'static str>>,
        }
        impl super::InstallationEntry for FaultEntry {
            fn get_secret(&self) -> Result<Vec<u8>, super::KeyringBackendError> {
                self.calls.borrow_mut().push("read");
                if self.fail == "read" {
                    return Err(super::KeyringBackendError::NoDefaultStore);
                }
                self.stored
                    .clone()
                    .ok_or(super::KeyringBackendError::NoEntry)
            }
            fn set_secret(&self, value: &[u8]) -> Result<(), super::KeyringBackendError> {
                self.calls.borrow_mut().push("write");
                assert!(
                    super::validate_installation_id(std::str::from_utf8(value).unwrap()).is_ok()
                );
                if self.fail == "write" {
                    Err(super::KeyringBackendError::NoDefaultStore)
                } else {
                    Ok(())
                }
            }
            fn ensure_local_persistence(&self, _: &[u8]) -> Result<(), KeyringError> {
                self.calls.borrow_mut().push("persistence");
                if self.fail == "persistence" {
                    Err(KeyringError::Unavailable)
                } else {
                    Ok(())
                }
            }
        }
        let id = "01234567-89ab-4cde-8fab-0123456789ab";
        for (stored, fail, expected_calls) in [
            (None, "read", vec!["read"]),
            (None, "write", vec!["read", "write"]),
            (None, "persistence", vec!["read", "write", "persistence"]),
            (
                Some(id.as_bytes().to_vec()),
                "persistence",
                vec!["read", "persistence"],
            ),
        ] {
            let entry = FaultEntry {
                stored,
                fail,
                calls: RefCell::new(Vec::new()),
            };
            let error = super::installation_id_from_entry(&entry)
                .unwrap_err()
                .diagnostic();
            assert_eq!(error.code, format!("installation_{fail}_unavailable"));
            assert!(error.retryable);
            assert_eq!(*entry.calls.borrow(), expected_calls);
        }
        let entry = FaultEntry {
            stored: Some(id.as_bytes().to_vec()),
            fail: "",
            calls: RefCell::new(Vec::new()),
        };
        assert_eq!(super::installation_id_from_entry(&entry).unwrap(), id);
        assert_eq!(*entry.calls.borrow(), vec!["read", "persistence"]);
        #[cfg(windows)]
        for fail in ["write", "persistence"] {
            let entry = FaultEntry {
                stored: Some(id.encode_utf16().flat_map(u16::to_le_bytes).collect()),
                fail,
                calls: RefCell::new(Vec::new()),
            };
            let error = super::installation_id_from_entry(&entry)
                .unwrap_err()
                .diagnostic();
            assert_eq!(error.code, format!("installation_{fail}_unavailable"));
            assert_eq!(entry.calls.borrow()[..2], ["read", "write"]);
        }
    }
    #[test]
    fn installation_stage_diagnostics_preserve_other_errors_and_retryability() {
        for (stage, code) in [
            (
                super::InstallationStage::Lock,
                "installation_lock_unavailable",
            ),
            (
                super::InstallationStage::Entry,
                "installation_entry_unavailable",
            ),
            (
                super::InstallationStage::Read,
                "installation_read_unavailable",
            ),
            (
                super::InstallationStage::Write,
                "installation_write_unavailable",
            ),
            (
                super::InstallationStage::Persistence,
                "installation_persistence_unavailable",
            ),
        ] {
            let diagnostic = stage.classify(KeyringError::Unavailable).diagnostic();
            #[cfg(feature = "phase1-conformance")]
            assert_eq!(diagnostic.code, code);
            #[cfg(not(feature = "phase1-conformance"))]
            {
                let _ = code;
                assert_eq!(diagnostic.code, "secure_store_unavailable");
            }
            assert!(diagnostic.retryable);
            assert!(matches!(
                stage.classify(KeyringError::NotFound),
                KeyringError::NotFound
            ));
            assert!(matches!(
                stage.classify(KeyringError::Failure),
                KeyringError::Failure
            ));
        }
    }
    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn unsupported_custody_installation_is_distinct_from_an_unavailable_store() {
        // A custody type that does not override installation_id must not be
        // reported as an unavailable secure store; the two are separate causes.
        struct BareCustody;
        impl super::CredentialCustody for BareCustody {
            fn read(&self, _: &str, _: &str) -> Result<super::Credential, KeyringError> {
                Err(KeyringError::Failure)
            }
            fn read_for_pairing_update(
                &self,
                _: &str,
                _: &str,
            ) -> Result<super::CredentialSlot, KeyringError> {
                Err(KeyringError::Failure)
            }
            fn store_if_current(
                &self,
                _: &str,
                _: &str,
                _: Option<&super::Credential>,
                _: &str,
                _: &str,
            ) -> Result<bool, KeyringError> {
                Err(KeyringError::Failure)
            }
            fn replace_stale_if_current(
                &self,
                _: &str,
                _: &str,
                _: &super::Credential,
                _: &str,
                _: &str,
            ) -> Result<bool, KeyringError> {
                Err(KeyringError::Failure)
            }
            fn delete_if_matches(
                &self,
                _: &str,
                _: &str,
                _: &super::Credential,
            ) -> Result<bool, KeyringError> {
                Err(KeyringError::Failure)
            }
        }
        let error = super::CredentialCustody::installation_id(&BareCustody)
            .expect_err("the default custody implementation must fail");
        assert!(matches!(
            error,
            KeyringError::CustodyInstallationUnsupported
        ));
        let diagnostic = error.diagnostic();
        assert_eq!(diagnostic.code, "installation_custody_unsupported");
        assert_ne!(diagnostic.code, KeyringError::Unavailable.diagnostic().code);
        assert!(diagnostic.retryable);
    }
    #[cfg(unix)]
    use super::{
        acquire_mutation_lock_detailed_with_timeout_at, acquire_mutation_lock_with_timeout_at,
        default_credential_lock_root, MutationLockFailure,
    };
    use super::{
        acquire_windows_mutex, decode_legacy_windows_password, legacy_windows_mutex_name,
        parse_stored_credential, parse_stored_session, serialize_session, validate_installation_id,
        windows_mutex_name, windows_persistence_action, KeyringError, StoredSession,
        WindowsMutexApi, WindowsMutexWait, WindowsPersistenceAction, MAX_CREDENTIAL_RECORD_BYTES,
        MAX_SESSION_RECORD_BYTES,
    };
    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    use super::{
        conformance_macos_keychain, delete_conformance_macos_entry,
        validate_conformance_macos_keychain_path,
    };
    #[cfg(feature = "phase1-conformance")]
    use super::{
        run_cleanup_transaction, CleanupBackend, CleanupGrantRedemption, INSTALLATION_ID_ACCOUNT,
    };
    #[cfg(feature = "phase1-conformance")]
    use crate::cleanup_grant::CleanupGrantScope;
    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    use std::ffi::OsStr;
    #[cfg(feature = "phase1-conformance")]
    use std::{
        collections::{HashMap, HashSet},
        sync::{
            atomic::{AtomicUsize, Ordering},
            Arc, Mutex,
        },
    };

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    struct MacosKeychainPathFixture {
        root: std::path::PathBuf,
        home: std::path::PathBuf,
        keychain: std::path::PathBuf,
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    impl MacosKeychainPathFixture {
        fn new() -> Self {
            use std::os::unix::fs::PermissionsExt;

            let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("target")
                .join("keyring-path-tests")
                .join(uuid::Uuid::new_v4().to_string());
            let home = root.join("home");
            let keychains = home.join("Library").join("Keychains");
            std::fs::create_dir_all(&keychains).expect("private keychain tree must be created");
            for directory in [&home, &home.join("Library"), &keychains] {
                std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700))
                    .expect("private keychain directory mode must be set");
            }
            let keychain = keychains.join("phase1.keychain-db");
            std::fs::write(&keychain, b"test keychain").expect("keychain fixture must be created");
            std::fs::set_permissions(&keychain, std::fs::Permissions::from_mode(0o600))
                .expect("private keychain mode must be set");
            Self {
                root,
                home,
                keychain,
            }
        }
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    impl Drop for MacosKeychainPathFixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    #[test]
    fn macos_cleanup_keychain_path_requires_the_isolation_marker() {
        let fixture = MacosKeychainPathFixture::new();
        assert!(matches!(
            validate_conformance_macos_keychain_path(
                None,
                Some(fixture.home.as_os_str()),
                Some(fixture.keychain.as_os_str()),
            ),
            Err(KeyringError::Unavailable)
        ));
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    #[test]
    fn macos_cleanup_keychain_path_requires_the_exact_isolated_location() {
        use std::os::unix::fs::PermissionsExt;

        let fixture = MacosKeychainPathFixture::new();
        let alternate = fixture
            .home
            .join("Library")
            .join("Keychains")
            .join("alternate.keychain-db");
        std::fs::write(&alternate, b"alternate keychain")
            .expect("alternate keychain fixture must be created");
        std::fs::set_permissions(&alternate, std::fs::Permissions::from_mode(0o600))
            .expect("alternate keychain mode must be set");
        assert!(matches!(
            validate_conformance_macos_keychain_path(
                Some(OsStr::new("1")),
                Some(fixture.home.as_os_str()),
                Some(alternate.as_os_str()),
            ),
            Err(KeyringError::Unavailable)
        ));
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    #[test]
    fn macos_cleanup_keychain_path_rejects_a_symlinked_parent() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let fixture = MacosKeychainPathFixture::new();
        let real_keychains = fixture.root.join("real-keychains");
        std::fs::create_dir(&real_keychains).expect("real keychains directory must be created");
        std::fs::set_permissions(&real_keychains, std::fs::Permissions::from_mode(0o700))
            .expect("real keychains directory mode must be set");
        let linked_keychain = real_keychains.join("phase1.keychain-db");
        std::fs::write(&linked_keychain, b"linked keychain")
            .expect("linked keychain fixture must be created");
        std::fs::set_permissions(&linked_keychain, std::fs::Permissions::from_mode(0o600))
            .expect("linked keychain mode must be set");
        std::fs::remove_dir_all(fixture.home.join("Library").join("Keychains"))
            .expect("original keychains directory must be removed");
        symlink(
            &real_keychains,
            fixture.home.join("Library").join("Keychains"),
        )
        .expect("keychains symlink must be created");

        assert!(matches!(
            validate_conformance_macos_keychain_path(
                Some(OsStr::new("1")),
                Some(fixture.home.as_os_str()),
                Some(fixture.keychain.as_os_str()),
            ),
            Err(KeyringError::Unavailable)
        ));
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    #[test]
    fn macos_cleanup_keychain_path_rejects_a_hard_linked_file() {
        use std::os::unix::fs::PermissionsExt;

        let fixture = MacosKeychainPathFixture::new();
        let alternate = fixture.root.join("operator.keychain-db");
        std::fs::write(&alternate, b"operator keychain")
            .expect("alternate keychain fixture must be created");
        std::fs::set_permissions(&alternate, std::fs::Permissions::from_mode(0o600))
            .expect("alternate keychain mode must be set");
        std::fs::remove_file(&fixture.keychain).expect("original keychain must be removed");
        std::fs::hard_link(&alternate, &fixture.keychain)
            .expect("hard-linked keychain fixture must be created");

        assert!(matches!(
            validate_conformance_macos_keychain_path(
                Some(OsStr::new("1")),
                Some(fixture.home.as_os_str()),
                Some(fixture.keychain.as_os_str()),
            ),
            Err(KeyringError::Unavailable)
        ));
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    #[test]
    fn macos_cleanup_keychain_path_accepts_the_exact_private_tree() {
        let fixture = MacosKeychainPathFixture::new();
        assert_eq!(
            validate_conformance_macos_keychain_path(
                Some(OsStr::new("1")),
                Some(fixture.home.as_os_str()),
                Some(fixture.keychain.as_os_str()),
            )
            .expect("exact isolated keychain path must be accepted"),
            fixture.keychain
        );
    }

    #[cfg(all(feature = "phase1-conformance", target_os = "macos"))]
    #[test]
    fn macos_cleanup_delete_is_idempotent_for_an_absent_entry() {
        let configured_home = std::env::var_os("HOME").map(std::path::PathBuf::from);
        let configured_keychain =
            std::env::var_os("PHASE1_TEST_KEYCHAIN").map(std::path::PathBuf::from);
        let canonical_keychain = configured_home
            .as_ref()
            .map(|home| home.join("Library/Keychains/phase1.keychain-db"));
        if std::env::var("OPENCOVEN_PHASE1_TEST_KEYCHAIN_ISOLATED").as_deref() != Ok("1")
            || configured_keychain != canonical_keychain
        {
            eprintln!("skipped: isolated Phase 1 keychain is not configured");
            return;
        }
        let keychain = conformance_macos_keychain().expect("isolated keychain must open");
        let account = uuid::Uuid::new_v4().to_string();
        assert!(delete_conformance_macos_entry(
            &keychain,
            "ai.opencoven.chat.phase1.absent-delete",
            &account,
        )
        .is_ok());
    }

    #[cfg(feature = "phase1-conformance")]
    #[derive(Clone)]
    struct FakeCleanupBackend {
        entries: Arc<Mutex<HashMap<String, bool>>>,
        delete_calls: Arc<AtomicUsize>,
        fail_delete_call: Arc<Mutex<Option<usize>>>,
    }

    #[cfg(feature = "phase1-conformance")]
    impl FakeCleanupBackend {
        fn new(accounts: &[String], fail_delete_call: Option<usize>) -> Self {
            Self {
                entries: Arc::new(Mutex::new(
                    accounts
                        .iter()
                        .cloned()
                        .map(|account| (account, true))
                        .collect(),
                )),
                delete_calls: Arc::new(AtomicUsize::new(0)),
                fail_delete_call: Arc::new(Mutex::new(fail_delete_call)),
            }
        }

        fn with_absent_account(self, account: &str) -> Self {
            self.entries
                .lock()
                .expect("fake entries")
                .insert(account.to_owned(), false);
            self
        }

        fn all_absent(&self) -> bool {
            self.entries
                .lock()
                .expect("fake entries")
                .values()
                .all(|present| !present)
        }
    }

    #[cfg(feature = "phase1-conformance")]
    impl CleanupBackend for FakeCleanupBackend {
        fn present(&mut self, _service: &str, account: &str) -> Result<bool, KeyringError> {
            Ok(*self
                .entries
                .lock()
                .expect("fake entries")
                .get(account)
                .unwrap_or(&false))
        }

        fn delete(&mut self, _service: &str, account: &str) -> Result<(), KeyringError> {
            let call = self.delete_calls.fetch_add(1, Ordering::SeqCst) + 1;
            let mut failure = self.fail_delete_call.lock().expect("fake failure");
            if *failure == Some(call) {
                *failure = None;
                return Err(KeyringError::Unavailable);
            }
            let mut entries = self.entries.lock().expect("fake entries");
            if let Some(present) = entries.get_mut(account) {
                *present = false;
            }
            Ok(())
        }
    }

    #[cfg(feature = "phase1-conformance")]
    struct FakeCleanupRedemption {
        scope: CleanupGrantScope,
        consumed: Arc<AtomicUsize>,
    }

    #[cfg(feature = "phase1-conformance")]
    impl CleanupGrantRedemption for FakeCleanupRedemption {
        fn scope(&self) -> &CleanupGrantScope {
            &self.scope
        }

        fn consume(self) -> Result<(), KeyringError> {
            self.consumed.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    #[cfg(feature = "phase1-conformance")]
    fn cleanup_test_scope() -> CleanupGrantScope {
        CleanupGrantScope {
            service: "ai.opencoven.chat.phase1.0123456789abcdef0123456789abcdef".to_owned(),
            accounts: vec![
                INSTALLATION_ID_ACCOUNT.to_owned(),
                "cave-client-v1:00000000-0000-4000-8000-000000000001".to_owned(),
            ],
        }
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn conformance_storage_gate_accepts_only_the_native_prepared_uuid() {
        const PREPARED: &str = "00000000-0000-4000-8000-000000000001";
        const DIFFERENT: &str = "00000000-0000-4000-8000-000000000002";
        let keyring = super::NativeKeyring::for_conformance();
        assert!(keyring.require_prepared_instance(PREPARED).is_err());
        *keyring.prepared_instance.lock().unwrap() = Some(PREPARED.to_owned());
        assert!(keyring.require_prepared_instance(PREPARED).is_ok());
        assert!(keyring.require_prepared_instance(DIFFERENT).is_err());
        assert!(keyring
            .require_prepared_instance("installation-id-v1")
            .is_err());
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn production_keyring_state_rejects_caller_selected_accounts() {
        let keyring = super::NativeKeyring::for_conformance();
        assert!(matches!(
            keyring.conformance_state(&["00000000-0000-4000-8000-000000000001".to_owned()]),
            Err(KeyringError::Failure)
        ));
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn phase1_keyring_service_never_falls_back_to_production() {
        assert!(matches!(
            super::conformance_service_name_from_value(None),
            Err(KeyringError::Unavailable)
        ));
        assert!(matches!(
            super::conformance_service_name_from_value(Some("ai.opencoven.chat")),
            Err(KeyringError::Unavailable)
        ));
        assert_eq!(
            super::conformance_service_name_from_value(Some(
                "ai.opencoven.chat.phase1.0123456789abcdef0123456789abcdef"
            ))
            .unwrap(),
            "ai.opencoven.chat.phase1.0123456789abcdef0123456789abcdef"
        );
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn cleanup_grant_issue_failures_have_bounded_native_diagnostics() {
        for (error, expected) in [
            (
                KeyringError::CleanupGrantServiceUnavailable,
                "cleanup_grant_service_unavailable",
            ),
            (
                KeyringError::CleanupGrantProcessSecretUnavailable,
                "cleanup_grant_process_secret_unavailable",
            ),
            (
                KeyringError::CleanupGrantRandomUnavailable,
                "cleanup_grant_random_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerIdentityUnavailable,
                "cleanup_grant_marker_identity_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerHomeUnavailable,
                "cleanup_grant_marker_home_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerDirectoryCreateUnavailable,
                "cleanup_grant_marker_directory_create_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerDirectoryOpenUnavailable,
                "cleanup_grant_marker_directory_open_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerDirectoryMetadataUnavailable,
                "cleanup_grant_marker_directory_metadata_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerDirectoryTrustUnavailable,
                "cleanup_grant_marker_directory_trust_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerSyncUnavailable,
                "cleanup_grant_marker_sync_unavailable",
            ),
            (
                KeyringError::CleanupGrantMarkerPublishUnavailable,
                "cleanup_grant_marker_publish_unavailable",
            ),
            (
                KeyringError::CleanupGrantCollisionExhausted,
                "cleanup_grant_collision_exhausted",
            ),
        ] {
            assert_eq!(error.diagnostic().code, expected);
        }
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn cleanup_runtime_failures_identify_the_failed_boundary() {
        for (error, expected) in [
            (
                KeyringError::CleanupBackendUnavailable,
                "cleanup_backend_unavailable",
            ),
            (
                KeyringError::CleanupLockProcessUnavailable,
                "cleanup_lock_process_unavailable",
            ),
            (
                KeyringError::CleanupLockPathUnavailable,
                "cleanup_lock_path_unavailable",
            ),
            (
                KeyringError::CleanupLockFileUnavailable,
                "cleanup_lock_file_unavailable",
            ),
            (KeyringError::CleanupLockContended, "cleanup_lock_contended"),
            (
                KeyringError::CleanupInstallationDeleteUnavailable,
                "cleanup_installation_delete_unavailable",
            ),
            (
                KeyringError::CleanupCredentialDeleteUnavailable,
                "cleanup_credential_delete_unavailable",
            ),
        ] {
            assert_eq!(error.diagnostic().code, expected);
        }
        #[cfg(not(unix))]
        assert_eq!(
            KeyringError::CleanupLockUnavailable.diagnostic().code,
            "cleanup_lock_unavailable"
        );
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn cleanup_lock_failure_preserves_the_same_authenticated_retry() {
        let scope = cleanup_test_scope();
        let identity = "grant-id".to_owned();
        let issued = Mutex::new(HashSet::from([identity.clone()]));
        let prepared = AtomicUsize::new(0);
        let consumed = Arc::new(AtomicUsize::new(0));
        let mut backend = FakeCleanupBackend::new(&scope.accounts, None);

        assert!(matches!(
            run_cleanup_transaction(
                &issued,
                &identity,
                || Err::<(), _>(KeyringError::CleanupLockPathUnavailable),
                || {
                    prepared.fetch_add(1, Ordering::SeqCst);
                    Ok(FakeCleanupRedemption {
                        scope: scope.clone(),
                        consumed: Arc::clone(&consumed),
                    })
                },
                &mut backend,
            ),
            Err(KeyringError::CleanupLockPathUnavailable)
        ));
        assert_eq!(prepared.load(Ordering::SeqCst), 0);
        assert!(issued.lock().unwrap().contains(&identity));

        assert!(run_cleanup_transaction(
            &issued,
            &identity,
            || Ok(()),
            || {
                prepared.fetch_add(1, Ordering::SeqCst);
                Ok(FakeCleanupRedemption {
                    scope,
                    consumed: Arc::clone(&consumed),
                })
            },
            &mut backend,
        )
        .is_ok());
        assert!(backend.all_absent());
        assert_eq!(consumed.load(Ordering::SeqCst), 1);
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn cleanup_uses_idempotent_delete_for_accounts_that_are_already_absent() {
        let scope = cleanup_test_scope();
        let expected_delete_calls = scope.accounts.len();
        let identity = "grant-id".to_owned();
        let issued = Mutex::new(HashSet::from([identity.clone()]));
        let consumed = Arc::new(AtomicUsize::new(0));
        let absent_account = scope.accounts[1].clone();
        let mut backend =
            FakeCleanupBackend::new(&scope.accounts, None).with_absent_account(&absent_account);

        assert!(run_cleanup_transaction(
            &issued,
            &identity,
            || Ok(()),
            || Ok(FakeCleanupRedemption {
                scope,
                consumed: Arc::clone(&consumed),
            }),
            &mut backend,
        )
        .is_ok());
        assert!(backend.all_absent());
        assert_eq!(
            backend.delete_calls.load(Ordering::SeqCst),
            expected_delete_calls
        );
        assert_eq!(consumed.load(Ordering::SeqCst), 1);
        assert!(!issued.lock().unwrap().contains(&identity));
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn partial_backend_delete_failure_retries_with_the_same_grant_and_scope() {
        let scope = cleanup_test_scope();
        let identity = "grant-id".to_owned();
        let issued = Mutex::new(HashSet::from([identity.clone()]));
        let consumed = Arc::new(AtomicUsize::new(0));
        let mut backend = FakeCleanupBackend::new(&scope.accounts, Some(2));

        assert!(matches!(
            run_cleanup_transaction(
                &issued,
                &identity,
                || Ok(()),
                || Ok(FakeCleanupRedemption {
                    scope: scope.clone(),
                    consumed: Arc::clone(&consumed),
                }),
                &mut backend,
            ),
            Err(KeyringError::CleanupCredentialDeleteUnavailable)
        ));
        assert_eq!(consumed.load(Ordering::SeqCst), 0);
        assert!(issued.lock().unwrap().contains(&identity));

        assert!(run_cleanup_transaction(
            &issued,
            &identity,
            || Ok(()),
            || Ok(FakeCleanupRedemption {
                scope,
                consumed: Arc::clone(&consumed),
            }),
            &mut backend,
        )
        .is_ok());
        assert!(backend.all_absent());
        assert_eq!(consumed.load(Ordering::SeqCst), 1);
        assert!(!issued.lock().unwrap().contains(&identity));
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn cleanup_does_not_claim_empty_when_successful_delete_leaves_entries_present() {
        struct RetainingBackend;
        impl CleanupBackend for RetainingBackend {
            fn present(&mut self, _service: &str, _account: &str) -> Result<bool, KeyringError> {
                Ok(true)
            }
            fn delete(&mut self, _service: &str, _account: &str) -> Result<(), KeyringError> {
                Ok(())
            }
        }
        let identity = "retained-grant".to_owned();
        let issued = Mutex::new(HashSet::from([identity.clone()]));
        let consumed = Arc::new(AtomicUsize::new(0));
        let mut backend = RetainingBackend;
        let result = run_cleanup_transaction(
            &issued,
            &identity,
            || Ok(()),
            || {
                Ok(FakeCleanupRedemption {
                    scope: cleanup_test_scope(),
                    consumed: Arc::clone(&consumed),
                })
            },
            &mut backend,
        );
        assert!(
            result.is_err(),
            "retained credentials must not be reported empty"
        );
        assert_eq!(consumed.load(Ordering::SeqCst), 0);
        assert!(issued.lock().unwrap().contains(&identity));
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn cleanup_readback_failure_preserves_grant_for_retry() {
        struct ReadFailureBackend {
            inner: FakeCleanupBackend,
            fail_read: bool,
        }
        impl CleanupBackend for ReadFailureBackend {
            fn delete(&mut self, service: &str, account: &str) -> Result<(), KeyringError> {
                self.inner.delete(service, account)
            }
            fn present(&mut self, service: &str, account: &str) -> Result<bool, KeyringError> {
                if self.fail_read {
                    self.fail_read = false;
                    Err(KeyringError::Unavailable)
                } else {
                    self.inner.present(service, account)
                }
            }
        }
        let scope = cleanup_test_scope();
        let identity = "readback-retry-grant".to_owned();
        let issued = Mutex::new(HashSet::from([identity.clone()]));
        let consumed = Arc::new(AtomicUsize::new(0));
        let mut backend = ReadFailureBackend {
            inner: FakeCleanupBackend::new(&scope.accounts, None),
            fail_read: true,
        };
        for attempt in 0..2 {
            let result = run_cleanup_transaction(
                &issued,
                &identity,
                || Ok(()),
                || {
                    Ok(FakeCleanupRedemption {
                        scope: cleanup_test_scope(),
                        consumed: Arc::clone(&consumed),
                    })
                },
                &mut backend,
            );
            if attempt == 0 {
                assert!(matches!(
                    result,
                    Err(KeyringError::CleanupBackendUnavailable)
                ));
                assert_eq!(consumed.load(Ordering::SeqCst), 0);
                assert!(issued.lock().unwrap().contains(&identity));
            } else {
                assert!(result.is_ok());
                assert_eq!(consumed.load(Ordering::SeqCst), 1);
                assert!(!issued.lock().unwrap().contains(&identity));
            }
        }
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn concurrent_cleanup_redeems_once_and_replay_after_success_is_rejected() {
        let scope = cleanup_test_scope();
        let identity = "grant-id".to_owned();
        let issued = Arc::new(Mutex::new(HashSet::from([identity.clone()])));
        let serial = Arc::new(Mutex::new(()));
        let consumed = Arc::new(AtomicUsize::new(0));
        let backend = FakeCleanupBackend::new(&scope.accounts, None);
        let mut threads = Vec::new();

        for _ in 0..2 {
            let issued = Arc::clone(&issued);
            let serial = Arc::clone(&serial);
            let consumed = Arc::clone(&consumed);
            let scope = scope.clone();
            let identity = identity.clone();
            let mut backend = backend.clone();
            threads.push(std::thread::spawn(move || {
                run_cleanup_transaction(
                    &issued,
                    &identity,
                    || serial.lock().map_err(|_| KeyringError::Failure),
                    || Ok(FakeCleanupRedemption { scope, consumed }),
                    &mut backend,
                )
            }));
        }
        let results = threads
            .into_iter()
            .map(|thread| thread.join().expect("cleanup thread"))
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert_eq!(
            results
                .iter()
                .filter(|result| matches!(result, Err(KeyringError::CleanupGrantRejected)))
                .count(),
            1
        );
        assert_eq!(consumed.load(Ordering::SeqCst), 1);
        assert!(backend.all_absent());

        let mut replay_backend = backend.clone();
        assert!(matches!(
            run_cleanup_transaction(
                &issued,
                &identity,
                || Ok(()),
                || Ok(FakeCleanupRedemption {
                    scope: cleanup_test_scope(),
                    consumed: Arc::clone(&consumed),
                }),
                &mut replay_backend,
            ),
            Err(KeyringError::CleanupGrantRejected)
        ));
        assert_eq!(consumed.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn accepts_canonical_lowercase_v4_installation_ids() {
        assert!(validate_installation_id("0b59fec4-5d8e-4d5c-894d-39fcb5f3eef7").is_ok());
    }

    #[test]
    fn rejects_malformed_installation_ids() {
        for installation_id in [
            "",
            "0b59fec4-5d8e-4d5c-894d-39fcb5f3eef",
            "0b59fec4-5d8e-4d5c-894d-39fcb5f3eef70",
            "0B59FEC4-5D8E-4D5C-894D-39FCB5F3EEF7",
            "0b59fec45d8e4d5c894d39fcb5f3eef7",
            "0b59fec4-5d8e-4d5c-794d-39fcb5f3eef7",
        ] {
            assert!(matches!(
                validate_installation_id(installation_id),
                Err(KeyringError::Failure)
            ));
        }
    }

    #[test]
    fn rejects_non_v4_installation_ids() {
        for installation_id in [
            "f47ac10b-58cc-11cf-8f0b-08002be10318",
            "00000000-0000-0000-0000-000000000000",
        ] {
            assert!(matches!(
                validate_installation_id(installation_id),
                Err(KeyringError::Failure)
            ));
        }
    }

    #[test]
    fn corrupt_stored_credentials_fail_closed() {
        for stored in [
            "not-json",
            r#"{"bearer":"","credential_id":"credential","origin":"http://127.0.0.1/"}"#,
            r#"{"bearer":"bearer","credential_id":"","origin":"http://127.0.0.1/"}"#,
            r#"{"bearer":"bearer","credential_id":"credential","origin":""}"#,
            r#"{"bearer":"bearer","credential_id":"credential","origin":"https://127.0.0.1/"}"#,
            r#"{"bearer":"bearer","credential_id":"credential","origin":"http://example.test/"}"#,
            r#"{"bearer":"bearer","credential_id":"credential","origin":"http://user@127.0.0.1/"}"#,
            r#"{"bearer":"bearer","credential_id":"credential","origin":"http://127.0.0.1/path"}"#,
        ] {
            assert!(matches!(
                parse_stored_credential(stored),
                Err(KeyringError::Failure)
            ));
        }
    }

    #[cfg(unix)]
    #[test]
    fn unix_credential_lock_contention_is_bounded() {
        use std::{
            fs,
            path::Path,
            time::{Duration, Instant},
        };

        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("keyring-lock-tests")
            .join(uuid::Uuid::new_v4().to_string());
        let operator_lock = default_credential_lock_root(&std::path::PathBuf::from(
            std::env::var_os("HOME").unwrap_or_default(),
        ))
        .join("credential-mutation.lock");
        assert_ne!(Some(root.as_path()), operator_lock.parent());
        let first = acquire_mutation_lock_with_timeout_at(Duration::from_secs(1), Some(&root))
            .expect("first credential lock");
        let started = Instant::now();
        let contender_root = root.clone();
        let contender = std::thread::spawn(move || {
            matches!(
                acquire_mutation_lock_with_timeout_at(
                    Duration::from_millis(50),
                    Some(&contender_root)
                ),
                Err(KeyringError::Unavailable)
            )
        });
        assert!(contender.join().expect("contender thread"));
        assert!(started.elapsed() < Duration::from_secs(1));
        drop(first);
        fs::remove_dir_all(root).expect("explicit lock root cleanup");
        assert_eq!(
            default_credential_lock_root(Path::new("/operator/home")),
            Path::new("/operator/home").join(".coven").join("chat")
        );
    }

    #[cfg(unix)]
    #[test]
    fn unix_cleanup_lock_failures_identify_path_file_and_contention_boundaries() {
        use std::{fs, path::Path, time::Duration};

        assert!(matches!(
            acquire_mutation_lock_detailed_with_timeout_at(
                Duration::from_secs(1),
                Some(Path::new("relative-lock-root"))
            ),
            Err(MutationLockFailure::PathUnavailable)
        ));

        let file_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("keyring-lock-tests")
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(file_root.join("credential-mutation.lock"))
            .expect("conflicting lock directory");
        assert!(matches!(
            acquire_mutation_lock_detailed_with_timeout_at(
                Duration::from_secs(1),
                Some(&file_root)
            ),
            Err(MutationLockFailure::FileUnavailable)
        ));
        fs::remove_dir_all(&file_root).expect("file failure root cleanup");

        let contention_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("keyring-lock-tests")
            .join(uuid::Uuid::new_v4().to_string());
        let first = acquire_mutation_lock_detailed_with_timeout_at(
            Duration::from_secs(1),
            Some(&contention_root),
        )
        .expect("first detailed credential lock");
        let contender_root = contention_root.clone();
        let contender = std::thread::spawn(move || {
            matches!(
                acquire_mutation_lock_detailed_with_timeout_at(
                    Duration::from_millis(50),
                    Some(&contender_root),
                ),
                Err(MutationLockFailure::Contended)
            )
        });
        assert!(contender.join().expect("detailed contender thread"));
        drop(first);
        fs::remove_dir_all(contention_root).expect("contention root cleanup");
    }

    #[test]
    fn windows_mutex_is_global_and_user_scoped() {
        let first = windows_mutex_name("S-1-5-21-test-user");
        let second = windows_mutex_name("S-1-5-21-other-user");
        let legacy = legacy_windows_mutex_name("S-1-5-21-test-user");

        assert!(first.starts_with("Global\\OpenCoven.Chat."));
        assert!(legacy.starts_with("Local\\OpenCoven.Chat."));
        assert_eq!(
            first.strip_prefix("Global\\"),
            legacy.strip_prefix("Local\\")
        );
        assert_ne!(first, second);
        assert!(!first.contains("S-1-5-21-test-user"));
    }

    #[test]
    fn windows_credentials_require_local_persistence() {
        assert_eq!(
            windows_persistence_action(Some("Local")),
            WindowsPersistenceAction::Accept
        );
        assert_eq!(
            windows_persistence_action(Some("Enterprise")),
            WindowsPersistenceAction::Migrate
        );
        for value in [None, Some("Session"), Some("unknown")] {
            assert_eq!(
                windows_persistence_action(value),
                WindowsPersistenceAction::Reject
            );
        }
    }

    #[test]
    fn windows_legacy_password_bytes_decode_for_validated_migration() {
        let credential =
            r#"{"bearer":"secret","credential_id":"credential","origin":"http://127.0.0.1/"}"#;
        let legacy = credential
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        let decoded = decode_legacy_windows_password(&legacy).expect("legacy password");

        let stored = parse_stored_credential(decoded.as_slice()).expect("stored credential");
        assert_eq!(stored.bearer, "secret");
        assert_eq!(stored.credential_id, "credential");
        assert_eq!(stored.origin, "http://127.0.0.1/");
    }

    #[test]
    fn windows_legacy_password_decode_fails_closed() {
        for value in [
            Vec::new(),
            vec![b'a'],
            vec![0x00, 0xd8],
            vec![0; MAX_CREDENTIAL_RECORD_BYTES * 2 + 2],
        ] {
            assert!(matches!(
                decode_legacy_windows_password(&value),
                Err(KeyringError::Failure)
            ));
        }
    }

    #[test]
    fn session_storage_is_bound_to_workos_client_and_gateway_origin() {
        let account = super::NativeKeyring::session_account;
        let key = account("a", "https://one.example").unwrap();
        assert_eq!(key, account("a", "https://ONE.example:443/").unwrap());
        assert_ne!(key, account("b", "https://one.example").unwrap());
        assert_ne!(key, account("a", "https://two.example").unwrap());
    }
    #[test]
    fn session_record_round_trips_and_is_bounded() {
        let record = StoredSession {
            access_token: "a".repeat(100),
            refresh_token: "r".repeat(100),
            expires_at: 1_800_000_000,
            checked_at: 1_799_990_000,
            subject: "user_01H".to_owned(),
            email: "val@example.com".to_owned(),
        };
        let bytes = serialize_session(&record).unwrap();
        assert!(bytes.len() <= MAX_SESSION_RECORD_BYTES);
        let parsed = parse_stored_session(&bytes).unwrap();
        assert_eq!(parsed.subject, "user_01H");
        assert_eq!(parsed.expires_at, 1_800_000_000);

        let mut huge = record.clone();
        huge.access_token = "a".repeat(5000);
        assert!(matches!(
            serialize_session(&huge),
            Err(KeyringError::Failure)
        ));
        assert!(matches!(
            parse_stored_session(b"{not json"),
            Err(KeyringError::Failure)
        ));
    }

    #[test]
    fn session_record_enforces_the_exact_size_boundary_and_non_empty_fields() {
        let mut record = StoredSession {
            access_token: String::new(),
            refresh_token: "r".repeat(100),
            expires_at: 1_800_000_000,
            checked_at: 1_799_990_000,
            subject: "user_01H".to_owned(),
            email: "val@example.com".to_owned(),
        };
        // Pad the access token so the serialized record is exactly the cap.
        let overhead = {
            record.access_token = "a".to_owned();
            serialize_session(&record).unwrap().len() - 1
        };
        record.access_token = "a".repeat(MAX_SESSION_RECORD_BYTES - overhead);
        assert_eq!(
            serialize_session(&record).unwrap().len(),
            MAX_SESSION_RECORD_BYTES
        );
        record.access_token.push('a');
        assert!(matches!(
            serialize_session(&record),
            Err(KeyringError::Failure)
        ));

        assert!(matches!(
            parse_stored_session(&vec![b'x'; MAX_SESSION_RECORD_BYTES + 1]),
            Err(KeyringError::Failure)
        ));
        let empty = br#"{"accessToken":"","refreshToken":"r","expiresAt":1,"checkedAt":1,"subject":"s","email":"e"}"#;
        assert!(matches!(
            parse_stored_session(empty),
            Err(KeyringError::Failure)
        ));
    }

    #[test]
    fn a_write_cannot_persist_a_record_that_every_read_would_reject() {
        let complete = StoredSession {
            access_token: "a".repeat(10),
            refresh_token: "r".repeat(10),
            expires_at: 1_800_000_000,
            checked_at: 1_799_990_000,
            subject: "user_01H".to_owned(),
            email: "val@example.com".to_owned(),
        };
        assert!(serialize_session(&complete).is_ok());

        // Each field the read path requires must also stop the write path,
        // otherwise a record can be stored that can never be read back.
        for blank in [
            |s: &mut StoredSession| s.access_token.clear(),
            |s: &mut StoredSession| s.refresh_token.clear(),
            |s: &mut StoredSession| s.subject.clear(),
            |s: &mut StoredSession| s.email.clear(),
        ] {
            let mut record = StoredSession {
                access_token: complete.access_token.clone(),
                refresh_token: complete.refresh_token.clone(),
                expires_at: complete.expires_at,
                checked_at: complete.checked_at,
                subject: complete.subject.clone(),
                email: complete.email.clone(),
            };
            blank(&mut record);
            assert!(
                matches!(serialize_session(&record), Err(KeyringError::Failure)),
                "an incomplete record was accepted for writing"
            );
        }
    }

    #[cfg(feature = "phase1-conformance")]
    #[test]
    fn missing_keychain_trust_preset_rejects_before_provider_access() {
        let keyring = super::NativeKeyring::with_provider_preset(
            super::NativeProviderPreset::MissingKeychainTrust,
        );

        assert!(matches!(
            super::CredentialCustody::installation_id(&keyring),
            Err(KeyringError::Unavailable)
        ));
    }

    #[test]
    fn windows_mutex_accepts_abandonment_and_releases_its_handle() {
        let mutex = FakeWindowsMutex::with_wait(WindowsMutexWait::Abandoned);
        {
            let _guard = acquire_windows_mutex(&mutex, "Global\\OpenCoven.Chat.test").unwrap();
            assert_eq!(mutex.wait_calls(), 1);
        }
        assert_eq!(mutex.release_calls(), 1);
        assert_eq!(mutex.close_calls(), 1);
    }

    #[test]
    fn windows_mutex_serializes_contenders_and_releases_after_each_guard() {
        let mutex = FakeWindowsMutex::with_wait(WindowsMutexWait::Acquired);
        {
            let _first = acquire_windows_mutex(&mutex, "Global\\OpenCoven.Chat.test").unwrap();
            assert_eq!(mutex.wait_calls(), 1);
            assert!(matches!(
                acquire_windows_mutex(&mutex, "Global\\OpenCoven.Chat.test"),
                Err(KeyringError::Unavailable)
            ));
            assert_eq!(mutex.release_calls(), 0);
        }
        {
            let _second = acquire_windows_mutex(&mutex, "Global\\OpenCoven.Chat.test").unwrap();
            assert_eq!(mutex.wait_calls(), 3);
        }
        assert_eq!(mutex.release_calls(), 2);
        assert_eq!(mutex.close_calls(), 3);
    }

    #[test]
    fn windows_mutex_fails_closed_on_timeout_or_api_failure() {
        for wait in [WindowsMutexWait::TimedOut, WindowsMutexWait::Failed] {
            let mutex = FakeWindowsMutex::with_wait(wait);
            assert!(matches!(
                acquire_windows_mutex(&mutex, "Global\\OpenCoven.Chat.test"),
                Err(KeyringError::Unavailable)
            ));
            assert_eq!(mutex.release_calls(), 0);
            assert_eq!(mutex.close_calls(), 1);
        }
    }

    struct FakeWindowsMutex {
        wait: WindowsMutexWait,
        waits: std::sync::atomic::AtomicUsize,
        releases: std::sync::atomic::AtomicUsize,
        closes: std::sync::atomic::AtomicUsize,
        held: std::sync::atomic::AtomicBool,
    }

    impl FakeWindowsMutex {
        fn with_wait(wait: WindowsMutexWait) -> Self {
            Self {
                wait,
                waits: std::sync::atomic::AtomicUsize::new(0),
                releases: std::sync::atomic::AtomicUsize::new(0),
                closes: std::sync::atomic::AtomicUsize::new(0),
                held: std::sync::atomic::AtomicBool::new(false),
            }
        }

        fn wait_calls(&self) -> usize {
            self.waits.load(std::sync::atomic::Ordering::SeqCst)
        }

        fn release_calls(&self) -> usize {
            self.releases.load(std::sync::atomic::Ordering::SeqCst)
        }

        fn close_calls(&self) -> usize {
            self.closes.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl WindowsMutexApi for FakeWindowsMutex {
        type Handle = ();

        fn create(&self, _name: &str) -> Result<Self::Handle, KeyringError> {
            Ok(())
        }

        fn wait(&self, _handle: &Self::Handle) -> WindowsMutexWait {
            self.waits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if matches!(self.wait, WindowsMutexWait::Acquired)
                && self.held.swap(true, std::sync::atomic::Ordering::SeqCst)
            {
                WindowsMutexWait::TimedOut
            } else {
                self.wait
            }
        }

        fn release(&self, _handle: &Self::Handle) {
            self.releases
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.held.store(false, std::sync::atomic::Ordering::SeqCst);
        }

        fn close(&self, _handle: Self::Handle) {
            self.closes
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
    }
}
