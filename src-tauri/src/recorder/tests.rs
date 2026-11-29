use super::*;
use std::collections::BTreeMap;

use crate::claude::launch::{LaunchKind, LaunchRequest};
use crate::claude::live::{LiveSession, SessionState, StateSource};

const PROMPT: &str = "SENTINEL-PROMPT-7f3a";
const SYSTEM_PROMPT: &str = "SENTINEL-SYSTEM-PROMPT-91bc";
const ENV_VALUE: &str = "SENTINEL-ENV-VALUE-c0de";
const TERMINAL: &str = "SENTINEL-TERMINAL-OUTPUT-55aa";
const FILE_CONTENT: &str = "SENTINEL-FILE-CONTENT-e1e1";
const SENTINELS: [&str; 5] = [PROMPT, SYSTEM_PROMPT, ENV_VALUE, TERMINAL, FILE_CONTENT];

/// 2026-11-26T12:00:00.000Z
const NOON: i64 = 1_795_694_400_000;

fn live(state: SessionState) -> LiveSession {
    LiveSession {
        state,
        source: StateSource::Poll,
        pid: Some(1),
        kind: None,
        name: Some("ide-1234".into()),
        project_id: Some("ide".into()),
        cwd: "/x".into(),
        started_at: None,
        attention_since: None,
        last_line: Some(TERMINAL.into()),
        detail: Some(FILE_CONTENT.into()),
        status_text: Some(TERMINAL.into()),
    }
}

fn agent_run() -> crate::agents::AgentRun {
    let mut spec = crate::pty::SpawnSpec::new("kimi", vec!["--system".into(), SYSTEM_PROMPT.into(), PROMPT.into()], "/x");
    spec.env.push(("API_KEY".into(), ENV_VALUE.into()));
    crate::agents::AgentRun {
        id: "a1".into(),
        project_id: "ide".into(),
        agent: "kimi".into(),
        name: "kimi-1234".into(),
        started_at: 0,
        exited: Some(3),
        attention: false,
        position: None,
        spec,
    }
}

/// One of every event, each built from inputs holding the sentinels where they could leak.
fn every_event() -> Vec<RecEvent> {
    let request = LaunchRequest {
        project_id: "ide".into(),
        session_id: "s1".into(),
        name: "ide-1234".into(),
        model: Some("opus".into()),
        permission_mode: Some("plan".into()),
        prompt: Some(PROMPT.into()),
        ..LaunchRequest::default()
    };
    let before: BTreeMap<String, LiveSession> = [("s1".to_string(), live(SessionState::Busy))].into();
    let after: BTreeMap<String, LiveSession> = [("s1".to_string(), live(SessionState::Idle))].into();
    let entry = crate::claude::live_edges::EdgeLive {
        state: crate::claude::live_edges::EdgeState::Failed,
        detail: Some(TERMINAL.into()),
        edge_id: "e1".into(),
        session_id: "s1".into(),
        path: Some("/x".into()),
    };
    let edge = || EdgeInfo { id: Some("e1".into()), kind: Some("context".into()), result: "added".into() };
    let mut events = vec![
        RecEvent::AppStart { version: "0.2.0".into() },
        RecEvent::AppStop,
        RecEvent::RecorderOn,
        RecEvent::RecorderOff,
        RecEvent::session_start(&LaunchKind::New, &request, "s1", "ide", "ide-1234", Some("main"), Some("wt"), None),
        RecEvent::session_start(&LaunchKind::Resume { id: "t1".into() }, &request, "s1", "ide", "ide-1234", None, None, Some("s1")),
        RecEvent::session_start(&LaunchKind::Fork { from: "t1".into() }, &request, "s2", "ide", "ide-1234-fork", None, None, Some("s1")),
        RecEvent::session_end(true, "s1", Some(&live(SessionState::Busy)), None),
        RecEvent::session_clear("s1", "s1b", Some("ide")),
        RecEvent::session_end(false, "s1", Some(&live(SessionState::Busy)), Some(0)),
        RecEvent::agent(AgentOp::Start, &agent_run()),
        RecEvent::agent(AgentOp::Stop, &agent_run()),
        RecEvent::agent(AgentOp::Exit, &agent_run()),
    ];
    events.extend(live_changes(&before, &after, Cause::Poll));
    events.extend([
        RecEvent::HookRefused { reason: "unauthorized".into() },
        RecEvent::McpRefused { reason: crate::claude::hooks::UNKNOWN_TOKEN.into() },
        RecEvent::EdgeAdd(edge()),
        RecEvent::EdgeRemove(edge()),
        RecEvent::EdgeLabel(edge()),
        RecEvent::edge_inject("e1", &entry),
        RecEvent::GroupChange { op: "create".into(), group_id: Some("g1".into()), project_id: Some("ide".into()) },
        RecEvent::BannerShown { id: "settings.parse".into(), text: "settings.json:3:12 expected value".into() },
        RecEvent::BannerCleared { id: "settings.parse".into(), text: "settings.json:3:12 expected value".into() },
        RecEvent::Notice { text: "Added 1 project".into() },
        RecEvent::IpcError { command: "session_launch".into(), message: "unknown project".into() },
        RecEvent::FrontendError { message: "TypeError: x is undefined".into(), stack: Some("at f (a.js:1)".into()) },
        RecEvent::Dropped { count: 3 },
    ]);
    events
}

/// Every variant, so a new one cannot be added without a place in [`every_event`].
fn variant_index(event: &RecEvent) -> usize {
    match event {
        RecEvent::AppStart { .. } => 0,
        RecEvent::AppStop => 1,
        RecEvent::RecorderOn => 2,
        RecEvent::RecorderOff => 3,
        RecEvent::SessionLaunch(_) => 4,
        RecEvent::SessionResume(_) => 5,
        RecEvent::SessionFork(_) => 6,
        RecEvent::SessionStop(_) => 7,
        RecEvent::SessionClear(_) => 8,
        RecEvent::SessionExit(_) => 9,
        RecEvent::AgentStart(_) => 10,
        RecEvent::AgentStop(_) => 11,
        RecEvent::AgentExit(_) => 12,
        RecEvent::LiveState { .. } => 13,
        RecEvent::HookRefused { .. } => 14,
        RecEvent::McpRefused { .. } => 15,
        RecEvent::EdgeAdd(_) => 16,
        RecEvent::EdgeRemove(_) => 17,
        RecEvent::EdgeLabel(_) => 18,
        RecEvent::EdgeInject(_) => 19,
        RecEvent::GroupChange { .. } => 20,
        RecEvent::BannerShown { .. } => 21,
        RecEvent::BannerCleared { .. } => 22,
        RecEvent::Notice { .. } => 23,
        RecEvent::IpcError { .. } => 24,
        RecEvent::FrontendError { .. } => 25,
        RecEvent::Dropped { .. } => 26,
    }
}

#[test]
fn no_serialised_line_holds_a_prompt_env_value_terminal_output_or_file_contents() {
    let events = every_event();
    let mut seen: Vec<usize> = events.iter().map(variant_index).collect();
    seen.sort();
    seen.dedup();
    assert_eq!(seen, (0..27).collect::<Vec<_>>(), "every kind is built");
    for event in &events {
        let text = line(NOON, event);
        for sentinel in SENTINELS {
            assert!(!text.contains(sentinel), "{sentinel} leaked into {text}");
        }
    }
}

#[test]
fn a_line_is_t_then_kind_then_the_fields() {
    let text = line(NOON + 7, &RecEvent::LiveState { id: "s1".into(), from: Some("busy".into()), to: "idle".into(), cause: Cause::Hook });
    assert_eq!(text, r#"{"t":"2026-11-26T12:00:00.007Z","kind":"live_state","id":"s1","from":"busy","to":"idle","cause":"hook"}"#);
    assert_eq!(line(NOON, &RecEvent::AppStop), r#"{"t":"2026-11-26T12:00:00.000Z","kind":"app_stop"}"#);
    let launch = RecEvent::session_start(&LaunchKind::New, &LaunchRequest { model: Some("opus".into()), ..Default::default() }, "s1", "ide", "n", None, None, None);
    assert_eq!(
        line(NOON, &launch),
        r#"{"t":"2026-11-26T12:00:00.000Z","kind":"session_launch","id":"s1","project_id":"ide","name":"n","agent":"claude","model":"opus"}"#
    );
    assert_eq!(RecEvent::Dropped { count: 1 }.kind(), "dropped");
}

#[test]
fn only_the_frontend_kinds_parse_as_frontend_events() {
    let notice: RecEvent = serde_json::from_value(serde_json::json!({ "kind": "notice", "text": "hi" })).unwrap();
    assert!(notice.is_frontend());
    let error: RecEvent = serde_json::from_value(serde_json::json!({ "kind": "frontend_error", "message": "boom" })).unwrap();
    assert_eq!(error, RecEvent::FrontendError { message: "boom".into(), stack: None });
    let on: RecEvent = serde_json::from_value(serde_json::json!({ "kind": "recorder_on" })).unwrap();
    assert!(!on.is_frontend());
    assert_eq!(FRONTEND_KINDS.len(), 5);
    for kind in FRONTEND_KINDS {
        assert!(every_event().iter().any(|e| e.kind() == kind && e.is_frontend()), "{kind}");
    }
}

#[test]
fn live_changes_report_each_changed_id_and_new_ones_from_null() {
    let before: BTreeMap<String, LiveSession> = [("a".to_string(), live(SessionState::Busy)), ("b".to_string(), live(SessionState::Idle))].into();
    let after: BTreeMap<String, LiveSession> = [
        ("a".to_string(), live(SessionState::Busy)),
        ("b".to_string(), live(SessionState::Other { raw: "compacting".into() })),
        ("c".to_string(), live(SessionState::Starting)),
    ]
    .into();
    assert_eq!(
        live_changes(&before, &after, Cause::Poll),
        vec![
            RecEvent::LiveState { id: "b".into(), from: Some("idle".into()), to: "compacting".into(), cause: Cause::Poll },
            RecEvent::LiveState { id: "c".into(), from: None, to: "starting".into(), cause: Cause::Poll },
        ]
    );
}

#[test]
fn dates_are_utc_and_round_trip() {
    assert_eq!(date_of(NOON), "2026-11-26");
    assert_eq!(date_of(NOON + 12 * 3_600_000), "2026-11-27");
    assert_eq!(day_of("2026-11-26"), Some(NOON.div_euclid(DAY_MS)));
    assert_eq!(day_of("2026-11-26x"), None);
    assert_eq!(day_of("notes"), None);
}

fn read_lines(dir: &Path) -> Vec<Value> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    files
        .iter()
        .flat_map(|p| std::fs::read_to_string(p).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect::<Vec<Value>>())
        .collect()
}

#[test]
fn a_full_channel_drops_and_counts_then_one_dropped_line_follows_the_drain() {
    let dir = tempfile::tempdir().unwrap();
    let (recorder, rx) = Recorder::with_channel(2);
    for i in 0..5 {
        recorder.record_at(NOON + i, &RecEvent::Notice { text: format!("n{i}") });
    }
    assert_eq!(recorder.dropped(), 3, "two queued, three dropped; record never blocked");
    // Off: the sender goes, the writer drains and ends.
    *lock(&recorder.inner.tx) = None;
    write_loop(rx, dir.path(), &recorder.inner).unwrap();
    let lines = read_lines(dir.path());
    let kinds: Vec<&str> = lines.iter().map(|l| l["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["notice", "notice", "dropped"]);
    assert_eq!(lines[0]["text"], "n0");
    assert_eq!(lines[1]["text"], "n1");
    assert_eq!(lines[2]["count"], 3);
    assert_eq!(recorder.dropped(), 0);
}

#[test]
fn lines_go_to_the_file_of_their_utc_date() {
    let dir = tempfile::tempdir().unwrap();
    let (recorder, rx) = Recorder::with_channel(8);
    recorder.record_at(NOON, &RecEvent::RecorderOn);
    recorder.record_at(NOON + 12 * 3_600_000, &RecEvent::AppStop);
    *lock(&recorder.inner.tx) = None;
    write_loop(rx, dir.path(), &recorder.inner).unwrap();
    assert!(std::fs::read_to_string(dir.path().join("2026-11-26.jsonl")).unwrap().contains("recorder_on"));
    assert!(std::fs::read_to_string(dir.path().join("2026-11-27.jsonl")).unwrap().contains("app_stop"));
}

#[test]
fn nothing_is_written_while_off() {
    let recorder = Recorder::default();
    recorder.record(&RecEvent::RecorderOn);
    assert!(!recorder.is_on());
    assert_eq!(recorder.dropped(), 0);
}

#[test]
fn start_writes_until_stop_and_a_second_start_is_a_no_op() {
    let base = tempfile::tempdir().unwrap();
    let dir = base.path().join("recordings");
    let recorder = Recorder::default();
    recorder.start(&dir, 16, 7, 200, Box::new(|_| panic!("no failure"))).unwrap();
    let generation = recorder.generation();
    recorder.start(&dir, 16, 7, 200, Box::new(|_| {})).unwrap();
    assert_eq!(recorder.generation(), generation, "already on");
    assert!(recorder.is_on());
    recorder.record(&RecEvent::RecorderOn);
    recorder.stop(true);
    assert!(!recorder.is_on());
    recorder.record(&RecEvent::RecorderOff);
    let lines = read_lines(&dir);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["kind"], "recorder_on");
}

#[test]
fn a_write_failure_turns_the_recorder_off_with_one_reason() {
    let base = tempfile::tempdir().unwrap();
    let dir = base.path().join("recordings");
    let recorder = Recorder::default();
    let (tx, rx) = std::sync::mpsc::channel();
    recorder.start(&dir, 16, 7, 200, Box::new(move |reason| tx.send(reason).unwrap())).unwrap();
    // Today's file cannot be opened: a folder stands in its place.
    std::fs::create_dir(dir.join(format!("{}.jsonl", date_of(crate::claude::live::now_ms())))).unwrap();
    recorder.record(&RecEvent::RecorderOn);
    let reason = rx.recv_timeout(Duration::from_secs(10)).expect("the failure is reported");
    assert!(reason.starts_with("cannot open"), "{reason}");
    assert!(rx.recv_timeout(Duration::from_millis(200)).is_err(), "once");
    assert!(!recorder.is_on());
    assert_eq!(recorder.failed().as_deref(), Some(reason.as_str()));
    recorder.clear_failed();
    assert_eq!(recorder.failed(), None);
}

fn day_name(day_offset: i64) -> String {
    date_of(NOON + day_offset * DAY_MS)
}

#[test]
fn retention_deletes_the_oldest_days_past_keep_days_and_keeps_today_and_other_files() {
    let dir = tempfile::tempdir().unwrap();
    for offset in -9..=0 {
        std::fs::write(dir.path().join(format!("{}.jsonl", day_name(offset))), "{}\n").unwrap();
    }
    std::fs::write(dir.path().join("notes.txt"), "keep").unwrap();
    std::fs::write(dir.path().join("readme.jsonl"), "keep").unwrap();
    std::fs::create_dir(dir.path().join(format!("{}.jsonl.d", day_name(-20)))).unwrap();
    let nested = dir.path().join("2020-01-01");
    std::fs::create_dir(&nested).unwrap();
    std::fs::write(nested.join("2020-01-01.jsonl"), "{}").unwrap();

    let deleted = retain(dir.path(), 7, 200, NOON).unwrap();
    let names: Vec<String> = deleted.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
    assert_eq!(names, [-9, -8, -7].map(|o| format!("{}.jsonl", day_name(o))), "the three oldest, oldest first");
    for offset in -6..=0 {
        assert!(dir.path().join(format!("{}.jsonl", day_name(offset))).exists());
    }
    assert!(dir.path().join("notes.txt").exists());
    assert!(dir.path().join("readme.jsonl").exists());
    assert!(nested.join("2020-01-01.jsonl").exists(), "only files directly inside");
}

#[test]
fn retention_trims_by_size_oldest_first_but_never_today() {
    let dir = tempfile::tempdir().unwrap();
    let mb = vec![b'x'; 1024 * 1024];
    for offset in -2..=0 {
        let mut text = mb.clone();
        text.extend_from_slice(&mb[..(512 * 1024)]);
        std::fs::write(dir.path().join(format!("{}.jsonl", day_name(offset))), text).unwrap();
    }
    // 4.5 MB in all; a 2 MB cap deletes both older days but keeps today even though it is over.
    let deleted = retain(dir.path(), 90, 2, NOON).unwrap();
    assert_eq!(deleted.len(), 2);
    assert!(dir.path().join(format!("{}.jsonl", day_name(0))).exists());
    assert_eq!(retain(dir.path(), 1, 2, NOON).unwrap(), Vec::<PathBuf>::new(), "today is never deleted");
    assert!(retain(&dir.path().join("missing"), 7, 200, NOON).unwrap().is_empty());
}

#[test]
fn the_window_keeps_its_lines_in_order_with_home_paths_as_tilde() {
    let dir = tempfile::tempdir().unwrap();
    let home = if cfg!(windows) { r"C:\Users\op" } else { "/home/op" };
    let sep = std::path::MAIN_SEPARATOR;
    let entries: Vec<(i64, String)> = vec![
        (NOON - DAY_MS, "yesterday".into()),
        (NOON - 1, "before".into()),
        (NOON, "first".into()),
        (NOON + 10, format!("in {home}{sep}x")),
    ];
    let mut day1 = String::new();
    for (ms, text) in entries {
        day1.push_str(&line(ms, &RecEvent::Notice { text }));
        day1.push('\n');
    }
    // A line of yesterday's in today's file is still filtered by its own `t`.
    std::fs::write(dir.path().join(format!("{}.jsonl", day_name(0))), &day1).unwrap();
    std::fs::write(dir.path().join(format!("{}.jsonl", day_name(1))), format!("{}\nnot json\n", line(NOON + DAY_MS, &RecEvent::AppStop))).unwrap();
    let lines = window_lines(dir.path(), NOON, NOON + DAY_MS, Some(home)).unwrap();
    let texts: Vec<Value> = lines.iter().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(texts.len(), 3, "{lines:?}");
    assert_eq!(texts[0]["text"], "first");
    assert_eq!(texts[1]["text"], format!("in ~{sep}x"));
    assert_eq!(texts[2]["kind"], "app_stop");
    assert!(lines[0].starts_with(r#"{"t":"#), "the key order is kept");
}

#[test]
fn tilde_covers_both_slash_styles() {
    let mut v = serde_json::json!({ "a": [r"C:\Users\op\x", "C:/Users/op/y", "other"], "b": 1 });
    tilde_value(&mut v, Some(r"C:\Users\op"));
    assert_eq!(v, serde_json::json!({ "a": [r"~\x", "~/y", "other"], "b": 1 }));
}

#[test]
fn tilde_leaves_a_sibling_folder_with_the_same_prefix_alone() {
    let mut v = serde_json::json!([r"C:\Users\operator\x", r"C:\Users\op", r"C:\Users\op\x", r#"in "C:\Users\op" here"#, "C:/Users/op.old/y", "C:/Users/op_2", "C:/Users/op/z"]);
    tilde_value(&mut v, Some(r"C:\Users\op"));
    assert_eq!(v, serde_json::json!([r"C:\Users\operator\x", "~", r"~\x", r#"in "~" here"#, "C:/Users/op.old/y", "C:/Users/op_2", "~/z"]));
    let mut v = serde_json::json!(["/home/opal/a", "/home/op/a /home/op"]);
    tilde_value(&mut v, Some("/home/op"));
    assert_eq!(v, serde_json::json!(["/home/opal/a", "~/a ~"]));
}

#[test]
fn tilde_ignores_case_on_windows_only() {
    let mut v = serde_json::json!([r"c:\users\OP\x", "c:/USERS/op/y"]);
    tilde_value(&mut v, Some(r"C:\Users\op"));
    if cfg!(windows) {
        assert_eq!(v, serde_json::json!([r"~\x", "~/y"]));
    } else {
        assert_eq!(v, serde_json::json!([r"c:\users\OP\x", "c:/USERS/op/y"]));
    }
}

#[test]
fn a_day_file_with_invalid_utf8_still_exports_its_good_lines() {
    let dir = tempfile::tempdir().unwrap();
    let mut bytes = format!("{}\n", line(NOON, &RecEvent::AppStop)).into_bytes();
    bytes.extend_from_slice(b"{\"t\":\"2026-11-26T12:00:00.001Z\",\"kind\":\"notice\",\"text\":\"\xff\xfe");
    std::fs::write(dir.path().join(format!("{}.jsonl", day_name(0))), bytes).unwrap();
    let lines = window_lines(dir.path(), NOON, NOON + 1000, None).unwrap();
    assert_eq!(lines, vec![line(NOON, &RecEvent::AppStop)]);
}

#[test]
fn a_failed_export_leaves_no_file_behind() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(format!("{}.jsonl", day_name(0))), format!("{}\n", line(NOON, &RecEvent::AppStop))).unwrap();
    // A folder in place of the file: creating it fails, nothing is left.
    let blocked = dir.path().join("blocked.zip");
    std::fs::create_dir(&blocked).unwrap();
    assert!(export(dir.path(), &blocked, NOON, NOON + 1, &Settings::default(), None, "0.2.0").is_err());
    assert!(blocked.is_dir(), "a folder the operator had is never removed");
}

#[test]
fn a_stale_writers_failure_is_not_reported_after_a_restart() {
    let base = tempfile::tempdir().unwrap();
    let dir = base.path().join("recordings");
    let recorder = Recorder::default();
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let first = tx.clone();
    recorder.start(&dir, 16, 7, 200, Box::new(move |r| first.send(format!("first: {r}")).unwrap())).unwrap();
    recorder.stop(false);
    recorder.start(&dir, 16, 7, 200, Box::new(move |r| tx.send(format!("second: {r}")).unwrap())).unwrap();
    recorder.record(&RecEvent::RecorderOn);
    recorder.stop(true);
    assert!(rx.recv_timeout(Duration::from_millis(200)).is_err(), "no failure at all");
    assert_eq!(read_lines(&dir).len(), 1, "one writer wrote the one line");
}

#[test]
fn edge_inject_on_a_side_key_is_cooperate() {
    let entry = crate::claude::live_edges::EdgeLive {
        state: crate::claude::live_edges::EdgeState::Notified,
        detail: None,
        edge_id: "e1".into(),
        session_id: "s1".into(),
        path: None,
    };
    assert_eq!(
        RecEvent::edge_inject("e1#s1", &entry),
        RecEvent::EdgeInject(EdgeInfo { id: Some("e1".into()), kind: Some("cooperate".into()), result: "notified".into() })
    );
    assert_eq!(RecEvent::edge_inject("e1", &entry), RecEvent::EdgeInject(EdgeInfo { id: Some("e1".into()), kind: Some("context".into()), result: "notified".into() }));
    let text = line(NOON, &RecEvent::edge_inject("e1#s1", &entry));
    assert_eq!(text, r#"{"t":"2026-11-26T12:00:00.000Z","kind":"edge_inject","id":"e1","edge_kind":"cooperate","result":"notified"}"#);
}

#[test]
fn the_readme_shows_agent_env_values_as_ellipsis_and_home_as_tilde() {
    let mut settings = Settings { worktrees_root: Some("/home/op/wt".into()), ..Settings::default() };
    settings.agents.push(crate::settings::AgentSetting {
        name: "kimi".into(),
        command: "/home/op/bin/kimi".into(),
        args: vec![],
        env: [("API_KEY".to_string(), ENV_VALUE.to_string())].into(),
    });
    let text = readme("0.2.0", NOON, NOON + 1, &settings, Some("/home/op"));
    assert!(!text.contains(ENV_VALUE));
    assert!(text.contains(r#""API_KEY": "…""#), "{text}");
    assert!(text.contains(r#""worktrees_root": "~/wt""#), "{text}");
    assert!(text.contains(r#""command": "~/bin/kimi""#));
    assert!(!text.contains("/home/op"));
    assert!(text.contains("App version: 0.2.0"));
    assert!(text.contains(std::env::consts::OS));
}

#[test]
fn export_writes_one_zip_with_the_lines_and_the_readme() {
    use std::io::Read;
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join(format!("{}.jsonl", day_name(0))),
        format!("{}\n{}\n", line(NOON - 1, &RecEvent::RecorderOn), line(NOON, &RecEvent::Notice { text: "/home/op/a".into() })),
    )
    .unwrap();
    let out = dir.path().join("out.zip");
    assert_eq!(export(dir.path(), &out, NOON, NOON + 1000, &Settings::default(), Some("/home/op"), "0.2.0").unwrap(), 1);
    let mut zip = zip::ZipArchive::new(File::open(&out).unwrap()).unwrap();
    let names: Vec<String> = zip.file_names().map(str::to_string).collect();
    assert_eq!(names.len(), 2);
    assert!(names.contains(&"recording.jsonl".to_string()) && names.contains(&"README.txt".to_string()));
    let mut text = String::new();
    zip.by_name("recording.jsonl").unwrap().read_to_string(&mut text).unwrap();
    assert_eq!(text, format!("{}\n", line(NOON, &RecEvent::Notice { text: "~/a".into() })));
    let mut readme = String::new();
    zip.by_name("README.txt").unwrap().read_to_string(&mut readme).unwrap();
    assert!(readme.contains("Settings:"));
}
