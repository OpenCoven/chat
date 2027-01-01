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

static GLOBAL_RECORDER: OnceLock<StageRecorder<fn(&str)>> = OnceLock::new();
pub(crate) const LIMIT: usize = 2048;
pub(crate) const OVERFLOW_MARKER: &str = "chat-stage overflow";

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
    #[cfg(test)]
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

pub(crate) fn format_span_line(
    sequence: usize,
    stage: Stage,
    offset_us: u128,
    duration_us: u128,
) -> String {
    format!(
        "chat-stage {} {} {} {}",
        sequence,
        stage.as_str(),
        offset_us,
        duration_us
    )
}

pub(crate) struct StageRecorder<F> {
    enabled: bool,
    limit: usize,
    epoch: OnceLock<Instant>,
    next: AtomicUsize,
    emit: F,
}

impl<F: Fn(&str)> StageRecorder<F> {
    pub(crate) fn new(enabled: bool, limit: usize, emit: F) -> Self {
        Self {
            enabled,
            limit,
            epoch: OnceLock::new(),
            next: AtomicUsize::new(0),
            emit,
        }
    }

    pub(crate) fn begin(&self, stage: Stage) -> Option<RecordedSpan<'_, F>> {
        if !self.enabled || self.limit == 0 {
            return None;
        }
        self.epoch.get_or_init(Instant::now);
        let sequence = self
            .next
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                (n < self.limit).then_some(n + 1)
            })
            .ok()?;
        if sequence == self.limit - 1 {
            (self.emit)(OVERFLOW_MARKER);
            return None;
        }
        Some(RecordedSpan {
            recorder: self,
            stage,
            start: Instant::now(),
            sequence,
        })
    }

    pub(crate) fn begin_named(&self, name: &str) -> Option<RecordedSpan<'_, F>> {
        self.begin(Stage::from_name(name)?)
    }
}

pub(crate) struct RecordedSpan<'a, F: Fn(&str)> {
    recorder: &'a StageRecorder<F>,
    stage: Stage,
    start: Instant,
    sequence: usize,
}

impl<F: Fn(&str)> Drop for RecordedSpan<'_, F> {
    fn drop(&mut self) {
        let elapsed = self.start.elapsed().as_micros();
        let offset = self
            .start
            .saturating_duration_since(*self.recorder.epoch.get_or_init(Instant::now))
            .as_micros();
        let line = format_span_line(self.sequence, self.stage, offset, elapsed);
        (self.recorder.emit)(&line);
    }
}

pub(crate) type Span = RecordedSpan<'static, fn(&str)>;

fn emit_stdout(line: &str) {
    let _ = writeln!(io::stdout().lock(), "{line}");
}

fn global() -> &'static StageRecorder<fn(&str)> {
    GLOBAL_RECORDER.get_or_init(|| {
        let enabled = std::env::var("CHAT_SYNTHETIC_PROFILE").as_deref() == Ok("1");
        StageRecorder::new(enabled, LIMIT, emit_stdout)
    })
}

pub(crate) fn begin(stage: &'static str) -> Option<Span> {
    global().begin_named(stage)
}

pub(crate) fn begin_stage(stage: Stage) -> Option<Span> {
    global().begin(stage)
}

#[cfg(test)]
mod tests {
    use super::{format_span_line, Stage, StageRecorder, LIMIT, OVERFLOW_MARKER};
    use std::{
        collections::HashSet,
        sync::{Arc, Mutex},
        thread,
    };

    type CapturedLines = Arc<Mutex<Vec<String>>>;
    type CapturedSink = Box<dyn Fn(&str) + Send + Sync>;

    fn captured_recorder(
        enabled: bool,
        limit: usize,
    ) -> (Arc<StageRecorder<CapturedSink>>, CapturedLines) {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&lines);
        let emit: CapturedSink = Box::new(move |line: &str| {
            sink.lock().expect("lock lines").push(line.to_owned());
        });
        let recorder = Arc::new(StageRecorder::new(enabled, limit, emit));
        (recorder, lines)
    }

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
            "custom_unregistered",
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
            Stage::for_cli_query(&["sessions", "show", "sess-opaque-123", "--json"]),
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
            Stage::for_cli_query(&["unknown", "--flag", "value-redacted"]),
            Stage::OtherQuery
        );
        assert_eq!(Stage::for_cli_query(&[]), Stage::OtherQuery);
    }

    #[test]
    fn disabled_recorder_emits_nothing_and_consumes_no_sequences() {
        let (recorder, lines) = captured_recorder(false, LIMIT);
        assert!(recorder.begin(Stage::NativeEntry).is_none());
        assert!(recorder.begin_named("native_setup").is_none());
        assert!(lines.lock().expect("lock lines").is_empty());
    }

    #[test]
    fn enabled_recorder_emits_monotonic_sequence_and_well_formed_lines() {
        let (recorder, lines) = captured_recorder(true, 16);
        {
            let _entry = recorder.begin(Stage::NativeEntry).expect("entry span");
        }
        {
            let _setup = recorder.begin_named("native_setup").expect("setup span");
        }
        let recorded = lines.lock().expect("lock lines").clone();
        assert_eq!(recorded.len(), 2);

        let first: Vec<&str> = recorded[0].split(' ').collect();
        let second: Vec<&str> = recorded[1].split(' ').collect();
        assert_eq!(first.len(), 5);
        assert_eq!(second.len(), 5);
        assert_eq!(first[0], "chat-stage");
        assert_eq!(first[1], "0");
        assert_eq!(first[2], "native_entry");
        assert_eq!(second[0], "chat-stage");
        assert_eq!(second[1], "1");
        assert_eq!(second[2], "native_setup");

        let offset0: u128 = first[3].parse().expect("offset0");
        let offset1: u128 = second[3].parse().expect("offset1");
        let _dur0: u128 = first[4].parse().expect("dur0");
        let _dur1: u128 = second[4].parse().expect("dur1");
        assert!(offset1 >= offset0, "offsets must be monotonic");
    }

    #[test]
    fn begin_named_rejects_arbitrary_labels_without_consuming_budget() {
        let (recorder, lines) = captured_recorder(true, 3);
        assert!(recorder.begin_named("arbitrary_label").is_none());
        assert!(recorder.begin_named("/tmp/path").is_none());
        {
            let _entry = recorder.begin(Stage::NativeEntry).expect("entry span");
        }
        let recorded = lines.lock().expect("lock lines").clone();
        assert_eq!(recorded.len(), 1);
        assert!(recorded[0].starts_with("chat-stage 0 native_entry "));
    }

    #[test]
    fn recorder_saturates_cleanly_at_small_limit_with_single_overflow_marker() {
        let (recorder, lines) = captured_recorder(true, 4);
        for _ in 0..10 {
            let _span = recorder.begin(Stage::CliVersion);
        }
        let recorded = lines.lock().expect("lock lines").clone();
        assert_eq!(recorded.len(), 4);
        assert!(recorded[0].starts_with("chat-stage 0 cli_version "));
        assert!(recorded[1].starts_with("chat-stage 1 cli_version "));
        assert!(recorded[2].starts_with("chat-stage 2 cli_version "));
        assert_eq!(recorded[3], OVERFLOW_MARKER);
    }

    #[test]
    fn recorder_enforces_production_limit_of_2048_spans() {
        let (recorder, lines) = captured_recorder(true, LIMIT);
        for _ in 0..(LIMIT + 32) {
            let _span = recorder.begin(Stage::CliVersion);
        }
        let recorded = lines.lock().expect("lock lines").clone();
        assert_eq!(recorded.len(), LIMIT);
        assert!(recorded[0].starts_with("chat-stage 0 cli_version "));
        assert!(recorded[LIMIT - 2].starts_with("chat-stage 2046 cli_version "));
        assert_eq!(recorded[LIMIT - 1], OVERFLOW_MARKER);
        assert_eq!(
            recorded
                .iter()
                .filter(|l| l.as_str() == OVERFLOW_MARKER)
                .count(),
            1
        );
    }

    #[test]
    fn concurrent_threads_receive_unique_sequences_and_single_overflow() {
        let (recorder, lines) = captured_recorder(true, 32);
        let mut handles = Vec::new();
        for _ in 0..4 {
            let rec = Arc::clone(&recorder);
            handles.push(thread::spawn(move || {
                for _ in 0..20 {
                    let _span = rec.begin(Stage::DatabaseAudit);
                }
            }));
        }
        for handle in handles {
            handle.join().expect("join thread");
        }
        let recorded = lines.lock().expect("lock lines").clone();
        assert_eq!(recorded.len(), 32);
        let overflow_count = recorded
            .iter()
            .filter(|line| line.as_str() == OVERFLOW_MARKER)
            .count();
        assert_eq!(overflow_count, 1);

        let mut sequences = HashSet::new();
        for line in recorded
            .iter()
            .filter(|line| line.as_str() != OVERFLOW_MARKER)
        {
            let parts: Vec<&str> = line.split(' ').collect();
            assert_eq!(parts.len(), 5);
            assert_eq!(parts[0], "chat-stage");
            assert_eq!(parts[2], "database_audit");
            let seq: usize = parts[1].parse().expect("sequence");
            assert!(seq < 31);
            assert!(sequences.insert(seq), "duplicate sequence {seq}");
        }
        assert_eq!(sequences.len(), 31);
        assert_eq!(
            format_span_line(7, Stage::FirstEvent, 12, 34),
            "chat-stage 7 first_event 12 34"
        );
    }
}
