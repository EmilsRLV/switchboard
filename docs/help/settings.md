# Settings & diagnostics

Switchboard keeps its settings in `settings.json`, with `workspace.json` and `keybindings.json` beside it, in
its config folder: `%APPDATA%\switchboard` on Windows, `$XDG_CONFIG_HOME/switchboard` (usually
`~/.config/switchboard`) on Linux. You change settings by editing the file; the settings pane only shows them.

## Opening and editing

- `ctrl+,` opens and closes the settings pane, as does **Open settings**.
- **Reveal settings file** (or **Reveal file** in the pane) shows the file in the file manager.
- A saved change applies at once. Missing keys take their defaults; unknown keys are ignored. A file that does
  not parse keeps the last good settings, and a banner names the line.

Settings you are likely to change: `claude.path` and `git.path`, the launch sheet's `defaults`,
`worktrees_root` (where [worktrees](branches.md) go), `external_editor` (such as `code -g {file}:{line}`),
`shell`, the `notifications` switches, and `peers.nudge`.

`agents` lists other coding agents for the launch sheet, such as `{ "name": "kimi", "command": "kimi",
"args": [], "env": { "KIMI_API_KEY": "${env:KIMI_API_KEY}" } }`. An `env` value written `${env:NAME}` is read
from Switchboard's environment; any other value is stored in plain text. A bad entry is left out with a
banner, and the pane shows env names only.

## The settings pane

**File**, **Binaries** (the `claude` and `git` found; **Re-detect binaries** looks again), **Agent actions**
(see [Approvals](tool.md#approvals)), **Effective settings**, and **Diagnostics**, which refreshes every two
seconds:

- the local endpoint's counts of events and refused requests, and **Recent MCP refusals**;
- **Performance**: start-up time, typing delay and the memory target;
- **Keybindings**: whether `keybindings.json` loaded, with each error, warning and conflict on its own line
  (see [Changing keys](keyboard.md#changing-keys)).

A row that needs you is highlighted. When `claude` cannot be found, a banner says where Switchboard looked;
the canvas still works.

## Recording

**Start recording** keeps a local log of events (launches, clears, state changes, refusals, errors) in
`recordings/` in the config folder, never prompts, terminal output, file contents, env values or tokens. A
`rec` mark shows at the canvas's top-right while it is on; **Stop recording** ends it. Besides first-launch
detection, `recorder.enabled` is the only setting Switchboard writes. **Export recording…** saves a time
window as one `.zip` to send; **Open recordings folder** shows the files.

## Quitting

`ctrl+q` (**Quit**) closes Switchboard. Every terminal it runs ends with it, sessions included. With
`close_to_tray` on, closing the window only hides it.
