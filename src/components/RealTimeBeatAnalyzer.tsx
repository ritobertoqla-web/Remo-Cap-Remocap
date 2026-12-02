import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Play,
  Scissors,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import type {
  BeatDetectionAnalysis,
  BeatSensitivity,
  SuggestedCutPoint,
} from '../types/studio';
import { formatBeatTime } from '../utils/beatDetection';
import type { TranslationBundle } from '../utils/i18n';

interface RealTimeBeatAnalyzerProps {
  t: TranslationBundle;
  audioElementRef: React.RefObject<HTMLAudioElement | null>;
  analysis: BeatDetectionAnalysis | null;
  isAnalyzing: boolean;
  analyzeError: string;
  sensitivity: BeatSensitivity;
  onChangeSensitivity: (next: BeatSensitivity) => void;
  onToggleCut: (cutId: string) => void;
  onSeekToBeat: (timeSec: number) => void;
}

export function RealTimeBeatAnalyzer({
  t,
  audioElementRef,
  analysis,
  isAnalyzing,
  analyzeError,
  sensitivity,
  onChangeSensitivity,
  onToggleCut,
  onSeekToBeat,
}: RealTimeBeatAnalyzerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const connectedElRef = useRef<HTMLAudioElement | null>(null);

  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [liveBassPulse, setLiveBassPulse] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Connect Web Audio API AnalyserNode cleanly on first playback of the uploaded song
  useEffect(() => {
    const audioEl = audioElementRef.current;
    if (!audioEl) return;

    const ensureAnalyser = () => {
      if (connectedElRef.current === audioEl && analyserRef.current) {
        if (audioCtxRef.current?.state === 'suspended') {
          void audioCtxRef.current.resume().catch(() => undefined);
        }
        return;
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      try {
        const ctx = audioCtxRef.current || new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaElementSource(audioEl);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        analyserRef.current = analyser;
        connectedElRef.current = audioEl;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
      } catch {
        // Fallback smoothly to timeupdate playhead if element source is already attached
      }
    };

    const handlePlay = () => {
      setIsPlaying(true);
      ensureAnalyser();
    };
    const handlePauseOrEnd = () => {
      setIsPlaying(false);
      setLiveBassPulse(0);
    };
    const handleTimeUpdate = () => {
      setCurrentTimeSec(audioEl.currentTime || 0);
    };

    audioEl.addEventListener('play', handlePlay);
    audioEl.addEventListener('pause', handlePauseOrEnd);
    audioEl.addEventListener('ended', handlePauseOrEnd);
    audioEl.addEventListener('timeupdate', handleTimeUpdate);

    return () => {
      audioEl.removeEventListener('play', handlePlay);
      audioEl.removeEventListener('pause', handlePauseOrEnd);
      audioEl.removeEventListener('ended', handlePauseOrEnd);
      audioEl.removeEventListener('timeupdate', handleTimeUpdate);
    };
  }, [audioElementRef, analysis?.durationSec]);

  // Real-time RAF loop: updates live bass/kick transient pulse & playhead
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const freqData = analyserRef.current
      ? new Uint8Array(analyserRef.current.frequencyBinCount)
      : null;

    const tick = () => {
      const audioEl = audioElementRef.current;
      if (audioEl) {
        setCurrentTimeSec(audioEl.currentTime || 0);
      }

      if (analyserRef.current && freqData) {
        analyserRef.current.getByteFrequencyData(freqData);
        // Average sub-bass & kick bins (0..10) for live pulse reactivity
        let bassSum = 0;
        const bassBins = Math.min(10, freqData.length);
        for (let i = 0; i < bassBins; i++) {
          bassSum += freqData[i];
        }
        const pct = Math.min(100, Math.round((bassSum / (bassBins * 255)) * 115));
        setLiveBassPulse(pct);
      } else if (analysis) {
        // Check proximity to nearest detected beat when analyser node isn't active
        const tNow = audioEl?.currentTime || 0;
        const near = analysis.beats.find((b) => Math.abs(b.timeSec - tNow) < 0.14);
        setLiveBassPulse(near ? Math.round(near.strength * 95) : 14);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, audioElementRef, analysis]);

  // Draw waveform + detected beat spikes + suggested cut pins + active playhead on canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 560;
    const height = canvas.clientHeight || 112;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const peaks = analysis.waveformPeaks;
    const dur = Math.max(0.1, analysis.durationSec || 1);
    const playFrac = Math.max(0, Math.min(1, currentTimeSec / dur));

    // Waveform bars
    const barSlot = width / Math.max(1, peaks.length);
    const barW = Math.max(1.5, barSlot * 0.62);
    const midY = height * 0.56;
    const maxAmp = height * 0.34;

    for (let i = 0; i < peaks.length; i++) {
      const frac = i / peaks.length;
      const x = i * barSlot;
      const barH = Math.max(3, peaks[i] * maxAmp * 2);
      ctx.fillStyle = frac <= playFrac ? '#F59E0B' : '#3F3F46';
      ctx.fillRect(x, midY - barH / 2, barW, barH);
    }

    // Beat markers
    for (const beat of analysis.beats) {
      const bx = (beat.timeSec / dur) * width;
      ctx.strokeStyle =
        beat.intensity === 'drop'
          ? 'rgba(245, 158, 11, 0.72)'
          : 'rgba(161, 161, 170, 0.25)';
      ctx.lineWidth = beat.intensity === 'drop' ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(bx, 18);
      ctx.lineTo(bx, height - 4);
      ctx.stroke();
    }

    // Optimal cut point flags along top lane
    for (const cut of analysis.suggestedCuts) {
      const cx = (cut.beatTimeSec / dur) * width;
      ctx.strokeStyle = cut.enabled ? '#10B981' : '#52525B';
      ctx.lineWidth = cut.enabled ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(cx, 2);
      ctx.lineTo(cx, height - 2);
      ctx.stroke();

      ctx.fillStyle = cut.enabled ? '#10B981' : '#3F3F46';
      ctx.fillRect(Math.max(0, Math.min(width - 18, cx - 8)), 2, 16, 13);
      ctx.fillStyle = cut.enabled ? '#09090B' : '#A1A1AA';
      ctx.font = 'bold 9px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(String(cut.index), Math.max(8, Math.min(width - 10, cx)), 11.5);
    }

    // Live playhead cursor
    const px = playFrac * width;
    ctx.strokeStyle = '#FAFAFA';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
    ctx.stroke();

    ctx.restore();
  }, [analysis, currentTimeSec]);

  function handleCanvasClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!analysis || analysis.durationSec <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const targetSec = Number(((relX / Math.max(1, rect.width)) * analysis.durationSec).toFixed(2));
    setCurrentTimeSec(targetSec);
    onSeekToBeat(targetSec);
  }

  const activeCutId = analysis?.suggestedCuts.find(
    (c) => Math.abs(c.beatTimeSec - currentTimeSec) <= 0.32,
  )?.id;

  const enabledCutsCount = analysis?.suggestedCuts.filter((c) => c.enabled).length ?? 0;

  return (
    <div
      data-testid="realtime-beat-analyzer"
      className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-3.5">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
            <Activity className="h-4 w-4 text-amber-400" />
            <span>{t.beatAnalyzerTitle}</span>
          </div>
          <p className="text-[11px] leading-relaxed text-zinc-400">
            {t.beatAnalyzerSub}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'balanced', label: t.beatPresetBalanced },
              { id: 'dense_phonk', label: t.beatPresetDense },
              { id: 'drops_only', label: t.beatPresetDrops },
            ] as Array<{ id: BeatSensitivity; label: string }>
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onChangeSensitivity(preset.id)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                sensitivity === preset.id
                  ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {isAnalyzing ? (
        <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-5 text-xs text-zinc-300">
          <SlidersHorizontal className="h-4 w-4 animate-pulse text-amber-400" />
          <span>{t.beatScanningLabel}</span>
        </div>
      ) : analyzeError ? (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {analyzeError}
        </div>
      ) : analysis ? (
        <div className="space-y-4">
          {/* Metrics + Live Beat Pulse Bar */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5">
              <div className="text-[11px] text-zinc-500">{t.beatBpmLabel}</div>
              <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-amber-300">
                {analysis.bpm} BPM
              </div>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5">
              <div className="text-[11px] text-zinc-500">{t.beatCutsCountLabel}</div>
              <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-emerald-300">
                {enabledCutsCount} / {analysis.suggestedCuts.length}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5">
              <div className="text-[11px] text-zinc-500">Playhead</div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                {formatBeatTime(currentTimeSec)}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span className="flex items-center gap-1">
                  <Volume2 className="h-3 w-3 text-amber-400" />
                  <span>{t.beatLivePulseLabel}</span>
                </span>
                <span className="font-mono tabular-nums text-amber-300">
                  {liveBassPulse}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full bg-amber-400 transition-[width] duration-75"
                  style={{ width: `${liveBassPulse}%` }}
                />
              </div>
            </div>
          </div>

          {/* Interactive Waveform + Cut Points Timeline */}
          <div className="space-y-1.5">
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              aria-label="Audio waveform and optimal beat cut points timeline"
              className="h-28 w-full cursor-pointer rounded-xl border border-zinc-800 bg-zinc-950 block"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
              <span>{t.beatSeekHint}</span>
              <span className="font-mono tabular-nums text-zinc-400">
                {analysis.beats.length} beats · {analysis.durationSec}s
              </span>
            </div>
          </div>

          {/* Suggested Optimal Cut Points */}
          {analysis.suggestedCuts.length > 0 ? (
            <div data-testid="suggested-cut-points" className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                <Scissors className="h-3.5 w-3.5 text-amber-400" />
                <span>
                  {t.beatCutsCountLabel} ({enabledCutsCount})
                </span>
              </div>

              <div className="grid max-h-[260px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                {analysis.suggestedCuts.map((cut: SuggestedCutPoint) => {
                  const isActive = activeCutId === cut.id;
                  return (
                    <div
                      key={cut.id}
                      data-active={isActive ? 'true' : 'false'}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs transition-colors ${
                        isActive
                          ? 'border-amber-400 bg-amber-500/15'
                          : cut.enabled
                            ? 'border-zinc-800 bg-zinc-950 hover:border-zinc-700'
                            : 'border-zinc-900 bg-zinc-950/50 opacity-60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSeekToBeat(cut.beatTimeSec)}
                        className="flex min-w-0 flex-1 items-start gap-2.5 text-start cursor-pointer"
                      >
                        <Play className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-bold tabular-nums text-amber-300">
                              #{cut.index} @ {formatBeatTime(cut.beatTimeSec)}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-emerald-300">
                              {cut.suggestedSpeed}×
                            </span>
                            {cut.reverseDirection && cut.reverseDirection !== 'forward' ? (
                              <span className="font-mono text-[10px] font-bold uppercase text-cyan-300">
                                · {cut.reverseDirection}
                              </span>
                            ) : null}
                          </div>
                          <div className="truncate text-[11px] text-zinc-300">
                            {cut.label}
                          </div>
                          <div className="font-mono text-[10px] tabular-nums text-zinc-500">
                            Video {cut.videoStartSec.toFixed(1)}s–{cut.videoEndSec.toFixed(1)}s ·{' '}
                            {cut.suggestedEffect.replace(/_/g, ' ')} · {cut.confidence}%
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleCut(cut.id)}
                        aria-label={`${cut.enabled ? t.beatCutSkipped : t.beatCutIncluded} cut #${cut.index}`}
                        className={`flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition-colors cursor-pointer ${
                          cut.enabled
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                            : 'border-zinc-700 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {cut.enabled ? (
                          <>
                            <Check className="h-3 w-3" />
                            <span>{t.beatCutIncluded}</span>
                          </>
                        ) : (
                          <>
                            <X className="h-3 w-3" />
                            <span>{t.beatCutSkipped}</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
