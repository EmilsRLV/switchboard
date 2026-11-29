//! Persistence of `settings.json`: the settings schema's validation plus thin wrappers over
//! [`crate::persist`] (tolerant parsing with line/column errors, atomic writes, first-launch
//! creation) that name the settings file in their errors.

use std::path::Path;

use super::{AgentSetting, Banner, PollSettings, RECORDER_SCREENSHOTS, RecorderSettings, SCHEMA_VERSION, Settings};
use crate::persist;

pub use crate::persist::ParseError;

#[derive(Debug, thiserror::Error)]
pub enum LoadError {
    #[error(transparent)]
    Parse(#[from] ParseError),
    #[error("cannot read settings: {0}")]
    Read(std::io::Error),
    #[error("cannot write settings: {0}")]
    Write(std::io::Error),
}

impl From<persist::LoadError> for LoadError {
    fn from(err: persist::LoadError) -> Self {
        match err {
            persist::LoadError::Parse(err) => LoadError::Parse(err),
            persist::LoadError::Read(err) => LoadError::Read(err),
            persist::LoadError::Write(err) => LoadError::Write(err),
        }
    }
}

/// Outcome of [`load_or_init`]: whether the file was there or had to be created.
pub type Loaded = persist::Loaded<Settings>;

impl Loaded {
    pub fn into_settings(self) -> Settings {
        self.into_inner()
    }
}

/// Parse settings text. Missing keys take their defaults and unknown keys are ignored
/// (`#[serde(default)]`, no `deny_unknown_fields`); a leading BOM is tolerated.
pub fn parse(text: &str) -> Result<Settings, ParseError> {
    persist::parse_json(text)
}

/// Soft checks on a parsed file. Values that cannot work are replaced by their defaults and
/// reported; a newer schema version is reported but otherwise loaded as-is (tolerant schema).
pub fn validate(settings: &mut Settings) -> Vec<Banner> {
    let mut banners = Vec::new();
    if settings.version > SCHEMA_VERSION {
        banners.push(Banner::new(
            "settings.version",
            format!(
                "settings.json is version {}; this build understands {SCHEMA_VERSION}",
                settings.version
            ),
        ));
    }
    let defaults = PollSettings::default();
    let mut replaced = Vec::new();
    if settings.poll.agents_ms == 0 {
        settings.poll.agents_ms = defaults.agents_ms;
        replaced.push(format!("poll.agents_ms ({})", defaults.agents_ms));
    }
    if settings.poll.git_ms == 0 {
        settings.poll.git_ms = defaults.git_ms;
        replaced.push(format!("poll.git_ms ({})", defaults.git_ms));
    }
    if !replaced.is_empty() {
        banners.push(Banner::new(
            "settings.poll",
            format!("poll intervals must be above 0; using the default for {}", replaced.join(", ")),
        ));
    }
    if let Some(banner) = validate_agents(&mut settings.agents) {
        banners.push(banner);
    }
    if let Some(banner) = validate_recorder(&mut settings.recorder) {
        banners.push(banner);
    }
    banners
}

/// Story 12.4: clamp `interval_s` to at least 15, `keep_days` to 1–90 and `max_mb` to 20–2000,
/// and reset an unknown `screenshots` value to `off`. One banner (`settings.recorder`) names
/// every value changed; `None` when none was.
pub fn validate_recorder(recorder: &mut RecorderSettings) -> Option<Banner> {
    let mut changed = Vec::new();
    let mut clamp = |name: &str, value: &mut u64, min: u64, max: u64| {
        let clamped = (*value).clamp(min, max);
        if clamped != *value {
            changed.push(format!("{name} ({clamped})"));
            *value = clamped;
        }
    };
    clamp("interval_s", &mut recorder.interval_s, 15, u64::MAX);
    clamp("keep_days", &mut recorder.keep_days, 1, 90);
    clamp("max_mb", &mut recorder.max_mb, 20, 2000);
    if !RECORDER_SCREENSHOTS.contains(&recorder.screenshots.as_str()) {
        recorder.screenshots = RecorderSettings::default().screenshots;
        changed.push("screenshots (off)".to_string());
    }
    (!changed.is_empty()).then(|| Banner::new("settings.recorder", format!("settings.recorder out of range; using {}", changed.join(", "))))
}

/// Story 12.4: set only `recorder.enabled` in the settings file at `path`, keeping every other
/// key, value and the key order (`serde_json`'s `preserve_order`); a missing `recorder` object is
/// added (at the end). The only setting the app writes besides first-launch detection. A file
/// that is missing, unreadable or not a JSON object is an `Err` and nothing is written.
pub fn patch_recorder_enabled(path: &Path, enabled: bool) -> Result<(), String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) => return Err(format!("cannot read settings: {err}")),
    };
    let mut value: serde_json::Value = persist::parse_json(&text).map_err(|err| format!("settings.json:{err}"))?;
    let root = value.as_object_mut().ok_or_else(|| "settings.json is not a JSON object".to_string())?;
    let recorder = root
        .entry("recorder")
        .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
    if !recorder.is_object() {
        *recorder = serde_json::Value::Object(serde_json::Map::new());
    }
    recorder
        .as_object_mut()
        .expect("just made an object")
        .insert("enabled".to_string(), serde_json::Value::Bool(enabled));
    persist::write_atomic_json(path, &value).map_err(|err| format!("cannot write settings: {err}"))
}

/// The name Switchboard's own agent goes by: an entry may not take it.
pub const CLAUDE_AGENT: &str = "claude";

/// Story 12.2: drop the `agents` entries that cannot be offered, keeping the rest in order: a
/// blank name, a name already taken by an earlier entry, `claude`, a name starting with `-` or
/// holding a control character (it names the card and the terminal), an env name that is not
/// `[A-Za-z_][A-Za-z0-9_]*`, or an env name in [`crate::pty::PARENT_SESSION_VARS`]. Names are
/// trimmed. One banner (`settings.agents`) names every dropped entry and why; `None` when none was.
pub fn validate_agents(agents: &mut Vec<AgentSetting>) -> Option<Banner> {
    let mut kept: Vec<AgentSetting> = Vec::new();
    let mut dropped: Vec<String> = Vec::new();
    for (index, mut agent) in std::mem::take(agents).into_iter().enumerate() {
        agent.name = agent.name.trim().to_string();
        match agent_refusal(&agent, &kept) {
            Some(reason) => {
                let who = if agent.name.is_empty() { format!("entry {}", index + 1) } else { agent.name.clone() };
                dropped.push(format!("{who} ({reason})"));
            }
            None => kept.push(agent),
        }
    }
    *agents = kept;
    (!dropped.is_empty()).then(|| Banner::new("settings.agents", format!("settings.agents: dropped {}", dropped.join(", "))))
}

/// Why `agent` cannot be kept after `kept`; `None` when it can.
fn agent_refusal(agent: &AgentSetting, kept: &[AgentSetting]) -> Option<String> {
    let name = agent.name.as_str();
    if name.is_empty() {
        return Some("blank name".to_string());
    }
    if name.eq_ignore_ascii_case(CLAUDE_AGENT) {
        return Some("the name claude is Claude Code's".to_string());
    }
    if name.starts_with('-') || name.chars().any(char::is_control) {
        return Some("name must not start with - or hold control characters".to_string());
    }
    if kept.iter().any(|k| k.name == name) {
        return Some("duplicate name".to_string());
    }
    for key in agent.env.keys() {
        if !is_env_name(key) {
            return Some(format!("env name {key:?} is not [A-Za-z_][A-Za-z0-9_]*"));
        }
        if crate::pty::PARENT_SESSION_VARS.contains(&key.as_str()) {
            return Some(format!("env {key} is reserved"));
        }
    }
    None
}

/// `[A-Za-z_][A-Za-z0-9_]*`.
pub fn is_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The on-disk form: pretty JSON with every key present and a trailing newline.
pub fn to_json(settings: &Settings) -> String {
    persist::to_json(settings).expect("Settings always serialises")
}

/// Write `settings` to `path` atomically (temp file in the same dir, then rename); see
/// [`persist::write_atomic_json`].
pub fn write_atomic(path: &Path, settings: &Settings) -> std::io::Result<()> {
    persist::write_atomic_json(path, settings)
}

/// Read and parse `path`; when it does not exist, write `defaults` there and return them.
/// An existing file is never rewritten, so an operator's formatting and unknown keys survive.
pub fn load_or_init(path: &Path, defaults: &Settings) -> Result<Loaded, LoadError> {
    Ok(persist::load_or_init(path, defaults)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_round_trip_through_json() {
        let defaults = Settings::default();
        let text = to_json(&defaults);
        assert!(text.ends_with("}\n"));
        assert_eq!(parse(&text).unwrap(), defaults);
    }

    #[test]
    fn written_file_has_every_key_present() {
        let text = to_json(&Settings::default());
        assert!(text.starts_with("{\n  \"version\": 1,\n"), "version comes first:\n{text}");
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        // Compare the key set, not the on-disk order.
        let mut top: Vec<&String> = json.as_object().unwrap().keys().collect();
        top.sort();
        assert_eq!(
            top,
            [
                "agents",
                "claude",
                "close_to_tray",
                "defaults",
                "external_editor",
                "git",
                "notifications",
                "peers",
                "poll",
                "recorder",
                "shell",
                "theme",
                "version",
                "worktrees_root"
            ]
        );
        for key in ["enabled", "screenshots", "interval_s", "keep_days", "max_mb"] {
            assert!(json["recorder"].get(key).is_some(), "recorder.{key} missing");
        }
        assert!(json["claude"].get("path").is_some());
        assert!(json["git"].get("path").is_some());
        for key in ["model", "effort", "permission_mode"] {
            assert!(json["defaults"].get(key).is_some(), "defaults.{key} missing");
        }
        assert!(json["poll"].get("agents_ms").is_some());
        assert!(json["poll"].get("git_ms").is_some());
        assert!(json["notifications"].get("finished").is_some());
        assert!(json["notifications"].get("waiting").is_some());
        assert!(json["notifications"].get("review").is_some());
        assert!(json["notifications"].get("tray").is_some());
    }

    #[test]
    fn recorder_defaults_to_off_and_parses_with_its_defaults() {
        let r = parse("{}").unwrap().recorder;
        assert_eq!((r.enabled, r.screenshots.as_str(), r.interval_s, r.keep_days, r.max_mb), (false, "off", 60, 7, 200));
        let r = parse(r#"{ "recorder": { "enabled": true } }"#).unwrap().recorder;
        assert!(r.enabled);
        assert_eq!(r.keep_days, 7);
    }

    #[test]
    fn validate_clamps_the_recorder_in_one_banner() {
        let mut s = parse(r#"{ "recorder": { "interval_s": 5, "keep_days": 400, "max_mb": 1, "screenshots": "x" } }"#).unwrap();
        let banners = validate(&mut s);
        assert_eq!(banners.len(), 1, "{banners:?}");
        assert_eq!(banners[0].id, "settings.recorder");
        assert_eq!((s.recorder.interval_s, s.recorder.keep_days, s.recorder.max_mb, s.recorder.screenshots.as_str()), (15, 90, 20, "off"));
        let mut s = parse(r#"{ "recorder": { "keep_days": 0, "max_mb": 5000 } }"#).unwrap();
        validate(&mut s);
        assert_eq!((s.recorder.keep_days, s.recorder.max_mb), (1, 2000));
        let mut s = parse(r#"{ "recorder": { "screenshots": "on-error", "interval_s": 15, "keep_days": 90, "max_mb": 2000 } }"#).unwrap();
        assert!(validate(&mut s).is_empty());
        assert_eq!(s.recorder.screenshots, "on-error");
    }

    #[test]
    fn the_enabled_patch_keeps_every_other_key_value_and_the_order() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let text = "{
  \"theme\": \"light\",
  \"zeta\": 1,
  \"recorder\": { \"keep_days\": 3, \"enabled\": false, \"max_mb\": 50 },
  \"alpha\": { \"b\": 2, \"a\": [1, 2] }
}
";
        std::fs::write(&path, text).unwrap();
        patch_recorder_enabled(&path, true).unwrap();
        let after = std::fs::read_to_string(&path).unwrap();
        let value: serde_json::Value = serde_json::from_str(&after).unwrap();
        let keys: Vec<&String> = value.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["theme", "zeta", "recorder", "alpha"]);
        let inner: Vec<&String> = value["recorder"].as_object().unwrap().keys().collect();
        assert_eq!(inner, ["keep_days", "enabled", "max_mb"]);
        assert_eq!(value["recorder"]["enabled"], true);
        assert_eq!(value["recorder"]["keep_days"], 3);
        let alpha: Vec<&String> = value["alpha"].as_object().unwrap().keys().collect();
        assert_eq!(alpha, ["b", "a"]);
        assert_eq!(value["theme"], "light");
        assert_eq!(value["zeta"], 1);
    }

    #[test]
    fn the_enabled_patch_adds_a_missing_recorder_object_last() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, "{ \"version\": 1, \"theme\": \"dark\" }").unwrap();
        patch_recorder_enabled(&path, true).unwrap();
        let value: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let keys: Vec<&String> = value.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["version", "theme", "recorder"]);
        assert_eq!(value["recorder"], serde_json::json!({ "enabled": true }));
        assert_eq!(parse(&std::fs::read_to_string(&path).unwrap()).unwrap().recorder.keep_days, 7);
    }

    #[test]
    fn the_enabled_patch_refuses_a_broken_or_missing_file_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        assert!(patch_recorder_enabled(&path, true).is_err());
        assert!(!path.exists());
        std::fs::write(&path, "{ broken").unwrap();
        assert!(patch_recorder_enabled(&path, true).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ broken");
        std::fs::write(&path, "[1]").unwrap();
        assert!(patch_recorder_enabled(&path, true).is_err());
    }

    #[test]
    fn missing_keys_take_their_defaults() {
        let s = parse(r#"{ "theme": "light", "poll": { "git_ms": 9000 } }"#).unwrap();
        assert_eq!(s.theme, "light");
        assert_eq!(s.poll.git_ms, 9000);
        assert_eq!(s.poll.agents_ms, Settings::default().poll.agents_ms);
        assert_eq!(s.version, Settings::default().version);
        assert_eq!(s.claude, Settings::default().claude);
        assert_eq!(s.defaults, Settings::default().defaults);
    }

    #[test]
    fn empty_object_is_the_defaults() {
        assert_eq!(parse("{}").unwrap(), Settings::default());
    }

    #[test]
    fn a_utf8_bom_is_tolerated() {
        let s = parse("\u{feff}{ \"theme\": \"light\" }").unwrap();
        assert_eq!(s.theme, "light");
        // Byte-level check too: this is exactly what Notepad / PowerShell write.
        let bytes = [0xEF, 0xBB, 0xBF, b'{', b'}'];
        assert_eq!(parse(std::str::from_utf8(&bytes).unwrap()).unwrap(), Settings::default());
    }

    #[test]
    fn validate_accepts_the_defaults_silently() {
        let mut s = Settings::default();
        assert!(validate(&mut s).is_empty());
        assert_eq!(s, Settings::default());
    }

    #[test]
    fn validate_reports_a_newer_schema_version_but_keeps_the_settings() {
        let mut s = parse(r#"{ "version": 2, "theme": "light" }"#).unwrap();
        let banners = validate(&mut s);
        assert_eq!(
            banners,
            [Banner::new("settings.version", "settings.json is version 2; this build understands 1")]
        );
        assert_eq!(s.version, 2);
        assert_eq!(s.theme, "light");
        let mut same = parse(r#"{ "version": 1 }"#).unwrap();
        assert!(validate(&mut same).is_empty());
    }

    #[test]
    fn validate_replaces_zero_poll_intervals_with_defaults() {
        let mut s = parse(r#"{ "poll": { "agents_ms": 0, "git_ms": 0 } }"#).unwrap();
        let banners = validate(&mut s);
        assert_eq!(s.poll, PollSettings::default());
        assert_eq!(banners.len(), 1);
        assert_eq!(banners[0].id, "settings.poll");
        assert!(banners[0].text.contains("poll.agents_ms (2000)"), "{}", banners[0].text);
        assert!(banners[0].text.contains("poll.git_ms (5000)"), "{}", banners[0].text);

        let mut one = parse(r#"{ "poll": { "agents_ms": 0, "git_ms": 7 } }"#).unwrap();
        let banners = validate(&mut one);
        assert_eq!((one.poll.agents_ms, one.poll.git_ms), (2000, 7));
        assert!(banners[0].text.ends_with("poll.agents_ms (2000)"), "{}", banners[0].text);
    }

    #[test]
    fn agents_default_to_none_and_parse_with_their_defaults() {
        assert!(Settings::default().agents.is_empty());
        let s = parse(r#"{ "agents": [{ "name": "kimi", "command": "kimi" }] }"#).unwrap();
        assert_eq!(
            s.agents,
            [AgentSetting {
                name: "kimi".into(),
                command: "kimi".into(),
                args: Vec::new(),
                env: Default::default(),
            }]
        );
    }

    fn agents(text: &str) -> (Vec<AgentSetting>, Vec<Banner>) {
        let mut s = parse(text).unwrap();
        let banners = validate(&mut s);
        (s.agents, banners)
    }

    fn names(list: &[AgentSetting]) -> Vec<&str> {
        list.iter().map(|a| a.name.as_str()).collect()
    }

    #[test]
    fn validate_keeps_good_agents_silently_and_trims_names() {
        let (kept, banners) = agents(
            r#"{ "agents": [{ "name": " kimi ", "command": "kimi", "args": ["--yolo"], "env": { "KIMI_KEY": "${env:KIMI_KEY}", "_x1": "1" } }, { "name": "qwen", "command": "qwen" }] }"#,
        );
        assert!(banners.is_empty(), "{banners:?}");
        assert_eq!(names(&kept), ["kimi", "qwen"]);
        assert_eq!(kept[0].args, ["--yolo"]);
    }

    #[test]
    fn validate_drops_a_duplicate_and_claude_in_one_banner_keeping_the_rest() {
        let (kept, banners) = agents(
            r#"{ "agents": [{ "name": "qwen", "command": "a" }, { "name": "qwen", "command": "b" }, { "name": "claude", "command": "c" }, { "name": "kimi", "command": "k" }] }"#,
        );
        assert_eq!(names(&kept), ["qwen", "kimi"]);
        assert_eq!(kept[0].command, "a", "the first of a duplicate is kept");
        assert_eq!(
            banners,
            [Banner::new(
                "settings.agents",
                "settings.agents: dropped qwen (duplicate name), claude (the name claude is Claude Code's)"
            )]
        );
    }

    #[test]
    fn validate_drops_a_blank_name() {
        let (kept, banners) = agents(r#"{ "agents": [{ "name": "  ", "command": "x" }] }"#);
        assert!(kept.is_empty());
        assert_eq!(banners[0].text, "settings.agents: dropped entry 1 (blank name)");
    }

    #[test]
    fn validate_drops_claude_in_any_case_and_a_flag_like_name() {
        let (kept, banners) = agents(r#"{ "agents": [{ "name": "Claude" }, { "name": "-x" }] }"#);
        assert!(kept.is_empty());
        assert!(banners[0].text.contains("Claude (the name claude"), "{}", banners[0].text);
        assert!(banners[0].text.contains("-x (name must not start with -"), "{}", banners[0].text);
    }

    #[test]
    fn validate_drops_a_bad_env_name() {
        for bad in ["1KEY", "A-B", "", "A B"] {
            let text = format!(r#"{{ "agents": [{{ "name": "kimi", "env": {{ {}: "v" }} }}] }}"#, serde_json::to_string(bad).unwrap());
            let (kept, banners) = agents(&text);
            assert!(kept.is_empty(), "{bad:?}");
            assert!(banners[0].text.starts_with("settings.agents: dropped kimi (env name"), "{}", banners[0].text);
        }
    }

    #[test]
    fn validate_drops_an_env_name_of_the_parent_session() {
        let (kept, banners) = agents(r#"{ "agents": [{ "name": "kimi", "env": { "CLAUDECODE": "1" } }] }"#);
        assert!(kept.is_empty());
        assert_eq!(banners[0].text, "settings.agents: dropped kimi (env CLAUDECODE is reserved)");
    }

    #[test]
    fn env_names_follow_the_shell_rule() {
        for good in ["A", "_", "a_1", "KIMI_API_KEY"] {
            assert!(is_env_name(good), "{good}");
        }
        for bad in ["", "1", "A-1", "Ä", "A.B"] {
            assert!(!is_env_name(bad), "{bad}");
        }
    }

    #[test]
    fn unknown_keys_are_ignored_at_every_level() {
        let s = parse(
            r#"{ "version": 1, "future_key": true, "claude": { "path": "x", "flags": [] }, "poll": { "agents_ms": 1, "extra": 2 } }"#,
        )
        .unwrap();
        assert_eq!(s.claude.path.as_deref(), Some("x"));
        assert_eq!(s.poll.agents_ms, 1);
    }

    #[test]
    fn parse_error_reports_line_and_column_without_the_position_suffix() {
        let err = parse("{\n  \"version\": 1,\n  \"theme\": }\n").unwrap_err();
        assert_eq!((err.line, err.col), (3, 12));
        assert_eq!(err.msg, "expected value");
        assert_eq!(err.to_string(), "3:12 expected value");
    }

    #[test]
    fn type_errors_also_carry_a_position() {
        let err = parse(r#"{ "poll": { "agents_ms": "fast" } }"#).unwrap_err();
        assert_eq!(err.line, 1);
        assert!(err.col > 0);
        assert!(err.msg.contains("invalid type"), "{}", err.msg);
        assert!(!err.msg.contains("at line"), "{}", err.msg);
    }

    #[test]
    fn load_or_init_creates_the_file_with_defaults_when_absent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("switchboard").join("settings.json");
        let mut defaults = Settings::default();
        defaults.claude.path = Some("C:/bin/claude.exe".into());

        let loaded = load_or_init(&path, &defaults).unwrap();
        assert_eq!(loaded, Loaded::Created(defaults.clone()));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), to_json(&defaults));
        let leftovers: Vec<_> = std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(leftovers, ["settings.json"], "no temp files left behind");
    }

    #[test]
    fn load_or_init_reads_an_existing_file_and_does_not_rewrite_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let original = "{ \"theme\": \"light\", \"unknown\": 1 }";
        std::fs::write(&path, original).unwrap();

        let loaded = load_or_init(&path, &Settings::default()).unwrap();
        let Loaded::Existing(s) = loaded else {
            panic!("expected Existing")
        };
        assert_eq!(s.theme, "light");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    }

    #[test]
    fn load_or_init_surfaces_a_parse_error_with_position() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, "{\n  \"version\": 1,\n  \"theme\": }\n").unwrap();
        match load_or_init(&path, &Settings::default()) {
            Err(LoadError::Parse(err)) => assert_eq!(err.to_string(), "3:12 expected value"),
            other => panic!("expected parse error, got {other:?}"),
        }
    }

    #[test]
    fn load_or_init_reports_a_write_failure() {
        let dir = tempfile::tempdir().unwrap();
        // A file where the config *directory* should be makes create_dir_all fail.
        let blocker = dir.path().join("switchboard");
        std::fs::write(&blocker, b"not a directory").unwrap();
        let path = blocker.join("settings.json");
        match load_or_init(&path, &Settings::default()) {
            Err(LoadError::Write(_)) => {}
            other => panic!("expected write error, got {other:?}"),
        }
    }

    #[test]
    fn write_atomic_replaces_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, "old").unwrap();
        let s = Settings {
            theme: "light".into(),
            ..Settings::default()
        };
        write_atomic(&path, &s).unwrap();
        assert_eq!(parse(&std::fs::read_to_string(&path).unwrap()).unwrap(), s);
    }
}
