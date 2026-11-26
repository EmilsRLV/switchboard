import type { SettingsSnapshot } from "../ipc";
import { isRecordingIn, recordingTooltip } from "../state/recorder";
import { useSettingsStore } from "../state/settings";

/**
 * Story 12.4: the `rec` mark at the canvas's top-right while the activity recorder is on, with
 * the tooltip `Recording · <folder>`. Muted mono `--text-xs`, no accent; it never takes the
 * pointer from the canvas except for its own tooltip.
 */
export function RecMark() {
  const snapshot = useSettingsStore((s) => s.snapshot);
  return <RecMarkView snapshot={snapshot} />;
}

/** The mark for `snapshot`: nothing while recording is off. */
export function RecMarkView({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  if (!isRecordingIn(snapshot)) return null;
  const tooltip = recordingTooltip(snapshot?.path ?? null);
  return (
    <div className="rec-layer">
      <span className="rec-mark" role="status" aria-label={tooltip} title={tooltip}>
        rec
      </span>
    </div>
  );
}
