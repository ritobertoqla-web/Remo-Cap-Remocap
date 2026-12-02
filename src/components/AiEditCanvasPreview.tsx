import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import type {
  AePropertySnapshot,
  SnapshotFrameTransform,
  SyncedBeatClip,
} from '../types/studio';
import { applySnapshotAtTime } from '../utils/aeSnapshotEngine';

interface AiEditCanvasPreviewProps {
  videoUrl: string;
  audioElementRef: RefObject<HTMLAudioElement | null>;
  snapshot: AePropertySnapshot;
  syncedClips: SyncedBeatClip[];
  sharpenPercent: number;
  videoDurationSec: number;
  enableTransitions?: boolean;
  pureSnapshotOnly?: boolean;
  onCurrentTimeChange?: (tSec: number) => void;
  seekRequest?: { timeSec: number; seq: number } | null;
}

const MAX_REVERSE_CACHE_FRAMES = 48;

export function AiEditCanvasPreview({
  videoUrl,
  audioElementRef,
  snapshot,
  syncedClips,
  sharpenPercent,
  videoDurationSec,
  enableTransitions = false,
  pureSnapshotOnly = false,
  onCurrentTimeChange,
  seekRequest,
}: AiEditCanvasPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const srcCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const chromaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const glowCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const reverseFramesRef = useRef<Array<{ time: number; bitmap: HTMLCanvasElement }>>([]);
  const rafRef = useRef<number | null>(null);
  const frameCounterRef = useRef(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [liveTransform, setLiveTransform] = useState<SnapshotFrameTransform | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [canvasDims, setCanvasDims] = useState<{ width: number; height: number }>({
    width: 640,
    height: 360,
  });

  const activeClip = useMemo(() => {
    if (syncedClips.length === 0) return null;
    return (
      syncedClips.find((c) => currentTime >= c.start && currentTime <= c.end) ||
      syncedClips[0]
    );
  }, [syncedClips, currentTime]);

  const drawFrameAtTime = useCallback(
    (tSec: number) => {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video || video.readyState < 2 || video.videoWidth <= 0) {
        return;
      }

      const w = canvas.width;
      const h = canvas.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (!srcCanvasRef.current) {
        srcCanvasRef.current = document.createElement('canvas');
      }
      const srcCanvas = srcCanvasRef.current;
      if (srcCanvas.width !== w || srcCanvas.height !== h) {
        srcCanvas.width = w;
        srcCanvas.height = h;
      }
      const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
      if (!srcCtx) return;

      const clip =
        syncedClips.find((c) => tSec >= c.start && tSec <= c.end) ||
        syncedClips[0] || {
          start: 0,
          end: Math.max(2.5, videoDurationSec || 9.5),
          peakTime: 0.7,
          nearestBeat: 0.7,
          transitionDurationSec: 0.25,
          effect: 'warp_chroma' as const,
          reverseDirection: 'forward' as const,
        };

      const localT = Math.max(0, tSec - clip.start);
      const transDur = clip.transitionDurationSec || 0.25;
      const distToBeat = Math.abs(tSec - clip.nearestBeat);
      const effectiveTransitions = enableTransitions && !pureSnapshotOnly;
      const inTransitionWindow = effectiveTransitions && distToBeat <= transDur * 0.5;
      const transitionProgress = inTransitionWindow
        ? Math.max(0, Math.min(1, (tSec - (clip.nearestBeat - transDur * 0.5)) / transDur))
        : undefined;

      const transform = applySnapshotAtTime(snapshot, localT, {
        clipStart: clip.start,
        clipEnd: clip.end,
        width: w,
        height: h,
        transitionEffect: clip.effect,
        transitionProgress,
        disableTransitions: !effectiveTransitions,
        reverseDirection: clip.reverseDirection,
      });

      // Keep frame in reverse ring buffer while playing forward
      if (!transform.reverseActive && video.readyState >= 2) {
        const cache = reverseFramesRef.current;
        const lastCached = cache[cache.length - 1];
        if (!lastCached || Math.abs(lastCached.time - tSec) > 0.03) {
          const snapBuf = document.createElement('canvas');
          snapBuf.width = Math.min(480, w);
          snapBuf.height = Math.round((snapBuf.width * h) / w);
          const bCtx = snapBuf.getContext('2d');
          if (bCtx) {
            bCtx.drawImage(video, 0, 0, snapBuf.width, snapBuf.height);
            cache.push({ time: tSec, bitmap: snapBuf });
            if (cache.length > MAX_REVERSE_CACHE_FRAMES) {
              cache.shift();
            }
          }
        }
      }

      // =========================================================================
      // DRAW STEP 1: Render source video frame + Quality Enhancement FIRST
      // (Denoise + contrast-adaptive sharpness BEFORE any AE snapshot / transitions)
      // =========================================================================
      srcCtx.clearRect(0, 0, w, h);
      let drewFromReverseCache = false;
      if (transform.reverseActive && reverseFramesRef.current.length > 0) {
        let best = reverseFramesRef.current[0];
        let bestDiff = Infinity;
        for (const entry of reverseFramesRef.current) {
          const d = Math.abs(entry.time - transform.sampledVideoTimeSec);
          if (d < bestDiff) {
            bestDiff = d;
            best = entry;
          }
        }
        if (bestDiff < 1.2) {
          srcCtx.drawImage(best.bitmap, 0, 0, w, h);
          drewFromReverseCache = true;
        }
      }
      if (!drewFromReverseCache) {
        // Contain-fit video frame onto srcCanvas preserving full original framing
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const scaleFit = Math.min(w / vw, h / vh);
        const dw = vw * scaleFit;
        const dh = vh * scaleFit;
        srcCtx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
      }

      // Real-time Dual-Edge (Dark Black Outlines + Bright Highlights) Sharpen BEFORE AE snapshot effects
      if (sharpenPercent > 5) {
        const ratio = sharpenPercent / 100;
        const brightStrength = ratio * 0.72;
        const darkStrength = ratio * 0.96;
        const img = srcCtx.getImageData(0, 0, w, h);
        const data = img.data;
        const copy = new Uint8ClampedArray(data);
        const stride = w * 4;
        for (let py = 1; py < h - 1; py++) {
          for (let px = 1; px < w - 1; px++) {
            const idx = (py * w + px) * 4;
            const luma =
              copy[idx] * 0.299 + copy[idx + 1] * 0.587 + copy[idx + 2] * 0.114;
            const darkBoost = luma < 115 ? 1 + (1 - luma / 115) * 0.35 : 1;
            for (let c = 0; c < 3; c++) {
              const center = copy[idx + c];
              const neighbors =
                (copy[idx - 4 + c] +
                  copy[idx + 4 + c] +
                  copy[idx - stride + c] +
                  copy[idx + stride + c]) *
                0.25;
              const delta = center - neighbors;
              if (Math.abs(delta) < 3.5) continue;
              const gain = delta < 0 ? darkStrength * darkBoost : brightStrength;
              const sharpened = center + delta * gain;
              data[idx + c] = sharpened < 0 ? 0 : sharpened > 255 ? 255 : sharpened;
            }
          }
        }
        srcCtx.putImageData(img, 0, 0);
      }

      // =========================================================================
      // DRAW STEP 2: Clear main canvas & apply AE Motion Tile (Mirror Edges) +
      // keyframe-interpolated Scale, Position, Rotation, Opacity, Blur
      // =========================================================================
      ctx.save();
      ctx.fillStyle = '#050507';
      ctx.fillRect(0, 0, w, h);

      const ox = (transform.origin[0] <= 2 ? transform.origin[0] * w : transform.origin[0]) || w / 2;
      const oy = (transform.origin[1] <= 2 ? transform.origin[1] * h : transform.origin[1]) || h / 2;

      ctx.globalAlpha = transform.opacity;
      if (transform.blurAmount > 0.15) {
        ctx.filter = `blur(${Math.min(5, transform.blurAmount).toFixed(1)}px)`;
      }
      const opticsScaleBoost =
        transform.opticsFov && transform.opticsFov > 0
          ? 1 + Math.min(0.28, (transform.opticsFov / 180) * 0.35)
          : 1;

      ctx.translate(ox + transform.x, oy + transform.y);
      ctx.rotate((transform.rotationDeg * Math.PI) / 180);
      ctx.scale(transform.scaleX * opticsScaleBoost, transform.scaleY * opticsScaleBoost);

      // Motion Tile Mirror Edges: render flipped adjacent tiles so shake/rotation/zoom-out never shows black borders
      const needsMirrorTiles =
        Boolean(transform.motionTile) ||
        Math.abs(transform.rotationDeg) > 0.1 ||
        Math.abs(transform.x) > 1 ||
        Math.abs(transform.y) > 1 ||
        transform.scaleX < 1.05 ||
        transform.scaleY < 1.05;
      if (needsMirrorTiles) {
        const tiles: Array<[number, number, number, number]> = [
          [-1, 0, -1, 1],
          [1, 0, -1, 1],
          [0, -1, 1, -1],
          [0, 1, 1, -1],
          [-1, -1, -1, -1],
          [1, -1, -1, -1],
          [-1, 1, -1, -1],
          [1, 1, -1, -1],
        ];
        for (const [tx, ty, sxFlip, syFlip] of tiles) {
          ctx.save();
          ctx.translate(-ox + tx * w + (sxFlip < 0 ? w : 0), -oy + ty * h + (syFlip < 0 ? h : 0));
          ctx.scale(sxFlip, syFlip);
          ctx.drawImage(srcCanvas, 0, 0, w, h);
          ctx.restore();
        }
      }

      ctx.drawImage(srcCanvas, -ox, -oy, w, h);
      ctx.restore();

      // =========================================================================
      // DRAW STEP 3: Optical Warp Chroma RGB dispersion, Highlight Deep Glow, & Flash
      // =========================================================================
      if (transform.chromaShiftPx >= 1.5) {
        if (!chromaCanvasRef.current) {
          chromaCanvasRef.current = document.createElement('canvas');
        }
        const cc = chromaCanvasRef.current;
        if (cc.width !== w || cc.height !== h) {
          cc.width = w;
          cc.height = h;
        }
        const cCtx = cc.getContext('2d');
        if (cCtx) {
          cCtx.clearRect(0, 0, w, h);
          cCtx.filter = 'contrast(1.35) saturate(1.25)';
          cCtx.drawImage(srcCanvas, 0, 0, w, h);
          cCtx.filter = 'none';
          const shift = Math.min(10, transform.chromaShiftPx * 0.55);
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = Math.min(0.22, transform.chromaShiftPx / 48);
          ctx.translate(ox + transform.x + shift, oy + transform.y);
          ctx.rotate((transform.rotationDeg * Math.PI) / 180);
          ctx.scale(transform.scaleX * 1.015, transform.scaleY * 1.015);
          ctx.drawImage(cc, -ox, -oy, w, h);
          ctx.restore();
        }
      }

      if (transform.glowIntensity > 0.04) {
        if (!glowCanvasRef.current) {
          glowCanvasRef.current = document.createElement('canvas');
        }
        const gw = Math.max(96, Math.round(w * 0.25));
        const gh = Math.max(96, Math.round(h * 0.25));
        const gc = glowCanvasRef.current;
        if (gc.width !== gw || gc.height !== gh) {
          gc.width = gw;
          gc.height = gh;
        }
        const gCtx = gc.getContext('2d');
        if (gCtx) {
          gCtx.clearRect(0, 0, gw, gh);
          gCtx.filter = 'contrast(1.9) brightness(0.68) blur(7px)';
          gCtx.drawImage(canvas, 0, 0, gw, gh);
          gCtx.filter = 'none';
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = Math.min(0.45, transform.glowIntensity * 0.42);
          ctx.drawImage(gc, 0, 0, w, h);
          ctx.restore();
        }
      }

      if (transform.flashExposure > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.45, transform.flashExposure).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      frameCounterRef.current += 1;
      canvas.setAttribute('data-live-scale', String(transform.scale));
      canvas.setAttribute('data-reverse-active', String(transform.reverseActive));
      canvas.setAttribute('data-rendered-frames', String(frameCounterRef.current));
      setLiveTransform(transform);
    },
    [enableTransitions, pureSnapshotOnly, sharpenPercent, snapshot, syncedClips, videoDurationSec],
  );

  // Render first frame as soon as metadata & frame data decode
  useEffect(() => {
    setVideoReady(false);
    reverseFramesRef.current = [];
    const video = videoRef.current;
    if (!video || !videoUrl) return;

    const handleLoaded = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        const maxEdge = 600;
        const scale = maxEdge / Math.max(video.videoWidth, video.videoHeight);
        const nextW = Math.max(280, Math.round((video.videoWidth * scale) / 2) * 2);
        const nextH = Math.max(280, Math.round((video.videoHeight * scale) / 2) * 2);
        setCanvasDims({ width: nextW, height: nextH });
        if (canvasRef.current) {
          canvasRef.current.width = nextW;
          canvasRef.current.height = nextH;
        }
      }
      setVideoReady(true);
      drawFrameAtTime(video.currentTime || 0);
    };
    const handleSeeked = () => {
      drawFrameAtTime(video.currentTime || 0);
    };

    video.addEventListener('loadeddata', handleLoaded);
    video.addEventListener('seeked', handleSeeked);
    if (video.readyState >= 2) {
      handleLoaded();
    }
    return () => {
      video.removeEventListener('loadeddata', handleLoaded);
      video.removeEventListener('seeked', handleSeeked);
    };
  }, [videoUrl, drawFrameAtTime]);

  // Animation loop when playing
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      return;
    }

    const tick = () => {
      const video = videoRef.current;
      if (!video) return;
      const t = video.currentTime || 0;
      setCurrentTime(t);
      onCurrentTimeChange?.(t);
      drawFrameAtTime(t);

      if (video.ended) {
        setIsPlaying(false);
        audioElementRef.current?.pause();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, drawFrameAtTime, audioElementRef, onCurrentTimeChange]);

  const handleScrub = useCallback(
    (nextTime: number) => {
      const video = videoRef.current;
      const clamped = Math.max(0, Math.min(videoDurationSec || 10, nextTime));
      setCurrentTime(clamped);
      onCurrentTimeChange?.(clamped);
      if (video) {
        video.currentTime = clamped;
      }
      if (audioElementRef.current) {
        audioElementRef.current.currentTime = clamped;
      }
      drawFrameAtTime(clamped);
    },
    [audioElementRef, drawFrameAtTime, onCurrentTimeChange, videoDurationSec],
  );

  useEffect(() => {
    if (!seekRequest) return;
    handleScrub(seekRequest.timeSec);
  }, [seekRequest, handleScrub]);

  function handleTogglePlay() {
    const video = videoRef.current;
    if (!video || !videoReady) return;
    if (isPlaying) {
      video.pause();
      audioElementRef.current?.pause();
      setIsPlaying(false);
    } else {
      if (video.ended || video.currentTime >= (video.duration || 1) - 0.05) {
        video.currentTime = 0;
      }
      void video.play().catch(() => undefined);
      const audio = audioElementRef.current;
      if (audio) {
        audio.currentTime = video.currentTime;
        void audio.play().catch(() => undefined);
      }
      setIsPlaying(true);
    }
  }

  const maxDur = Math.max(1, videoDurationSec || 9.5);

  return (
    <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-amber-400" />
          <h3 className="text-sm font-semibold text-zinc-100">
            Live Canvas AE Snapshot Preview
          </h3>
        </div>
        <span className="font-mono text-[11px] text-emerald-400">
          {pureSnapshotOnly
            ? '1. Quality Enhance → 2. Pure AE File Only (No Extra FX)'
            : enableTransitions
              ? '1. Quality Enhance → 2. AE Keyframes → 3. Beat Transitions'
              : '1. Quality Enhance → 2. AE Keyframes (Transitions OFF)'}
        </span>
      </div>

      {/* Hidden source decoder video */}
      <video
        ref={videoRef}
        src={videoUrl}
        muted
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        className="sr-only"
      />

      <div className="relative flex justify-center overflow-hidden rounded-xl border border-zinc-800 bg-black">
        <canvas
          ref={canvasRef}
          data-testid="ai-edit-live-canvas"
          width={canvasDims.width}
          height={canvasDims.height}
          style={{
            aspectRatio: `${canvasDims.width} / ${canvasDims.height}`,
          }}
          className="max-h-[420px] w-auto max-w-full bg-black"
        />
        {!videoReady ? (
          <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/80 text-xs text-zinc-400">
            Decoding video frames for real-time Canvas rendering...
          </div>
        ) : null}
      </div>

      {/* Controls & beat-synced timeline */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleTogglePlay}
            disabled={!videoReady}
            aria-label={isPlaying ? 'Pause live canvas preview' : 'Play live canvas preview'}
            className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-500 text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => handleScrub(activeClip?.peakTime ?? 0.7)}
            disabled={!videoReady}
            aria-label="Jump to shot peak time"
            className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
            <span>Peak ({(activeClip?.peakTime ?? 0.7).toFixed(2)}s)</span>
          </button>

          <input
            type="range"
            min={0}
            max={maxDur}
            step={0.02}
            value={currentTime}
            onChange={(e) => handleScrub(Number(e.target.value))}
            aria-label="Scrub live canvas preview timeline"
            className="h-2 flex-1 cursor-pointer accent-amber-500"
          />

          <span className="font-mono text-xs tabular-nums text-zinc-300">
            {currentTime.toFixed(2)}s / {maxDur.toFixed(1)}s
          </span>
        </div>

        {/* Live Interpolated Keyframe Metrics */}
        {liveTransform ? (
          <div
            data-testid="live-canvas-telemetry"
            className="grid grid-cols-2 gap-2 rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] tabular-nums text-zinc-300 sm:grid-cols-3 xl:grid-cols-6"
          >
            <div className="whitespace-nowrap">
              <span className="text-zinc-500">Scale:</span>{' '}
              <span className="text-amber-300">{liveTransform.scale.toFixed(2)}×</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-zinc-500">Pos:</span>{' '}
              <span className="text-zinc-200">
                {liveTransform.x.toFixed(0)},{liveTransform.y.toFixed(0)}
              </span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-zinc-500">Rot:</span>{' '}
              <span className="text-zinc-200">{liveTransform.rotationDeg.toFixed(1)}°</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-zinc-500">Opacity:</span>{' '}
              <span className="text-zinc-200">{Math.round(liveTransform.opacity * 100)}%</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-zinc-500">Reverse:</span>{' '}
              <span className={liveTransform.reverseActive ? 'text-cyan-300' : 'text-zinc-400'}>
                {liveTransform.reverseActive ? 'ACTIVE' : 'FWD'}
              </span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-zinc-500">Beat:</span>{' '}
              <span className="text-emerald-300">
                {activeClip ? `${activeClip.nearestBeat.toFixed(2)}s` : '--'}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
