// The one place the frontend calls into Rust. Every command gets a typed
// wrapper here; nothing else imports `@tauri-apps/api/core` or `/event` directly.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

/** Mirrors `ipc::AppInfo` in `src-tauri/src/ipc/mod.rs`. */
export type AppInfo = {
  name: string;
  version: string;
};

/** Mirrors `settings::Settings` (the on-disk `settings.json` schema, version 1). */
export type Settings = {
  version: number;
  claude: { path: string | null };
  git: { path: string | null };
  defaults: {
    model: string | null;
    effort: string | null;
    permission_mode: string | null;
  };
  worktrees_root: string | null;
  external_editor: string | null;
  shell: string | null;
  theme: string;
  poll: { agents_ms: number; git_ms: number };
  /**
   * Which attention states send an OS toast while the window is unfocused (Story 3.3); `review`
   * (Story 7.4): a session's review request.
   */
  notifications: { finished: boolean; waiting: boolean; review: boolean; tray: boolean };
  /** Peer messaging (Story 7.3): nudge a session with new messages once it is idle. */
  peers: { nudge: boolean };
  /**
   * Story 9.2: closing the main window hides it to the tray (minimizes it on Linux; sessions keep
   * running) instead of quitting. Off by default. Rust reads it at close time; without a tray,
   * closing always quits. `notifications.tray`: the one toast of the first such close per run.
   */
  close_to_tray: boolean;
  /**
   * Story 12.2: other coding agents the launch sheet can start (Kimi Code, Qwen Code, …). `args`
   * are separate arguments; an `env` value written `${env:NAME}` is read from Switchboard's own
   * environment at start. Absent in a file from before this story.
   */
  agents?: AgentSetting[];
  /**
   * Story 12.4: the opt-in, local-only activity recorder. Start / Stop recording patch only
   * `enabled`; `screenshots` is validated but has no effect yet. Absent in a file from before
   * this story.
   */
  recorder?: RecorderSettings;
};

/** Mirrors `settings::RecorderSettings` (Story 12.4). */
export type RecorderSettings = {
  enabled: boolean;
  screenshots: "off" | "on-error" | "interval";
  interval_s: number;
  keep_days: number;
  max_mb: number;
};

/**
 * The events the frontend may record (Story 12.4, `recorder::RecEvent`'s frontend kinds); Rust
 * refuses any other kind and writes nothing while recording is off.
 */
export type FrontendRecEvent =
  | { kind: "banner_shown"; id: string; text: string }
  | { kind: "banner_cleared"; id: string; text: string }
  | { kind: "notice"; text: string }
  | { kind: "ipc_error"; command: string; message: string }
  | { kind: "frontend_error"; message: string; stack: string | null };

/** Mirrors `settings::AgentSetting` (Story 12.2): one entry of `settings.agents`. */
export type AgentSetting = {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};

/** Mirrors `settings::BinaryStatus`. */
export type BinaryStatus = "pending" | "found" | "missing" | "configured_missing" | "version_failed";

/** Mirrors `settings::Binary`. */
export type Binary = {
  name: string;
  path: string | null;
  version: string | null;
  status: BinaryStatus;
  /** True when the path came from `settings.json` rather than detection. */
  configured: boolean;
};

/** Mirrors `settings::Banner`: an ambient notice derived from state, gone when the cause is. */
export type Banner = {
  id: string;
  text: string;
};

/** Mirrors `settings::Snapshot`: what `settings_get` returns and `settings://changed` carries. */
export type SettingsSnapshot = {
  /** Absolute path of `settings.json`; `null` when no config dir could be determined. */
  path: string | null;
  settings: Settings;
  binaries: { claude: Binary; git: Binary };
  banners: Banner[];
};

/** Event name Rust emits with a fresh `SettingsSnapshot` on every change. */
export const SETTINGS_CHANGED_EVENT = "settings://changed";

/**
 * Mirrors `settings::keybindings::KeybindingsFile` (Story 9.4): `keybindings.json` beside
 * `settings.json`, unparsed. `text` is `null` when the file does not exist; `error` says why it
 * could not be read. The frontend parses it (`state/keybindings.ts`).
 */
export type KeybindingsFile = {
  path: string | null;
  text: string | null;
  error: string | null;
  /** Why Rust could not watch the file (edits then need a restart); `null` while it watches. */
  watchError: string | null;
};

/** Event name Rust emits with the re-read `KeybindingsFile` whenever the file changes. */
export const KEYBINDINGS_CHANGED_EVENT = "keybindings://changed";

// --- app state (`src-tauri/src/appstate.rs`, Story 10.3) ---------------------------------------

/** Mirrors `appstate::Checklist`: the Getting started checklist as `state.json` keeps it. */
export type ChecklistFile = {
  /** The card was shown (a fresh profile, or "Show getting started"). */
  shown: boolean;
  dismissed: boolean;
  /** The step ids done (latched), in checklist order. */
  done: string[];
};

/**
 * Mirrors `appstate::Hints` (Story 11.3): `hidden` is `null` to follow the Getting started card
 * (hints show while it shows), `false` to show them anyway (`hints.show`), `true` to hide them.
 */
export type HintsFile = { hidden: boolean | null };

/** Mirrors `appstate::Tour` (Story 11.6): `done` once the first-run tour was finished or skipped. */
export type TourFile = { done: boolean };

/** Mirrors `appstate::StateSnapshot`: what `state_get`, `checklist_set`, `hints_set`, `tour_set` and `whats_new_seen` return. */
export type AppStateSnapshot = {
  /** `workspace.json` was created on this launch (a fresh profile). */
  firstRun: boolean;
  checklist: ChecklistFile;
  /** The running app version (Cargo's), Story 10.5. */
  version: string;
  /** The version whose changes were last seen; `null` when never recorded. */
  lastSeenVersion: string | null;
  /** The canvas's inline hints setting (Story 11.3). */
  hints: HintsFile;
  /** The first-run tour's state (Story 11.6). */
  tour: TourFile;
};

// --- workspace (`src-tauri/src/graph/mod.rs`, architecture §5.1) ---------------------------

/** Mirrors `graph::Viewport`: the canvas pan offset in pixels and zoom factor. */
export type Viewport = { x: number; y: number; zoom: number };

/** Mirrors `graph::Position`: a node position in canvas (unzoomed) coordinates. */
export type Position = { x: number; y: number };

/** Mirrors `graph::LaunchDefaults`; `null` leaves the choice to `settings.json`. */
export type LaunchDefaults = {
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  /** Story 12.2: the sheet's last Agent choice; absent for `claude`. */
  agent?: string;
};

/** Mirrors `graph::Project` (Story 2.2 fills these in). */
export type Project = {
  id: string;
  path: string;
  label: string;
  position: Position;
  expanded: boolean;
  color: string | null;
  launchDefaults: LaunchDefaults | null;
  /** The "branches" toggle (Story 5.1): its local branches are listed as branch children. */
  showBranches: boolean;
  /** Story 12.3: the group it belongs to; absent (or `null`) when none. */
  groupId?: string | null;
};

/** Story 12.3: the five group colours (`--group-<name>` tokens); mirrors `graph::GROUP_COLORS`. */
export const GROUP_COLORS = ["slate", "sage", "sand", "rose", "sky"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/**
 * Mirrors `graph::Group` (Story 12.3): a named set of projects. It has no position: the frame and
 * the collapsed card are placed from its members.
 */
export type Group = {
  id: string;
  label: string;
  /** One of `GROUP_COLORS`, or `null`. */
  color: string | null;
  collapsed: boolean;
};

/**
 * Mirrors `graph::BranchNode` (Epic 5): a branch the operator moved (Story 5.1, id
 * `<projectId>:<name>`) or created; matched to the discovered branch by project and name.
 */
export type BranchNode = {
  id: string;
  projectId: string;
  name: string;
  worktreePath: string | null;
  position: Position | null;
};

/** Mirrors `graph::SessionRef` (Epic 3). */
export type SessionRef = {
  sessionId: string;
  projectId: string;
  branchId: string | null;
  label: string | null;
  pinned: boolean;
  position: Position | null;
  /** The session this one was forked from (Story 4.4); `null` for the rest. */
  forkedFrom: string | null;
  /**
   * Story 12.1: the ids the session moved to after each `/clear`, oldest first; the last is the
   * id it runs under now. Absent (and never written) while empty.
   */
  clearedInto?: string[];
};

/** Mirrors `graph::NodeRef`; `folder` is an ad-hoc path target that is not a node. */
export type NodeRef = { type: "project" | "branch" | "session" | "folder"; id: string };

/** Mirrors `graph::EdgeKind`: `context` (dashed) or `cooperate` (a double line, undirected). */
export type EdgeKind = "context" | "cooperate";

/** Mirrors `graph::Edge` (Epic 6). */
export type Edge = {
  id: string;
  from: NodeRef;
  to: NodeRef;
  kind: EdgeKind;
  label: string | null;
  createdAt: string;
  /** Story 7.2: "Always for this edge": an agent at one end acts on the other without a toast. Absent: not set. */
  agentAllowed?: boolean;
};

/** Mirrors `live_edges::EdgeState` (Story 6.3; `notified` is a cooperate side's, Story 6.4). */
export type EdgeLiveState = "pending" | "applied" | "notified" | "failed";

/**
 * Mirrors `live_edges::EdgeLive`: what a context edge from a running session does now, or (Story
 * 6.4) one side of a cooperate edge. Runtime only; after an app restart no edge has one.
 */
export type EdgeLive = {
  state: EdgeLiveState;
  /** Why, or what it waits for (`waiting for idle`, `no worktree`, Claude's stdout, ...). */
  detail: string | null;
  /** The edge the entry belongs to. */
  edgeId: string;
  /** The session the edge runs from; a cooperate side's session. */
  sessionId: string;
  /** The folder the edge grants, once resolved. */
  path: string | null;
};

/**
 * What `edges_live_get` returns and `edges://live` carries: every context edge's live state by
 * edge id, and every cooperate side's by `<edgeId>#<sessionId>` (`live_edges::side_key`).
 */
export type EdgesLiveMap = Record<string, EdgeLive>;

/** Event name Rust emits with the whole `EdgesLiveMap` whenever an edge's live state changes. */
export const EDGES_LIVE_EVENT = "edges://live";

/**
 * What `inbox_unread_get` returns and `inbox://unread` carries (Story 7.3): each session's
 * unread peer-message count by session id; a session with none is left out. Runtime only.
 */
export type InboxUnreadMap = Record<string, number>;

/** Event name Rust emits with the whole `InboxUnreadMap` whenever an inbox changes. */
export const INBOX_UNREAD_EVENT = "inbox://unread";

/** Mirrors `review::ReviewPath` (Story 7.4): one path a review request lists. */
export type ReviewPath = {
  /** The resolved absolute path. */
  path: string;
  /** What the pane shows: relative to the session's folder (with `/`), else the absolute path. */
  display: string;
  /** Nothing exists at the path (checked at the request and at each open). */
  missing: boolean;
};

/** Mirrors `review::ReviewRequest` (Story 7.4): a session's last review request. */
export type ReviewRequest = {
  sessionId: string;
  /** The session's name at the time of the request. */
  name: string;
  summary: string;
  /** The session's folder (its cwd). */
  root: string;
  paths: ReviewPath[];
  /** ISO 8601 UTC. */
  at: string;
  /** Rises with every request (any session): tells a replacement from a dismissed toast's request. */
  seq: number;
  /** The node shows the `review` flag (until the review is opened or the flag cleared). */
  flagged: boolean;
};

/** What `review_requests_get` returns and `review://requests` carries: each session's request by session id. */
export type ReviewMap = Record<string, ReviewRequest>;

/** Event name Rust emits with the whole `ReviewMap` whenever a request or flag changes. */
export const REVIEW_REQUESTS_EVENT = "review://requests";

/**
 * Mirrors `review::ReviewTarget` (Story 8.1): what the Review pane reviews. The UI names the node;
 * Rust finds its folder (a project's folder, a branch's linked worktree, a session's cwd).
 */
export type ReviewTarget =
  | { kind: "project"; projectId: string }
  | { kind: "branch"; projectId: string; branch: string }
  | { kind: "session"; sessionId: string };

/** Mirrors `git::diff::Filter`: HEAD vs the working tree, HEAD vs the index, the index vs the working tree. */
export type DiffFilter = "all" | "staged" | "unstaged";

/** Mirrors `git::diff::FileStatus`. */
export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

/** Mirrors `git::diff::ChangedFile`: one row of the changed-files tree. */
export type ChangedFile = {
  /** Relative to the reviewed folder, `/`-separated. */
  path: string;
  /** A rename's old path. */
  oldPath: string | null;
  status: FileStatus;
  added: number;
  removed: number;
  /** No counts and no text: a binary file. */
  binary: boolean;
  /** A submodule: no text. */
  submodule: boolean;
  /** The path is not valid UTF-8 (shown lossily): no text. */
  unreadableName: boolean;
  /** An untracked file over 2 MB: not counted, no text. */
  tooLarge: boolean;
  /** Deleted from the index (`git rm --cached`) and still on disk. */
  onDisk: boolean;
};

/** Mirrors `git::diff::RequestedKey`: a review request's path as the reviewed folder sees it. */
export type RequestedKey = {
  /** As the request names it. */
  display: string;
  /** Relative to the reviewed folder (`""` for the folder itself), like the list's paths; `null` outside it. */
  key: string | null;
  missing: boolean;
  outside: boolean;
};

/** Mirrors `git::diff::ChangeList`: what `review_list` returns. */
export type ChangeList = {
  root: string;
  filter: DiffFilter;
  files: ChangedFile[];
  /** Changed files past the first 5,000, not sent. */
  more: number;
  /** A session target's review request paths, keyed to this folder (empty otherwise). */
  requested: RequestedKey[];
  /** Story 8.4: on a session target, the files its transcript says it edited, keyed like `files` (empty otherwise). */
  touched: string[];
};

/**
 * Mirrors `inbox::CommentState` (Story 8.4): in the inbox waiting, typed into the session, drained
 * by `inbox()`, or pushed out of a full inbox or comment list before it was delivered.
 */
export type CommentState = "queued" | "sent" | "read" | "dropped";

/** Mirrors `inbox::Comment` (Story 8.4): one line comment sent to a session this run. */
export type ReviewComment = {
  id: number;
  sessionId: string;
  /** Relative to the reviewed folder, `/`-separated. */
  path: string;
  line: number;
  /** The line as delivered: `Review comment on <path>:<line>: <comment>`. */
  text: string;
  state: CommentState;
  /** ISO 8601 UTC. */
  at: string;
};

/** Event name Rust emits with every line comment of this run (oldest first) on each change. */
export const REVIEW_COMMENTS_EVENT = "review://comments";

/** Rust's refusal of a comment to a project or a branch; also the disabled command's title. */
export const COMMENTS_GO_TO_A_SESSION = "comments go to a session";

/** Mirrors `git::diff::Content`: a file's two sides, or why they are not shown. `null` where a side does not exist. */
export type DiffContent =
  | { kind: "text"; old: string | null; new: string | null; notUtf8: boolean }
  | { kind: "binary" }
  | { kind: "too_large" }
  | { kind: "submodule" }
  | { kind: "unreadable_name" };

/** Mirrors `git::diff::FileText`: what `review_file` returns. */
export type FileText = { file: ChangedFile; content: DiffContent };

/** Mirrors `git::range::Bases` (Story 8.2): the branch compared, its base and the bases offered. */
export type RangeBases = {
  branch: string;
  /** The base used (the one asked for, else the default); `null` when there is none or the one asked for is not a local branch. */
  base: string | null;
  /**
   * The default base: the repository's default branch (`origin/HEAD`'s name, then `main`, then
   * `master`) when it is a local branch other than this one, else the first other local branch;
   * `null` without another local branch.
   */
  defaultBase: string | null;
  /** Every local branch, sorted by name. */
  bases: string[];
};

/** Mirrors `git::range::RangeList`: what `review_range_list` returns (vs base, or one commit's files). */
export type RangeList = RangeBases & {
  /** The project's folder. */
  root: string;
  /** Why nothing is listed (a base that is not local, no base, no common ancestor, a commit not listed); the bases are still offered. */
  error: string | null;
  /** The project's folder is a subfolder of the repository: only its files are listed. */
  subfolder: boolean;
  /** The commit whose files these are; `null` for vs base. */
  commit: string | null;
  /** Commits on the branch beyond the base (vs base only; 0 for a commit's files). */
  ahead: number;
  files: ChangedFile[];
  /** Files past the first 5,000, not sent. */
  more: number;
};

/** Mirrors `git::range::Commit`: one commit of the branch. */
export type CommitInfo = {
  sha: string;
  short: string;
  subject: string;
  author: string;
  /** Author time, seconds since the epoch (0 when unreadable). */
  at: number;
  /** The first is the one the commit is diffed against; none for a root commit. */
  parents: string[];
};

/** Mirrors `git::range::CommitLog`: what `review_commits` returns. */
export type CommitLog = RangeBases & {
  root: string;
  /** Why nothing is listed; the bases are still offered. */
  error: string | null;
  /** Newest first, at most 200. */
  commits: CommitInfo[];
  /** Commits past the first 200, not sent. */
  more: number;
};

/** Mirrors `git::files::EntryKind` (Story 8.3): a folder, a file, or a link (shown, never followed). */
export type DirEntryKind = "dir" | "file" | "link";

/** Mirrors `git::files::DirEntry`: one entry of a folder in the Review pane's Files mode. */
export type DirEntry = {
  name: string;
  /** Relative to the reviewed folder, `/`-separated: what the UI sends back. */
  path: string;
  kind: DirEntryKind;
  /** git ignores it (or the folder it is in): listed dimmed. */
  ignored: boolean;
  /** The name is not valid UTF-8: listed lossily, never opened. */
  unreadableName: boolean;
};

/** Mirrors `git::files::DirListing`: what `review_dir` returns, one folder's entries. */
export type DirListing = {
  root: string;
  /** The folder listed (`""` for the reviewed folder itself). */
  path: string;
  entries: DirEntry[];
  /** Entries past the first 2,000, not sent. */
  more: number;
};

/** Mirrors `git::files::FileView`: what `review_view` returns (`old` is always `null`). */
export type FileView = { path: string; content: DiffContent };

/** Mirrors `review::ReviewMode` (Story 8.3): the pane's mode, as `o` names it. */
export type ReviewModeWire = "changes" | "files" | "base" | "commits";

/** Rust's refusal of `o` when no external editor is set (`ipc::NO_EDITOR_SET`): the UI then opens Settings. */
export const NO_EDITOR_SET = "No external editor set: add external_editor to settings";

/** Mirrors `graph::Workspace`: the on-disk `workspace.json` schema, version 1. */
export type Workspace = {
  version: number;
  viewport: Viewport;
  projects: Project[];
  branches: BranchNode[];
  sessions: SessionRef[];
  edges: Edge[];
  defaults: LaunchDefaults;
  /** Story 7.2: the agents' act tools ask (`ask`, also when absent) or run without a toast (`allowAll`). */
  agentActions?: AgentActions;
  /** Story 12.3: the project groups; absent while there are none. */
  groups?: Group[];
};

/** Mirrors `graph::AgentActions` (Story 7.2). */
export type AgentActions = "ask" | "allowAll";

/** Mirrors `graph::ChildKind`; `agent` is a run of another coding agent (Story 12.2). */
export type ChildKind = "session" | "branch" | "agent";

/**
 * Mirrors `graph::AgentMeta` (Story 12.2): what an agent card shows. Its state comes from its
 * process only: `running` while `exited` is `null`, else `exited (<code>)`.
 */
export type AgentMeta = {
  /** The `settings.agents` name it runs. */
  agent: string;
  /** ISO 8601 UTC, of the latest start. */
  startedAt: string;
  exited: number | null;
  /** An exit nobody saw: the attention colour and the project's glow until the card is selected. */
  attention: boolean;
};

/**
 * Mirrors `graph::SessionMeta`: what a discovered session's card shows besides its title.
 * Times are ISO 8601 UTC (`2026-10-16T14:33:02.138Z`).
 */
export type SessionMeta = {
  startedAt: string;
  lastActive: string;
  /** The latest `gitBranch` the transcript names; `null` when none. */
  branch: string | null;
  /** Prompts plus assistant replies, sidechains not counted. */
  messages: number;
};

/**
 * Mirrors `graph::ChildNode`: a child of a project as the canvas lays it out, derived by Rust
 * from the discovered sessions, `sessions` and `branches` (or the stub source). `position` is
 * relative to the parent card's top-left and `null` while the child sits in its column slot.
 */
export type ChildNode = {
  id: string;
  projectId: string;
  kind: ChildKind;
  label: string;
  detail: string | null;
  position: Position | null;
  /** A discovered session's facts; `null` for stubs and branches. */
  session: SessionMeta | null;
  /** The branch whose worktree holds the session's `cwd`; `null` under the project root. */
  branchId: string | null;
  /** The session this one was forked from (its ref's `forkedFrom`, Story 4.4); `null` otherwise. */
  forkedFrom: string | null;
  /** Discovered from its transcript (Resume and Fork need one); false for live-only sessions, stubs, branches. */
  hasTranscript: boolean;
  /** A discovered branch's facts (Story 5.1); `null` for sessions and stubs. */
  branch: BranchMeta | null;
  /** Story 12.1: how many times the session was cleared; 0 (or absent) for the rest. */
  clearedCount?: number;
  /** Story 12.1: a cleared session's earlier transcripts, newest first (Earlier transcripts…). */
  earlier?: EarlierTranscript[];
  /** Story 12.1: the transcript a cleared session runs under now; `null` (or absent) when never cleared. */
  currentId?: string | null;
  /** Story 12.2: an agent card's facts; `null` (or absent) for the rest. */
  agent?: AgentMeta | null;
};

/** Mirrors `graph::EarlierTranscript` (Story 12.1): one transcript in a card's clear chain. */
export type EarlierTranscript = {
  id: string;
  title: string;
  /** ISO 8601 UTC. */
  startedAt: string;
};

/** Mirrors `git::WorktreeChip`: the linked worktree holding a branch. */
export type WorktreeChip = {
  /** Canonical when the folder exists; as git printed it otherwise. */
  path: string;
  /** The folder is gone (git reports it prunable, or it no longer exists). */
  missing: boolean;
};

/** Mirrors `graph::BranchMeta`: what a branch card shows besides its name (Story 5.1). */
export type BranchMeta = {
  /** Checked out in the project's own checkout: the card's `*`. */
  head: boolean;
  /** The configured upstream; `null` for a local-only branch (no counts). */
  upstream: string | null;
  ahead: number;
  behind: number;
  /** The upstream is configured but its ref is missing. */
  upstreamGone: boolean;
  /** The linked worktree holding the branch (never the project's own checkout). */
  worktree: WorktreeChip | null;
};

/** Mirrors `graph::NodeKind`: the node types a position can be written for. */
export type NodeKind = "project" | "session" | "branch" | "agent";

/** Mirrors `graph::NodeTarget`: a node named by kind and id. */
export type NodeTarget = { kind: NodeKind; id: string };

/** Mirrors `graph::WorkspaceSnapshot`: what `workspace_get` returns and `workspace://changed` carries. */
export type WorkspaceSnapshot = {
  /** Absolute path of `workspace.json`; `null` when no config dir could be determined. */
  path: string | null;
  workspace: Workspace;
  banners: Banner[];
  /** Mutation counter for this session; a reply older than the stored snapshot is dropped. */
  revision: number;
  /** Every project's children, collapsed ones too, in layout order. */
  children: ChildNode[];
  /** Why a project's last branch read failed (Story 5.1), by project id; the last list is kept. */
  branchErrors: Record<string, string>;
};

/** Event name Rust emits with a fresh `WorkspaceSnapshot` on every change. */
export const WORKSPACE_CHANGED_EVENT = "workspace://changed";

/** Mirrors `graph::AddProjectsResult`: what `workspace_add_projects` replies. */
export type AddProjectsResult = {
  snapshot: WorkspaceSnapshot;
  /** Ids of the projects this call created, in input order. */
  added: string[];
  /** Ids already on the canvas for a given path (highlighted instead of re-added). */
  existing: string[];
  /** Input paths that were not directories, ignored. */
  skipped: string[];
};

// --- git status (`src-tauri/src/git/`) -----------------------------------------------------

/** Mirrors `git::RepoStatus`: the facts a project card shows about a repository. */
export type RepoStatus = {
  /** Branch name, or the short commit when `detached`. */
  branch: string;
  detached: boolean;
  /** Changed entries: staged, unstaged, unmerged and untracked. */
  dirty: number;
  ahead: number;
  behind: number;
};

/** Mirrors `git::ProjectStatus` (internally tagged on `kind`). */
export type ProjectStatus =
  | ({ kind: "repo" } & RepoStatus)
  | { kind: "not_repo" }
  | { kind: "missing" }
  /** `git` could not be started. */
  | { kind: "git_unavailable" }
  /** `git` ran but failed; `message` is its first stderr line. */
  | { kind: "git_error"; message: string };

/** Project id → status, as `projects_status_get` returns and `projects://status` carries. */
export type ProjectStatusMap = Record<string, ProjectStatus>;

/** Event name Rust emits with the whole status map whenever any project's status changes. */
export const PROJECTS_STATUS_EVENT = "projects://status";

// --- Claude project discovery (`src-tauri/src/claude/discover.rs`) --------------------------

/** Mirrors `claude::ClaudeProject`: one directory under `~/.claude/projects`. */
export type ClaudeProject = {
  /** The directory name (`B--projects-ide`). */
  dir: string;
  /** The working directory it stands for (canonical when it exists). */
  cwd: string;
  /** Whether `cwd` is a directory on this machine right now. */
  exists: boolean;
  /** Number of transcripts in the directory. */
  sessions: number;
  /** Already a project node on the canvas (decided by Rust with its own path comparison). */
  on_canvas: boolean;
};

// --- live sessions (`src-tauri/src/claude/live.rs`, Story 3.2) -----------------------------

/**
 * Mirrors `live::SessionState` (internally tagged on `kind`). The poll gives `busy`, `idle`
 * and `other` (any other status, kept verbatim in `raw`); `exited` is a session that left the
 * poll this run; `finished` is a session the poll saw go busy → idle (Story 3.3). `waiting`
 * comes only from hooks (Story 4.3). `starting` is a session the app just launched, before its
 * first output or poll row (Story 4.2).
 */
export type SessionState =
  | { kind: "starting" }
  | { kind: "busy" }
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "finished" }
  | { kind: "exited" }
  | { kind: "other"; raw: string };

/** Mirrors `live::LiveSession`: one session the poll has seen this run. */
export type LiveSession = {
  state: SessionState;
  /**
   * Where the state came from: the poll, the operator's acknowledgement (`ack`), or the app
   * itself (`app`: a launch, its first output, its exit; Story 4.2), or a Claude Code hook
   * (`hook`, Story 4.3; also the keypress that answers a prompt in the session's terminal).
   */
  source: "poll" | "ack" | "app" | "hook";
  pid: number | null;
  kind: string | null;
  name: string | null;
  /** The project whose folder is the session's `cwd`; `null` for an Elsewhere row. */
  project_id: string | null;
  cwd: string;
  /** Milliseconds since the epoch. */
  started_at: number | null;
  /** When it entered `finished` / `waiting` (ms since the epoch); `null` in other states. */
  attention_since: number | null;
  /** A `finished` session's last assistant line (the `Stop` hook), cut to 200 chars; `null` otherwise. */
  last_line: string | null;
  /** A `waiting` session's reason (the hook's message), the card's tooltip; `null` otherwise. */
  detail: string | null;
  /** Story 7.2: the session's `set_status` text until its state changes; `null` (or absent) for none. */
  status_text?: string | null;
};

/** Mirrors `perf::TypingStats`: the typing ring's size, median and p95 (both `null` below 5 samples). */
export type TypingStats = { samples: number; median_ms: number | null; p95_ms: number | null };

/** Mirrors `memlevel::Reported` (Story 9.6): WebView2's memory target level, or `unsupported` off Windows. */
export type MemoryLevel = "normal" | "low" | "unsupported";

/** Mirrors `ipc::PerfReport` (Stories 9.3, 9.6): what `perf_get` returns. */
export type PerfSnapshot = {
  /** Process start → the first canvas frame, once the canvas reported it. */
  startup_ms: number | null;
  typing: TypingStats;
  /** Story 9.6: the memory target level now. */
  memory_level: MemoryLevel;
};

/** Mirrors `hooks::DiagnosticsSnapshot`: what `diagnostics_get` returns (Settings → Diagnostics). */
export type DiagnosticsSnapshot = {
  /** `127.0.0.1:<port>` while the hooks endpoint is up. */
  endpoint: string | null;
  /** Why the endpoint is not up, when it failed. */
  endpoint_error: string | null;
  hook_events: number;
  refused: number;
  session_mismatches: number;
  poll_overrides: number;
  /** `/mcp` requests refused with a 401 (Story 7.1). */
  mcp_refused: number;
  /** The last 20 of them, newest first. */
  mcp_refusals: McpRefusal[];
};

/** Mirrors `hooks::McpRefusal`: one refused `/mcp` request (never any part of the token). */
export type McpRefusal = {
  /** Milliseconds since the epoch. */
  at: number;
  path: string;
  /** `missing token` or `unknown token`. */
  reason: string;
};

/** Mirrors `live::ElsewhereRow`: a live session in a folder that is not on the canvas. */
export type ElsewhereRow = {
  session_id: string;
  state: SessionState;
  name: string | null;
  cwd: string;
  started_at: number | null;
};

/** Mirrors `live::LiveSnapshot`: what `live_sessions_get` returns and `sessions://live` carries. */
export type LiveSnapshot = {
  /** Every session seen this run, by id; exited ones have state `exited`. */
  sessions: Record<string, LiveSession>;
  /** Live sessions in no project's folder, newest first. */
  elsewhere: ElsewhereRow[];
  /** Why live status is unavailable, after three failed polls in a row; `null` otherwise. */
  banner: string | null;
};

/** Event name Rust emits with a fresh `LiveSnapshot` whenever it changes. */
export const LIVE_SESSIONS_EVENT = "sessions://live";

// --- toasts (`src-tauri/src/notify.rs`, Story 3.3) ------------------------------------------

/** Mirrors `notify::RevealRequest`: the session of a toast the operator clicked. */
export type RevealRequest = {
  session_id: string;
  /** The session's project; `null` for an Elsewhere session. */
  project_id: string | null;
  /** Story 7.4: a review request's toast -- open the session's review. */
  review?: boolean;
};

/** Event name Rust emits with a `RevealRequest` when a toast was clicked (the window is already focused). */
export const NOTIFY_REVEAL_EVENT = "notify://reveal";

// --- terminals (`src-tauri/src/pty/mod.rs`, Story 4.1) --------------------------------------

/**
 * Mirrors `pty::TermKind`: a plain shell, a Claude session the app launched (never restarted), or
 * another coding agent (Story 12.2; restarted from its card only).
 */
export type TermKind = "plain" | "session" | "agent";

/** Mirrors `pty::TermInfo`: one terminal and whether its child still runs. */
export type TermInfo = {
  id: string;
  kind: TermKind;
  project_id: string;
  /** The project's label (plain), or the session's name (session). */
  title: string;
  cwd: string;
  /** `null` while the child runs; its exit code after (`-1`: it never started). */
  exited: number | null;
  /** `could not start <shell>: <cause>` when the shell could not be started. */
  error: string | null;
  /** The PTY's size; a view made while hidden is made at it. */
  cols: number;
  rows: number;
  /** A Stop is under way (Story 4.4): from the Stop until the child exits. */
  stopping: boolean;
};

/**
 * Mirrors `pty::DataPayload`: coalesced output (UTF-8 text) of one terminal. `offset` (added
 * to the spec's `{ id, data }`) is the terminal's output byte count at the end of `data`, the
 * count `term_buffer` reports too, so a replayed view drops what it already has.
 */
export type TermData = { id: string; data: string; offset: number };

/** Mirrors `pty::TermBuffer`: the kept output and the byte offset it ends at. */
export type TermBuffer = { data: string; offset: number };

/** Mirrors `pty::ExitPayload`: a terminal's child exited. */
export type TermExit = { id: string; code: number | null };

/** Event name Rust emits with a `TermData`, at most once per 8 ms per terminal. */
export const TERM_DATA_EVENT = "term://data";

/** Event name Rust emits with a `TermExit` when a terminal's child exits. */
export const TERM_EXIT_EVENT = "term://exit";

/** Mirrors `windows::PoppedPayload`: terminal `id` is in pop-out window `label`, or back in the pane (`null`). */
export type TermPopped = { id: string; label: string | null };

/** Mirrors `pty::ClosedPayload`: terminal `id` was closed (`term_close`) and is gone. */
export type TermClosed = { id: string };

/** Event name Rust emits with a `TermPopped` whenever a terminal pops out or returns (Story 4.5). */
export const TERM_POPPED_EVENT = "term://popped";

/** Event name Rust emits with a `TermInfo` when a terminal is restarted (every window learns it runs again). */
export const TERM_INFO_EVENT = "term://info";

/** Event name Rust emits with a `TermClosed` when a terminal is closed (every window forgets it). */
export const TERM_CLOSED_EVENT = "term://closed";

// --- launching sessions (`src-tauri/src/claude/launch.rs`, Story 4.2) ------------------------

/**
 * Mirrors `launch::LaunchRequest`: what the launch sheet sends. `model`, `effort` and
 * `permissionMode` are the sheet's choices; `default` leaves the flag out.
 */
export type LaunchRequest = {
  projectId: string;
  /** The session id `launch_defaults` gave this sheet; Rust refuses any other (a stale or doubled start). */
  sessionId: string;
  name: string;
  model: string;
  effort: string;
  permissionMode: string;
  addDirs: string[];
  /** The first prompt; `null` (or blank) for none. */
  prompt: string | null;
  background: boolean;
  /** Story 5.3: the branch card the sheet was opened on; Rust resolves its folder. `null` on the project's sheet. */
  branch: string | null;
  /** A branch without a worktree: the Start creates it first (Story 5.2's plan), then starts in it. */
  createWorktree: boolean;
  /** The project's sheet only: `claude --worktree <name>` from the repo's top level; `null` for none. */
  worktreeName: string | null;
  /** Story 12.2: a `settings.agents` name to start that agent instead; `null` (or `claude`) starts Claude. */
  agent: string | null;
};

/** Mirrors `launch::WorktreePlanPreview`: the `git worktree add` a branch sheet's Start runs first, or why it would not. */
export type WorktreePlanPreview = { command: string | null; path: string | null; error: string | null };

/** Mirrors `launch::LaunchPrefill`: the sheet's prefill for a project. */
export type LaunchPrefill = {
  /** The fresh session id proposed for this sheet; the launch sends it back. */
  sessionId: string;
  /** `<project label>-<4 hex of the session id the launch will use>`. */
  name: string;
  /** A named model, `default`, or custom text. */
  model: string;
  effort: string;
  permissionMode: string;
  /** Story 5.3: the branch the sheet starts on; `null` (or absent) on the project's sheet. */
  branch?: string | null;
  /** The folder the session would run in, as Rust resolved it; `null` while a worktree plan is refused. */
  targetPath?: string | null;
  /** A branch without a worktree: the command its Start runs first. */
  worktreePlan?: WorktreePlanPreview | null;
  /** The project's sheet of a git project: its top level (`--worktree` runs there); `null` otherwise. */
  repoTop?: string | null;
  /** Story 6.2: the folders the project's outgoing context edges grant (Rust resolved them); the sheet prefills its add-dirs. */
  addDirs?: EdgeDir[];
  /** The project's context edges whose target gives no folder (the sheet's `not added:` line). */
  skipped?: SkippedEdge[];
  /** Story 12.2: the Agent the sheet opens with: the project's last choice while still configured, else `claude`. */
  agent?: string;
  /** Story 12.2: the configured agents the Agent select offers after `claude`; empty (no field) when none, and on a branch's sheet. */
  agents?: string[];
};

/** Mirrors `graph::EdgeDir`: a folder a context edge grants, and the label of the edge's target (`via edge → <via>`). */
export type EdgeDir = { path: string; via: string };

/** Mirrors `graph::SkippedEdge`: a context edge whose target gives no folder, and why (`no worktree`, `folder missing`, `not found`). */
export type SkippedEdge = { label: string; reason: string };

/** Mirrors `ipc::LaunchChoices`: the model, effort and permission mode a launch used (`default`: no flag). */
export type LaunchChoices = { model: string; effort: string; permission_mode: string };

/**
 * Mirrors `ipc::LaunchResult`: the new session, the terminal it runs in and the choices it used;
 * for Resume and Fork (Story 6.2) the context edges whose target gave no folder.
 */
export type LaunchResult = { session_id: string; term: TermInfo; choices: LaunchChoices; skipped?: SkippedEdge[] };

// --- worktrees (`src-tauri/src/git/worktree.rs`, Story 5.2) ---------------------------------

/** Mirrors `worktree::WorktreeMode`: a new branch from a base, or an existing local branch. */
export type WorktreeMode = "new" | "existing";

/** Mirrors `worktree::WorktreeRequest`: what the "New worktree" sheet asks for. */
export type WorktreeRequest = {
  mode: WorktreeMode;
  /** The new branch's name (`new`) or the existing branch (`existing`). */
  branch: string;
  /** The base of a new branch; `null` means the default base. Ignored for `existing`. */
  base: string | null;
};

/**
 * Mirrors `worktree::WorktreePreview`: the sheet's choices and, for the request, the exact
 * command and folder Rust would run -- or why nothing would run. Both `null` and no error for a
 * blank new-branch name.
 */
export type WorktreePreview = {
  /** Every local branch (the base select), in card order. */
  branches: string[];
  /** Local branches with no worktree and not checked out anywhere (the existing select). */
  available: string[];
  /** The checked-out branch, else the repo's default branch; `null` with no branches. */
  defaultBase: string | null;
  command: string | null;
  path: string | null;
  error: string | null;
};

/** Mirrors `ipc::WorktreeAdded`: the snapshot once the branches were re-read, and the new card's id. */
export type WorktreeAdded = { snapshot: WorkspaceSnapshot; branchId: string };

/**
 * Mirrors `worktree::RemoveCheck` (Story 5.4): what the "Remove worktree" sheet shows, read-only.
 * Rust owns the checks and every command's text.
 */
export type RemoveWorktreeCheck = {
  branch: string;
  /** The worktree folder (canonical when it exists). */
  path: string;
  /** The folder is gone: Remove clears that one stale record. */
  missing: boolean;
  locked: boolean;
  /** Modified and untracked files inside it; 0 when missing or locked. */
  dirty: number;
  /** What Remove runs: `git worktree remove <path>` (a missing folder too). */
  command: string;
  /** What the second confirm runs while dirty: `git worktree remove --force <path>`. */
  forceCommand: string | null;
  /** What runs after the remove when "Also delete branch" is ticked: `git branch -d <name>`. */
  deleteCommand: string;
  /** Why nothing may run (`locked` or `locked: <reason>`, a session running in it); `null` when it may. */
  refusal: string | null;
};

/** Mirrors `ipc::WorktreeRemoved`: the snapshot once re-read, and how the branch delete went. */
export type WorktreeRemoved = { snapshot: WorkspaceSnapshot; branchDeleted: boolean; deleteError: string | null };

// --- agent approvals (`src-tauri/src/approvals/mod.rs`, Story 7.2) --------------------------

/** Mirrors `approvals::PendingRequest`: an agent's act-tool call waiting on the operator. */
export type PendingRequest = {
  id: string;
  /** The caller's session id. */
  caller: string;
  callerName: string;
  /** `start_session`, `link` or `unlink`. */
  tool: string;
  /** What will happen, in words: `start a session on ui`. */
  action: string;
  /** The exact argv a start runs as one line, or the edge described (mono). */
  detail: string;
  /** A start's argv, one entry per argument; `null` for a link. */
  argv: string[] | null;
  /** "Always for this edge" is offered: a stored edge joins the caller and the target. */
  always: boolean;
  /** The other node of the pair Always is about, as the operator reads it (`ui`, `ui:feat`); `null` when none. */
  target: string | null;
  /** Milliseconds since the epoch. */
  createdAt: number;
  /** When it is denied unanswered (ms since the epoch). */
  deadline: number;
};

/** Mirrors `approvals::Answer`. */
export type ApprovalAnswer = "allow" | "deny" | "always";

/** Event name Rust emits with every pending request (oldest first) whenever the list changes. */
export const APPROVALS_EVENT = "approvals://pending";

/** Event name Rust emits with the one-line notice of an act that ran without a toast. */
export const APPROVAL_NOTICE_EVENT = "approvals://notice";

/** Event name Rust emits with the `TermInfo` of a session an agent started (in the background). */
export const AGENT_STARTED_EVENT = "approvals://started";

/** Return type of every command, keyed by command name. */
type Commands = {
  app_info: AppInfo;
  settings_get: SettingsSnapshot;
  settings_reveal: void;
  open_url: void;
  keybindings_get: KeybindingsFile;
  state_get: AppStateSnapshot;
  checklist_set: AppStateSnapshot;
  hints_set: AppStateSnapshot;
  tour_set: AppStateSnapshot;
  whats_new_seen: AppStateSnapshot;
  binaries_redetect: SettingsSnapshot;
  workspace_get: WorkspaceSnapshot;
  workspace_set_viewport: WorkspaceSnapshot;
  project_pick_folder: string | null;
  workspace_add_projects: AddProjectsResult;
  workspace_set_expanded: WorkspaceSnapshot;
  project_set_show_branches: WorkspaceSnapshot;
  worktree_preview: WorktreePreview;
  worktree_add: WorktreeAdded;
  worktree_remove_preview: RemoveWorktreeCheck;
  worktree_remove: WorktreeRemoved;
  workspace_move_node: WorkspaceSnapshot;
  workspace_move_nodes: WorkspaceSnapshot;
  group_create: WorkspaceSnapshot;
  group_add: WorkspaceSnapshot;
  group_remove: WorkspaceSnapshot;
  group_rename: WorkspaceSnapshot;
  group_set_color: WorkspaceSnapshot;
  group_collapse: WorkspaceSnapshot;
  group_delete: WorkspaceSnapshot;
  workspace_relayout_children: WorkspaceSnapshot;
  edge_add: Edge;
  edge_set_label: WorkspaceSnapshot;
  edge_remove: WorkspaceSnapshot;
  edges_live_get: EdgesLiveMap;
  inbox_unread_get: InboxUnreadMap;
  review_requests_get: ReviewMap;
  review_open: ReviewRequest;
  review_clear: void;
  review_list: ChangeList;
  review_file: FileText;
  review_range_list: RangeList;
  review_range_file: FileText;
  review_commits: CommitLog;
  review_dir: DirListing;
  review_view: FileView;
  review_open_editor: void;
  review_touched: string[];
  review_comment: ReviewComment;
  review_comments_get: ReviewComment[];
  edge_live_retry: void;
  edge_restart_with_flags: LaunchResult;
  claude_projects_list: ClaudeProject[];
  projects_status_get: ProjectStatusMap;
  live_sessions_get: LiveSnapshot;
  session_acknowledge: LiveSnapshot | null;
  workspace_remove_project: WorkspaceSnapshot;
  project_open_editor: void;
  project_open_folder: void;
  project_reveal_claude_dir: void;
  app_quit: void;
  term_open: TermInfo;
  term_write: void;
  term_resize: void;
  term_buffer: TermBuffer;
  term_restart: TermInfo;
  term_kill: void;
  term_list: TermInfo[];
  launch_defaults: LaunchPrefill;
  session_launch: LaunchResult;
  session_resume: LaunchResult;
  session_fork: LaunchResult;
  session_stop: TermInfo;
  agent_stop: TermInfo;
  agent_restart: TermInfo;
  agent_remove: WorkspaceSnapshot;
  agent_acknowledge: boolean;
  term_close: void;
  term_pop_out: string;
  term_return: void;
  term_popped: TermPopped[];
  diagnostics_get: DiagnosticsSnapshot;
  approvals_get: PendingRequest[];
  approval_answer: void;
  edge_set_agent_allowed: WorkspaceSnapshot;
  workspace_set_agent_actions: WorkspaceSnapshot;
  perf_ready: number;
  perf_typing: void;
  perf_get: PerfSnapshot;
  memory_activity: void;
  recorder_set_enabled: SettingsSnapshot;
  recorder_log: void;
  recorder_export: string | null;
  recorder_open_folder: void;
};

declare global {
  interface Window {
    /** Injected by Tauri into its webview; absent in a plain browser. */
    __TAURI_INTERNALS__?: unknown;
  }
}

/** True when the UI is running inside the Tauri webview rather than a plain browser. */
export function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && window.__TAURI_INTERNALS__ !== undefined;
}

export class NoTauriRuntimeError extends Error {
  constructor(command: string) {
    super(`no Tauri runtime: cannot invoke "${command}"`);
    this.name = "NoTauriRuntimeError";
  }
}

/** The recorder's own commands (Story 12.4): their rejections are not recorded, so logging can never recurse. */
export const RECORDER_COMMANDS: ReadonlySet<string> = new Set(["recorder_set_enabled", "recorder_log", "recorder_export", "recorder_open_folder"]);

async function call<K extends keyof Commands>(
  command: K,
  args?: Record<string, unknown>,
): Promise<Commands[K]> {
  if (!hasTauriRuntime()) {
    throw new NoTauriRuntimeError(command);
  }
  try {
    return await invoke<Commands[K]>(command, args);
  } catch (err) {
    // Story 12.4: a rejection is recorded (Rust drops it while recording is off), fire and forget.
    if (!RECORDER_COMMANDS.has(command)) logIpcError(command, err);
    throw err;
  }
}

/** Send one `ipc_error` line for `command`'s rejection; its own failure is ignored. */
function logIpcError(command: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  void Promise.resolve()
    .then(() => invoke("recorder_log", { event: { kind: "ipc_error", command, message } }))
    .catch(() => {});
}

/** `ipc::app_info` -- the Cargo package name and version. */
export function appInfo(): Promise<AppInfo> {
  return call("app_info");
}

/** `ipc::settings_get` -- the current snapshot (path, settings, binaries, banners). */
export function settingsGet(): Promise<SettingsSnapshot> {
  return call("settings_get");
}

/** `ipc::keybindings_get` (Story 9.4) -- `keybindings.json` as it is on disk now, unparsed. */
export function keybindingsGet(): Promise<KeybindingsFile> {
  return call("keybindings_get");
}

/** `ipc::state_get` (Story 10.3) -- `state.json` as loaded: the first run and the checklist. */
export function stateGet(): Promise<AppStateSnapshot> {
  return call("state_get");
}

/**
 * `ipc::checklist_set` (Story 10.3) -- store the checklist and write `state.json` (not a newer
 * build's file); rejects an unknown step id. Resolves with the new state.
 */
export function checklistSet(checklist: ChecklistFile): Promise<AppStateSnapshot> {
  return call("checklist_set", { checklist });
}

/**
 * `ipc::hints_set` (Story 11.3) -- store the inline hints setting and write `state.json` (kept in
 * memory only for a newer build's file). Resolves with the new state.
 */
export function hintsSet(hidden: boolean | null): Promise<AppStateSnapshot> {
  return call("hints_set", { hidden });
}

/**
 * `ipc::tour_set` (Story 11.6) -- record whether the first-run tour was taken and write
 * `state.json` (kept in memory only for a newer build's or an unreadable file). Resolves with the new state.
 */
export function tourSet(done: boolean): Promise<AppStateSnapshot> {
  return call("tour_set", { done });
}

/**
 * `ipc::whats_new_seen` (Story 10.5) -- record the running version as seen in `state.json`
 * (written only when it changed, never a read-only file). Resolves with the new state.
 */
export function whatsNewSeen(): Promise<AppStateSnapshot> {
  return call("whats_new_seen");
}

/** `ipc::settings_reveal` -- open the config folder with `settings.json` selected. */
export function settingsReveal(): Promise<void> {
  return call("settings_reveal");
}

/**
 * `ipc::open_url` (Story 10.1) -- open `url` in the system browser. Rust refuses anything not
 * starting with `http://` or `https://`; rejects with the cause.
 */
export function openUrl(url: string): Promise<void> {
  return call("open_url", { url });
}

/** `ipc::binaries_redetect` -- re-run `claude`/`git` detection; resolves with the new snapshot. */
export function binariesRedetect(): Promise<SettingsSnapshot> {
  return call("binaries_redetect");
}

/** `ipc::workspace_get` -- the current snapshot (path, workspace, banners). */
export function workspaceGet(): Promise<WorkspaceSnapshot> {
  return call("workspace_get");
}

/**
 * `ipc::workspace_set_viewport` -- persist the viewport at the end of a pan/zoom gesture or
 * Fit view. Rust writes `workspace.json` and emits `workspace://changed`; resolves with the
 * new snapshot.
 */
export function workspaceSetViewport(viewport: Viewport): Promise<WorkspaceSnapshot> {
  return call("workspace_set_viewport", { viewport });
}

/**
 * `ipc::project_pick_folder` -- open the native folder picker. Resolves with the chosen
 * folder, or `null` when the picker was cancelled. `title` replaces "Add project folder"
 * (the launch sheet's add-dir picker says "Add folder for this session").
 */
export function projectPickFolder(title?: string): Promise<string | null> {
  return title === undefined ? call("project_pick_folder") : call("project_pick_folder", { title });
}

/**
 * `ipc::workspace_add_projects` -- add folders as project nodes at `position` (fanned out
 * when several). Rejects with `"not a directory"` when nothing given is a folder. Rust writes
 * `workspace.json`, emits `workspace://changed` and refreshes git status for the new nodes.
 */
export function workspaceAddProjects(paths: string[], position: Position): Promise<AddProjectsResult> {
  return call("workspace_add_projects", { paths, position });
}

/**
 * `ipc::workspace_set_expanded` -- expand or collapse a project. Rust persists `expanded`
 * and emits `workspace://changed`; rejects with `"unknown project"`.
 */
export function workspaceSetExpanded(projectId: string, expanded: boolean): Promise<WorkspaceSnapshot> {
  return call("workspace_set_expanded", { projectId, expanded });
}

/**
 * `ipc::project_set_show_branches` -- the "branches" toggle (Story 5.1). Rust persists
 * `showBranches` (turning it on expands a collapsed card), starts or stops the branch watch and
 * reads the list; the branch cards follow as `workspace://changed`. Rejects with `"unknown project"`.
 */
export function projectSetShowBranches(projectId: string, show: boolean): Promise<WorkspaceSnapshot> {
  return call("project_set_show_branches", { projectId, show });
}

/**
 * `ipc::worktree_preview` (Story 5.2) -- read-only: the sheet's options and the exact
 * `git worktree add` command and folder for `request`, or why nothing would run. Rejects for an
 * unknown project or a folder that is not a repository.
 */
export function worktreePreview(projectId: string, request: WorktreeRequest): Promise<WorktreePreview> {
  return call("worktree_preview", { projectId, request });
}

/**
 * `ipc::worktree_add` (Story 5.2) -- the sheet's submit: Rust re-plans, runs `git worktree add`,
 * stores the branch with its worktree, turns the project's branches on and re-reads them.
 * Rejects with the validation message or git's first stderr line; nothing runs then.
 */
export function worktreeAdd(projectId: string, request: WorktreeRequest): Promise<WorktreeAdded> {
  return call("worktree_add", { projectId, request });
}

/**
 * `ipc::worktree_remove_preview` (Story 5.4) -- read-only: the "Remove worktree" sheet's checks
 * (missing, locked, the dirty count, a live session in it) and the exact commands. Rejects for an
 * unknown project or a branch without a linked worktree.
 */
export function worktreeRemovePreview(projectId: string, branch: string): Promise<RemoveWorktreeCheck> {
  return call("worktree_remove_preview", { projectId, branch });
}

/**
 * `ipc::worktree_remove` (Story 5.4) -- the sheet's click: Rust checks again and runs
 * `git worktree remove [--force] <path>` (a missing folder too), then, with `deleteBranch`,
 * `git branch -d <branch>`. A force carries `dirty`, the count the second confirm stated; Rust
 * refuses when the worktree's count is not that any more. Rejects with the refusal or git's
 * first stderr line.
 */
export function worktreeRemove(
  projectId: string,
  branch: string,
  force: boolean,
  dirty: number | null,
  deleteBranch: boolean,
): Promise<WorktreeRemoved> {
  return call("worktree_remove", { projectId, branch, force, dirty, deleteBranch });
}

/**
 * `ipc::workspace_move_node` -- store where a node was dropped: absolute for a project,
 * relative to the parent card for a child. Rejects for a non-finite position or an unknown node.
 */
export function workspaceMoveNode(target: NodeTarget, position: Position): Promise<WorkspaceSnapshot> {
  return call("workspace_move_node", { target, position });
}

/** Mirrors `graph::NodeMove` (Story 12.3): one entry of `workspace_move_nodes`. */
export type NodeMove = { target: NodeTarget; position: Position };

/**
 * `ipc::workspace_move_nodes` (Story 12.3) -- store several dropped positions in one write (a
 * group's members). Rejects, moving nothing, when any target is unknown or any position non-finite.
 */
export function workspaceMoveNodes(moves: NodeMove[]): Promise<WorkspaceSnapshot> {
  return call("workspace_move_nodes", { moves });
}

/** Rust's refusal of a blank group label (`graph::REFUSE_GROUP_LABEL_BLANK`). */
export const GROUP_LABEL_BLANK = "group label is blank";

/** `ipc::group_create` (Story 12.3) -- a new group holding `projectId`; it is the project's `groupId` in the reply. */
export function groupCreate(label: string, projectId: string): Promise<WorkspaceSnapshot> {
  return call("group_create", { label, projectId });
}

/** `ipc::group_add` (Story 12.3) -- move a project into a group; its emptied old group is deleted. */
export function groupAdd(groupId: string, projectId: string): Promise<WorkspaceSnapshot> {
  return call("group_add", { groupId, projectId });
}

/** `ipc::group_remove` (Story 12.3) -- take a project out of its group; an emptied group is deleted. */
export function groupRemove(projectId: string): Promise<WorkspaceSnapshot> {
  return call("group_remove", { projectId });
}

/** `ipc::group_rename` (Story 12.3). Rejects with `"group label is blank"` or `"unknown group"`. */
export function groupRename(groupId: string, label: string): Promise<WorkspaceSnapshot> {
  return call("group_rename", { groupId, label });
}

/** `ipc::group_set_color` (Story 12.3) -- one of `GROUP_COLORS`, or `null` for none. */
export function groupSetColor(groupId: string, color: string | null): Promise<WorkspaceSnapshot> {
  return call("group_set_color", { groupId, color });
}

/** `ipc::group_collapse` (Story 12.3) -- collapse or expand a group (kept across restarts). */
export function groupCollapse(groupId: string, collapsed: boolean): Promise<WorkspaceSnapshot> {
  return call("group_collapse", { groupId, collapsed });
}

/** `ipc::group_delete` (Story 12.3) -- delete a group, keeping its members as plain projects. */
export function groupDelete(groupId: string): Promise<WorkspaceSnapshot> {
  return call("group_delete", { groupId });
}

/**
 * `ipc::workspace_relayout_children` -- put a project's children back into their column
 * (clears stored child positions, prunes bare session refs). Rejects with `"unknown project"`.
 */
export function workspaceRelayoutChildren(projectId: string): Promise<WorkspaceSnapshot> {
  return call("workspace_relayout_children", { projectId });
}

/**
 * `ipc::edge_add` (Story 6.1) -- draw an edge from `from` to `to`. Rust picks the kind from the
 * pair and rejects an invalid pair, a duplicate or an unknown end with the notice to show
 * (`"can't link a project to a session"`, `"already linked"`, ...). Resolves with the new edge;
 * the snapshot follows as `workspace://changed`.
 */
export function edgeAdd(from: NodeRef, to: NodeRef): Promise<Edge> {
  return call("edge_add", { from, to });
}

/**
 * `ipc::edge_set_label` (Story 6.1) -- set an edge's label (trimmed; blank or `null` clears it).
 * Rejects with `"unknown edge"`.
 */
export function edgeSetLabel(id: string, label: string | null): Promise<WorkspaceSnapshot> {
  return call("edge_set_label", { id, label });
}

/** `ipc::edge_remove` (Story 6.1) -- delete an edge. Rejects with `"unknown edge"`. */
export function edgeRemove(id: string): Promise<WorkspaceSnapshot> {
  return call("edge_remove", { id });
}

/** `ipc::edges_live_get` (Story 6.3) -- the live state of the context edges on running sessions. */
export function edgesLiveGet(): Promise<EdgesLiveMap> {
  return call("edges_live_get");
}

/** `ipc::inbox_unread_get` (Story 7.3) -- each session's unread peer-message count. */
export function inboxUnreadGet(): Promise<InboxUnreadMap> {
  return call("inbox_unread_get");
}

/** `ipc::review_requests_get` (Story 7.4) -- every session's review request. */
export function reviewRequestsGet(): Promise<ReviewMap> {
  return call("review_requests_get");
}

/**
 * `ipc::review_open` (Story 7.4) -- open session `sessionId`'s review, request `seq` (the one the
 * UI showed): its flag goes and the request comes back (its `missing` marks checked again).
 * Rejects for a session with no request, or a request replaced since.
 */
export function reviewOpen(sessionId: string, seq: number): Promise<ReviewRequest> {
  return call("review_open", { sessionId, seq });
}

/**
 * `ipc::review_clear` (Story 7.4) -- lower session `sessionId`'s review flag without opening it,
 * when `seq` is still its request (a replacement keeps its flag).
 */
export function reviewClear(sessionId: string, seq: number): Promise<void> {
  return call("review_clear", { sessionId, seq });
}

/**
 * `ipc::review_list` (Story 8.1) -- read-only: the changed files of `target`'s folder under
 * `filter`, with their +/- counts. Rejects for a target Rust refuses (`no worktree`, an unknown
 * node, a folder that is gone) or a folder that is not a git repository.
 */
export function reviewList(target: ReviewTarget, filter: DiffFilter): Promise<ChangeList> {
  return call("review_list", { target, filter });
}

/**
 * `ipc::review_file` (Story 8.1) -- read-only: the old and new text of `path` (as `review_list`
 * named it) under `filter`, or why it is not shown. Rejects with `unchanged` for a path that is
 * not in the list.
 */
export function reviewFile(target: ReviewTarget, path: string, filter: DiffFilter): Promise<FileText> {
  return call("review_file", { target, path, filter });
}

/**
 * `ipc::review_range_list` (Story 8.2) -- read-only: "vs base" (`commit` `null`: what the branch
 * changed since its merge-base with `base`) or one commit's files (a hash `reviewCommits` listed,
 * against its first parent). `base` `null`: the default base. Rejects for a session target or a
 * branch that cannot be known; a later failure (a base that is not local, no base, no common
 * ancestor, a commit not listed) is the reply's `error`, with the bases.
 */
export function reviewRangeList(target: ReviewTarget, base: string | null, commit: string | null): Promise<RangeList> {
  return call("review_range_list", { target, base, commit });
}

/** `ipc::review_range_file` (Story 8.2) -- read-only: the two sides of `path` in vs base or in one commit. */
export function reviewRangeFile(target: ReviewTarget, base: string | null, commit: string | null, path: string): Promise<FileText> {
  return call("review_range_file", { target, base, commit, path });
}

/** `ipc::review_commits` (Story 8.2) -- read-only: the branch's commits beyond `base`, newest first, at most 200. */
export function reviewCommits(target: ReviewTarget, base: string | null): Promise<CommitLog> {
  return call("review_commits", { target, base });
}

/** `ipc::review_dir` (Story 8.3) -- read-only: the entries of the folder `path` (relative, `""` for the root) of `target`'s folder. */
export function reviewDir(target: ReviewTarget, path: string): Promise<DirListing> {
  return call("review_dir", { target, path });
}

/** `ipc::review_view` (Story 8.3) -- read-only: the text of the file `path` of `target`'s folder, or why it is not shown. */
export function reviewView(target: ReviewTarget, path: string): Promise<FileView> {
  return call("review_view", { target, path });
}

/**
 * `ipc::review_open_editor` (Story 8.3) -- `o`: run the configured editor at `path` (as the pane
 * shows it in `mode`) and `line`. Rust finds and checks the file. Rejects with the notice:
 * `NO_EDITOR_SET`, `this branch is not checked out anywhere`, `not on disk: <path>`, …
 */
export function reviewOpenEditor(target: ReviewTarget, mode: ReviewModeWire, path: string, line: number): Promise<void> {
  return call("review_open_editor", { target, mode, path, line });
}

/** `ipc::review_touched` (Story 8.4) -- read-only: the files session `target` edited (its transcript), keyed to its folder; empty otherwise. */
export function reviewTouched(target: ReviewTarget): Promise<string[]> {
  return call("review_touched", { target });
}

/**
 * `ipc::review_comment` (Story 8.4) -- send `Review comment on <path>:<line>: <text>` to session
 * `target`: Rust builds the line, puts it in the inbox and types it in at the next idle. Rejects
 * with `COMMENTS_GO_TO_A_SESSION` for a project or a branch, `comment is empty`, or a bad path.
 */
export function reviewComment(target: ReviewTarget, path: string, line: number, text: string): Promise<ReviewComment> {
  return call("review_comment", { target, path, line, text });
}

/** `ipc::review_comments_get` (Story 8.4) -- the line comments sent to `target` this run, with their states. */
export function reviewCommentsGet(target: ReviewTarget): Promise<ReviewComment[]> {
  return call("review_comments_get", { target });
}

/**
 * `ipc::edge_live_retry` (Story 6.3) -- run a context edge's `/add-dir` injection again; for a
 * cooperate edge (Story 6.4), send the peer line again to the side of `sessionId`. Rejects when
 * the edge is gone, is a project's context edge, a cooperate edge is given none of its sessions,
 * or the session is not running.
 */
export function edgeLiveRetry(edgeId: string, sessionId?: string): Promise<void> {
  return call("edge_live_retry", sessionId === undefined ? { edgeId } : { edgeId, sessionId });
}

/**
 * `ipc::edge_restart_with_flags` (Story 6.3) -- stop the edge's session as Stop does, wait for
 * its exit and resume the same id with its context edges as `--add-dir`. Resolves with the
 * resumed run; rejects (nothing stopped) for a session with no transcript.
 */
export function edgeRestartWithFlags(edgeId: string): Promise<LaunchResult> {
  return call("edge_restart_with_flags", { edgeId });
}

/**
 * `ipc::workspace_remove_project` -- take a project off the canvas with its session refs,
 * branches, edges and live status. Rust writes `workspace.json`, emits `workspace://changed`
 * and `projects://status`; rejects with `"unknown project"`.
 */
export function workspaceRemoveProject(projectId: string): Promise<WorkspaceSnapshot> {
  return call("workspace_remove_project", { projectId });
}

/**
 * `ipc::project_open_editor` -- launch the program named by the first token of
 * `settings.external_editor` with the project folder as its only argument, detached.
 * Rejects with the notice to show: no editor configured, program not found, spawn failure.
 */
export function projectOpenEditor(projectId: string): Promise<void> {
  return call("project_open_editor", { projectId });
}

/** `ipc::project_open_folder` -- open the project folder in the OS file manager. Rejects with the cause. */
export function projectOpenFolder(projectId: string): Promise<void> {
  return call("project_open_folder", { projectId });
}

/**
 * `ipc::project_reveal_claude_dir` -- open the `~/.claude/projects/<dir>` directory whose cwd
 * is the project folder. Rejects with the notice to show when there is none.
 */
export function projectRevealClaudeDir(projectId: string): Promise<void> {
  return call("project_reveal_claude_dir", { projectId });
}

/** `ipc::claude_projects_list` -- Claude Code's known projects (read-only), newest first. */
export function claudeProjectsList(): Promise<ClaudeProject[]> {
  return call("claude_projects_list");
}

/** `ipc::projects_status_get` -- the poller's last git status per project id. */
export function projectsStatusGet(): Promise<ProjectStatusMap> {
  return call("projects_status_get");
}

/** `ipc::live_sessions_get` -- the live-session poller's last snapshot. */
export function liveSessionsGet(): Promise<LiveSnapshot> {
  return call("live_sessions_get");
}

/**
 * `ipc::session_acknowledge` -- the operator selected this session, seen needing attention
 * since `attentionSince`: a `finished` / `waiting` one with that same `attention_since` turns
 * `idle` (source `ack`) until it is next busy, and `sessions://live` follows. Resolves with
 * the new live snapshot, or `null` when nothing changed (a newer turn than the one seen too).
 */
export function sessionAcknowledge(sessionId: string, attentionSince: number | null): Promise<LiveSnapshot | null> {
  return call("session_acknowledge", { sessionId, attentionSince });
}

/**
 * `ipc::diagnostics_get` -- the hooks endpoint (or why it is down) and the counters: hook
 * events received, refused requests, session-id mismatches, poll overrides (Story 4.3).
 */
export function diagnosticsGet(): Promise<DiagnosticsSnapshot> {
  return call("diagnostics_get");
}

/** `ipc::perf_ready` (Story 9.3) -- the first canvas frame is drawn; resolves the startup ms (only the first call records). */
export function perfReady(): Promise<number> {
  return call("perf_ready");
}

/** `ipc::perf_typing` (Story 9.3) -- add typing latency samples (ms) to Rust's last-100 ring. */
export function perfTyping(samples: number[]): Promise<void> {
  return call("perf_typing", { samples });
}

/** `ipc::perf_get` (Story 9.3) -- the startup ms and the typing median / p95 for Diagnostics. */
export function perfGet(): Promise<PerfSnapshot> {
  return call("perf_get");
}

/** `ipc::memory_activity` (Story 9.6) -- input in this window: the memory target goes back to Normal. */
export function memoryActivity(): Promise<void> {
  return call("memory_activity");
}

/**
 * `ipc::recorder_set_enabled` (Story 12.4) -- Start / Stop recording: patch only
 * `recorder.enabled` in `settings.json` and reload it. Resolves with the settings snapshot;
 * rejects when the file cannot be written (the recorder stays as it was).
 */
export function recorderSetEnabled(enabled: boolean): Promise<SettingsSnapshot> {
  return call("recorder_set_enabled", { enabled });
}

/** `ipc::recorder_log` (Story 12.4) -- record a frontend event (nothing while recording is off). */
export function recorderLog(event: FrontendRecEvent): Promise<void> {
  return call("recorder_log", { event });
}

/**
 * `ipc::recorder_export` (Story 12.4) -- the lines in `fromMs..=toMs` and a README in one `.zip`,
 * through Rust's save dialog. Resolves with the path written, or `null` when cancelled; rejects
 * with `Nothing recorded yet. Run Start recording first.` without a recordings folder.
 */
export function recorderExport(fromMs: number, toMs: number): Promise<string | null> {
  return call("recorder_export", { fromMs, toMs });
}

/** `ipc::recorder_export` without a window (Story 12.4): resolves when there is a recordings folder, else rejects as Export does. */
export async function recorderCheck(): Promise<void> {
  await call("recorder_export", {});
}

/** `ipc::recorder_open_folder` (Story 12.4) -- the recordings folder in the file manager; rejects as Export does without one. */
export function recorderOpenFolder(): Promise<void> {
  return call("recorder_open_folder");
}

/** `ipc::app_quit` -- exit the app with status 0. Resolves only if the exit did not happen. */
export function appQuit(): Promise<void> {
  return call("app_quit");
}

/**
 * `ipc::term_open` -- open the project's plain terminal (its folder, the configured shell) at
 * `cols` × `rows`, or get the one already open (running or exited).
 */
export function termOpen(projectId: string, cols: number | null, rows: number | null): Promise<TermInfo> {
  return call("term_open", { kind: "plain", projectId, cols, rows });
}

/** `ipc::term_write` -- send input (keys, a paste) to a terminal. */
export function termWrite(id: string, data: string): Promise<void> {
  return call("term_write", { id, data });
}

/** `ipc::term_resize` -- resize a terminal's PTY (Rust clamps to at least 2 × 1). */
export function termResize(id: string, cols: number, rows: number): Promise<void> {
  return call("term_resize", { id, cols, rows });
}

/** `ipc::term_buffer` -- the last 2 MiB of a terminal's output, for a view created late. */
export function termBuffer(id: string): Promise<TermBuffer> {
  return call("term_buffer", { id });
}

/** `ipc::term_restart` -- respawn an exited terminal in place. */
export function termRestart(id: string): Promise<TermInfo> {
  return call("term_restart", { id });
}

/** `ipc::term_kill` -- kill a terminal's child; it turns exited and keeps its output. */
export function termKill(id: string): Promise<void> {
  return call("term_kill", { id });
}

/** `ipc::term_close` -- forget an exited session terminal (its output goes). */
export function termClose(id: string): Promise<void> {
  return call("term_close", { id });
}

/**
 * `ipc::term_pop_out` (Story 4.5) -- pop a terminal out into its own window (`term-<n>`), or
 * focus the window it is already in. Resolves the window's label.
 */
export function termPopOut(id: string): Promise<string> {
  return call("term_pop_out", { id });
}

/** `ipc::term_return` -- close a terminal's pop-out window; it returns to the pane. */
export function termReturn(id: string): Promise<void> {
  return call("term_return", { id });
}

/** `ipc::term_popped` -- every popped-out terminal and its window (after a reload). */
export function termPopped(): Promise<TermPopped[]> {
  return call("term_popped");
}

/** `ipc::term_list` -- every terminal, in the order opened. */
export function termList(): Promise<TermInfo[]> {
  return call("term_list");
}

/**
 * `ipc::launch_defaults` -- the launch sheet's prefill for a project (its last choices, else
 * `settings.defaults`, else `default`) and the default name of the session it would start.
 * With `branch` (Story 5.3, `n` on a branch card) Rust also resolves where the session runs:
 * the branch's worktree, the project folder for the checked-out branch, or the worktree a Start
 * would create (`worktreePlan`). Rejects with `branch not found` / `worktree folder missing`.
 */
export function launchDefaults(projectId: string, branch: string | null = null): Promise<LaunchPrefill> {
  return branch === null ? call("launch_defaults", { projectId }) : call("launch_defaults", { projectId, branch });
}

/**
 * `ipc::session_launch` -- start a Claude session from the sheet in a session terminal at
 * `cols` × `rows` (`null`: Rust's 120 × 30). Rejects with the reason nothing was started.
 */
export function sessionLaunch(request: LaunchRequest, cols: number | null, rows: number | null): Promise<LaunchResult> {
  return call("session_launch", { request, cols, rows });
}

/**
 * `ipc::session_resume` (Story 4.4) -- `claude --resume <id>` for the historic session the card
 * under project `projectId` shows (Rust checks it is discovered there), in its
 * transcript's folder, under the same id and terminal id; no sheet. Rejects with the reason
 * (it is running, no transcript, no folder, …) and starts nothing then.
 */
export function sessionResume(projectId: string, sessionId: string, cols: number | null, rows: number | null): Promise<LaunchResult> {
  return call("session_resume", { projectId, sessionId, cols, rows });
}

/**
 * `ipc::session_fork` (Story 4.4) -- `--resume <id> --fork-session --session-id <new>`: a new
 * session (the reply's `session_id`) forked from `sessionId`; no sheet.
 */
export function sessionFork(projectId: string, sessionId: string, cols: number | null, rows: number | null): Promise<LaunchResult> {
  return call("session_fork", { projectId, sessionId, cols, rows });
}

/**
 * `ipc::session_stop` (Story 4.4) -- stop a session running in a Switchboard terminal (`/exit`
 * at its prompt, else Ctrl+C twice; killed after 5 s; a second Stop kills at once). Replies with
 * the terminal's info, `stopping` set.
 */
export function sessionStop(sessionId: string): Promise<TermInfo> {
  return call("session_stop", { sessionId });
}

/** `ipc::agent_stop` (Story 12.2) -- Ctrl+C, a second Ctrl+C 300 ms later, a kill 5 s later; a second Stop kills at once. */
export function agentStop(id: string): Promise<TermInfo> {
  return call("agent_stop", { id });
}

/** `ipc::agent_restart` (Story 12.2) -- re-run an exited agent card in the same tab, under the same id. */
export function agentRestart(id: string): Promise<TermInfo> {
  return call("agent_restart", { id, cols: null, rows: null });
}

/** `ipc::agent_remove` (Story 12.2) -- drop an exited agent card and close its terminal. */
export function agentRemove(id: string): Promise<WorkspaceSnapshot> {
  return call("agent_remove", { id });
}

/**
 * `ipc::agent_acknowledge` (Story 12.2) -- the selection is agent card `id` now (`null`: anything
 * else): its attention is acknowledged, and an exit while it stays selected is seen.
 */
export function agentAcknowledge(id: string | null): Promise<boolean> {
  return call("agent_acknowledge", { id });
}

/** `ipc::approvals_get` (Story 7.2) -- the agents' requests waiting on the operator, oldest first. */
export function approvalsGet(): Promise<PendingRequest[]> {
  return call("approvals_get");
}

/**
 * `ipc::approval_answer` (Story 7.2) -- the operator's answer to a pending request; `always` also
 * marks the edge joining the caller and the target. Rejects when the request is no longer
 * pending, or `always` is not offered.
 */
export function approvalAnswer(id: string, answer: ApprovalAnswer): Promise<void> {
  return call("approval_answer", { id, answer });
}

/** `ipc::edge_set_agent_allowed` (Story 7.2) -- set or clear (Revoke) an edge's "Always". Rejects with `"unknown edge"`. */
export function edgeSetAgentAllowed(id: string, allowed: boolean): Promise<WorkspaceSnapshot> {
  return call("edge_set_agent_allowed", { id, allowed });
}

/** `ipc::workspace_set_agent_actions` (Story 7.2) -- `ask`, or `allowAll` (act tools run without a toast). Persisted. */
export function workspaceSetAgentActions(mode: AgentActions): Promise<WorkspaceSnapshot> {
  return call("workspace_set_agent_actions", { mode });
}

/**
 * Subscribe to `settings://changed`. Resolves with the unlisten function; without a Tauri
 * runtime it resolves with a no-op so callers need no branch.
 */
export async function onSettingsChanged(
  callback: (snapshot: SettingsSnapshot) => void,
): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<SettingsSnapshot>(SETTINGS_CHANGED_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `keybindings://changed` (Story 9.4); same contract as {@link onSettingsChanged}. */
export async function onKeybindingsChanged(callback: (file: KeybindingsFile) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<KeybindingsFile>(KEYBINDINGS_CHANGED_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `workspace://changed`; same contract as {@link onSettingsChanged}. */
export async function onWorkspaceChanged(
  callback: (snapshot: WorkspaceSnapshot) => void,
): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<WorkspaceSnapshot>(WORKSPACE_CHANGED_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `projects://status`; same contract as {@link onSettingsChanged}. */
export async function onProjectsStatus(callback: (statuses: ProjectStatusMap) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<ProjectStatusMap>(PROJECTS_STATUS_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `sessions://live`; same contract as {@link onSettingsChanged}. */
export async function onLiveSessions(callback: (snapshot: LiveSnapshot) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<LiveSnapshot>(LIVE_SESSIONS_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `edges://live` (Story 6.3); same contract as {@link onSettingsChanged}. */
export async function onEdgesLive(callback: (entries: EdgesLiveMap) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<EdgesLiveMap>(EDGES_LIVE_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `inbox://unread` (Story 7.3); same contract as {@link onSettingsChanged}. */
export async function onInboxUnread(callback: (unread: InboxUnreadMap) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<InboxUnreadMap>(INBOX_UNREAD_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `review://requests` (Story 7.4); same contract as {@link onSettingsChanged}. */
export async function onReviewRequests(callback: (requests: ReviewMap) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<ReviewMap>(REVIEW_REQUESTS_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `review://comments` (Story 8.4); same contract as {@link onSettingsChanged}. */
export async function onReviewComments(callback: (comments: ReviewComment[]) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<ReviewComment[]>(REVIEW_COMMENTS_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `notify://reveal` (a toast was clicked); same contract as {@link onSettingsChanged}. */
export async function onNotifyReveal(callback: (request: RevealRequest) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<RevealRequest>(NOTIFY_REVEAL_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `term://data`; same contract as {@link onSettingsChanged}. */
export async function onTermData(callback: (data: TermData) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<TermData>(TERM_DATA_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `term://exit`; same contract as {@link onSettingsChanged}. */
export async function onTermExit(callback: (exit: TermExit) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<TermExit>(TERM_EXIT_EVENT, (event) => callback(event.payload));
}

/**
 * Something the OS dropped on the webview: the paths and where, in physical pixels relative
 * to the webview's top-left corner (divide by `devicePixelRatio` for CSS pixels).
 */
export type FileDrop = {
  paths: string[];
  position: { x: number; y: number };
};

/**
 * Subscribe to Tauri's native drag-and-drop and get the `drop` events only (enter/over/leave
 * are not needed: nothing is drawn while dragging). Same contract as {@link onSettingsChanged}.
 * Tauri's native drop replaces HTML5 drag-and-drop in the webview (and disables it on Windows).
 */
export async function onFileDrop(callback: (drop: FileDrop) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "drop") {
      const { paths, position } = event.payload;
      callback({ paths, position: { x: position.x, y: position.y } });
    }
  });
}

/** Subscribe to `term://popped`; same contract as {@link onSettingsChanged}. */
export async function onTermPopped(callback: (popped: TermPopped) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<TermPopped>(TERM_POPPED_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `term://info`; same contract as {@link onSettingsChanged}. */
export async function onTermInfo(callback: (info: TermInfo) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<TermInfo>(TERM_INFO_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `term://closed`; same contract as {@link onSettingsChanged}. */
export async function onTermClosed(callback: (closed: TermClosed) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<TermClosed>(TERM_CLOSED_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `approvals://pending` (Story 7.2); same contract as {@link onSettingsChanged}. */
export async function onApprovals(callback: (pending: PendingRequest[]) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<PendingRequest[]>(APPROVALS_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `approvals://notice` (Story 7.2); same contract as {@link onSettingsChanged}. */
export async function onApprovalNotice(callback: (text: string) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<string>(APPROVAL_NOTICE_EVENT, (event) => callback(event.payload));
}

/** Subscribe to `approvals://started` (Story 7.2); same contract as {@link onSettingsChanged}. */
export async function onAgentStarted(callback: (term: TermInfo) => void): Promise<UnlistenFn> {
  if (!hasTauriRuntime()) {
    return () => {};
  }
  return listen<TermInfo>(AGENT_STARTED_EVENT, (event) => callback(event.payload));
}
