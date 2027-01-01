//! Only compiled for the disposable native observer. No application data
//! crosses this boundary. Each process has an independent monotonic epoch.
use std::{
    io::{self, Write},
    sync::{
        atomic::{AtomicUsize, Ordering},
        OnceLock,
    },
    time::Instant,
};

static EPOCH: OnceLock<Instant> = OnceLock::new();
static NEXT: AtomicUsize = AtomicUsize::new(0);
pub(crate) const LIMIT: usize = 2048;

/// Closed set of host stage names permitted in disposable synthetic profiles.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Stage {
    SdkHealth,
    EngineStatus,
    AdapterList,
    FamiliarList,
    SessionShow,
    SessionList,
    ConfigPaths,
    OtherQuery,
    NativeEntry,
    NativeSetup,
    CheckSelected,
    SelectedEngineStatus,
    JsonSignIn,
    ExitCodeSignIn,
    DaemonPreflight,
    CliVersion,
    CliSelection,
    DatabaseAudit,
    PrepareSend,
    ResolveRelease,
    SelectedCliTakesRunBudgets,
    ExecuteCommandOutput,
    SelectedSession,
    NormalizeSession,
    CovenRuntimeStatus,
    CovenRuntimeFamiliars,
    ChatSessionListing,
    CovenRuntimeRead,
    ReadCapturedHistory,
    AssembleHistory,
    CheckRunSupport,
    SendTurnWithHistory,
    RunProcessInput,
    CovenRuntimeCancel,
    ProcessSpawn,
    FirstEvent,
}

impl Stage {
    pub(crate) const ALL: &'static [Self] = &[
        Self::SdkHealth,
        Self::EngineStatus,
        Self::AdapterList,
        Self::FamiliarList,
        Self::SessionShow,
        Self::SessionList,
        Self::ConfigPaths,
        Self::OtherQuery,
        Self::NativeEntry,
        Self::NativeSetup,
        Self::CheckSelected,
        Self::SelectedEngineStatus,
        Self::JsonSignIn,
        Self::ExitCodeSignIn,
        Self::DaemonPreflight,
        Self::CliVersion,
        Self::CliSelection,
        Self::DatabaseAudit,
        Self::PrepareSend,
        Self::ResolveRelease,
        Self::SelectedCliTakesRunBudgets,
        Self::ExecuteCommandOutput,
        Self::SelectedSession,
        Self::NormalizeSession,
        Self::CovenRuntimeStatus,
        Self::CovenRuntimeFamiliars,
        Self::ChatSessionListing,
        Self::CovenRuntimeRead,
        Self::ReadCapturedHistory,
        Self::AssembleHistory,
        Self::CheckRunSupport,
        Self::SendTurnWithHistory,
        Self::RunProcessInput,
        Self::CovenRuntimeCancel,
        Self::ProcessSpawn,
        Self::FirstEvent,
    ];

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::SdkHealth => "sdk_health",
            Self::EngineStatus => "engine_status",
            Self::AdapterList => "adapter_list",
            Self::FamiliarList => "familiar_list",
            Self::SessionShow => "session_show",
            Self::SessionList => "session_list",
            Self::ConfigPaths => "config_paths",
            Self::OtherQuery => "other_query",
            Self::NativeEntry => "native_entry",
            Self::NativeSetup => "native_setup",
            Self::CheckSelected => "check_selected",
            Self::SelectedEngineStatus => "selected_engine_status",
            Self::JsonSignIn => "json_sign_in",
            Self::ExitCodeSignIn => "exit_code_sign_in",
            Self::DaemonPreflight => "daemon_preflight",
            Self::CliVersion => "cli_version",
            Self::CliSelection => "cli_selection",
            Self::DatabaseAudit => "database_audit",
            Self::PrepareSend => "prepare_send",
            Self::ResolveRelease => "resolve_release",
            Self::SelectedCliTakesRunBudgets => "selected_cli_takes_run_budgets",
            Self::ExecuteCommandOutput => "execute_command_output",
            Self::SelectedSession => "selected_session",
            Self::NormalizeSession => "normalize_session",
            Self::CovenRuntimeStatus => "coven_runtime_status",
            Self::CovenRuntimeFamiliars => "coven_runtime_familiars",
            Self::ChatSessionListing => "chat_session_listing",
            Self::CovenRuntimeRead => "coven_runtime_read",
            Self::ReadCapturedHistory => "read_captured_history",
            Self::AssembleHistory => "assemble_history",
            Self::CheckRunSupport => "check_run_support",
            Self::SendTurnWithHistory => "send_turn_with_history",
            Self::RunProcessInput => "run_process_input",
            Self::CovenRuntimeCancel => "coven_runtime_cancel",
            Self::ProcessSpawn => "process_spawn",
            Self::FirstEvent => "first_event",
        }
    }

    pub(crate) fn from_name(name: &str) -> Option<Self> {
        match name {
            "sdk_health" => Some(Self::SdkHealth),
            "engine_status" => Some(Self::EngineStatus),
            "adapter_list" => Some(Self::AdapterList),
            "familiar_list" => Some(Self::FamiliarList),
            "session_show" => Some(Self::SessionShow),
            "session_list" => Some(Self::SessionList),
            "config_paths" => Some(Self::ConfigPaths),
            "other_query" => Some(Self::OtherQuery),
            "native_entry" => Some(Self::NativeEntry),
            "native_setup" => Some(Self::NativeSetup),
            "check_selected" => Some(Self::CheckSelected),
            "selected_engine_status" => Some(Self::SelectedEngineStatus),
            "json_sign_in" => Some(Self::JsonSignIn),
            "exit_code_sign_in" => Some(Self::ExitCodeSignIn),
            "daemon_preflight" => Some(Self::DaemonPreflight),
            "cli_version" => Some(Self::CliVersion),
            "cli_selection" => Some(Self::CliSelection),
            "database_audit" => Some(Self::DatabaseAudit),
            "prepare_send" => Some(Self::PrepareSend),
            "resolve_release" => Some(Self::ResolveRelease),
            "selected_cli_takes_run_budgets" => Some(Self::SelectedCliTakesRunBudgets),
            "execute_command_output" => Some(Self::ExecuteCommandOutput),
            "selected_session" => Some(Self::SelectedSession),
            "normalize_session" => Some(Self::NormalizeSession),
            "coven_runtime_status" => Some(Self::CovenRuntimeStatus),
            "coven_runtime_familiars" => Some(Self::CovenRuntimeFamiliars),
            "chat_session_listing" => Some(Self::ChatSessionListing),
            "coven_runtime_read" => Some(Self::CovenRuntimeRead),
            "read_captured_history" => Some(Self::ReadCapturedHistory),
            "assemble_history" => Some(Self::AssembleHistory),
            "check_run_support" => Some(Self::CheckRunSupport),
            "send_turn_with_history" => Some(Self::SendTurnWithHistory),
            "run_process_input" => Some(Self::RunProcessInput),
            "coven_runtime_cancel" => Some(Self::CovenRuntimeCancel),
            "process_spawn" => Some(Self::ProcessSpawn),
            "first_event" => Some(Self::FirstEvent),
            _ => None,
        }
    }

    /// Maps a read-only CLI command invocation to a fixed category without
    /// capturing flags, paths, session IDs, or payloads.
    pub(crate) fn for_cli_query(args: &[&str]) -> Self {
        match args {
            ["engine", "status", ..] => Self::EngineStatus,
            ["adapter", "list", ..] => Self::AdapterList,
            ["familiars", ..] => Self::FamiliarList,
            ["sessions", "show", ..] => Self::SessionShow,
            ["sessions", ..] => Self::SessionList,
            ["config", "paths", ..] => Self::ConfigPaths,
            _ => Self::OtherQuery,
        }
    }
}

pub(crate) struct Span {
    stage: Stage,
    start: Instant,
    sequence: usize,
}

pub(crate) fn begin(stage: &'static str) -> Option<Span> {
    begin_stage(Stage::from_name(stage)?)
}

pub(crate) fn begin_stage(stage: Stage) -> Option<Span> {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if !*ENABLED.get_or_init(|| std::env::var("CHAT_SYNTHETIC_PROFILE").as_deref() == Ok("1")) {
        return None;
    }
    EPOCH.get_or_init(Instant::now);
    let sequence = NEXT
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
            (n < LIMIT).then_some(n + 1)
        })
        .ok()?;
    if sequence == LIMIT - 1 {
        let _ = writeln!(io::stdout().lock(), "chat-stage overflow");
        return None;
    }
    Some(Span {
        stage,
        start: Instant::now(),
        sequence,
    })
}

impl Drop for Span {
    fn drop(&mut self) {
        let elapsed = self.start.elapsed().as_micros();
        let offset = self
            .start
            .saturating_duration_since(*EPOCH.get_or_init(Instant::now))
            .as_micros();
        let _ = writeln!(
            io::stdout().lock(),
            "chat-stage {} {} {} {}",
            self.sequence,
            self.stage.as_str(),
            offset,
            elapsed
        );
    }
}

#[cfg(test)]
mod tests {
    use super::Stage;
    use std::collections::HashSet;

    #[test]
    fn stage_names_round_trip_and_are_unique_snake_case() {
        let mut seen = HashSet::new();
        for &stage in Stage::ALL {
            let name = stage.as_str();
            assert!(
                !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'),
                "stage name must be lowercase ascii snake_case: {name}"
            );
            assert!(seen.insert(name), "duplicate stage name: {name}");
            assert_eq!(Stage::from_name(name), Some(stage));
        }
        assert_eq!(seen.len(), 36);
    }

    #[test]
    fn arbitrary_labels_and_payloads_are_rejected() {
        for invalid in [
            "",
            "secret",
            "native-entry",
            "NativeEntry",
            "native_entry extra",
            "/Users/alice/private",
            "session_id=abc123",
            "chat-stage 0 native_entry 0 0",
        ] {
            assert_eq!(
                Stage::from_name(invalid),
                None,
                "expected rejection for {invalid:?}"
            );
        }
    }

    #[test]
    fn cli_query_classifier_maps_fixed_categories_without_leaking_arguments() {
        assert_eq!(
            Stage::for_cli_query(&["engine", "status", "--json"]),
            Stage::EngineStatus
        );
        assert_eq!(
            Stage::for_cli_query(&["adapter", "list", "--json"]),
            Stage::AdapterList
        );
        assert_eq!(
            Stage::for_cli_query(&["familiars", "--json"]),
            Stage::FamiliarList
        );
        assert_eq!(
            Stage::for_cli_query(&["sessions", "show", "sess-secret-123", "--json"]),
            Stage::SessionShow
        );
        assert_eq!(
            Stage::for_cli_query(&["sessions", "--all", "--json"]),
            Stage::SessionList
        );
        assert_eq!(
            Stage::for_cli_query(&["config", "paths", "/Users/alice"]),
            Stage::ConfigPaths
        );
        assert_eq!(
            Stage::for_cli_query(&["unknown", "--token", "sk-secret"]),
            Stage::OtherQuery
        );
        assert_eq!(Stage::for_cli_query(&[]), Stage::OtherQuery);
    }
}
