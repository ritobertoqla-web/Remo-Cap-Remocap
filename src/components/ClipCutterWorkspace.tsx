import {
  ArrowDown,
  ArrowUp,
  Play,
  Plus,
  Scissors,
  SlidersHorizontal,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { AiReverseDirection, ManualClipCut } from '../types/studio';

interface ClipCutterWorkspaceProps {
  cuts: ManualClipCut[];
  videoDurationSec: number;
  currentTimeSec: number;
  hasBeats: boolean;
  enableTransitions: boolean;
  disabled?: boolean;
  onChangeCuts: (next: ManualClipCut[]) => void;
  onToggleTransitions: (next: boolean) => void;
  onSeekToTime: (timeSec: number) => void;
  onPopulateFromBeats?: () => void;
}

const DIRECTION_OPTIONS: Array<{ id: AiReverseDirection; label: string }> = [
  { id: 'forward', label: 'Forward' },
  { id: 'reverse', label: 'Reverse' },
  { id: 'boomerang', label: 'Boomerang' },
];

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function ClipCutterWorkspace({
  cuts,
  videoDurationSec,
  currentTimeSec,
  hasBeats,
  enableTransitions,
  disabled = false,
  onChangeCuts,
  onToggleTransitions,
  onSeekToTime,
  onPopulateFromBeats,
}: ClipCutterWorkspaceProps) {
  const safeDur = Math.max(1, Number(videoDurationSec) || 9.53);
  const clampedPlayhead = Math.max(0, Math.min(safeDur, currentTimeSec || 0));

  function makeId() {
    return `cut-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  function handleAddCut() {
    const lastCut = cuts[cuts.length - 1];
    let start =
      lastCut && lastCut.endSec < safeDur - 0.5
        ? lastCut.endSec
        : clampedPlayhead < safeDur - 0.5
          ? clampedPlayhead
          : 0;
    start = Number(Math.max(0, Math.min(safeDur - 0.4, start)).toFixed(2));
    const end = Number(Math.min(safeDur, Math.max(start + 0.5, start + 1.8)).toFixed(2));

    const nextCut: ManualClipCut = {
      id: makeId(),
      label: `Clip #${cuts.length + 1}`,
      startSec: start,
      endSec: end,
      speedMultiplier: 1,
      reverseDirection: 'forward',
      applyAeFile: true,
    };
    onChangeCuts([...cuts, nextCut]);
  }

  function handleSplitAtPlayhead() {
    const idx = cuts.findIndex(
      (c) => clampedPlayhead > c.startSec + 0.25 && clampedPlayhead < c.endSec - 0.25,
    );
    if (idx === -1) {
      // If playhead isn't inside an existing cut, create two cuts split at playhead
      const splitT = Number(
        Math.max(0.4, Math.min(safeDur - 0.4, clampedPlayhead > 0.4 ? clampedPlayhead : safeDur * 0.5)).toFixed(2),
      );
      onChangeCuts([
        ...cuts,
        {
          id: makeId(),
          label: `Part A (0.0s–${splitT}s)`,
          startSec: 0,
          endSec: splitT,
          speedMultiplier: 1,
          reverseDirection: 'forward',
          applyAeFile: true,
        },
        {
          id: makeId(),
          label: `Part B (${splitT}s–${safeDur.toFixed(1)}s)`,
          startSec: splitT,
          endSec: Number(safeDur.toFixed(2)),
          speedMultiplier: 1,
          reverseDirection: 'forward',
          applyAeFile: true,
        },
      ]);
      return;
    }

    const target = cuts[idx];
    const splitPt = Number(clampedPlayhead.toFixed(2));
    const left: ManualClipCut = {
      ...target,
      label: `${target.label} A`,
      endSec: splitPt,
    };
    const right: ManualClipCut = {
      ...target,
      id: makeId(),
      label: `${target.label} B`,
      startSec: splitPt,
    };
    const next = [...cuts];
    next.splice(idx, 1, left, right);
    onChangeCuts(next);
  }

  function updateCut(id: string, patch: Partial<ManualClipCut>) {
    onChangeCuts(
      cuts.map((c) => {
        if (c.id !== id) return c;
        const merged = { ...c, ...patch };
        const start = Math.max(0, Math.min(safeDur - 0.25, Number(merged.startSec) || 0));
        const end = Math.max(
          start + 0.25,
          Math.min(safeDur, Number(merged.endSec) || start + 0.5),
        );
        return {
          ...merged,
          startSec: Number(start.toFixed(2)),
          endSec: Number(end.toFixed(2)),
          speedMultiplier: Math.max(0.25, Math.min(3, Number(merged.speedMultiplier) || 1)),
        };
      }),
    );
  }

  function moveCut(idx: number, delta: -1 | 1) {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= cuts.length) return;
    const next = [...cuts];
    const [item] = next.splice(idx, 1);
    next.splice(targetIdx, 0, item);
    onChangeCuts(next);
  }

  function removeCut(id: string) {
    onChangeCuts(cuts.filter((c) => c.id !== id));
  }

  const totalRenderedSec = cuts.reduce((sum, c) => {
    const span = Math.max(0.2, c.endSec - c.startSec);
    const mult = c.reverseDirection === 'boomerang' ? 2 : 1;
    return sum + (span * mult) / Math.max(0.25, c.speedMultiplier || 1);
  }, 0);

  return (
    <div
      data-testid="clip-cutter-workspace"
      className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4"
    >
      {/* Header + Transitions Off/On Master Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-3.5">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Scissors className="h-4 w-4 text-amber-400" />
            <span>Clip Cutter &amp; Trimmer (قص وتقطيع اللقطات)</span>
          </div>
          <p className="text-[11px] text-zinc-400">
            Trim exact clip start/end, split at playhead, set speed &amp; reverse, and execute your AE file directly.
          </p>
        </div>

        <button
          type="button"
          data-testid="transitions-toggle-btn"
          disabled={disabled}
          onClick={() => onToggleTransitions(!enableTransitions)}
          className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
            enableTransitions
              ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
              : 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          <span>
            {enableTransitions
              ? 'Transitions: ON (Beat Whip/Glow)'
              : 'Transitions: OFF (Direct Cuts + AE Only)'}
          </span>
        </button>
      </div>

      {/* Playhead Actions Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="add-clip-cut-btn"
            disabled={disabled}
            onClick={handleAddCut}
            className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>+ Add Clip Cut</span>
          </button>

          <button
            type="button"
            data-testid="split-playhead-btn"
            disabled={disabled}
            onClick={handleSplitAtPlayhead}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Scissors className="h-3.5 w-3.5 text-amber-400" />
            <span>Split @ {clampedPlayhead.toFixed(2)}s</span>
          </button>

          {hasBeats && onPopulateFromBeats ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onPopulateFromBeats}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Wand2 className="h-3.5 w-3.5 text-cyan-400" />
              <span>Import Song Beat Cuts</span>
            </button>
          ) : null}

          {cuts.length > 0 ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChangeCuts([])}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Clear All
            </button>
          ) : null}
        </div>

        <div className="font-mono text-[11px] tabular-nums text-zinc-400">
          {cuts.length > 0
            ? `${cuts.length} cuts · Est. output ${totalRenderedSec.toFixed(2)}s`
            : `Source ${safeDur.toFixed(2)}s · Playhead ${clampedPlayhead.toFixed(2)}s`}
        </div>
      </div>

      {/* Visual Proportional Cut Timeline Strip */}
      <div
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          onSeekToTime(Number((frac * safeDur).toFixed(2)));
        }}
        title="Click anywhere on timeline to scrub playhead"
        className="relative h-8 w-full cursor-pointer overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950"
      >
        {cuts.map((c, idx) => {
          const leftPct = (c.startSec / safeDur) * 100;
          const widthPct = Math.max(1.5, ((c.endSec - c.startSec) / safeDur) * 100);
          return (
            <div
              key={c.id}
              style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
              className={`absolute top-1 bottom-1 rounded border px-1.5 flex items-center overflow-hidden text-[10px] font-mono ${
                idx % 2 === 0
                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                  : 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
              }`}
            >
              <span className="truncate">{c.label}</span>
            </div>
          );
        })}
        <div
          style={{ left: `${(clampedPlayhead / safeDur) * 100}%` }}
          className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]"
        />
      </div>

      {/* Editable Cut Rows */}
      {cuts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/70 p-4 text-center text-xs text-zinc-400">
          No custom clips yet — click <strong className="text-amber-300">+ Add Clip Cut</strong> or{' '}
          <strong className="text-zinc-200">Split @ Playhead</strong> to trim &amp; reorder specific shots, or leave empty to process the full sequence directly with your AE file.
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
          {cuts.map((cut, idx) => (
            <div
              key={cut.id}
              data-testid="clip-cut-row"
              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="font-mono text-xs font-bold text-amber-400">#{idx + 1}</span>
                  <input
                    type="text"
                    value={cut.label}
                    disabled={disabled}
                    onChange={(e) => updateCut(cut.id, { label: e.target.value.slice(0, 48) })}
                    aria-label={`Clip ${idx + 1} label`}
                    className="w-full max-w-[190px] rounded-md border border-zinc-800 bg-[#111114] px-2 py-1 text-xs font-medium text-zinc-100 focus:border-amber-500 focus:outline-none"
                  />
                  <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                    ({(cut.endSec - cut.startSec).toFixed(2)}s raw)
                  </span>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onSeekToTime(cut.startSec)}
                    title="Jump Canvas playhead to clip start"
                    className="rounded-md border border-zinc-800 bg-[#111114] p-1.5 text-zinc-300 hover:text-amber-300 cursor-pointer"
                  >
                    <Play className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={disabled || idx === 0}
                    onClick={() => moveCut(idx, -1)}
                    title="Move clip up"
                    className="rounded-md border border-zinc-800 bg-[#111114] p-1.5 text-zinc-300 hover:text-zinc-100 disabled:opacity-35 cursor-pointer"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={disabled || idx === cuts.length - 1}
                    onClick={() => moveCut(idx, 1)}
                    title="Move clip down"
                    className="rounded-md border border-zinc-800 bg-[#111114] p-1.5 text-zinc-300 hover:text-zinc-100 disabled:opacity-35 cursor-pointer"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => removeCut(cut.id)}
                    title="Delete clip cut"
                    className="rounded-md border border-zinc-800 bg-[#111114] p-1.5 text-zinc-400 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                {/* Start time + Set In */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>Start (s)</span>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        updateCut(cut.id, {
                          startSec: Math.min(cut.endSec - 0.25, clampedPlayhead),
                        })
                      }
                      className="text-[10px] font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                    >
                      Set In
                    </button>
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, cut.endSec - 0.25)}
                    step={0.05}
                    value={cut.startSec}
                    disabled={disabled}
                    onChange={(e) => updateCut(cut.id, { startSec: Number(e.target.value) })}
                    aria-label={`Clip ${idx + 1} start seconds`}
                    className="w-full rounded-md border border-zinc-800 bg-[#111114] px-2.5 py-1 font-mono text-xs tabular-nums text-zinc-100"
                  />
                </div>

                {/* End time + Set Out */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>End (s)</span>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        updateCut(cut.id, {
                          endSec: Math.max(cut.startSec + 0.25, clampedPlayhead),
                        })
                      }
                      className="text-[10px] font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                    >
                      Set Out
                    </button>
                  </div>
                  <input
                    type="number"
                    min={Math.min(safeDur, cut.startSec + 0.25)}
                    max={safeDur}
                    step={0.05}
                    value={cut.endSec}
                    disabled={disabled}
                    onChange={(e) => updateCut(cut.id, { endSec: Number(e.target.value) })}
                    aria-label={`Clip ${idx + 1} end seconds`}
                    className="w-full rounded-md border border-zinc-800 bg-[#111114] px-2.5 py-1 font-mono text-xs tabular-nums text-zinc-100"
                  />
                </div>

                {/* Speed */}
                <div className="space-y-1">
                  <div className="text-[11px] text-zinc-400">Speed</div>
                  <select
                    value={cut.speedMultiplier}
                    disabled={disabled}
                    onChange={(e) =>
                      updateCut(cut.id, { speedMultiplier: Number(e.target.value) })
                    }
                    aria-label={`Clip ${idx + 1} speed`}
                    className="w-full rounded-md border border-zinc-800 bg-[#111114] px-2 py-1 font-mono text-xs text-zinc-100"
                  >
                    {SPEED_OPTIONS.map((sp) => (
                      <option key={sp} value={sp}>
                        {sp}×
                      </option>
                    ))}
                  </select>
                </div>

                {/* Direction */}
                <div className="space-y-1">
                  <div className="text-[11px] text-zinc-400">Direction</div>
                  <select
                    value={cut.reverseDirection}
                    disabled={disabled}
                    onChange={(e) =>
                      updateCut(cut.id, {
                        reverseDirection: e.target.value as AiReverseDirection,
                      })
                    }
                    aria-label={`Clip ${idx + 1} direction`}
                    className="w-full rounded-md border border-zinc-800 bg-[#111114] px-2 py-1 text-xs text-zinc-100"
                  >
                    {DIRECTION_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
