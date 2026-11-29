// The activity recorder's frontend half (Story 12.4). Rust writes every line; here are the
// events only the frontend sees (the merged banners, the notice, uncaught errors), whether
// recording is on (read from the settings snapshot), and the `rec` mark's tooltip. Each send is
// fire and forget: recording never holds up the UI, and a failed send is dropped.

import { recorderLog, type Banner, type FrontendRecEvent, type SettingsSnapshot } from "../ipc";
import { useSettingsStore } from "./settings";

/** Whether `settings.recorder.enabled` is on in `snapshot`. */
export function isRecordingIn(snapshot: SettingsSnapshot | null): boolean {
  return snapshot?.settings.recorder?.enabled === true;
}

/** Whether recording is on now (the `when` of Stop recording). */
export function isRecording(): boolean {
  return isRecordingIn(useSettingsStore.getState().snapshot);
}

/** The recordings folder beside `settings.json` (`<config>/recordings`), or `null` without a settings path. */
export function recordingsFolder(settingsPath: string | null): string | null {
  if (settingsPath === null) return null;
  const cut = Math.max(settingsPath.lastIndexOf("/"), settingsPath.lastIndexOf("\\"));
  if (cut < 0) return "recordings";
  const sep = settingsPath[cut];
  return `${settingsPath.slice(0, cut)}${sep}recordings`;
}

/** The `rec` mark's tooltip: `Recording · <folder>`. */
export function recordingTooltip(settingsPath: string | null): string {
  const folder = recordingsFolder(settingsPath);
  return folder === null ? "Recording" : `Recording · ${folder}`;
}

/** Send `event` while recording is on; nothing otherwise. Never rejects. */
export function recordEvent(event: FrontendRecEvent, send?: (event: FrontendRecEvent) => Promise<void>): void {
  if (!isRecording()) return;
  try {
    void (send ?? recorderLog)(event).catch(() => {});
  } catch {
    // No runtime (a plain browser): nothing to record to.
  }
}

/**
 * The banner events between two merged banner lists: `banner_cleared` for each id that went
 * (with the text it had), then `banner_shown` for each id that is new or whose text changed.
 */
export function bannerChanges(previous: readonly Banner[], next: readonly Banner[]): FrontendRecEvent[] {
  const before = new Map(previous.map((b) => [b.id, b.text]));
  const after = new Map(next.map((b) => [b.id, b.text]));
  const events: FrontendRecEvent[] = [];
  for (const [id, text] of before) {
    if (!after.has(id)) events.push({ kind: "banner_cleared", id, text });
  }
  for (const [id, text] of after) {
    if (before.get(id) !== text) events.push({ kind: "banner_shown", id, text });
  }
  return events;
}

/**
 * The `Banners` strip's effect: record what changed between the list last seen (`shown`) and
 * `banners`, then remember `banners`.
 */
export function recordBannerChanges(shown: { current: readonly Banner[] }, banners: readonly Banner[], send?: (event: FrontendRecEvent) => Promise<void>): void {
  for (const event of bannerChanges(shown.current, banners)) recordEvent(event, send);
  shown.current = banners;
}

/** The `frontend_error` of an uncaught error or rejection `reason`. */
export function frontendError(reason: unknown, fallback = "unknown error"): FrontendRecEvent {
  if (reason instanceof Error) return { kind: "frontend_error", message: reason.message || reason.name, stack: reason.stack ?? null };
  const message = typeof reason === "string" ? reason : reason === undefined || reason === null ? fallback : String(reason);
  return { kind: "frontend_error", message, stack: null };
}

/** The window-like target {@link watchFrontendErrors} listens on. */
export type ErrorTarget = Pick<Window, "addEventListener" | "removeEventListener">;

/**
 * Send a `frontend_error` for every uncaught error and unhandled rejection on `target`, while
 * recording is on ({@link recordEvent} checks at each one). Returns the unsubscribe.
 */
export function watchFrontendErrors(target: ErrorTarget, send?: (event: FrontendRecEvent) => Promise<void>): () => void {
  const onError = (event: Event) => {
    const e = event as ErrorEvent;
    recordEvent(frontendError(e.error ?? e.message), send);
  };
  const onRejection = (event: Event) => {
    recordEvent(frontendError((event as PromiseRejectionEvent).reason, "unhandled rejection"), send);
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
