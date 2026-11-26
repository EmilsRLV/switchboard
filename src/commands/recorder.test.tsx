import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Banner, SettingsSnapshot } from "../ipc";
import { RecMarkView } from "../canvas/RecMark";
import { recordBannerChanges } from "../state/recorder";
import { exportWindow, localInputValue, parseLocalInput, useExportRecordingStore } from "../state/exportRecording";
import { useSettingsStore } from "../state/settings";
import { useUiStore } from "../state/ui";
import { registerBuiltins } from "./builtins";
import { clearCommands, listCommands, runCommandAsync } from "./registry";

vi.mock("../ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ipc")>();
  return {
    ...actual,
    recorderSetEnabled: vi.fn(),
    recorderLog: vi.fn().mockResolvedValue(undefined),
    recorderExport: vi.fn(),
    recorderCheck: vi.fn(),
    recorderOpenFolder: vi.fn(),
  };
});

const ipc = await import("../ipc");
const recorderSetEnabled = vi.mocked(ipc.recorderSetEnabled);
const recorderExport = vi.mocked(ipc.recorderExport);
const recorderCheck = vi.mocked(ipc.recorderCheck);
const recorderOpenFolder = vi.mocked(ipc.recorderOpenFolder);
const recorderLog = vi.mocked(ipc.recorderLog);

const NOTHING = "Nothing recorded yet. Run Start recording first.";
const PATH = "/home/op/.config/switchboard/settings.json";

function snapshot(enabled: boolean): SettingsSnapshot {
  return {
    path: PATH,
    settings: {
      version: 1,
      claude: { path: null },
      git: { path: null },
      defaults: { model: null, effort: null, permission_mode: "default" },
      worktrees_root: null,
      external_editor: null,
      shell: null,
      theme: "dark",
      poll: { agents_ms: 2000, git_ms: 5000 },
      notifications: { finished: true, waiting: true, review: true, tray: true },
      peers: { nudge: true },
      close_to_tray: false,
      recorder: { enabled, screenshots: "off", interval_s: 60, keep_days: 7, max_mb: 200 },
    },
    binaries: {
      claude: { name: "claude", path: null, version: null, status: "pending", configured: false },
      git: { name: "git", path: null, version: null, status: "pending", configured: false },
    },
    banners: [],
  };
}

const paletteIds = () => listCommands({ enabledOnly: true, visibleOnly: true }).map((c) => c.id);

describe("the recorder commands (Story 12.4)", () => {
  beforeEach(() => {
    clearCommands();
    vi.clearAllMocks();
    useSettingsStore.setState({ snapshot: snapshot(false), loadError: null, actionBusy: false, actionError: null });
    useUiStore.setState({ pane: null, notice: null });
    useExportRecordingStore.getState().reset();
    registerBuiltins();
  });
  afterEach(() => clearCommands());

  it("off: Start is listed and Stop is not; after Start the reverse, and the rec mark shows", async () => {
    expect(paletteIds()).toContain("recorder.start");
    expect(paletteIds()).not.toContain("recorder.stop");
    expect(renderToStaticMarkup(<RecMarkView snapshot={useSettingsStore.getState().snapshot} />)).toBe("");

    recorderSetEnabled.mockResolvedValue(snapshot(true));
    await runCommandAsync("recorder.start");
    expect(recorderSetEnabled).toHaveBeenCalledWith(true);
    expect(paletteIds()).toContain("recorder.stop");
    expect(paletteIds()).not.toContain("recorder.start");
    const html = renderToStaticMarkup(<RecMarkView snapshot={useSettingsStore.getState().snapshot} />);
    expect(html).toContain('class="rec-mark"');
    expect(html).toContain(">rec<");
    expect(html).toContain('title="Recording · /home/op/.config/switchboard/recordings"');

    recorderSetEnabled.mockResolvedValue(snapshot(false));
    await runCommandAsync("recorder.stop");
    expect(recorderSetEnabled).toHaveBeenLastCalledWith(false);
    expect(paletteIds()).toContain("recorder.start");
    expect(renderToStaticMarkup(<RecMarkView snapshot={useSettingsStore.getState().snapshot} />)).toBe("");
  });

  it("a Start whose write fails is the notice, and recording stays off", async () => {
    recorderSetEnabled.mockRejectedValue("cannot write settings: access denied");
    await runCommandAsync("recorder.start");
    expect(useUiStore.getState().notice?.text).toBe("cannot write settings: access denied");
    expect(paletteIds()).toContain("recorder.start");
  });

  it("without a settings path Start is not offered", () => {
    useSettingsStore.setState({ snapshot: { ...snapshot(false), path: null } });
    expect(paletteIds()).not.toContain("recorder.start");
  });

  it("never on: Export and Open folder show the notice and open nothing", async () => {
    recorderCheck.mockRejectedValue(NOTHING);
    recorderOpenFolder.mockRejectedValue(NOTHING);
    await runCommandAsync("recorder.export");
    expect(useUiStore.getState().notice?.text).toBe(NOTHING);
    expect(useUiStore.getState().pane).toBeNull();
    useUiStore.setState({ notice: null });
    await runCommandAsync("recorder.openFolder");
    expect(useUiStore.getState().notice?.text).toBe(NOTHING);
  });

  it("Export opens the sheet; a cancelled dialog changes nothing; a written file closes it with a notice", async () => {
    recorderCheck.mockResolvedValue(undefined);
    await runCommandAsync("recorder.export");
    expect(useUiStore.getState().pane).toBe("exportRecording");
    expect(paletteIds()).toContain("recorder.save");

    recorderExport.mockResolvedValueOnce(null);
    await runCommandAsync("recorder.save");
    expect(useUiStore.getState().pane).toBe("exportRecording");
    const [from, to] = recorderExport.mock.calls[0]!;
    expect(to - from).toBe(15 * 60_000);

    useExportRecordingStore.getState().setPreset("lastHour");
    recorderExport.mockResolvedValueOnce("/home/op/out.zip");
    await runCommandAsync("recorder.save");
    const [from2, to2] = recorderExport.mock.calls[1]!;
    expect(to2 - from2).toBe(60 * 60_000);
    expect(useUiStore.getState().pane).toBeNull();
    expect(useUiStore.getState().notice?.text).toBe("Recording exported: /home/op/out.zip");
  });

  it("a from–to without both ends is the notice and nothing is exported", async () => {
    recorderCheck.mockResolvedValue(undefined);
    await runCommandAsync("recorder.export");
    useExportRecordingStore.getState().setPreset("range");
    await runCommandAsync("recorder.save");
    expect(recorderExport).not.toHaveBeenCalled();
    expect(useUiStore.getState().notice?.text).toBe("Set both From and To");
  });
});

describe("the frontend events (Story 12.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recorderLog.mockResolvedValue(undefined);
    useUiStore.setState({ notice: null });
  });

  it("a notice is sent exactly once while recording, and not at all while off", () => {
    useSettingsStore.setState({ snapshot: snapshot(false) });
    useUiStore.getState().showNotice("quiet");
    expect(recorderLog).not.toHaveBeenCalled();
    useSettingsStore.setState({ snapshot: snapshot(true) });
    useUiStore.getState().showNotice("x");
    expect(recorderLog).toHaveBeenCalledTimes(1);
    expect(recorderLog).toHaveBeenCalledWith({ kind: "notice", text: "x" });
  });

  it("the banner strip's effect sends banner_shown and banner_cleared as the merged list changes", () => {
    useSettingsStore.setState({ snapshot: snapshot(true) });
    const shown: { current: readonly Banner[] } = { current: [] };
    const a = { id: "settings.parse", text: "settings.json:3:12 expected value" };
    const b = { id: "claude.missing", text: "claude not found" };
    recordBannerChanges(shown, [a]);
    recordBannerChanges(shown, [a]);
    recordBannerChanges(shown, [b]);
    expect(recorderLog.mock.calls.map(([e]) => e)).toEqual([
      { kind: "banner_shown", id: a.id, text: a.text },
      { kind: "banner_cleared", id: a.id, text: a.text },
      { kind: "banner_shown", id: b.id, text: b.text },
    ]);
    expect(shown.current).toEqual([b]);
  });
});

describe("the export window (local time)", () => {
  const now = new Date(2026, 10, 26, 14, 30, 15, 0).getTime();

  it("the presets end now", () => {
    expect(exportWindow("last15", "", "", now)).toEqual({ fromMs: now - 15 * 60_000, toMs: now });
    expect(exportWindow("lastHour", "", "", now)).toEqual({ fromMs: now - 60 * 60_000, toMs: now });
    expect(exportWindow("today", "", "", now)).toEqual({ fromMs: new Date(2026, 10, 26, 0, 0, 0, 0).getTime(), toMs: now });
  });

  it("from–to is local, includes the To minute, and refuses a reversed or blank window", () => {
    expect(exportWindow("range", "2026-11-26T09:00", "2026-11-26T10:15", now)).toEqual({
      fromMs: new Date(2026, 10, 26, 9, 0).getTime(),
      toMs: new Date(2026, 10, 26, 10, 15).getTime() + 59_999,
    });
    expect(exportWindow("range", "2026-11-26T11:00", "2026-11-26T10:00", now)).toEqual({ error: "From is after To" });
    expect(exportWindow("range", "", "2026-11-26T10:00", now)).toEqual({ error: "Set both From and To" });
  });

  it("datetime-local values round-trip", () => {
    const at = new Date(2026, 0, 5, 7, 8).getTime();
    expect(localInputValue(at)).toBe("2026-01-05T07:08");
    expect(parseLocalInput("2026-01-05T07:08")).toBe(at);
    expect(parseLocalInput("nope")).toBeNull();
  });
});
