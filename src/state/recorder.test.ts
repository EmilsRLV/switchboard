import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrontendRecEvent, SettingsSnapshot } from "../ipc";
import { bannerChanges, frontendError, isRecording, recordEvent, recordingTooltip, recordingsFolder, watchFrontendErrors } from "./recorder";
import { useSettingsStore } from "./settings";

function snapshot(enabled: boolean | undefined, path: string | null = "C:\\Users\\op\\AppData\\Roaming\\switchboard\\settings.json"): SettingsSnapshot {
  return {
    path,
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
      ...(enabled === undefined ? {} : { recorder: { enabled, screenshots: "off", interval_s: 60, keep_days: 7, max_mb: 200 } }),
    },
    binaries: {
      claude: { name: "claude", path: null, version: null, status: "pending", configured: false },
      git: { name: "git", path: null, version: null, status: "pending", configured: false },
    },
    banners: [],
  };
}

describe("the recorder's frontend half (Story 12.4)", () => {
  beforeEach(() => useSettingsStore.setState({ snapshot: null }));

  it("is off without a snapshot, without a recorder key, and with enabled false", () => {
    expect(isRecording()).toBe(false);
    useSettingsStore.setState({ snapshot: snapshot(undefined) });
    expect(isRecording()).toBe(false);
    useSettingsStore.setState({ snapshot: snapshot(false) });
    expect(isRecording()).toBe(false);
    useSettingsStore.setState({ snapshot: snapshot(true) });
    expect(isRecording()).toBe(true);
  });

  it("the tooltip names the recordings folder beside settings.json", () => {
    expect(recordingsFolder("C:\\Users\\op\\AppData\\Roaming\\switchboard\\settings.json")).toBe("C:\\Users\\op\\AppData\\Roaming\\switchboard\\recordings");
    expect(recordingsFolder("/home/op/.config/switchboard/settings.json")).toBe("/home/op/.config/switchboard/recordings");
    expect(recordingsFolder(null)).toBeNull();
    expect(recordingTooltip("/home/op/.config/switchboard/settings.json")).toBe("Recording · /home/op/.config/switchboard/recordings");
    expect(recordingTooltip(null)).toBe("Recording");
  });

  it("sends an event only while recording, and a failed send never throws", async () => {
    const send = vi.fn<(e: FrontendRecEvent) => Promise<void>>().mockResolvedValue(undefined);
    recordEvent({ kind: "notice", text: "hi" }, send);
    expect(send).not.toHaveBeenCalled();
    useSettingsStore.setState({ snapshot: snapshot(true) });
    recordEvent({ kind: "notice", text: "hi" }, send);
    expect(send).toHaveBeenCalledWith({ kind: "notice", text: "hi" });
    const failing = vi.fn<(e: FrontendRecEvent) => Promise<void>>().mockRejectedValue(new Error("down"));
    expect(() => recordEvent({ kind: "notice", text: "x" }, failing)).not.toThrow();
    await Promise.resolve();
    const throwing = vi.fn<(e: FrontendRecEvent) => Promise<void>>(() => {
      throw new Error("no runtime");
    });
    expect(() => recordEvent({ kind: "notice", text: "x" }, throwing)).not.toThrow();
  });

  it("the banner diff clears what went, then shows what is new or changed", () => {
    const a = { id: "settings.parse", text: "settings.json:3:12 expected value" };
    const b = { id: "claude.missing", text: "claude not found" };
    expect(bannerChanges([], [a])).toEqual([{ kind: "banner_shown", id: a.id, text: a.text }]);
    expect(bannerChanges([a], [a])).toEqual([]);
    expect(bannerChanges([a], [b])).toEqual([
      { kind: "banner_cleared", id: a.id, text: a.text },
      { kind: "banner_shown", id: b.id, text: b.text },
    ]);
    expect(bannerChanges([a, b], [{ ...a, text: "settings.json:4:1 expected value" }, b])).toEqual([
      { kind: "banner_shown", id: a.id, text: "settings.json:4:1 expected value" },
    ]);
    expect(bannerChanges([a, b], [])).toEqual([
      { kind: "banner_cleared", id: a.id, text: a.text },
      { kind: "banner_cleared", id: b.id, text: b.text },
    ]);
  });

  it("frontend errors carry the message and the stack", () => {
    const err = new TypeError("x is undefined");
    expect(frontendError(err)).toEqual({ kind: "frontend_error", message: "x is undefined", stack: err.stack ?? null });
    expect(frontendError("boom")).toEqual({ kind: "frontend_error", message: "boom", stack: null });
    expect(frontendError(undefined, "unhandled rejection")).toEqual({ kind: "frontend_error", message: "unhandled rejection", stack: null });
  });

  describe("uncaught errors", () => {
    const listeners = new Map<string, (event: Event) => void>();
    const target = {
      addEventListener: (type: string, fn: (event: Event) => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as Window;
    afterEach(() => listeners.clear());

    it("are sent as frontend_error only while recording is on, until unsubscribed", () => {
      const send = vi.fn<(e: FrontendRecEvent) => Promise<void>>().mockResolvedValue(undefined);
      const stop = watchFrontendErrors(target, send);
      const error = new Error("kaput");
      listeners.get("error")?.({ error, message: "kaput" } as unknown as Event);
      expect(send).not.toHaveBeenCalled();
      useSettingsStore.setState({ snapshot: snapshot(true) });
      listeners.get("error")?.({ error, message: "kaput" } as unknown as Event);
      listeners.get("unhandledrejection")?.({ reason: "nope" } as unknown as Event);
      expect(send.mock.calls.map(([e]) => e)).toEqual([
        { kind: "frontend_error", message: "kaput", stack: error.stack ?? null },
        { kind: "frontend_error", message: "nope", stack: null },
      ]);
      stop();
      expect(listeners.size).toBe(0);
    });
  });
});
