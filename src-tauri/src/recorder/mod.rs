//! The activity recorder (Story 12.4): an opt-in, local-only log of notable events, one JSON line
//! each, in `recordings/<YYYY-MM-DD>.jsonl` (UTC date) beside `state.json`. Off by default
//! (`settings.recorder.enabled`); nothing is written, and no folder made, while it is off.
//!
//! - **Events** are a closed enum ([`RecEvent`]) built from metadata only: no event can carry a
//!   prompt, the system prompt, an env value, terminal output, file contents or a token (a test
//!   asserts it).
//! - **Writer.** One thread drains a bounded channel ([`CHANNEL_CAPACITY`]); [`record`] never
//!   blocks: a full channel drops the line and counts it, and one `dropped` line follows once the
//!   channel drains. An I/O failure turns the recorder off for the session with one notice
//!   (`Recording stopped: <reason>`), never a banner.
//! - **Retention** ([`retain`]) runs when the recorder starts and hourly after: whole days,
//!   oldest first, while a file is older than `keep_days` or the folder is over `max_mb`; never
//!   today's file, and only `*.jsonl` directly inside `recordings/`.
//! - **Export** ([`export`]): the lines of a time window and a `README.txt` in one `.zip`, with
//!   home paths shown as `~` and every `agents[].env` value as `"…"`.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, Runtime};
use tokio::sync::mpsc;

use crate::claude::transcript::{format_iso_ms, parse_iso_ms};
use crate::settings::{self, AppState, Settings};

/// Lines the channel holds before [`record`] starts dropping them.
pub const CHANNEL_CAPACITY: usize = 1024;

/// How often retention runs after the start.
pub const RETENTION_EVERY: Duration = Duration::from_secs(3600);

/// The notice (and the error) of Export and Open folder while recording was never on.
pub const NOTHING_RECORDED: &str = "Nothing recorded yet. Run Start recording first.";

/// The prefix of the one notice a recorder I/O failure shows.
pub const STOPPED_PREFIX: &str = "Recording stopped: ";

/// The kinds the frontend may send through `recorder_log`.
pub const FRONTEND_KINDS: [&str; 5] = ["banner_shown", "banner_cleared", "notice", "ipc_error", "frontend_error"];

const DAY_MS: i64 = 86_400_000;

// ---------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------

/// Where a live-state change came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Cause {
    Hook,
    Poll,
}

/// A session's metadata as the session events carry it: never the prompt or the system prompt.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SessionInfo {
    /// The card's node id.
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `claude`, or a `settings.agents` name.
    pub agent: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// A resume's transcript, a fork's original card.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// A clear's new real id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_id: Option<String>,
    /// An exit's code.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<i32>,
}

/// An agent run's metadata (Story 12.2): never its args or env.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentInfo {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub agent: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<i32>,
}

/// An edge event's fields: the edge, its kind, what happened.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct EdgeInfo {
    pub id: Option<String>,
    /// `context` or `cooperate`; written `edge_kind`, as the line's `kind` is the event's.
    #[serde(rename = "edge_kind")]
    pub kind: Option<String>,
    pub result: String,
}

/// Every event the recorder writes. Closed: a new kind is a new variant, and none of the fields
/// can hold a prompt, an env value, terminal output, file contents or a token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RecEvent {
    AppStart { version: String },
    AppStop,
    RecorderOn,
    RecorderOff,
    SessionLaunch(SessionInfo),
    SessionResume(SessionInfo),
    SessionFork(SessionInfo),
    SessionStop(SessionInfo),
    SessionClear(SessionInfo),
    SessionExit(SessionInfo),
    AgentStart(AgentInfo),
    AgentStop(AgentInfo),
    AgentExit(AgentInfo),
    LiveState { id: String, from: Option<String>, to: String, cause: Cause },
    HookRefused { reason: String },
    McpRefused { reason: String },
    EdgeAdd(EdgeInfo),
    EdgeRemove(EdgeInfo),
    EdgeLabel(EdgeInfo),
    EdgeInject(EdgeInfo),
    GroupChange { op: String, group_id: Option<String>, project_id: Option<String> },
    BannerShown { id: String, text: String },
    BannerCleared { id: String, text: String },
    Notice { text: String },
    IpcError { command: String, message: String },
    FrontendError { message: String, #[serde(default)] stack: Option<String> },
    Dropped { count: u64 },
}

impl RecEvent {
    /// The `kind` the line carries.
    pub fn kind(&self) -> String {
        serde_json::to_value(self)
            .ok()
            .and_then(|v| v.get("kind").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default()
    }

    /// Whether the frontend may send this kind (`recorder_log`).
    pub fn is_frontend(&self) -> bool {
        matches!(
            self,
            RecEvent::BannerShown { .. } | RecEvent::BannerCleared { .. } | RecEvent::Notice { .. } | RecEvent::IpcError { .. } | RecEvent::FrontendError { .. }
        )
    }

    /// A launch, resume or fork from what the launch knows. The request's prompt is not read.
    #[allow(clippy::too_many_arguments)]
    pub fn session_start(
        kind: &crate::claude::launch::LaunchKind,
        request: &crate::claude::launch::LaunchRequest,
        id: &str,
        project_id: &str,
        name: &str,
        branch: Option<&str>,
        worktree: Option<&str>,
        source_node: Option<&str>,
    ) -> Self {
        use crate::claude::launch::LaunchKind;
        let mut info = SessionInfo {
            id: id.to_string(),
            project_id: Some(project_id.to_string()),
            name: Some(name.to_string()),
            agent: settings::store::CLAUDE_AGENT.to_string(),
            model: request.model.clone(),
            effort: request.effort.clone(),
            permission_mode: request.permission_mode.clone(),
            worktree: worktree.map(str::to_string),
            branch: branch.map(str::to_string),
            ..SessionInfo::default()
        };
        match kind {
            LaunchKind::New => RecEvent::SessionLaunch(info),
            LaunchKind::Resume { id } => {
                info.from = Some(id.clone());
                RecEvent::SessionResume(info)
            }
            LaunchKind::Fork { from } => {
                info.from = Some(source_node.unwrap_or(from).to_string());
                RecEvent::SessionFork(info)
            }
        }
    }

    /// A stop or exit of session `id`, named from its live entry (never its last line or detail).
    pub fn session_end(stop: bool, id: &str, live: Option<&crate::claude::live::LiveSession>, code: Option<i32>) -> Self {
        let info = SessionInfo {
            id: id.to_string(),
            project_id: live.and_then(|l| l.project_id.clone()),
            name: live.and_then(|l| l.name.clone()),
            agent: settings::store::CLAUDE_AGENT.to_string(),
            code,
            ..SessionInfo::default()
        };
        if stop { RecEvent::SessionStop(info) } else { RecEvent::SessionExit(info) }
    }

    /// A `/clear` of card `node`, now running as `new_id`.
    pub fn session_clear(node: &str, new_id: &str, project_id: Option<&str>) -> Self {
        RecEvent::SessionClear(SessionInfo {
            id: node.to_string(),
            project_id: project_id.map(str::to_string),
            agent: settings::store::CLAUDE_AGENT.to_string(),
            new_id: Some(new_id.to_string()),
            ..SessionInfo::default()
        })
    }

    /// An agent run's start, stop or exit (`code`): its ids and names, never its args or env.
    pub fn agent(op: AgentOp, run: &crate::agents::AgentRun) -> Self {
        let info = AgentInfo {
            id: run.id.clone(),
            project_id: run.project_id.clone(),
            name: run.name.clone(),
            agent: run.agent.clone(),
            code: run.exited,
        };
        match op {
            AgentOp::Start => RecEvent::AgentStart(info),
            AgentOp::Stop => RecEvent::AgentStop(info),
            AgentOp::Exit => RecEvent::AgentExit(info),
        }
    }

    /// A context edge's (or cooperate side's) live entry changed: its state, never its detail.
    pub fn edge_inject(key: &str, entry: &crate::claude::live_edges::EdgeLive) -> Self {
        let kind = if key.contains('#') { "cooperate" } else { "context" };
        RecEvent::EdgeInject(EdgeInfo {
            id: Some(entry.edge_id.clone()),
            kind: Some(kind.to_string()),
            result: json_label(&entry.state),
        })
    }
}

/// Which agent event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentOp {
    Start,
    Stop,
    Exit,
}

/// A unit enum's serde name (`applied`, `context`, …).
pub fn json_label<T: Serialize>(value: &T) -> String {
    match serde_json::to_value(value) {
        Ok(Value::String(s)) => s,
        Ok(other) => other.to_string(),
        Err(_) => String::new(),
    }
}

/// A live state as one word: `busy`, `idle`, … and an `other` status as its raw text.
pub fn state_label(state: &crate::claude::live::SessionState) -> String {
    use crate::claude::live::SessionState;
    match state {
        SessionState::Other { raw } => raw.clone(),
        other => serde_json::to_value(other)
            .ok()
            .and_then(|v| v.get("kind").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default(),
    }
}

/// The `live_state` events between two live maps: every id whose state differs (a new id comes
/// `from: null`); ids that went are not reported.
pub fn live_changes(
    before: &std::collections::BTreeMap<String, crate::claude::live::LiveSession>,
    after: &std::collections::BTreeMap<String, crate::claude::live::LiveSession>,
    cause: Cause,
) -> Vec<RecEvent> {
    after
        .iter()
        .filter_map(|(id, now)| {
            let from = before.get(id).map(|b| state_label(&b.state));
            let to = state_label(&now.state);
            (from.as_deref() != Some(to.as_str())).then(|| RecEvent::LiveState { id: id.clone(), from, to, cause })
        })
        .collect()
}

/// One line: `{"t":"<RFC 3339 UTC with ms>","kind":"…",…}`, no newline.
pub fn line(ms: i64, event: &RecEvent) -> String {
    let mut map = Map::new();
    map.insert("t".to_string(), Value::String(format_iso_ms(ms)));
    if let Ok(Value::Object(fields)) = serde_json::to_value(event) {
        map.extend(fields);
    }
    Value::Object(map).to_string()
}

// ---------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------

/// The UTC date of `ms`, `YYYY-MM-DD`.
pub fn date_of(ms: i64) -> String {
    format_iso_ms(ms)[..10].to_string()
}

/// Days since the epoch of a `YYYY-MM-DD` name; `None` for anything else.
pub fn day_of(date: &str) -> Option<i64> {
    if date.len() != 10 {
        return None;
    }
    parse_iso_ms(&format!("{date}T00:00:00Z")).map(|ms| ms.div_euclid(DAY_MS))
}

// ---------------------------------------------------------------------------------------
// The recorder
// ---------------------------------------------------------------------------------------

struct Msg {
    ms: i64,
    line: String,
}

#[derive(Default)]
struct Inner {
    tx: Mutex<Option<mpsc::Sender<Msg>>>,
    /// Lines dropped on a full channel, not yet reported by a `dropped` line.
    dropped: AtomicU64,
    /// Why the recorder turned itself off this session (an I/O failure); `None` otherwise.
    failed: Mutex<Option<String>>,
    /// The folder of the running writer.
    dir: Mutex<Option<PathBuf>>,
    /// Bumped per start and stop: a writer, a failure or a retention loop of an older start
    /// changes nothing.
    generation: AtomicU64,
    writer: Mutex<Option<std::thread::JoinHandle<()>>>,
    /// `app_stop` is written once.
    stopped: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Called with the reason when the writer fails.
pub type OnFail = Box<dyn Fn(String) + Send + 'static>;

/// The recorder (in `AppState`; cheap to clone): the channel to the writer while recording, the
/// drop counter, the self-disable flag.
#[derive(Clone, Default)]
pub struct Recorder {
    inner: Arc<Inner>,
}

impl Recorder {
    /// Whether lines are being taken now.
    pub fn is_on(&self) -> bool {
        lock(&self.inner.tx).is_some()
    }

    /// The folder being written, while on.
    pub fn dir(&self) -> Option<PathBuf> {
        lock(&self.inner.dir).clone()
    }

    /// Why the recorder turned itself off this session, if it did.
    pub fn failed(&self) -> Option<String> {
        lock(&self.inner.failed).clone()
    }

    /// Forget a failure (the operator asked to start again).
    pub fn clear_failed(&self) {
        *lock(&self.inner.failed) = None;
    }

    /// Lines dropped and not yet reported.
    pub fn dropped(&self) -> u64 {
        self.inner.dropped.load(Ordering::SeqCst)
    }

    /// Queue `event` with the time now. Never blocks: off, it does nothing; a full channel drops
    /// the line and counts it.
    pub fn record(&self, event: &RecEvent) {
        self.record_at(crate::claude::live::now_ms(), event);
    }

    /// [`Recorder::record`] at `ms`.
    pub fn record_at(&self, ms: i64, event: &RecEvent) {
        let guard = lock(&self.inner.tx);
        let Some(tx) = guard.as_ref() else {
            return;
        };
        match tx.try_send(Msg { ms, line: line(ms, event) }) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => {
                self.inner.dropped.fetch_add(1, Ordering::SeqCst);
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {}
        }
    }

    /// Start writing to `dir` (created now) on a writer thread with a channel of `capacity`. The
    /// writer first runs retention (`keep_days`, `max_mb`), then writes lines until
    /// [`Recorder::stop`]. A writer failure calls `on_fail` once with the reason, after turning
    /// the recorder off. Already on: nothing changes.
    pub fn start(&self, dir: &Path, capacity: usize, keep_days: u64, max_mb: u64, on_fail: OnFail) -> std::io::Result<u64> {
        if self.is_on() {
            return Ok(self.inner.generation.load(Ordering::SeqCst));
        }
        // A writer from before a Stop is closed already: let it finish draining (and write its
        // `dropped` line) first, so two writers never append to the same file. Not under the
        // channel lock: a failing writer takes it.
        let previous = lock(&self.inner.writer).take();
        if let Some(previous) = previous {
            let _ = previous.join();
        }
        let rx = {
            let mut tx = lock(&self.inner.tx);
            if tx.is_some() {
                return Ok(self.inner.generation.load(Ordering::SeqCst));
            }
            std::fs::create_dir_all(dir)?;
            let (sender, rx) = mpsc::channel(capacity.max(1));
            *tx = Some(sender);
            rx
        };
        let generation = self.inner.generation.fetch_add(1, Ordering::SeqCst) + 1;
        *lock(&self.inner.dir) = Some(dir.to_path_buf());
        self.inner.dropped.store(0, Ordering::SeqCst);
        let (inner, dir) = (self.inner.clone(), dir.to_path_buf());
        let handle = std::thread::Builder::new().name("recorder".to_string()).spawn(move || {
            if let Err(err) = retain(&dir, keep_days, max_mb, crate::claude::live::now_ms()) {
                eprintln!("recorder: retention failed: {err}");
            }
            if let Err(reason) = write_loop(rx, &dir, &inner) {
                // A writer a Stop and Start replaced changes nothing and says nothing.
                if inner.generation.load(Ordering::SeqCst) == generation {
                    *lock(&inner.tx) = None;
                    *lock(&inner.dir) = None;
                    *lock(&inner.failed) = Some(reason.clone());
                    inner.generation.fetch_add(1, Ordering::SeqCst);
                    on_fail(reason);
                }
            }
        })?;
        *lock(&self.inner.writer) = Some(handle);
        Ok(generation)
    }

    /// Stop taking lines; the writer writes what is queued (and a last `dropped` line) and ends.
    /// With `wait`, until it has.
    pub fn stop(&self, wait: bool) {
        let had = lock(&self.inner.tx).take().is_some();
        if had {
            self.inner.generation.fetch_add(1, Ordering::SeqCst);
            *lock(&self.inner.dir) = None;
        }
        // Without `wait` the handle stays, so a later stop (the app's exit) can still wait for it.
        if wait && let Some(handle) = lock(&self.inner.writer).take() {
            let _ = handle.join();
        }
    }

    /// The current start's number (bumped per start and stop).
    pub fn generation(&self) -> u64 {
        self.inner.generation.load(Ordering::SeqCst)
    }

    /// Whether `app_stop` is still to be written (true once).
    fn take_stop(&self) -> bool {
        !self.inner.stopped.swap(true, Ordering::SeqCst)
    }

    /// A recorder whose channel is `tx` and that has no writer (tests drive [`write_loop`]).
    #[cfg(test)]
    fn with_channel(capacity: usize) -> (Self, mpsc::Receiver<Msg>) {
        let recorder = Recorder::default();
        let (tx, rx) = mpsc::channel(capacity);
        *lock(&recorder.inner.tx) = Some(tx);
        (recorder, rx)
    }
}

/// Drain `rx` into `dir`, one file per UTC date, until the channel closes. After each line, when
/// the channel is empty and lines were dropped, one `dropped` line with their count follows. An
/// I/O error ends it with the reason.
fn write_loop(mut rx: mpsc::Receiver<Msg>, dir: &Path, inner: &Inner) -> Result<(), String> {
    let mut open: Option<(String, File)> = None;
    let mut write = |ms: i64, text: &str| -> Result<(), String> {
        let date = date_of(ms);
        if open.as_ref().is_none_or(|(d, _)| *d != date) {
            let path = dir.join(format!("{date}.jsonl"));
            let file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
                .map_err(|err| format!("cannot open {}: {err}", path.display()))?;
            open = Some((date, file));
        }
        let (_, file) = open.as_mut().expect("just opened");
        let mut bytes = text.as_bytes().to_vec();
        bytes.push(b'\n');
        file.write_all(&bytes).map_err(|err| format!("cannot write {}.jsonl: {err}", date_of(ms)))
    };
    let flush_dropped = |write: &mut dyn FnMut(i64, &str) -> Result<(), String>| -> Result<(), String> {
        let count = inner.dropped.swap(0, Ordering::SeqCst);
        if count > 0 {
            let ms = crate::claude::live::now_ms();
            write(ms, &line(ms, &RecEvent::Dropped { count }))?;
        }
        Ok(())
    };
    while let Some(msg) = rx.blocking_recv() {
        write(msg.ms, &msg.line)?;
        if rx.is_empty() {
            flush_dropped(&mut write)?;
        }
    }
    flush_dropped(&mut write)
}

// ---------------------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------------------

/// The `*.jsonl` files directly inside `dir` named by a date, oldest first, with their size.
fn day_files(dir: &Path) -> std::io::Result<Vec<(i64, PathBuf, u64)>> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() || path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let Some(day) = path.file_stem().and_then(|s| s.to_str()).and_then(day_of) else {
            continue;
        };
        files.push((day, path, meta.len()));
    }
    files.sort_by_key(|(day, _, _)| *day);
    Ok(files)
}

/// Delete whole days, oldest first, while the oldest is `keep_days` or more days old or the
/// files together are over `max_mb`; never today's (UTC, at `now_ms`) file. Only `*.jsonl`
/// files directly inside `dir` named by a date are looked at. Returns the files deleted.
pub fn retain(dir: &Path, keep_days: u64, max_mb: u64, now_ms: i64) -> std::io::Result<Vec<PathBuf>> {
    let today = now_ms.div_euclid(DAY_MS);
    let files = match day_files(dir) {
        Ok(files) => files,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let cap = max_mb.saturating_mul(1024 * 1024);
    let mut total: u64 = files.iter().map(|(_, _, len)| len).sum();
    let mut deleted = Vec::new();
    for (day, path, len) in files {
        if day >= today {
            break;
        }
        let too_old = today - day >= i64::try_from(keep_days).unwrap_or(i64::MAX);
        if !too_old && total <= cap {
            break;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => {
                total -= len;
                deleted.push(path);
            }
            Err(err) => eprintln!("recorder: cannot delete {}: {err}", path.display()),
        }
    }
    Ok(deleted)
}

// ---------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------

/// Every string in `value` with the home folder (as written, and with `/` for `\`) shown as `~`.
pub fn tilde_value(value: &mut Value, home: Option<&str>) {
    let Some(home) = home.filter(|h| !h.is_empty()) else {
        return;
    };
    match value {
        Value::String(s) => *s = tilde(s, home),
        Value::Array(items) => items.iter_mut().for_each(|v| tilde_value(v, Some(home))),
        Value::Object(map) => map.values_mut().for_each(|v| tilde_value(v, Some(home))),
        _ => {}
    }
}

/// `text` with each occurrence of `home` (as written, and with `/` for `\`) shown as `~` where it
/// ends the text or is followed by a character that cannot continue a folder name (a separator, a
/// quote, a space…): a sibling such as `C:\Users\operator` of home `C:\Users\op` is left alone. On
/// Windows the match ignores ASCII case.
fn tilde(text: &str, home: &str) -> String {
    let mut out = tilde_one(text, home);
    let slashed = home.replace('\\', "/");
    if slashed != home {
        out = tilde_one(&out, &slashed);
    }
    out
}

fn tilde_one(text: &str, home: &str) -> String {
    let fold = |s: &str| if cfg!(windows) { s.to_ascii_lowercase() } else { s.to_string() };
    // ASCII folding keeps byte offsets, so a match in `hay` is at the same offsets in `text`.
    let (hay, needle) = (fold(text), fold(home));
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = hay[at..].find(&needle) {
        let start = at + found;
        let end = start + needle.len();
        let continues = text[end..].chars().next().is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'));
        out.push_str(&text[at..start]);
        out.push_str(if continues { &text[start..end] } else { "~" });
        at = end;
    }
    out.push_str(&text[at..]);
    out
}

/// The settings as the export's README shows them: every `agents[].env` value `"…"` and home
/// paths as `~`.
pub fn sanitised_settings(settings: &Settings, home: Option<&str>) -> Value {
    let mut value = serde_json::to_value(settings).unwrap_or(Value::Null);
    if let Some(agents) = value.get_mut("agents").and_then(Value::as_array_mut) {
        for agent in agents {
            if let Some(env) = agent.get_mut("env").and_then(Value::as_object_mut) {
                env.values_mut().for_each(|v| *v = Value::String("…".to_string()));
            }
        }
    }
    tilde_value(&mut value, home);
    value
}

/// The lines in `dir` whose `t` falls in `from_ms..=to_ms`, in order, home paths as `~`. Only
/// the UTC-dated files that overlap the window are read.
pub fn window_lines(dir: &Path, from_ms: i64, to_ms: i64, home: Option<&str>) -> std::io::Result<Vec<String>> {
    let (first, last) = (from_ms.div_euclid(DAY_MS), to_ms.div_euclid(DAY_MS));
    let mut out = Vec::new();
    for (day, path, _) in day_files(dir)? {
        if day < first || day > last {
            continue;
        }
        // A line cut mid-write may leave invalid UTF-8: that line is lost, the rest of the day is not.
        let bytes = std::fs::read(&path)?;
        let text = String::from_utf8_lossy(&bytes);
        for raw in text.lines() {
            let Ok(mut value) = serde_json::from_str::<Value>(raw) else { continue };
            let Some(t) = value.get("t").and_then(Value::as_str).and_then(parse_iso_ms) else { continue };
            if t < from_ms || t > to_ms {
                continue;
            }
            tilde_value(&mut value, home);
            out.push(value.to_string());
        }
    }
    Ok(out)
}

/// The README of an export.
pub fn readme(version: &str, from_ms: i64, to_ms: i64, settings: &Settings, home: Option<&str>) -> String {
    let settings = serde_json::to_string_pretty(&sanitised_settings(settings, home)).unwrap_or_default();
    format!(
        "Switchboard activity recording\n\
         \n\
         App version: {version}\n\
         OS: {} ({})\n\
         Window: {} to {} (UTC)\n\
         \n\
         recording.jsonl holds one JSON line per event in the window, in order.\n\
         Home folder paths are shown as ~ and agent env values as \"…\".\n\
         \n\
         Settings:\n{settings}\n",
        std::env::consts::OS,
        std::env::consts::ARCH,
        format_iso_ms(from_ms),
        format_iso_ms(to_ms),
    )
}

/// Write the export to `out`: `recording.jsonl` (the window's lines) and `README.txt`.
pub fn export(dir: &Path, out: &Path, from_ms: i64, to_ms: i64, settings: &Settings, home: Option<&str>, version: &str) -> Result<usize, String> {
    let lines = window_lines(dir, from_ms, to_ms, home).map_err(|err| format!("cannot read recordings: {err}"))?;
    let file = File::create(out).map_err(|err| format!("cannot write {}: {err}", out.display()))?;
    // A failure after the file was made leaves no truncated archive behind.
    write_zip(file, out, &lines, from_ms, to_ms, settings, home, version).inspect_err(|_| {
        let _ = std::fs::remove_file(out);
    })?;
    Ok(lines.len())
}

#[allow(clippy::too_many_arguments)]
fn write_zip(file: File, out: &Path, lines: &[String], from_ms: i64, to_ms: i64, settings: &Settings, home: Option<&str>, version: &str) -> Result<(), String> {
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let fail = |err: &dyn std::fmt::Display| format!("cannot write {}: {err}", out.display());
    zip.start_file("recording.jsonl", options).map_err(|e| fail(&e))?;
    for l in lines {
        zip.write_all(l.as_bytes()).map_err(|e| fail(&e))?;
        zip.write_all(b"\n").map_err(|e| fail(&e))?;
    }
    zip.start_file("README.txt", options).map_err(|e| fail(&e))?;
    zip.write_all(readme(version, from_ms, to_ms, settings, home).as_bytes()).map_err(|e| fail(&e))?;
    zip.finish().map_err(|e| fail(&e))?;
    Ok(())
}

/// The home folder as text, for `~`.
pub fn home_text() -> Option<String> {
    dirs::home_dir().map(|h| h.display().to_string())
}

// ---------------------------------------------------------------------------------------
// The wiring
// ---------------------------------------------------------------------------------------

/// Record `event` (never blocks; nothing while off).
pub fn record<R: Runtime>(app: &AppHandle<R>, event: RecEvent) {
    app.state::<AppState>().recorder.record(&event);
}

/// The recordings folder: `recordings/` beside `settings.json`; `None` without a config folder.
pub fn dir_of<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let path = app.state::<AppState>().read().path.clone()?;
    path.parent().map(settings::paths::recordings_dir_in)
}

/// Turn the recorder on or off to match `settings.recorder.enabled` (after the load and every
/// reload). Turning on starts the writer, runs retention now and hourly, and writes
/// `recorder_on`; turning off writes `recorder_off` and stops it. A folder that cannot be made is
/// the same self-disable as a writer failure.
pub fn sync<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    let recorder = state.recorder.clone();
    let (enabled, keep_days, max_mb) = {
        let st = state.read();
        let r = &st.settings.recorder;
        (r.enabled, r.keep_days, r.max_mb)
    };
    let dir = dir_of(app);
    match (enabled, recorder.is_on(), dir) {
        (true, false, Some(dir)) => {
            let fail_app = app.clone();
            let on_fail: OnFail = Box::new(move |reason| stopped(&fail_app, &reason));
            match recorder.start(&dir, CHANNEL_CAPACITY, keep_days, max_mb, on_fail) {
                Ok(generation) => {
                    recorder.record(&RecEvent::RecorderOn);
                    start_retention(app, generation);
                }
                Err(err) => {
                    *lock(&recorder.inner.failed) = Some(err.to_string());
                    stopped(app, &format!("cannot create {}: {err}", dir.display()));
                }
            }
        }
        (false, true, _) => {
            recorder.record(&RecEvent::RecorderOff);
            recorder.stop(false);
        }
        _ => {}
    }
}

/// The recorder turned itself off: it shows as off (in memory only; the file keeps `enabled`)
/// and one notice says why.
fn stopped<R: Runtime>(app: &AppHandle<R>, reason: &str) {
    let state = app.state::<AppState>();
    let snapshot = {
        let mut st = state.write();
        st.settings.recorder.enabled = false;
        st.snapshot()
    };
    settings::emit(app, &snapshot);
    crate::approvals::notice(app, &format!("{STOPPED_PREFIX}{reason}"));
}

/// Retention every [`RETENTION_EVERY`] while start `generation` lasts, with the settings of the
/// time.
fn start_retention<R: Runtime>(app: &AppHandle<R>, generation: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(RETENTION_EVERY).await;
            let state = app.state::<AppState>();
            if state.recorder.generation() != generation {
                return;
            }
            let (keep_days, max_mb) = {
                let st = state.read();
                (st.settings.recorder.keep_days, st.settings.recorder.max_mb)
            };
            let Some(dir) = state.recorder.dir() else { return };
            let _ = tauri::async_runtime::spawn_blocking(move || {
                if let Err(err) = retain(&dir, keep_days, max_mb, crate::claude::live::now_ms()) {
                    eprintln!("recorder: retention failed: {err}");
                }
            })
            .await;
        }
    });
}

/// The app is exiting: `app_stop` (once), then the writer finishes what is queued.
pub fn on_exit<R: Runtime>(app: &AppHandle<R>) {
    let recorder = app.state::<AppState>().recorder.clone();
    if recorder.take_stop() {
        recorder.record(&RecEvent::AppStop);
        recorder.stop(true);
    }
}

#[cfg(test)]
mod tests;
