import { afterEach, describe, expect, it, vi } from "vitest";
import { appInfo, recorderCheck, recorderExport, recorderLog, recorderOpenFolder, recorderSetEnabled, RECORDER_COMMANDS } from "./index";

/** Let the fire-and-forget log run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("the IPC-error hook (Story 12.4)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a rejected command is logged once as ipc_error, and the caller still sees the rejection", async () => {
    const invoke = vi.fn((command: string) => (command === "recorder_log" ? Promise.resolve(undefined) : Promise.reject("unknown project")));
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
    await expect(appInfo()).rejects.toBe("unknown project");
    await settle();
    const logs = invoke.mock.calls.filter(([command]) => command === "recorder_log");
    expect(logs).toEqual([["recorder_log", { event: { kind: "ipc_error", command: "app_info", message: "unknown project" } }, undefined]]);
  });

  it("never recurses: a failing recorder_log, or any recorder command, is not logged", async () => {
    const invoke = vi.fn((_command: string, _args?: unknown) => Promise.reject(new Error("down")));
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
    await expect(appInfo()).rejects.toThrow("down");
    await settle();
    // app_info, then its one log (which failed and was dropped).
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(["app_info", "recorder_log"]);
    invoke.mockClear();
    await expect(recorderLog({ kind: "notice", text: "x" })).rejects.toThrow("down");
    await expect(recorderSetEnabled(true)).rejects.toThrow("down");
    await expect(recorderExport(0, 1)).rejects.toThrow("down");
    await expect(recorderCheck()).rejects.toThrow("down");
    await expect(recorderOpenFolder()).rejects.toThrow("down");
    await settle();
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(["recorder_log", "recorder_set_enabled", "recorder_export", "recorder_export", "recorder_open_folder"]);
    expect([...RECORDER_COMMANDS].sort()).toEqual(["recorder_export", "recorder_log", "recorder_open_folder", "recorder_set_enabled"]);
  });

  it("the wrappers invoke their wire names with camelCase arguments", async () => {
    const invoke = vi.fn().mockResolvedValue(null);
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
    await recorderSetEnabled(false);
    expect(invoke).toHaveBeenCalledWith("recorder_set_enabled", { enabled: false }, undefined);
    await recorderExport(10, 20);
    expect(invoke).toHaveBeenCalledWith("recorder_export", { fromMs: 10, toMs: 20 }, undefined);
    await recorderCheck();
    expect(invoke).toHaveBeenCalledWith("recorder_export", {}, undefined);
    await recorderOpenFolder();
    expect(invoke).toHaveBeenCalledWith("recorder_open_folder", {}, undefined);
    await recorderLog({ kind: "frontend_error", message: "m", stack: null });
    expect(invoke).toHaveBeenCalledWith("recorder_log", { event: { kind: "frontend_error", message: "m", stack: null } }, undefined);
  });
});
