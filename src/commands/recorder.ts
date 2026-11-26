// The activity recorder's commands (Story 12.4): Start recording and Stop recording (each offered
// only in the state it changes; Rust patches `recorder.enabled` in `settings.json` and the
// snapshot it replies with flips the `when`s and the `rec` mark), Export recording… (the sheet;
// its Save is `recorder.save`), and Open recordings folder. While recording was never on there is
// no recordings folder, and Export and Open say so in the notice.

import { recorderCheck, recorderExport, recorderOpenFolder, recorderSetEnabled } from "../ipc";
import { exportWindow, useExportRecordingStore } from "../state/exportRecording";
import { isRecording } from "../state/recorder";
import { useSettingsStore } from "../state/settings";
import { useUiStore } from "../state/ui";
import { notify } from "./navigation";
import { closeOpenPane, openPane } from "./panes";
import type { Command } from "./registry";

/** The notice of a finished export. */
export const EXPORTED = "Recording exported";

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The `when` of Start recording: a settings file to patch, and recording off. */
export function canStartRecording(): boolean {
  return useSettingsStore.getState().snapshot?.path != null && !isRecording();
}

/** The `when` of Stop recording: recording on. */
export function canStopRecording(): boolean {
  return isRecording();
}

/** Start or Stop recording: patch `recorder.enabled`; a refusal (the file cannot be written) is the notice. */
export async function setRecording(enabled: boolean): Promise<boolean> {
  try {
    const snapshot = await recorderSetEnabled(enabled);
    useSettingsStore.getState().applySnapshot(snapshot);
    return true;
  } catch (err) {
    notify(describe(err));
    return false;
  }
}

/** Export recording…: the sheet, once Rust says there is something recorded; else the notice. */
export async function openExportRecording(): Promise<boolean> {
  try {
    await recorderCheck();
  } catch (err) {
    notify(describe(err));
    return false;
  }
  useExportRecordingStore.getState().reset();
  openPane("exportRecording");
  return true;
}

/** Open recordings folder; with nothing recorded yet, the notice. */
export async function openRecordingsFolder(): Promise<boolean> {
  try {
    await recorderOpenFolder();
    return true;
  } catch (err) {
    notify(describe(err));
    return false;
  }
}

/** The `when` of `recorder.save`: the sheet is open and not exporting. */
export function canSaveExport(): boolean {
  return useUiStore.getState().pane === "exportRecording" && !useExportRecordingStore.getState().busy;
}

/**
 * The sheet's Save: the window in local time, then Rust's save dialog. A cancelled dialog changes
 * nothing (the sheet stays); a written file closes the sheet with a notice; a refusal is the
 * notice.
 */
export async function saveExport(now: number = Date.now()): Promise<boolean> {
  if (!canSaveExport()) return false;
  const store = useExportRecordingStore.getState();
  const window = exportWindow(store.preset, store.from, store.to, now);
  if ("error" in window) {
    notify(window.error);
    return false;
  }
  store.setBusy(true);
  try {
    const written = await recorderExport(window.fromMs, window.toMs);
    if (written === null) return false;
    if (useUiStore.getState().pane === "exportRecording") closeOpenPane();
    notify(`${EXPORTED}: ${written}`);
    return true;
  } catch (err) {
    notify(describe(err));
    return false;
  } finally {
    useExportRecordingStore.getState().setBusy(false);
  }
}

/** The recorder's commands, registered with the built-ins. */
export function recorderCommands(): Command[] {
  return [
    {
      id: "recorder.start",
      title: "Start recording",
      when: canStartRecording,
      run: async () => {
        await setRecording(true);
      },
    },
    {
      id: "recorder.stop",
      title: "Stop recording",
      when: canStopRecording,
      run: async () => {
        await setRecording(false);
      },
    },
    {
      id: "recorder.export",
      title: "Export recording…",
      run: async () => {
        await openExportRecording();
      },
    },
    {
      id: "recorder.openFolder",
      title: "Open recordings folder",
      run: async () => {
        await openRecordingsFolder();
      },
    },
    {
      id: "recorder.save",
      title: "Export recording: save",
      when: canSaveExport,
      run: async () => {
        await saveExport();
      },
    },
  ];
}
