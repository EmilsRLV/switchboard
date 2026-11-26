// The Export recording… sheet's form (Story 12.4): a preset window or a from–to pair, and whether
// an export is running. The window is worked out here in local time (so "today" is the local day)
// and handed to Rust as epoch-ms bounds; Rust reads the UTC-dated files that overlap it.

import { create } from "zustand";

/** The sheet's presets. */
export type ExportPreset = "last15" | "lastHour" | "today" | "range";

/** The presets in the sheet's order, with their labels. */
export const EXPORT_PRESETS: readonly { id: ExportPreset; label: string }[] = [
  { id: "last15", label: "Last 15 minutes" },
  { id: "lastHour", label: "Last hour" },
  { id: "today", label: "Today" },
  { id: "range", label: "From–to" },
];

export type ExportRecordingState = {
  preset: ExportPreset;
  /** `datetime-local` values (`YYYY-MM-DDTHH:MM`, local time); used by `range`. */
  from: string;
  to: string;
  busy: boolean;
  setPreset: (preset: ExportPreset) => void;
  setFrom: (from: string) => void;
  setTo: (to: string) => void;
  setBusy: (busy: boolean) => void;
  reset: () => void;
};

const INITIAL = { preset: "last15" as ExportPreset, from: "", to: "", busy: false };

export const useExportRecordingStore = create<ExportRecordingState>()((set) => ({
  ...INITIAL,
  setPreset: (preset) => set({ preset }),
  setFrom: (from) => set({ from }),
  setTo: (to) => set({ to }),
  setBusy: (busy) => set({ busy }),
  reset: () => set(INITIAL),
}));

/** A `datetime-local` value of `ms` (local time, minutes). */
export function localInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Epoch ms of a `datetime-local` value (local time), or `null` when it is not one. */
export function parseLocalInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (m === null) return null;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? "0"), 0);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

/** The window an export covers: `{ fromMs, toMs }`, or why there is none. */
export type ExportWindow = { fromMs: number; toMs: number } | { error: string };

/**
 * The window of `preset` at `now`: the last 15 minutes, the last hour, today since local
 * midnight, or `from`–`to` (both needed, `from` not after `to`; `to` includes its whole minute).
 */
export function exportWindow(preset: ExportPreset, from: string, to: string, now: number): ExportWindow {
  switch (preset) {
    case "last15":
      return { fromMs: now - 15 * 60_000, toMs: now };
    case "lastHour":
      return { fromMs: now - 60 * 60_000, toMs: now };
    case "today": {
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      return { fromMs: midnight.getTime(), toMs: now };
    }
    case "range": {
      const fromMs = parseLocalInput(from);
      const toMs = parseLocalInput(to);
      if (fromMs === null || toMs === null) return { error: "Set both From and To" };
      if (fromMs > toMs) return { error: "From is after To" };
      return { fromMs, toMs: toMs + 59_999 };
    }
  }
}
