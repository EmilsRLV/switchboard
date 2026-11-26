import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { commandHint } from "../commands/keybindings";
import { isCommandEnabled, runCommand } from "../commands/registry";
import { EXPORT_PRESETS, localInputValue, useExportRecordingStore, type ExportPreset } from "../state/exportRecording";
import { usePaletteStore } from "../state/palette";

/**
 * Export recording… (Story 12.4; Esc closes): a window (the last 15 minutes, the last hour,
 * today since local midnight, or from–to), then Rust's save dialog. The `.zip` holds the
 * window's lines and a README; home paths show as `~` and agent env values as `"…"`. Enter or
 * Save exports; a cancelled dialog leaves the sheet as it was.
 */
export function ExportRecordingPane() {
  const preset = useExportRecordingStore((s) => s.preset);
  const from = useExportRecordingStore((s) => s.from);
  const to = useExportRecordingStore((s) => s.to);
  const busy = useExportRecordingStore((s) => s.busy);
  const setPreset = useExportRecordingStore((s) => s.setPreset);
  const setFrom = useExportRecordingStore((s) => s.setFrom);
  const setTo = useExportRecordingStore((s) => s.setTo);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Take focus so Esc and Tab work inside the sheet; give it back when it goes. Not when the
  // palette opened us: its input keeps the focus.
  useEffect(() => {
    const previous = document.activeElement;
    if (!usePaletteStore.getState().isOpen) closeRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  // From–to starts on the last hour, so the fields are never blank when picked.
  const pick = (id: ExportPreset) => {
    setPreset(id);
    if (id === "range" && from === "" && to === "") {
      const now = Date.now();
      setFrom(localInputValue(now - 60 * 60_000));
      setTo(localInputValue(now));
    }
  };

  // Enter on a field saves; buttons handle Enter natively.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    runCommand("recorder.save");
  };

  return (
    <aside className="pane" aria-label="Export recording" onKeyDown={onKeyDown}>
      <header className="pane-header">
        <h2 className="pane-title">Export recording</h2>
        <button ref={closeRef} type="button" className="btn" onClick={() => runCommand("pane.close")} title={commandHint("pane.close", "Close")}>
          Close
        </button>
      </header>

      <section className="pane-section">
        <p className="muted">
          One <code className="path">.zip</code> with the recorded lines of the window and a README. Home paths show as{" "}
          <code className="path">~</code>, agent env values as <code className="path">"…"</code>. Nothing leaves this machine unless you send it.
        </p>
        <fieldset className="export-presets" disabled={busy}>
          <legend className="pane-heading">Window</legend>
          {EXPORT_PRESETS.map(({ id, label }) => (
            <label key={id} className="export-preset">
              <input type="radio" name="export-window" checked={preset === id} onChange={() => pick(id)} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        {preset === "range" && (
          <div className="export-range">
            <label className="export-field">
              <span className="muted">From</span>
              <input type="datetime-local" value={from} disabled={busy} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="export-field">
              <span className="muted">To</span>
              <input type="datetime-local" value={to} disabled={busy} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn" title={commandHint("recorder.save")} onClick={() => runCommand("recorder.save")} disabled={!isCommandEnabled("recorder.save")}>
            {busy ? "Exporting…" : "Save…"}
          </button>
        </div>
      </section>
    </aside>
  );
}
