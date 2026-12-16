//! Replays what the published Coven 0.5.3 answered in a scratch home
//! (docs/verification/2026-12-16-missions-scoped-read.md), so Chat's reading of
//! the contract is tested against the binary and not against a hand-written
//! copy of it. Only the mission id and the adoption key are replaced, because
//! Chat makes its own.

use std::cell::RefCell;

use super::*;

const NOW: u64 = 1_797_412_677_000;

fn recorded(case: &str) -> Value {
    static FILE: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    let file = FILE.get_or_init(|| {
        serde_json::from_str(include_str!("fixtures/coven-0.5.3-missions.json")).unwrap()
    });
    let found = file["cases"][case].clone();
    assert!(found.is_object(), "no recorded case {case}");
    found
}

/// The mission view inside a recorded answer, wherever the command puts it.
fn recorded_view(case: &str) -> Value {
    let answer = &recorded(case)["stdout"];
    ["/result/mission", "/error/details/mission", ""]
        .iter()
        .filter_map(|at| answer.pointer(at))
        .find(|view| view["state"].is_string())
        .unwrap_or_else(|| panic!("{case} has no view"))
        .clone()
}

/// What `coven` printed in `case`, about this test's mission and key.
fn answer(case: &str, mission_id: &str, key: Option<&str>) -> Result<CliOutput, RunFailure> {
    let case = recorded(case);
    let stdout = match &case["stdout"] {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        printed => {
            let mut printed = printed.clone();
            if let Some(key) = key {
                printed["adoptionKey"] = json!(key);
            }
            let mut text = printed.to_string();
            for at in [
                "/result/missionId",
                "/result/mission/missionId",
                "/error/details/mission/missionId",
                "/missionId",
            ] {
                if let Some(id) = printed.pointer(at).and_then(Value::as_str) {
                    text = text.replace(id, mission_id);
                }
            }
            text
        }
    };
    Ok(CliOutput {
        code: case["exit"].as_i64().map(|code| code as i32),
        stdout: stdout.into_bytes(),
        stderr: case["stderr"].as_str().unwrap_or_default().to_owned(),
    })
}

/// The arguments of one call, and what Chat wrote to it.
type Sent = (Vec<String>, Option<Vec<u8>>);
/// A change to a view, to make it about something else.
type Edit = fn(&mut Value);

/// A `coven` that answers each call with the next recorded case.
struct Replay {
    cases: RefCell<Vec<&'static str>>,
    calls: RefCell<Vec<Sent>>,
}

impl Replay {
    fn new(cases: &[&'static str]) -> Self {
        Self {
            cases: RefCell::new(cases.iter().rev().copied().collect()),
            calls: RefCell::new(Vec::new()),
        }
    }
    fn run(&self, args: &[&str], input: Option<&[u8]>) -> Result<CliOutput, RunFailure> {
        self.calls.borrow_mut().push((
            args.iter().map(|arg| (*arg).to_owned()).collect(),
            input.map(<[u8]>::to_vec),
        ));
        let case = self
            .cases
            .borrow_mut()
            .pop()
            .unwrap_or_else(|| panic!("an unexpected coven call: {args:?}"));
        let key = args
            .iter()
            .position(|arg| *arg == "--adoption-key")
            .map(|at| args[at + 1]);
        let mission_id = match (args.get(1), key) {
            (Some(&"submit"), Some(key)) => mission_id_for(key),
            _ => args.get(2).map(|id| (*id).to_owned()).unwrap_or_default(),
        };
        if case == "no answer" {
            return Err(RunFailure::Interrupted(
                "Coven did not answer in time.".into(),
            ));
        }
        answer(case, &mission_id, key)
    }
    fn calls(&self) -> Vec<Vec<String>> {
        self.calls
            .borrow()
            .iter()
            .map(|(args, _)| args.clone())
            .collect()
    }
    fn done(&self) -> bool {
        self.cases.borrow().is_empty()
    }
}

fn no_pause(_: usize) {}

fn at(millis: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_millis(millis)
}

/// A record of the mission in `case`, as Chat keeps it once Coven accepted it.
fn kept(missions: &Missions, key: &str, case: &str) -> String {
    let view = recorded_view(case);
    let id = mission_id_for(key);
    missions
        .insert(Record {
            key: key.into(),
            mission_id: id.clone(),
            familiar_id: "wren".into(),
            root_id: view["familiar"]["rootId"].as_str().unwrap().into(),
            revision_id: view["familiar"]["revisionId"].as_str().unwrap().into(),
            principal_id: Some(view["principal"]["principalId"].as_str().unwrap().into()),
            phase: Phase::Committed,
            observed_revision: None,
            valid_until: at(NOW + 600_000),
            created_at: at(NOW),
            payload: None,
            reviewed: None,
            cancel_key: None,
        })
        .unwrap();
    id
}

fn view_in(answer: MissionAnswer) -> MissionView {
    match answer {
        MissionAnswer::View { mission } | MissionAnswer::Settled { mission } => *mission,
        other => panic!("expected a view, got {other:?}"),
    }
}

#[test]
fn a_daemon_restart_during_a_run_is_never_read_as_nothing_happened() {
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:restart", "restart.before");
    let coven = Replay::new(&["restart.before", "restart.daemon-down.get", "restart.after"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let running = view_in(read(&missions, &run, &id, at(NOW), &no_pause).unwrap());
    assert_eq!((running.state.as_str(), running.attempts), ("running", 1));
    // While the daemon is down Chat says it couldn't read, and keeps the record.
    assert!(read(&missions, &run, &id, at(NOW), &no_pause).is_err());
    assert_eq!(missions.record(&id).unwrap().phase, Phase::Committed);
    let after = view_in(read(&missions, &run, &id, at(NOW), &no_pause).unwrap());
    assert_eq!(after.state, "reconciling");
    assert_eq!(after.reason.as_deref(), Some("ambiguous_execution"));
    assert!(!after.terminal);
    assert_eq!(missions.record(&id).unwrap().phase, Phase::Committed);
    assert!(coven.done());
}

#[test]
fn cancelling_a_running_mission_shows_the_stop_coven_could_not_confirm() {
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:cancel", "live.running");
    let coven = Replay::new(&["live.cancel.running"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let view = view_in(cancel(&missions, &run, &id, &no_pause).unwrap());
    assert_eq!(view.state, "reconciling");
    assert_eq!(view.cancellation.as_deref(), Some("recovery_required"));
    assert!(!view.terminal && view.result.is_none());
    // The key stays, so asking again can only return this cancellation.
    assert!(missions.record(&id).unwrap().cancel_key.is_some());
}

#[test]
fn a_cancel_coven_refuses_until_recovery_shows_the_mission_instead() {
    // `restart.cancel-after`: ILLEGAL_TRANSITION with no view, and a message
    // that names an internal command. Chat reads the mission and shows it.
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:held", "restart.after");
    let coven = Replay::new(&["restart.cancel-after", "restart.after"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let view = view_in(cancel(&missions, &run, &id, &no_pause).unwrap());
    assert_eq!(view.state, "reconciling");
    assert!(coven.done());
    // The refusal is adopted under its key, so a later cancel needs a new one.
    assert!(missions.record(&id).unwrap().cancel_key.is_none());
}

#[test]
fn a_held_mission_cannot_be_forgotten() {
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:held", "timeout.after");
    let coven = Replay::new(&["timeout.after"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    assert!(forget(&missions, &run, &id, at(NOW), &no_pause).is_err());
    assert!(missions.record(&id).is_ok());
}

#[test]
fn a_withdrawn_familiar_leaves_its_mission_open_until_coven_settles_it() {
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:revoked", "revoke.running");
    let coven = Replay::new(&["revoke.after"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let view = view_in(read(&missions, &run, &id, at(NOW), &no_pause).unwrap());
    assert_eq!(view.state, "reconciling");
    assert_eq!(view.reason.as_deref(), Some("familiar_revision_revoked"));
}

#[test]
fn the_published_coven_can_take_a_mission() {
    // The recorded history, as it was before the familiar was withdrawn.
    let recorded_history = recorded("revoke.history")["stdout"].clone();
    let familiar = recorded_history["roots"][0]["familiarId"]
        .as_str()
        .unwrap()
        .to_owned();
    let prepared = |active: bool, claude: &dyn Fn() -> Claude| {
        let coven = Replay::new(&["version", "envelopes", "key.saved"]);
        let mut history = recorded_history.clone();
        if active {
            let revisions = history["roots"][0]["revisions"].as_array_mut().unwrap();
            let head = revisions.last_mut().unwrap();
            head["status"] = json!("active");
        }
        let run = |args: &[&str], input: Option<&[u8]>| {
            if args[0] != "familiar-ledger" {
                return coven.run(args, input);
            }
            Ok(CliOutput {
                code: Some(0),
                stdout: history.to_string().into_bytes(),
                stderr: String::new(),
            })
        };
        prepare(&run, true, claude, &familiar).unwrap()
    };
    assert!(matches!(
        prepared(false, &|| Claude::Missing),
        MissionPreparation::Unavailable {
            reason: "familiar-inactive",
            ..
        }
    ));
    for (claude, found, unknown) in [
        (Claude::Found("2.1.305".into()), Some("2.1.305"), false),
        (Claude::Missing, None, false),
        // A slow or odd answer isn't proof that Claude Code is missing.
        (Claude::Unknown, None, true),
    ] {
        let MissionPreparation::Ready {
            envelope_digest,
            claude_found,
            claude_unknown,
            ..
        } = prepared(true, &|| claude.clone())
        else {
            panic!("an active familiar can take a mission");
        };
        assert_eq!(
            json!(envelope_digest),
            recorded("submit.valid")["stdin"]["envelope"]["descriptorDigest"]["value"]
        );
        assert_eq!((claude_found.as_deref(), claude_unknown), (found, unknown));
    }
}

// ---------------------------------------------------------------------------
// What a mission may read

/// A project on disk, removed when dropped.
struct Project(PathBuf);

impl Project {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("chat-scopes-{}", uuid::Uuid::new_v4()));
        for folder in ["src/app/deep", "docs", ".git", "empty"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        for file in [
            "README.md",
            "docs/guide.md",
            "src/app/a.ts",
            ".env",
            ".env.local",
            "src/app/.env",
        ] {
            fs::write(root.join(file), "x").unwrap();
        }
        Self(root.canonicalize().unwrap())
    }
    fn check(&self, scopes: &[(&str, bool)]) -> Result<Vec<Value>, String> {
        let scopes: Vec<ReadScope> = scopes
            .iter()
            .map(|(path, recursive)| scope(path, *recursive))
            .collect();
        scopes::payload(&self.0, &scopes)
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn scope(path: &str, recursive: bool) -> ReadScope {
    ReadScope {
        path: path.into(),
        recursive,
    }
}

fn mission(project: &Path, scopes: Vec<ReadScope>) -> SubmitInput {
    let sent = recorded("submit.valid")["stdin"].clone();
    SubmitInput {
        familiar_id: "wren".into(),
        root_id: sent["familiar"]["rootId"].as_str().unwrap().into(),
        revision_id: sent["familiar"]["revisionId"].as_str().unwrap().into(),
        envelope_digest: sent["envelope"]["descriptorDigest"]["value"]
            .as_str()
            .unwrap()
            .into(),
        project_cwd: project.display().to_string(),
        scopes,
        statement: sent["task"]["statement"].as_str().unwrap().into(),
        prompt: sent["task"]["prompt"].as_str().unwrap().into(),
        timeout_minutes: 10,
    }
}

#[test]
fn chat_sends_the_payload_the_published_coven_committed() {
    // `submit.valid` is a body Coven 0.5.3 took. Chat's differs only in where
    // the project is and when the submit expires.
    let project = Project::new();
    let (bytes, _, reviewed) = submit_payload(
        &mission(
            &project.0,
            vec![scope("README.md", false), scope("src/app", true)],
        ),
        at(NOW),
    )
    .unwrap();
    let mut sent: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(sent["project"]["cwd"], json!(project.0));
    assert_eq!(reviewed.project_cwd, project.0.display().to_string());
    let taken = recorded("submit.valid")["stdin"].clone();
    sent["project"] = taken["project"].clone();
    sent["validUntil"] = taken["validUntil"].clone();
    assert_eq!(sent, taken);
}

#[test]
fn every_scope_coven_refuses_is_refused_before_anything_is_sent() {
    let project = Project::new();
    for (case, why) in [
        ("empty", "at least one"),
        ("dot", "Use a path inside the project"),
        ("dot-recursive", "Use a path inside the project"),
        ("top-recursive", "top-level folder"),
        ("parent", "Use a path inside the project"),
        ("absolute", "Use a path inside the project"),
        ("glob", "Use a path inside the project"),
        ("backslash", "Use a path inside the project"),
        ("colon", "Use a path inside the project"),
        ("dot-prefix", "Use a path inside the project"),
        ("trailing-slash", "Use a path inside the project"),
        ("33", "at most 32"),
    ] {
        let sent = recorded(&format!("scope.{case}"));
        assert_eq!(
            sent["stdout"]["error"]["code"], "VALIDATION_FAILED",
            "{case}"
        );
        let scopes: Vec<ReadScope> = sent["stdin"]["scopes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| {
                scope(
                    value["path"].as_str().unwrap(),
                    value["recursive"].as_bool().unwrap(),
                )
            })
            .collect();
        let missions = Missions::default();
        let coven = Replay::new(&[]);
        let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
        let refused = submit(
            &missions,
            &run,
            &mission(&project.0, scopes),
            at(NOW),
            &no_pause,
        )
        .unwrap_err();
        // The rule refuses it, not the file being absent from this project.
        assert!(refused.contains(why), "{case}: {refused}");
        assert!(coven.calls().is_empty(), "{case}");
        assert!(missions.list("wren").unwrap().is_empty(), "{case}");
    }
}

#[test]
fn chat_refuses_what_coven_would_take_but_could_not_serve() {
    let project = Project::new();
    // Coven records these and the person would learn nothing: the file isn't
    // there, or the item is no longer the kind they reviewed.
    for (path, recursive) in [
        ("nope.md", false),
        ("src", false),
        ("src/app", false),
        ("README.md", true),
        ("docs/guide.md", true),
    ] {
        assert!(
            project.check(&[(path, recursive)]).is_err(),
            "{path} {recursive}"
        );
    }
    // Secrets are never sent, even by name.
    for path in [".env", ".env.local", "src/app/.env", "src/app/.ENV"] {
        assert!(
            project
                .check(&[(path, false)])
                .unwrap_err()
                .contains("secrets"),
            "{path}"
        );
    }
    assert!(project
        .check(&[(".git/hooks", true)])
        .unwrap_err()
        .contains("secrets"));
    assert_eq!(
        project
            .check(&[("docs/guide.md", false), ("src/app", true)])
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn a_long_folder_is_cut_and_says_so() {
    let project = Project::new();
    let folder = project.0.join("docs/many");
    fs::create_dir(&folder).unwrap();
    for n in 0..500 {
        fs::write(folder.join(format!("{n:04}.md")), "x").unwrap();
    }
    let listed = json!(scopes::list(&project.0, "docs/many").unwrap());
    assert_eq!(listed["entries"].as_array().unwrap().len(), 500);
    assert_eq!(listed["more"], false);
    fs::write(folder.join("0500.md"), "x").unwrap();
    let listed = json!(scopes::list(&project.0, "docs/many").unwrap());
    assert_eq!(listed["entries"].as_array().unwrap().len(), 500);
    assert_eq!(listed["more"], true);
}

#[cfg(unix)]
#[test]
fn names_coven_cannot_take_are_neither_listed_nor_sent() {
    let project = Project::new();
    for name in ["nul.md", "COM1", "line\nbreak.md", "a:b.md", "dot."] {
        fs::write(project.0.join("docs").join(name), "x").unwrap();
        assert!(project
            .check(&[(&format!("docs/{name}"), false)])
            .unwrap_err()
            .contains("Use a path inside the project"));
    }
    let listed = json!(scopes::list(&project.0, "docs").unwrap());
    let names: Vec<_> = listed["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(names, ["guide.md"]);
}

#[test]
fn a_file_coven_would_not_open_is_refused_by_name() {
    let project = Project::new();
    let big = project.0.join("docs/big.md");
    fs::write(&big, vec![b'x'; 1024 * 1024]).unwrap();
    assert!(project.check(&[("docs/big.md", false)]).is_ok());
    fs::write(&big, vec![b'x'; 1024 * 1024 + 1]).unwrap();
    assert!(project
        .check(&[("docs/big.md", false)])
        .unwrap_err()
        .contains("larger than 1 MB"));
    #[cfg(unix)]
    {
        fs::hard_link(project.0.join("README.md"), project.0.join("docs/twin.md")).unwrap();
        assert!(project
            .check(&[("docs/twin.md", false)])
            .unwrap_err()
            .contains("more than one name"));
    }
}

#[test]
fn a_request_coven_would_find_too_large_is_refused_in_plain_words() {
    // Within the prompt's own limit, but each quote takes two bytes to send.
    let project = Project::new();
    let mut input = mission(&project.0, vec![scope("README.md", false)]);
    input.prompt = "\"".repeat(32 * 1024);
    let refused = submit_payload(&input, at(NOW)).unwrap_err();
    assert!(refused.contains("Shorten"), "{refused}");
}

#[cfg(unix)]
#[test]
fn the_reviewed_project_is_the_one_sent() {
    // Review shows the folder as typed, so a link is turned down by name
    // rather than sent as a folder the person never saw.
    let project = Project::new();
    let link = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("chat-link-{}", uuid::Uuid::new_v4()));
    std::os::unix::fs::symlink(&project.0, &link).unwrap();
    let refused = submit_payload(&mission(&link, vec![scope("README.md", false)]), at(NOW));
    let declared = json!([{ "path": link }]);
    let real = project.0.to_str().unwrap();
    let listed = readable(&declared, real, "");
    fs::remove_file(&link).unwrap();
    let refused = refused.unwrap_err();
    assert!(refused.contains(real), "{refused}");
    // The folder it names can still be listed: it is the declared project.
    assert!(listed.is_ok(), "{listed:?}");
}

#[cfg(unix)]
#[test]
fn a_link_is_never_followed_out_of_the_project() {
    let project = Project::new();
    let outside = Project::new();
    std::os::unix::fs::symlink(outside.0.join("README.md"), project.0.join("link.md")).unwrap();
    std::os::unix::fs::symlink(&outside.0, project.0.join("docs/out")).unwrap();
    assert!(project
        .check(&[("link.md", false)])
        .unwrap_err()
        .contains("link"));
    assert!(project
        .check(&[("docs/out/docs/guide.md", false)])
        .unwrap_err()
        .contains("link"));
    assert!(project
        .check(&[("docs/out", true)])
        .unwrap_err()
        .contains("link"));
    assert!(scopes::list(&project.0, "docs/out").is_err());
    let names: Vec<String> = listed(&project.0, "docs")
        .iter()
        .map(|entry| entry.0.clone())
        .collect();
    assert_eq!(names, ["docs/guide.md"]);
}

/// Path, whether it is a folder, and whether it can go on the list.
fn listed(project: &Path, folder: &str) -> Vec<(String, bool, bool)> {
    let value = serde_json::to_value(scopes::list(project, folder).unwrap()).unwrap();
    value["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            (
                entry["path"].as_str().unwrap().to_owned(),
                entry["folder"].as_bool().unwrap(),
                entry["selectable"].as_bool().unwrap(),
            )
        })
        .collect()
}

#[test]
fn the_listing_offers_only_what_a_mission_can_be_sent() {
    let project = Project::new();
    let entry = |path: &str, folder, selectable| (path.to_owned(), folder, selectable);
    assert_eq!(
        listed(&project.0, ""),
        [
            entry("docs", true, false),
            entry("empty", true, false),
            entry("src", true, false),
            entry("README.md", false, true),
        ]
    );
    assert_eq!(
        listed(&project.0, "src/app"),
        [
            entry("src/app/deep", true, true),
            entry("src/app/a.ts", false, true)
        ]
    );
    for folder in ["..", "/etc", "src/..", ".git", "README.md", "gone"] {
        assert!(scopes::list(&project.0, folder).is_err(), "{folder}");
    }
    // Everything offered is accepted, as offered.
    for folder in ["", "src", "src/app", "docs"] {
        for (path, recursive, selectable) in listed(&project.0, folder) {
            assert_eq!(
                project.check(&[(&path, recursive)]).is_ok(),
                selectable,
                "{path}"
            );
        }
    }
}

#[test]
fn only_a_project_the_familiar_is_listed_for_is_shown() {
    let project = Project::new();
    let path = project.0.display().to_string();
    let declared = json!([{ "name": "Demo", "path": path, "access": "read" }]);
    assert!(readable(&declared, &path, "").is_ok());
    assert!(readable(&json!([]), &path, "").is_err());
    let inside = project.0.join("src").display().to_string();
    assert!(readable(&declared, &inside, "").is_err());
}

#[test]
fn a_home_folder_or_covens_own_folder_is_never_a_project() {
    let project = Project::new();
    let home = project.0.join("src");
    let refused =
        |cwd: &Path| own_folder(cwd, Some(home.clone()), Some(project.0.join("docs"))).is_err();
    assert!(refused(&home), "the home folder");
    assert!(refused(&project.0), "a folder that holds it");
    assert!(refused(&project.0.join("docs")), "Coven's folder");
    assert!(!refused(&home.join("app")), "a project in the home folder");
    // Coven's reader opens nothing in these, so the mission could only fail.
    let keys = home.join(".claude/projects");
    fs::create_dir_all(&keys).unwrap();
    assert!(refused(&keys), "a folder that holds credentials");
}

// ---------------------------------------------------------------------------
// Which mission an answer is about

#[test]
fn a_mission_sent_before_the_upgrade_keeps_its_own_format() {
    // Sent on Coven 0.5.2, read by 0.5.3 from the same store.
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:older", "053.get");
    let coven = Replay::new(&["053.get", "053.cancel"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let view = view_in(read(&missions, &run, &id, at(NOW), &no_pause).unwrap());
    assert_eq!(view.envelope_id, "r0-read.1");
    assert_eq!(view.scopes, None);
    assert_eq!(view.statement, "Sent before the upgrade");
    let settled = cancel(&missions, &run, &id, &no_pause).unwrap();
    assert!(
        matches!(&settled, MissionAnswer::Settled { mission } if mission.envelope_id == "r0-read.1")
    );
}

#[test]
fn a_view_shows_exactly_the_scopes_coven_recorded() {
    let view = parse_view(&recorded_view("get.valid"), "wren").unwrap();
    assert_eq!(view.envelope_id, "r0-read.2");
    assert_eq!(
        view.scopes,
        Some(vec![scope("README.md", false), scope("src/app", true)])
    );
    assert_eq!(
        parse_view(&recorded_view("get.no-scopes"), "wren")
            .unwrap()
            .scopes,
        None
    );
    // A view that grants more than reading the project is not shown as if it
    // didn't.
    for (field, value) in [
        ("access", "write"),
        ("root", "workspace"),
        ("kind", "network"),
    ] {
        let mut wider = recorded_view("get.valid");
        wider["scopes"][0][field] = json!(value);
        assert!(parse_view(&wider, "wren").is_err(), "{field}");
    }
    let mut empty = recorded_view("get.valid");
    empty["scopes"] = json!([]);
    assert!(parse_view(&empty, "wren").is_err());
}

#[test]
fn an_answer_about_another_project_format_or_list_is_dropped() {
    let project = Project::new();
    let edits: [(&str, Edit); 5] = [
        ("project", |view| {
            view["project"]["cwd"] = json!("/elsewhere")
        }),
        ("format", |view| view["envelope"]["id"] = json!("r0-read.1")),
        (
            "wider",
            |view| view["scopes"][0] = json!({ "kind": "filesystem", "root": "project", "path": "src/app", "access": "read", "recursive": true }),
        ),
        ("extra", |view| {
            let first = view["scopes"][0].clone();
            view["scopes"].as_array_mut().unwrap().push(first);
        }),
        ("none", |view| {
            view.as_object_mut().unwrap().remove("scopes");
        }),
    ];
    let sent = |edit: Option<Edit>| {
        let missions = Missions::default();
        let run = |args: &[&str], input: Option<&[u8]>| {
            let payload: Value = serde_json::from_slice(input.unwrap()).unwrap();
            let mut printed = recorded("submit.valid")["stdout"].clone();
            let id = mission_id_for(args[5]);
            printed["adoptionKey"] = json!(args[5]);
            printed["result"]["missionId"] = json!(id);
            let view = &mut printed["result"]["mission"];
            view["missionId"] = json!(id);
            view["project"] = payload["project"].clone();
            view["scopes"] = payload["scopes"].clone();
            if let Some(edit) = edit {
                edit(view);
            }
            Ok(CliOutput {
                code: Some(0),
                stdout: printed.to_string().into_bytes(),
                stderr: String::new(),
            })
        };
        submit(
            &missions,
            &run,
            &mission(&project.0, vec![scope("README.md", false)]),
            at(NOW),
            &no_pause,
        )
        .unwrap()
    };
    assert!(matches!(sent(None), MissionAnswer::View { .. }));
    for (name, edit) in edits {
        assert!(
            matches!(sent(Some(edit)), MissionAnswer::Mismatch { .. }),
            "{name}"
        );
    }
}

// ---------------------------------------------------------------------------
// Duplicate submits and lost answers

#[test]
fn a_lost_answer_is_asked_for_again_and_never_settled_by_a_refusal() {
    let project = Project::new();
    let missions = Missions::default();
    let coven = Replay::new(&["no answer", "submit.replay.changed-scopes"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let sent = mission(&project.0, vec![scope("README.md", false)]);
    let answer = submit(&missions, &run, &sent, at(NOW), &no_pause).unwrap();
    assert!(matches!(answer, MissionAnswer::Mismatch { .. }));
    let calls = coven.calls.borrow();
    assert_eq!(calls[0], calls[1], "the same key and the same body");
    assert_eq!(missions.list("wren").unwrap().len(), 1, "the record stays");
}

#[test]
fn a_second_mission_is_refused_while_coven_holds_the_first() {
    let project = Project::new();
    let missions = Missions::default();
    let held = kept(&missions, "chat-mission:held", "live.after-cancel");
    let coven = Replay::new(&["live.concurrency"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let sent = mission(&project.0, vec![scope("README.md", false)]);
    let answer = submit(&missions, &run, &sent, at(NOW), &no_pause).unwrap();
    assert!(
        matches!(answer, MissionAnswer::Refused { ref code, .. } if code == "CONCURRENCY_LIMIT")
    );
    let left = missions.list("wren").unwrap();
    assert_eq!((left.len(), &left[0].mission_id), (1, &held));
}

#[test]
fn a_changed_or_withdrawn_familiar_is_refused_with_nothing_recorded() {
    let project = Project::new();
    for (case, current) in [
        ("submit.stale-revision", true),
        ("revoke.submit-withdrawn", false),
    ] {
        let missions = Missions::default();
        let coven = Replay::new(&[case]);
        let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
        let sent = mission(&project.0, vec![scope("README.md", false)]);
        let MissionAnswer::Refused {
            code,
            current_revision_id,
            ..
        } = submit(&missions, &run, &sent, at(NOW), &no_pause).unwrap()
        else {
            panic!("{case} must be refused");
        };
        assert_eq!(code, "REVISION_CONFLICT", "{case}");
        // Only a newer version names one; a withdrawn familiar has none.
        assert_eq!(current_revision_id.is_some(), current, "{case}");
        assert!(missions.list("wren").unwrap().is_empty(), "{case}");
    }
}

// ---------------------------------------------------------------------------
// Readiness

fn unavailable(cases: &[&'static str], here: bool) -> (&'static str, String) {
    let coven = Replay::new(cases);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    match prepare(&run, here, &|| Claude::Missing, "wren").unwrap() {
        MissionPreparation::Unavailable { reason, detail } => (reason, detail),
        ready => panic!("expected unavailable, got {ready:?}"),
    }
}

#[test]
fn chat_says_what_stops_a_mission_before_one_is_written() {
    assert_eq!(
        unavailable(&["version", "envelopes"], false).0,
        "unsupported-computer"
    );
    assert_eq!(
        unavailable(&["version", "envelopes", "key.missing"], true).0,
        "missing-key"
    );
    let (reason, detail) = unavailable(&["version", "envelopes", "key.unreadable"], true);
    assert_eq!(reason, "key-unreadable");
    assert!(detail.contains("only this user can read"));
}

#[test]
fn the_claude_version_is_reported_and_never_decides() {
    for (line, version) in [
        ("2.1.348 (Claude Code)\n", Some("2.1.348")),
        ("2.1.305 (Claude Code)", Some("2.1.305")),
        ("", None),
        ("error: no", None),
        ("2.1.3$(x) (Claude Code)", None),
    ] {
        assert_eq!(
            claude_version(line.as_bytes()).as_deref(),
            version,
            "{line:?}"
        );
    }
}

#[test]
fn the_claude_version_belongs_to_the_coven_chat_installs() {
    // Moving the Coven pin means reading which Claude Code, computer and
    // descriptor that release runs missions with, then updating these.
    assert_eq!(crate::coven_install::COVEN_VERSION, "0.5.3");
    assert_eq!(CLAUDE_VERSION, "2.1.305");
    assert_eq!(
        claude_install(false),
        "curl -fsSL https://claude.ai/install.sh | bash -s 2.1.305"
    );
    let offered = &recorded("envelopes")["stdout"]["envelopes"];
    assert_eq!(offered.as_array().unwrap().len(), 1);
    assert_eq!(offered[0]["id"], ENVELOPE_ID);
}

// ---------------------------------------------------------------------------
// A mission Coven holds open

#[test]
fn a_held_mission_is_asked_about_less_often_and_never_dropped() {
    assert_eq!(next_read(false, 1000), WATCH_INTERVAL);
    assert_eq!(next_read(true, 0), WATCH_INTERVAL);
    let waits: Vec<u64> = (0..40)
        .map(|unchanged| next_read(true, unchanged).as_secs())
        .collect();
    assert!(waits.windows(2).all(|pair| pair[0] <= pair[1]));
    assert_eq!(waits.last(), Some(&30));
}

#[test]
fn held_missions_leave_room_to_follow_new_ones() {
    let missions = Missions::default();
    for index in 0..6 {
        let held = missions
            .start_watch(&format!("mission-{index:032x}"))
            .unwrap();
        held.held.store(true, Ordering::SeqCst);
    }
    for index in 6..10 {
        missions
            .start_watch(&format!("mission-{index:032x}"))
            .unwrap();
    }
    assert!(missions
        .start_watch(&format!("mission-{:032x}", 10))
        .is_err());
}

#[test]
fn a_watch_marks_the_mission_held_and_keeps_following() {
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:watch", "restart.before");
    let coven = Replay::new(&["restart.before", "restart.after"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let open = Watch::default();
    let seen = RefCell::new(Vec::new());
    watch(&missions, &run, &id, &open, &|answer| {
        let view = view_in(answer);
        seen.borrow_mut()
            .push((view.state.clone(), open.held.load(Ordering::SeqCst)));
        if view.state == "reconciling" {
            open.stop.store(true, Ordering::SeqCst);
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(
        *seen.borrow(),
        [
            ("running".to_owned(), false),
            ("reconciling".to_owned(), true)
        ]
    );
    assert_eq!(missions.record(&id).unwrap().phase, Phase::Committed);
}

#[test]
fn a_watch_outlives_a_daemon_restart_and_shows_what_became_of_the_run() {
    // Found in the real app: the watch ended on the first failed read, so the
    // card said "Running" long after Coven knew better.
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:watch-restart", "restart.before");
    let coven = Replay::new(&[
        "restart.before",
        "restart.daemon-down.get",
        "restart.daemon-down.get",
        "restart.after",
    ]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let open = Watch::default();
    let seen = RefCell::new(Vec::new());
    watch(&missions, &run, &id, &open, &|answer| {
        seen.borrow_mut().push(match &answer {
            MissionAnswer::View { mission } => mission.state.clone(),
            MissionAnswer::Unreachable {
                mission_id,
                message,
            } => {
                assert_eq!(mission_id, &id);
                assert!(message.contains("no running Coven daemon"), "{message}");
                "unreachable".into()
            }
            other => panic!("unexpected {other:?}"),
        });
        if seen.borrow().len() == 3 {
            open.stop.store(true, Ordering::SeqCst);
        }
        Ok(())
    })
    .unwrap();
    // Said once, however many reads fail.
    assert_eq!(*seen.borrow(), ["running", "unreachable", "reconciling"]);
    assert!(coven.done());
    assert_eq!(missions.record(&id).unwrap().phase, Phase::Committed);
}

#[test]
fn a_watch_of_a_mission_chat_forgot_ends() {
    let missions = Missions::default();
    let coven = Replay::new(&[]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let id = mission_id_for("chat-mission:forgotten");
    assert!(watch(&missions, &run, &id, &Watch::default(), &|_| Ok(())).is_err());
}

#[test]
fn a_mission_already_seen_held_never_waits_for_a_place() {
    // Opening the tab reads each saved mission, then follows it.
    let missions = Missions::default();
    let id = kept(&missions, "chat-mission:held-place", "restart.after");
    let coven = Replay::new(&["restart.after"]);
    let run = |args: &[&str], input: Option<&[u8]>| coven.run(args, input);
    let view = view_in(read(&missions, &run, &id, at(NOW), &no_pause).unwrap());
    assert_eq!(view.state, "reconciling");
    let _running: Vec<_> = (0..WATCH_LIMIT)
        .map(|index| {
            missions
                .start_watch(&format!("mission-{index:032x}"))
                .unwrap()
        })
        .collect();
    assert!(missions
        .start_watch(&format!("mission-{:032x}", 10))
        .is_err());
    assert!(missions.start_watch(&id).is_ok());
}
