---
title: 'Story 12.4: The activity recorder'
type: 'feature'
created: '2026-11-26'
status: 'done'
baseline_commit: '25e9480d93135c645070efbdb209b090aceae25e'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-12-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** When something odd happens there is no record to look back at, so the operator has to describe it from memory.

**Approach:** An opt-in, local-only recorder appends one JSON line per notable event to a dated file. It is always visibly marked while on, trims itself, and exports a time window as one `.zip` the operator can hand over. Screenshots are split off to a follow-up (see `deferred-work.md`).

## Boundaries & Constraints

**Always:**
- **Settings.** `settings.json` gains `recorder: {enabled:false, screenshots:"off", interval_s:60, keep_days:7, max_mb:200}`.
  - `screenshots` is accepted and validated (`off|on-error|interval`) but has no effect yet.
  - Clamp `interval_s ≥ 15`, `keep_days 1–90` and `max_mb 20–2000`, and reset an unknown `screenshots` value, with banner `settings.recorder`.
- **Start recording / Stop recording** (palette, bindable, with `when` on the current state) set only `recorder.enabled` in `settings.json`.
  - The write patches that one key and keeps every other key, value and the key order. A missing `recorder` object is added.
  - This is the only setting the app writes besides first-launch detection, and the README says so.
- **`rec` mark.** While recording, a small `rec` mark sits at the canvas's top-right, with the tooltip `Recording · <folder>`.
- **Files.** One JSON line per event in `recordings/<YYYY-MM-DD>.jsonl` (UTC date) in the config folder beside `state.json`.
  - Each line is `{"t":"<RFC 3339 UTC with ms>","kind":"…",…}`.
  - Nothing is written while recording is off.
- **Events**, from a closed typed enum:
  - **App:** `app_start`, `app_stop`, `recorder_on`, `recorder_off`.
  - **Sessions:** `session_launch`, `session_resume`, `session_fork`, `session_stop`, `session_clear` and `session_exit`. Each carries the id, project id, name, the agent name, and flags such as model, permission mode, worktree and branch. They never carry the prompt or the system prompt.
  - **Agents:** `agent_start`, `agent_stop`, `agent_exit`.
  - **Live state:** `live_state` with `{id, from, to, cause: hook|poll}`.
  - **Refusals:** `hook_refused` and `mcp_refused`, carrying the Diagnostics reason and never a token.
  - **Edges:** `edge_add`, `edge_remove`, `edge_label`, `edge_inject` (id, kind, result).
  - **Groups:** `group_change` (op, group id, project id).
  - **UI:** `banner_shown` and `banner_cleared` (id, text), and `notice` (text).
  - **Errors:** `ipc_error` (command, message) and `frontend_error` (message, stack).
  - **Recorder:** `dropped` (count).
- **Writer.** One Rust task with a bounded channel. If the channel is full, the line is dropped and counted, and a `dropped` line is written once it drains. Recording never blocks the UI, a launch or a hook reply.
- **Retention** runs when the recorder starts and hourly after that. It deletes whole days, oldest first, while files are older than `keep_days` or the folder is over `max_mb`. It never deletes the current day's file, and it only touches `*.jsonl` directly inside `recordings/`.
- **Export recording…** opens a small pane.
  - The pane offers presets (last 15 min, last hour, today (local midnight), and from–to), then a Rust save dialog.
  - The result is one `.zip` holding `recording.jsonl` (the lines whose `t` falls in the window, in order) and `README.txt`.
  - `README.txt` gives the app version, the OS and the settings JSON. In that JSON every `agents[].env` value is replaced by `"…"`, and every path under the home folder, in the README and in the lines, is shown as `~`.
- **Open recordings folder** opens the folder in the file manager.
- If recording has never been turned on (there is no `recordings/` folder), Export and Open show the notice `Nothing recorded yet. Run Start recording first.`
- **A test** builds every event from inputs that hold sentinel prompt, system-prompt, env-value, terminal-output and file-content strings, and asserts that no serialised line contains any of them.

**Never:**
- Networking or telemetry.
- Recording terminal bytes, prompts, env values, tokens or file contents.
- A banner for a recorder I/O failure. Instead, the recorder disables itself for the session and shows one notice: `Recording stopped: <reason>`.
- Writing outside `recordings/`, except the `enabled` patch and the user-chosen export path.
- Screenshots.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected | Error handling |
|---|---|---|---|
| Off | default settings, launch a session | no `recordings/` folder | — |
| Start | Start recording | `settings.json` `recorder.enabled:true`, other keys and order unchanged; `rec` shown; `recorder_on` line | write fails → notice, stays off |
| Launch with prompt | prompt `SECRET` | `session_launch` line without `SECRET` | — |
| Bad settings | `interval_s:5`, `keep_days:400`, `screenshots:"x"` | 15 / 90 / `off`, one `settings.recorder` banner | — |
| Flood | channel full | lines dropped, then one `dropped` line with the count | UI not blocked |
| Retention | 10 days of files, `keep_days:7` | the 3 oldest days deleted, today kept | non-`.jsonl` files untouched |
| Export | last hour, file chosen | zip with the in-window lines + `README.txt`, home paths as `~`, agent env values `"…"` | dialog cancelled → nothing |
| Never on | Export / Open folder | notice `Nothing recorded yet. Run Start recording first.` | — |

</frozen-after-approval>

## Code Map

- `src-tauri/src/settings/`:
  - `mod.rs:52`: `Settings` gains `recorder: RecorderSettings` (struct-level `serde(default)`, with snake_case keys like the rest).
  - `store.rs:49` `validate`: copy the poll clamp at :59–75 and add the `settings.recorder` banner.
  - `paths.rs`: add `recordings_dir()` / `recordings_dir_in(config)` beside `state_path` :55.
  - Patched write: read the file into a `serde_json::Value`, set `recorder.enabled`, then write it back with `persist::write_atomic_json` (`persist.rs:75`). Add the `preserve_order` feature to `serde_json` in `Cargo.toml` so the order is kept. The settings watcher (`mod.rs:592`) reloads the self-write, which is harmless.
- **New `src-tauri/src/recorder/`**:
  - `RecEvent` enum (`serde(tag="kind", rename_all="snake_case")`).
  - `Recorder` state, managed by Tauri, holding `Option<Sender>` (bounded tokio mpsc, about 1024), the drop counter and a self-disable flag.
  - `record(app, event)`, which never blocks (`try_send`).
  - The writer task, using a small civil-date function from `SystemTime`. There is no chrono, and none is to be added. Model it on `live::now_ms` (`claude/live.rs:977`) and `claude/discover.rs:195`.
  - Retention, run at start and then in a `tokio::time::sleep(3600s)` loop as `live.rs:1019` does.
  - Export: filter, sanitise, zip.
  - Turn recording on and off when the settings reload changes `enabled`.
- **New dependency `zip`** (`default-features = false`, `features = ["deflate"]`). It is justified because the export must be one archive. Its deflate backend, `flate2`/`crc32fast`, is already in `Cargo.lock`.
- **Call sites** (one `recorder::record` each, using only metadata):
  - **App:** `lib.rs:234` setup (start), and `lib.rs:134` `on_run_event` Exit, guarded so it runs once.
  - **Sessions** (`ipc/mod.rs`):
    - `run_launch` :2320 for launch;
    - `resume_session` :2175;
    - `fork_session` :2211;
    - `stop_session` :2046;
    - the exit closure at about :2482.
  - **Clear:** `graph::record_clear` (`graph/mod.rs:917`), but only when it returns true.
  - **Agents:** `agents.rs` `start` :372, `stop` :425, `on_exit` :344.
  - **Live state:** `claude/live.rs` `apply_and_emit` :1058 (poll) and `hook_and_emit` :1090 (hook). Diff the old and new state for each id.
  - **Refusals:** `claude/hooks.rs` `refuse` :648 and `note_mcp_refusal` :429.
  - **Edges and groups:** `graph/mod.rs` edges at :2152, :2350 and :2373, groups at :1930–2021, and `claude/live_edges.rs` `mark` :418 for injection.
- **IPCs** (registered in `lib.rs` `generate_handler!`):
  - `recorder_set_enabled(bool)`;
  - `recorder_log(event)`, which accepts only the frontend kinds `banner_shown`, `banner_cleared`, `notice`, `ipc_error` and `frontend_error`;
  - `recorder_export(from_ms, to_ms)`, which shows the save dialog via `DialogExt` `blocking_save_file` as `project_pick_folder` does at `ipc/mod.rs:163`;
  - `recorder_open_folder`, modelled on the opener `open_path` use in `settings_reveal` :67.
- **Frontend:**
  - `src/ipc/index.ts` `call()` :1146: on a rejection, fire-and-forget `recorder_log ipc_error`, but not for the recorder's own commands.
  - `src/main.tsx` or `App.tsx`: `window.onerror` and an `unhandledrejection` listener send `frontend_error`. Do this only while recording is enabled, read from the settings store.
  - `Banners.tsx:18`: diff the merged banner ids and send shown/cleared.
  - `state/ui.ts:208` `showNotice`: send `notice`.
- **Commands:** new `src/commands/recorder.ts` (Start, Stop, Export recording…, Open recordings folder), registered in `builtins.ts` beside `settings.reveal` :445. Update the counts in `builtins.test.ts`.
- **Export pane:** a new `Pane` value (`state/ui.ts:35`) and a new `src/components/ExportRecordingPane.tsx` modelled on `ImportPane.tsx`, using radio presets and two `datetime-local` inputs for from–to.
- **`rec` mark:** inside `div.canvas` (`Canvas.tsx:198`), an absolute top-right element (copy the `.ghost-layer` approach at `canvas.css:48`). It uses tokens only: muted mono `--text-xs` with no accent, and it must pass `src/theme/design.test.ts`.
- **Docs:**
  - `docs/help/settings.md` gains a `## Recording` section (150–400 words in total; trim other text if needed).
  - The README's `## Settings` :1752 and "Where things live" :63.
  - `ROADMAP.md`, `CHANGELOG.md` Unreleased › Settings, and PRD FR-SYS-7 in `_bmad-output/planning-artifacts/prd.md`.
  - `docs/DESIGN.md` gets the `rec` mark.

## Tasks & Acceptance

**Execution:**
- [x] `src-tauri/src/settings/{mod,store,paths}.rs`, `Cargo.toml` -- recorder settings, the clamp banner, the path and the patched `enabled` write -- tests for the clamps, the order-preserving patch and the added `recorder` object.
- [x] `src-tauri/src/recorder/` -- the event enum, writer, drop counter, retention and export -- tests for the line format, the privacy sentinel test, drop/drain, retention order and today kept, the window filter, and the `~` and env sanitising.
- [x] Call sites as in the Code Map, plus the four IPCs in `lib.rs` -- one fixture test that drives a launch with a prompt through a recorder on a temp dir.
- [x] `src/ipc/index.ts`, `src/App.tsx`, `Banners.tsx`, `state/ui.ts` -- the frontend events -- vitest tests for the banner diff and the IPC-error hook (which must not recurse).
- [x] `src/commands/recorder.ts`, `builtins.ts`, `ExportRecordingPane.tsx`, `Canvas.tsx`, `canvas.css` -- the commands, the pane, the `rec` mark and the never-on notice -- vitest tests.
- [x] Docs as in the Code Map.

**Acceptance Criteria:**
- Given recording is off, when the palette opens, then **Start recording** is listed and **Stop recording** is not. After Start, the reverse is true and the `rec` mark is shown.
- Given recording is on and a session is cleared with `/clear`, then a `session_clear` line names the card's node id and the new real id.

## Implementation Notes

- Launch, resume and fork are all recorded once, in `run_launch`.
- Hook and MCP refusals reach the recorder through `Hooks::set_on_refusal`, because `Hooks` has no app handle.
- Edge injection is recorded in `live_edges::change`, which covers every live-edge state change.
- A fifth command, `recorder.save`, exists because the command audit requires the sheet's Save button to run a command.
- `recorder_export` with no bounds only checks that the folder exists, so Export can show the never-on notice before the sheet opens.
- `preserve_order` made four existing tests sort their keys.
- `zip` uses the `deflate` feature, which also adds the small pure-Rust `zopfli` crate; `deflate-flate2` alone does not compile in zip 2.6.1.
- Edge events write the edge's kind as `edge_kind`, because `kind` is the line's event tag. The first version let the edge's kind overwrite the tag; an IPC test caught it during the review fixes.
- The Banners diff runs through `recordBannerChanges` (`src/state/recorder.ts`), so it can be tested without a DOM.
- Two tests check less than their names say: the failed-export cleanup after create, and a stale writer's failure.
- Manual checks not run.

## Spec Change Log

## Review Triage Log

| # | Source | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind, edge | A stale writer's failure calls `on_fail` outside the generation check | medium | `start`: `on_fail(reason)` runs whatever the generation, so `stopped()` turns a newer recording off in memory and shows the notice | patch |
| 2 | blind, edge | Stop then quick Start gives two writers on one day file; the old handle is detached and its drop count wiped | medium | `stop(false)` keeps the handle, and `start` overwrites it without joining, then runs `dropped.store(0)` | patch |
| 3 | edge | A thread spawn failure leaves `tx` set | low | Spawn failure is not met in practice; the fix adds an error branch | reject |
| 4 | edge | Two concurrent `sync` calls double `recorder_on` and retention | low | The IPC reload and the debounced watcher reload run in sequence; the second sees `is_on()` | reject |
| 5 | edge | The patch succeeds, then reload rejects a typed-invalid file, and Start replies Ok | low | The reload failure shows its own banner and the snapshot shows off; rare | reject |
| 6 | edge | Invalid UTF-8 in a day file fails the whole export | low | `read_to_string` errors on a line cut by a crash; a lossy read is a direct correction | patch |
| 7 | edge | Export holds a whole day file in memory | low | Only a flood near `max_mb` makes it big; streaming is a rewrite | reject |
| 8 | blind, edge | `~` replacement is a plain substring match: sibling prefixes are mangled and differently-cased Windows paths leak | medium | `tilde` uses `str::replace`, case-sensitive and without a path boundary | patch |
| 9 | edge | `agents[].args` in the README can hold secrets | low | The intent names env values only; args are the operator's own command line, shown in a README they read before sending | reject |
| 10 | blind, edge | Free-text frontend fields are unbounded, have no rate limit, and the privacy claim is too wide | low | The intent lets banners, notices and errors carry text; the bounded channel drops a flood; a cap adds guards | reject |
| 11 | blind | `max_mb` is not a hard cap within today | false | The intent keeps today's file and runs retention at start and hourly; the code matches | reject |
| 12 | blind, edge, vg | No-op group changes are still recorded | low | `mutate_workspace` returns Ok on `Ok(false)`; it needs a same-label rename or the same colour; the fix adds flags | reject |
| 13 | edge | A pruned empty group gets no delete line | low | The add or remove line is present; the fix adds capture logic | reject |
| 14 | blind | Agent restart is not recorded, so its exit has no start | low | `agents::restart` has no record; a one-line direct addition | patch |
| 15 | blind | A failed export leaves a truncated zip | low | `File::create` comes before the writes; deleting on error is direct | patch |
| 16 | blind | `preserve_order` changes key order across the crate | false | Struct serialisation is unchanged; only `Value` maps keep insertion order, and no consumer needs sorted keys | reject |
| 17 | blind | The enabled patch loses the file's formatting | low | Keys, values and order are kept as the intent says; a text-level edit would be a rewrite | reject |
| 18 | blind | `clear_failed` runs before the patch, so a failed Start can restart recording on the next reload | low | The order in `recorder_set_enabled`; moving one line is direct | patch |
| 19 | blind | `set_on_clear`'s doc comment moved onto `set_on_refusal` | low | The insertion point in hooks.rs; a direct move | patch |
| 20 | blind | settings.md dropped unrelated help content | medium | The diff removes the XDG path, Diagnostics refresh, Performance details, keybinding detail, the agents banner, Reveal file, "canvas still works" and "sessions included" | patch |
| 21 | blind | `recorderCheck` overloads export; the filename uses the UTC date; `EdgeInfo.result` mixes status and error | low | Design nits with no named user harm beyond a near-midnight filename date | reject |
| 22 | edge | A `To` with seconds still gets +59 999 ms | low | `datetime-local` without `step` has no seconds | reject |
| 23 | edge | Impossible dates roll over | false | `datetime-local` cannot produce 2026-02-31 | reject |
| 24 | vg, blind | Session resume, fork, stop and exit lines are untested at their call sites | medium | Pre-verified gap | patch |
| 25 | vg | Agent start, stop and exit lines and the exit code are untested | medium | Pre-verified gap | patch |
| 26 | vg | The `live_state` cause (hook vs poll) is untested at its call sites | medium | Pre-verified gap | patch |
| 27 | vg | Refusal reasons and their reporting are untested | medium | Pre-verified gap | patch |
| 28 | vg | Edge and group lines, and the cooperate kind, are untested at their call sites | medium | Pre-verified gap | patch |
| 29 | vg | Staying off after a failure and a reload is untested | medium | Pre-verified gap | patch |
| 30 | vg | Notice and banner sends are untested | medium | Pre-verified gap | patch |

## Design Notes

The export runs entirely in Rust: the frontend passes epoch-ms bounds, worked out in local time so that "today" means the local day, and Rust reads the UTC-dated files that overlap that window. Files are named by UTC date to avoid a timezone crate. Time-zone-correct names can come later.

Banner and notice events are taken on the frontend, because that is where every banner source is merged. The Rust side has no single choke point for banners.

## Verification

**Commands:**
- `cd src-tauri && cargo test` -- expected: passes. Cargo needs the MSVC environment here: run `cmd //c "C:\Users\emils\AppData\Local\Temp\claude\74a9270c65f00d39\637eb6b4-029d-4b4e-bdfa-6e8e3ba31ee2\scratchpad\cargo.cmd" test` (it calls vcvars64, then `cargo` in `src-tauri`). Write files with LF line endings.
- `npm test` -- expected: passes
- `npx tsc --noEmit` -- expected: no errors

**Manual checks:**
- Start recording and launch, clear and stop a session, then Export the last 15 minutes. Open the zip: the lines are present, with no prompt text, and home paths show as `~`.
