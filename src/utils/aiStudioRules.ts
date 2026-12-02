import type {
  AeKeyframe,
  AePropertySnapshot,
  AiBeatMarker,
  AiDetectedMoment,
  AiEditAspect,
  AiEditSegment,
  AiEditStyle,
  AiFootballEditPlan,
  AiFootballEffectType,
  AiFootballMomentType,
  AiReverseDirection,
  AiUpscaleTarget,
  VisualShotRange,
} from '../types/studio';
import { resolveSupportedPropertyKind } from './aeSnapshotEngine';

const VALID_MOMENT_TYPES = new Set<AiFootballMomentType>([
  'goal',
  'shot',
  'dribble',
  'skill_move',
  'tackle',
  'pass',
  'sprint',
  'celebration',
  'crowd',
  'buildup',
]);

const VALID_EFFECTS = new Set<AiFootballEffectType>([
  'warp_chroma',
  'zoom_whip_in',
  'zoom_whip_out',
  'deep_glow_hit',
  'shake_warp',
  'zoom_punch',
  'flash_impact',
  'camera_shake',
  'rgb_glitch',
  'whip_pan',
  'smooth_dissolve',
]);

const VALID_REVERSE_DIRECTIONS = new Set<AiReverseDirection>([
  'forward',
  'reverse',
  'boomerang',
]);

const VALID_XFADES = new Set([
  'hblur',
  'squeezeh',
  'squeezev',
  'smoothleft',
  'smoothright',
  'smoothup',
  'smoothdown',
  'radial',
  'diagtl',
  'diagtr',
  'diagbl',
  'diagbr',
  'circleopen',
  'circleclose',
  'fadewhite',
  'fadeblack',
  'slideleft',
  'slideright',
  'wipeleft',
  'wiperight',
  'dissolve',
  'fade',
]);

function roundEven(n: number): number {
  const r = Math.max(2, Math.round(n));
  return r % 2 === 0 ? r : r + 1;
}

export function resolveTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  target: AiUpscaleTarget,
): { width: number; height: number } {
  const safeW = Math.max(320, Math.round(srcWidth || 1280));
  const safeH = Math.max(240, Math.round(srcHeight || 720));
  const isPortrait = safeH > safeW;
  const aspect = safeW / safeH;

  let desiredLongSide: number;
  if (target === '4k_uhd') {
    desiredLongSide = 3840;
  } else if (target === '2k_qhd') {
    desiredLongSide = 2560;
  } else if (target === '60fps_smooth') {
    desiredLongSide = Math.max(1920, Math.max(safeW, safeH));
  } else {
    desiredLongSide = Math.max(1920, Math.max(safeW, safeH));
  }

  desiredLongSide = Math.min(3840, desiredLongSide);

  if (isPortrait) {
    const outH = roundEven(desiredLongSide);
    const outW = roundEven(outH * aspect);
    return { width: outW, height: outH };
  }
  const outW = roundEven(desiredLongSide);
  const outH = roundEven(outW / aspect);
  return { width: outW, height: outH };
}

export function buildUpscaleFilterGraph(params: {
  srcWidth: number;
  srcHeight: number;
  target: AiUpscaleTarget;
  denoiseStrength: number;
  sharpenStrength: number;
}): {
  filterChain: string;
  outWidth: number;
  outHeight: number;
} {
  const { width: outWidth, height: outHeight } = resolveTargetDimensions(
    params.srcWidth,
    params.srcHeight,
    params.target,
  );

  const denoise = Math.max(0.5, Math.min(8, Number(params.denoiseStrength) || 2.8));
  // Preserve crisp dark hair/outlines while smoothing flat block noise
  const lumaSpatial = (denoise * 0.36).toFixed(2);
  const chromaSpatial = (denoise * 0.30).toFixed(2);
  const lumaTmp = (denoise * 0.58).toFixed(2);
  const chromaTmp = (denoise * 0.44).toFixed(2);

  const casStrength = Math.max(0.18, Math.min(0.88, Number(params.sharpenStrength) || 0.52));
  const microUnsharp = Math.max(0.24, Math.min(0.95, casStrength * 0.92)).toFixed(2);
  const macroUnsharp = Math.max(0.16, Math.min(0.62, casStrength * 0.56)).toFixed(2);
  const darkEdgeGain = Math.max(0.04, Math.min(0.16, casStrength * 0.16)).toFixed(3);
  const brightEdgeGain = Math.max(0.03, Math.min(0.13, casStrength * 0.13)).toFixed(3);

  // Dual-band spatial/temporal restoration:
  // 1) Gentle denoise -> 2) Lanczos upscale -> 3) CAS -> 4) 3x3 micro edge + 7x7 structure unsharp
  // 5) Y-only dark-edge & bright-highlight bite (u=val:v=val preserves natural colors untouched)
  const filters: string[] = [
    `hqdn3d=luma_spatial=${lumaSpatial}:chroma_spatial=${chromaSpatial}:luma_tmp=${lumaTmp}:chroma_tmp=${chromaTmp}`,
    `scale=${outWidth}:${outHeight}:flags=lanczos+accurate_rnd+full_chroma_inp`,
    `cas=strength=${casStrength.toFixed(2)}`,
    `unsharp=3:3:${microUnsharp}:3:3:0.0`,
    `unsharp=7:7:${macroUnsharp}:3:3:0.0`,
    `lutyuv=y='clip(val+if(lt(val,90),-(90-val)*${darkEdgeGain},0)+if(gt(val,175),(val-175)*${brightEdgeGain},0),16,235)':u=val:v=val`,
    'gradfun=strength=1.15:radius=8',
  ];

  if (params.target === '60fps_smooth') {
    filters.push('fps=60', 'tblend=all_mode=average', 'setpts=PTS');
  }

  filters.push('setsar=1', 'format=yuv420p');

  return {
    filterChain: filters.join(','),
    outWidth,
    outHeight,
  };
}

export function clampAiSharpenPercent(value: unknown, fallback = 55): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Generates dual-band sharpening kernels (3x3 micro-edge + 5x5 structure clarity, both summing to 1.0000)
 * plus symmetric dark-outline & bright-highlight S-curve transfer values for real-time preview.
 */
export function computeRealtimeSharpenKernel(sharpenPercent: number): {
  kernelMatrix: string;
  structureKernelMatrix: string;
  darkBrightTableValues: string;
  edgeWeight: number;
  centerWeight: number;
  ffmpegCasStrength: number;
} {
  const pct = clampAiSharpenPercent(sharpenPercent, 55);
  const ratio = pct / 100;
  const edgeWeight = Number((ratio * 0.52).toFixed(4));
  const centerWeight = Number((1 + 4 * edgeWeight).toFixed(4));
  const neg = edgeWeight === 0 ? '0' : (-edgeWeight).toFixed(4);
  const kernelMatrix = `0 ${neg} 0 ${neg} ${centerWeight.toFixed(4)} ${neg} 0 ${neg} 0`;

  // Subtle 5x5 outer clarity kernel (kept gentle so chained 3x3+5x5 never amplifies wall compression noise)
  const w5 = Number((ratio * 0.024).toFixed(4));
  const c5 = Number((1 + 8 * w5).toFixed(4));
  const nw5 = w5 === 0 ? '0' : (-w5).toFixed(4);
  const structureKernelMatrix = [
    `0 0 ${nw5} 0 0`,
    `0 ${nw5} 0 ${nw5} 0`,
    `${nw5} 0 ${c5.toFixed(4)} 0 ${nw5}`,
    `0 ${nw5} 0 ${nw5} 0`,
    `0 0 ${nw5} 0 0`,
  ].join(' ');

  // Symmetric dark-edge & bright-highlight micro-contrast table (locks midtones at 0.500 without clipping highlights)
  const darkBite = ratio * 0.036;
  const brightBoost = ratio * 0.024;
  const p1 = Math.max(0.02, 0.16 - darkBite).toFixed(3);
  const p2 = Math.max(0.22, 0.34 - darkBite * 0.45).toFixed(3);
  const p4 = Math.min(0.76, 0.66 + brightBoost * 0.45).toFixed(3);
  const p5 = Math.min(0.96, 0.84 + brightBoost).toFixed(3);
  const darkBrightTableValues = `0 ${p1} ${p2} 0.5 ${p4} ${p5} 1`;

  const ffmpegCasStrength = Number((0.15 + ratio * 0.7).toFixed(2));
  return {
    kernelMatrix,
    structureKernelMatrix,
    darkBrightTableValues,
    edgeWeight,
    centerWeight,
    ffmpegCasStrength,
  };
}

export function resolveAspectDimensions(
  srcWidth: number,
  srcHeight: number,
  aspect: AiEditAspect,
): { width: number; height: number } {
  if (aspect === '9:16') return { width: 1080, height: 1920 };
  if (aspect === '16:9') return { width: 1920, height: 1080 };
  if (aspect === '1:1') return { width: 1080, height: 1080 };

  const w = Math.max(360, Math.round(srcWidth || 1080));
  const h = Math.max(360, Math.round(srcHeight || 1080));
  return {
    width: roundEven(w),
    height: roundEven(h),
  };
}

export function sanitizeAiEditPlan(
  raw: Partial<AiFootballEditPlan> | null | undefined,
  videoDurationSec: number,
  audioDurationSec: number,
): AiFootballEditPlan {
  const safeVideoDur = Math.max(1.5, Number(videoDurationSec) || 8);
  const safeAudioDur = Math.max(2, Number(audioDurationSec) || safeVideoDur);
  const maxEditOutputDur = Math.max(6, Math.min(safeAudioDur, 42));

  const detectedMoments: AiDetectedMoment[] = Array.isArray(raw?.detectedMoments)
    ? raw!.detectedMoments
        .map((m) => {
          const start = Math.max(0, Math.min(safeVideoDur - 0.35, Number(m?.startSec) || 0));
          const end = Math.max(start + 0.35, Math.min(safeVideoDur, Number(m?.endSec) || start + 1));
          const momentType: AiFootballMomentType = VALID_MOMENT_TYPES.has(
            m?.momentType as AiFootballMomentType,
          )
            ? (m!.momentType as AiFootballMomentType)
            : 'dribble';
          return {
            startSec: Number(start.toFixed(2)),
            endSec: Number(end.toFixed(2)),
            momentType,
            description: String(m?.description || 'Football action moment').slice(0, 180),
            importanceScore: Math.max(1, Math.min(10, Math.round(Number(m?.importanceScore) || 7))),
            suggestedAction: String(m?.suggestedAction || 'Keep in beat edit').slice(0, 140),
          };
        })
        .slice(0, 20)
    : [];

  const beatMarkers: AiBeatMarker[] = Array.isArray(raw?.beatMarkers)
    ? raw!.beatMarkers
        .map((b) => {
          const t = Math.max(0, Math.min(maxEditOutputDur, Number(b?.timeSec) || 0));
          const intensity: AiBeatMarker['intensity'] =
            b?.intensity === 'drop' ||
            b?.intensity === 'hit' ||
            b?.intensity === 'build' ||
            b?.intensity === 'soft'
              ? b.intensity
              : 'hit';
          return {
            timeSec: Number(t.toFixed(2)),
            intensity,
            label: String(b?.label || 'Beat marker').slice(0, 60),
          };
        })
        .sort((a, b) => a.timeSec - b.timeSec)
        .slice(0, 24)
    : [];

  const rawSegments = Array.isArray(raw?.editSegments) ? raw!.editSegments : [];
  const cleanSegments: AiEditSegment[] = [];
  let runningOutputSec = 0;

  for (let i = 0; i < rawSegments.length && cleanSegments.length < 14; i++) {
    const seg = rawSegments[i];
    const reverseDirection: AiReverseDirection = VALID_REVERSE_DIRECTIONS.has(
      seg?.reverseDirection as AiReverseDirection,
    )
      ? (seg!.reverseDirection as AiReverseDirection)
      : 'forward';

    const start = Math.max(0, Math.min(safeVideoDur - 0.45, Number(seg?.sourceStartSec) || 0));
    const maxSpan = reverseDirection === 'boomerang' ? 2.1 : 5.8;
    const maxEnd = Math.min(safeVideoDur, start + maxSpan);
    const defaultSpan = reverseDirection === 'boomerang' ? 0.9 : 1.25;
    const end = Math.max(start + 0.45, Math.min(maxEnd, Number(seg?.sourceEndSec) || start + defaultSpan));
    const speed = Math.max(0.4, Math.min(2.6, Number(seg?.speedMultiplier) || 1));

    const durationMultiplier = reverseDirection === 'boomerang' ? 2 : 1;
    const sourceSpan = (end - start) * durationMultiplier;
    const renderedDur = sourceSpan / speed;
    // Guarantee every segment renders at least 0.65s so 60fps xfade transitions stay locked
    const clampedSpeed =
      renderedDur < 0.65 ? Math.max(0.4, sourceSpan / 0.65) : speed;
    const finalRenderedDur = sourceSpan / clampedSpeed;

    if (cleanSegments.length >= 2 && runningOutputSec + finalRenderedDur > maxEditOutputDur) {
      break;
    }

    const effect: AiFootballEffectType = VALID_EFFECTS.has(
      seg?.effect as AiFootballEffectType,
    )
      ? (seg!.effect as AiFootballEffectType)
      : 'warp_chroma';

    const rawTrans = String(seg?.transition || '').trim().toLowerCase();
    const transition = VALID_XFADES.has(rawTrans) ? rawTrans : 'hblur';

    cleanSegments.push({
      index: cleanSegments.length + 1,
      sourceStartSec: Number(start.toFixed(2)),
      sourceEndSec: Number(end.toFixed(2)),
      speedMultiplier: Number(clampedSpeed.toFixed(2)),
      reverseDirection,
      effect,
      transition,
      beatTimeSec: Number(runningOutputSec.toFixed(2)),
      aiReason: String(seg?.aiReason || 'Beat-synced AE football cut').slice(0, 180),
    });

    runningOutputSec += finalRenderedDur - (cleanSegments.length > 1 ? 0.18 : 0);
  }

  // Ensure at least 3 signature AE cuts (including reverse rebound & warp chroma) if AI returned too few
  if (cleanSegments.length === 0) {
    const third = Number((safeVideoDur / 3).toFixed(2));
    cleanSegments.push(
      {
        index: 1,
        sourceStartSec: 0,
        sourceEndSec: Math.max(0.75, third),
        speedMultiplier: 1.45,
        reverseDirection: 'forward',
        effect: 'zoom_whip_in',
        transition: 'hblur',
        beatTimeSec: 0,
        aiReason: 'Opening speed-ramp whip buildup',
      },
      {
        index: 2,
        sourceStartSec: Math.max(0, Number((third - 0.15).toFixed(2))),
        sourceEndSec: Math.min(safeVideoDur, Math.max(third + 0.75, Number((third * 2).toFixed(2)))),
        speedMultiplier: 1.1,
        reverseDirection: 'reverse',
        effect: 'deep_glow_hit',
        transition: 'fadewhite',
        beatTimeSec: Number(Math.max(0.55, third / 1.45 - 0.18).toFixed(2)),
        aiReason: 'Reverse rebound anticipation right before drop',
      },
      {
        index: 3,
        sourceStartSec: Math.max(0, Number((third * 1.8).toFixed(2))),
        sourceEndSec: Number(safeVideoDur.toFixed(2)),
        speedMultiplier: 0.58,
        reverseDirection: 'forward',
        effect: 'warp_chroma',
        transition: 'squeezeh',
        beatTimeSec: Number(Math.max(1.2, third / 1.45 + third / 1.1 - 0.36).toFixed(2)),
        aiReason: 'Main bass drop with Warp Chroma lens & 60fps slow-mo',
      },
    );
  }

  return {
    videoSummary: String(raw?.videoSummary || 'AI football action sequence analyzed.').slice(0, 400),
    songVibe: String(raw?.songVibe || 'Dynamic rhythmic soundtrack').slice(0, 160),
    bpmEstimate: Math.max(60, Math.min(200, Math.round(Number(raw?.bpmEstimate) || 128))),
    detectedMoments,
    beatMarkers,
    editSegments: cleanSegments,
  };
}

export function buildFootballSegmentEffectFilters(
  effect: AiFootballEffectType,
  outWidth: number,
  outHeight: number,
  segIndex = 0,
): string[] {
  const glowW = roundEven(Math.max(160, outWidth / 4));
  const glowH = roundEven(Math.max(160, outHeight / 4));

  switch (effect) {
    case 'warp_chroma':
      return [
        'lenscorrection=cx=0.5:cy=0.5:k1=-0.18:k2=0.05',
        `scale=w='iw*(1.10+0.18*exp(-10*t))':h='ih*(1.10+0.18*exp(-10*t))':eval=frame:flags=bilinear`,
        `crop=${outWidth}:${outHeight}`,
        'format=gbrp',
        `rgbashift=rh=9:bh=-9:rv=2:bv=-2:enable='lt(t,0.28)'`,
        'format=yuv420p',
        `eq=brightness='0.14*exp(-14*t)':contrast='1+0.14*exp(-11*t)':eval=frame`,
      ];
    case 'zoom_whip_in':
      return [
        `scale=w='iw*(1.01+0.24*(1-exp(-5.5*t)))':h='ih*(1.01+0.24*(1-exp(-5.5*t)))':eval=frame:flags=bilinear`,
        `crop=${outWidth}:${outHeight}`,
        `tmix=frames=2:weights='3 1':enable='lt(t,0.16)'`,
        `eq=brightness='0.22*exp(-13*t)':contrast='1+0.16*exp(-10*t)':eval=frame`,
      ];
    case 'zoom_whip_out':
      return [
        `scale=w='iw*(1.02+0.28*exp(-8.5*t))':h='ih*(1.02+0.28*exp(-8.5*t))':eval=frame:flags=bilinear`,
        `crop=${outWidth}:${outHeight}`,
        `tmix=frames=2:weights='3 1':enable='lt(t,0.16)'`,
        `eq=brightness='0.20*exp(-12*t)':eval=frame`,
      ];
    case 'deep_glow_hit':
      return [
        `scale=w='iw*(1+0.14*exp(-10*t))':h='ih*(1+0.14*exp(-10*t))':eval=frame:flags=bilinear`,
        `crop=${outWidth}:${outHeight}`,
        `split[gm${segIndex}][gs${segIndex}];[gs${segIndex}]scale=${glowW}:${glowH}:flags=fast_bilinear,gblur=sigma=5,eq=brightness=-0.15:contrast=1.55,scale=${outWidth}:${outHeight}:flags=bilinear[gb${segIndex}];[gm${segIndex}][gb${segIndex}]blend=all_mode=screen:all_opacity=0.40:enable='lt(t,0.46)'`,
      ];
    case 'shake_warp': {
      const padW = roundEven(outWidth * 1.12);
      const padH = roundEven(outHeight * 1.12);
      return [
        'lenscorrection=cx=0.5:cy=0.5:k1=-0.16:k2=0.04',
        `scale=${padW}:${padH}:flags=lanczos`,
        `crop=${outWidth}:${outHeight}:'(iw-ow)/2+(iw-ow)*0.44*sin(58*t)*exp(-6.2*t)':'(ih-oh)/2+(ih-oh)*0.44*cos(69*t)*exp(-6.2*t)'`,
        'format=gbrp',
        `rgbashift=rh=12:bh=-12:rv=-4:bv=4:enable='lt(t,0.34)'`,
        'format=yuv420p',
        `eq=brightness='0.24*exp(-13*t)':eval=frame`,
      ];
    }
    case 'zoom_punch':
      return [
        `scale=w='iw*(1+0.20*exp(-9.5*t))':h='ih*(1+0.20*exp(-9.5*t))':eval=frame:flags=bilinear`,
        `crop=${outWidth}:${outHeight}`,
        `eq=brightness='0.18*exp(-12*t)':contrast='1+0.15*exp(-10*t)':eval=frame`,
      ];
    case 'flash_impact':
      return [
        `eq=brightness='0.44*exp(-13*t)':contrast='1+0.26*exp(-11*t)':eval=frame`,
      ];
    case 'camera_shake': {
      const padW = roundEven(outWidth * 1.09);
      const padH = roundEven(outHeight * 1.09);
      return [
        `scale=${padW}:${padH}:flags=lanczos`,
        `crop=${outWidth}:${outHeight}:'(iw-ow)/2+(iw-ow)*0.45*sin(54*t)*exp(-6.8*t)':'(ih-oh)/2+(ih-oh)*0.45*cos(63*t)*exp(-6.8*t)'`,
      ];
    }
    case 'rgb_glitch':
      return [
        `scale=w='iw*(1+0.12*exp(-11*t))':h='ih*(1+0.12*exp(-11*t))':eval=frame:flags=bilinear`,
        `crop=${outWidth}:${outHeight}`,
        'format=gbrp',
        `rgbashift=rh=12:bh=-12:rv=-5:bv=5:enable='lt(t,0.32)'`,
        'format=yuv420p',
      ];
    case 'whip_pan':
      return [
        `scale=w='iw*(1+0.18*exp(-10*t))':h='ih*(1+0.18*exp(-10*t))':eval=frame:flags=bilinear`,
        `crop=${outWidth}:${outHeight}`,
        `tmix=frames=2:weights='3 1':enable='lt(t,0.16)'`,
        `eq=brightness='0.22*exp(-13*t)':eval=frame`,
      ];
    case 'smooth_dissolve':
    default:
      return [];
  }
}

function extractKeyframeScalar(value: number | number[], axis: number, fallback: number): number {
  if (Array.isArray(value)) {
    const n = Number(value[axis] ?? value[0] ?? fallback);
    return Number.isFinite(n) ? n : fallback;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Compiles AE keyframes (linear, bezier, hold) into a single-pass FFmpeg
 * per-frame expression referencing local segment timestamp `t`.
 */
export function buildAeKeyframeFfmpegExpr(
  keyframes: AeKeyframe[],
  axis: number,
  normalizeScaleFn: (raw: number) => number,
  fallbackVal: number,
): string {
  if (!keyframes || keyframes.length === 0) return String(fallbackVal);
  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  const firstVal = normalizeScaleFn(extractKeyframeScalar(sorted[0].value, axis, fallbackVal));
  if (sorted.length === 1) return firstVal.toFixed(4);

  const lastVal = normalizeScaleFn(
    extractKeyframeScalar(sorted[sorted.length - 1].value, axis, fallbackVal),
  );

  let expr = lastVal.toFixed(4);
  for (let i = sorted.length - 2; i >= 0; i--) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    const t0 = k0.time.toFixed(4);
    const t1 = k1.time.toFixed(4);
    const dt = Math.max(0.0001, k1.time - k0.time).toFixed(4);
    const v0 = normalizeScaleFn(extractKeyframeScalar(k0.value, axis, fallbackVal));
    const v1 = normalizeScaleFn(extractKeyframeScalar(k1.value, axis, fallbackVal));

    let segExpr: string;
    if (k0.interpolation === 'hold' || Math.abs(v1 - v0) < 1e-6) {
      segExpr = v0.toFixed(4);
    } else if (k0.interpolation === 'bezier') {
      const u = `((t-${t0})/${dt})`;
      const smooth = `(3*pow(${u},2)-2*pow(${u},3))`;
      segExpr = `(${v0.toFixed(4)}+(${(v1 - v0).toFixed(4)})*${smooth})`;
    } else {
      segExpr = `(${v0.toFixed(4)}+(${(v1 - v0).toFixed(4)})*((t-${t0})/${dt}))`;
    }

    expr = `if(lt(t,${t1}),${segExpr},${expr})`;
  }

  return `if(lt(t,${sorted[0].time.toFixed(4)}),${firstVal.toFixed(4)},${expr})`;
}

/**
 * Translates an `ae-property-snapshot` into real FFmpeg filters applied AFTER
 * spatial/temporal quality restoration in the same single render pass.
 * Supports:
 * - Scale (<100% zoom-out & >100% zoom-in)
 * - Position (exact AE/Canvas sign, negated in FFmpeg crop window)
 * - Rotation without black corners via true 3x3 mirrored Motion Tile + diagonal padding
 * - Opacity (linear alpha over black via exact eq formula)
 * - Optics Compensation (lenscorrection FOV)
 * - Keyframe-timed Chroma Shift, Flash Exposure, Deep Glow, and Directional/Gaussian Blur
 */
export function buildSnapshotFfmpegFilters(
  snapshot: AePropertySnapshot | null | undefined,
  outWidth: number,
  outHeight: number,
  segIndex = 0,
): string[] {
  if (!snapshot || !Array.isArray(snapshot.effects) || snapshot.effects.length === 0) {
    return [];
  }

  let scaleKfs: AeKeyframe[] | null = null;
  let posKfs: AeKeyframe[] | null = null;
  let rotKfs: AeKeyframe[] | null = null;
  let opacityKfs: AeKeyframe[] | null = null;
  let flashKfs: AeKeyframe[] | null = null;
  let glowKfs: AeKeyframe[] | null = null;
  let chromaKfs: AeKeyframe[] | null = null;
  let blurKfs: AeKeyframe[] | null = null;
  let opticsKfs: AeKeyframe[] | null = null;
  let motionTileExplicit = false;

  for (const eff of snapshot.effects) {
    if (eff.enabled === false) continue;
    const tracks =
      Array.isArray(eff.properties) && eff.properties.length > 0
        ? eff.properties.map((p) => ({
            matchName: p.matchName || eff.matchName,
            effectName: eff.name,
            propertyName: p.name,
            keyframes: p.keyframes,
          }))
        : [
            {
              matchName: eff.matchName,
              effectName: eff.name,
              propertyName: eff.propertyName,
              keyframes: eff.keyframes,
            },
          ];

    for (const tr of tracks) {
      if (!tr.keyframes || tr.keyframes.length === 0) continue;
      const kind = resolveSupportedPropertyKind(tr.matchName, tr.effectName, tr.propertyName);
      if (kind === 'scale' && !scaleKfs) scaleKfs = tr.keyframes;
      else if (kind === 'position' && !posKfs) posKfs = tr.keyframes;
      else if (kind === 'rotation' && !rotKfs) rotKfs = tr.keyframes;
      else if (kind === 'opacity' && !opacityKfs) opacityKfs = tr.keyframes;
      else if (kind === 'flash' && !flashKfs) flashKfs = tr.keyframes;
      else if (kind === 'glow' && !glowKfs) glowKfs = tr.keyframes;
      else if (kind === 'chroma' && !chromaKfs) chromaKfs = tr.keyframes;
      else if (kind === 'blur' && !blurKfs) blurKfs = tr.keyframes;
      else if (kind === 'optics' && !opticsKfs) opticsKfs = tr.keyframes;
      else if (kind === 'motion_tile') motionTileExplicit = true;
    }
  }

  const filters: string[] = [];

  if (opticsKfs) {
    const maxFov = Math.max(
      0,
      ...opticsKfs.map((k) => Math.abs(extractKeyframeScalar(k.value, 0, 0))),
    );
    if (maxFov >= 5) {
      const k1 = -Math.min(0.42, (maxFov / 180) * 0.65);
      const k2 = Math.abs(k1) * 0.25;
      filters.push(`lenscorrection=cx=0.5:cy=0.5:k1=${k1.toFixed(3)}:k2=${k2.toFixed(3)}`);
    }
  }

  if (scaleKfs || posKfs || rotKfs || motionTileExplicit) {
    const normalizeScale = (v: number) => (Math.abs(v) > 3.5 ? v / 100 : v);
    const scaleExprX = scaleKfs
      ? buildAeKeyframeFfmpegExpr(scaleKfs, 0, normalizeScale, 1)
      : '1';
    const scaleExprY = scaleKfs
      ? buildAeKeyframeFfmpegExpr(scaleKfs, 1, normalizeScale, 1)
      : scaleExprX;

    const minScaleSample = scaleKfs
      ? Math.min(
          ...scaleKfs.flatMap((k) => [
            normalizeScale(extractKeyframeScalar(k.value, 0, 100)),
            normalizeScale(extractKeyframeScalar(k.value, 1, 100)),
          ]),
        )
      : 1;

    const rotPadW = rotKfs ? roundEven(Math.ceil(Math.hypot(outWidth, outHeight)) + 4) : outWidth;
    const rotPadH = rotKfs ? rotPadW : outHeight;
    const needsMirrorTile = Boolean(
      motionTileExplicit || posKfs || rotKfs || minScaleSample < 0.999,
    );

    if (needsMirrorTile) {
      // Build seamless 3x3 mirrored Motion Tile (3*outWidth x 3*outHeight) with unique labels
      const p = `mt${segIndex}`;
      const minScaleGuard = rotKfs
        ? Math.max(0.48, rotPadW / Math.max(1, 3 * Math.min(outWidth, outHeight))).toFixed(3)
        : '0.350';
      filters.push(
        `split=4[${p}c][${p}h0][${p}v0][${p}hv0];` +
          `[${p}h0]hflip,split=2[${p}h1][${p}h2];` +
          `[${p}v0]vflip,split=2[${p}v1][${p}v2];` +
          `[${p}hv0]hflip,vflip,split=4[${p}hv1][${p}hv2][${p}hv3][${p}hv4];` +
          `[${p}hv1][${p}v1][${p}hv2]hstack=inputs=3[${p}r0];` +
          `[${p}h1][${p}c][${p}h2]hstack=inputs=3[${p}r1];` +
          `[${p}hv3][${p}v2][${p}hv4]hstack=inputs=3[${p}r2];` +
          `[${p}r0][${p}r1][${p}r2]vstack=inputs=3`,
      );
      filters.push(
        `scale=w='max(${rotPadW},trunc(iw*min(3.0,max(${minScaleGuard},${scaleExprX}))/2)*2)':h='max(${rotPadH},trunc(ih*min(3.0,max(${minScaleGuard},${scaleExprY}))/2)*2)':eval=frame:flags=bilinear`,
      );
    } else {
      filters.push(
        `scale=w='max(${rotPadW},trunc(iw*min(3.0,max(1.0,${scaleExprX}))/2)*2)':h='max(${rotPadH},trunc(ih*min(3.0,max(1.0,${scaleExprY}))/2)*2)':eval=frame:flags=bilinear`,
      );
    }

    if (posKfs) {
      const origin = snapshot.origin || [0.5, 0.5];
      const compW = snapshot.compSize?.width || outWidth;
      const compH = snapshot.compSize?.height || outHeight;
      const originPxX = origin[0] <= 2 ? origin[0] * compW : origin[0];
      const originPxY = origin[1] <= 2 ? origin[1] * compH : origin[1];
      const firstX = extractKeyframeScalar(posKfs[0].value, 0, 0);
      const isCompSpace = snapshot.compSize !== undefined || Math.abs(firstX) > 220;

      const xExpr = buildAeKeyframeFfmpegExpr(
        posKfs,
        0,
        (v) => (isCompSpace ? (v - originPxX) * (outWidth / Math.max(1, compW)) : v),
        0,
      );
      const yExpr = buildAeKeyframeFfmpegExpr(
        posKfs,
        1,
        (v) => (isCompSpace ? (v - originPxY) * (outHeight / Math.max(1, compH)) : v),
        0,
      );
      // Negate AE layer delta so +x shifts the video right (crop window moves left) matching Canvas/AE
      filters.push(
        `crop=${rotPadW}:${rotPadH}:'max(0,min(iw-ow,(iw-ow)/2-(${xExpr})))':'max(0,min(ih-oh,(ih-oh)/2-(${yExpr})))'`,
      );
    } else {
      filters.push(`crop=${rotPadW}:${rotPadH}`);
    }

    if (rotKfs) {
      const degExpr = buildAeKeyframeFfmpegExpr(rotKfs, 0, (v) => v, 0);
      filters.push(
        `rotate='(${degExpr})*PI/180':ow=${rotPadW}:oh=${rotPadH}:c=black`,
        `crop=${outWidth}:${outHeight}`,
      );
    }
  }

  if (opacityKfs) {
    const hasOpacityFade = opacityKfs.some((k) => {
      const raw = extractKeyframeScalar(k.value, 0, 100);
      const norm = raw > 1.05 ? raw / 100 : raw;
      return norm < 0.995;
    });
    if (hasOpacityFade) {
      const opExpr = buildAeKeyframeFfmpegExpr(
        opacityKfs,
        0,
        (v) => Math.max(0, Math.min(1, v > 1.05 ? v / 100 : v)),
        1,
      );
      filters.push(
        `eq=contrast='${opExpr}':brightness='-(1-(${opExpr}))*0.5':eval=frame`,
      );
    }
  }

  if (chromaKfs) {
    const activeTimes = chromaKfs
      .filter((k) => Math.abs(extractKeyframeScalar(k.value, 0, 0)) >= 1.5)
      .map((k) => k.time);
    const maxChroma = Math.max(
      0,
      ...chromaKfs.map((k) => Math.abs(extractKeyframeScalar(k.value, 0, 0))),
    );
    const shiftPx = Math.min(14, Math.max(2, Math.round(maxChroma * 0.75)));
    if (shiftPx >= 2 && activeTimes.length > 0) {
      const tStart = Math.max(0, Math.min(...activeTimes)).toFixed(2);
      const tEnd = Math.max(Number(tStart) + 0.12, Math.max(...activeTimes) + 0.15).toFixed(2);
      filters.push(
        'format=gbrp',
        `rgbashift=rh=${shiftPx}:bh=-${shiftPx}:rv=2:bv=-2:enable='between(t,${tStart},${tEnd})'`,
        'format=yuv420p',
      );
    }
  }

  if (flashKfs) {
    const flashExpr = buildAeKeyframeFfmpegExpr(
      flashKfs,
      0,
      (v) => Math.max(0, Math.min(0.45, v)),
      0,
    );
    filters.push(`eq=brightness='${flashExpr}':contrast='1+(${flashExpr})*0.42':eval=frame`);
  }

  if (glowKfs) {
    const maxGlow = Math.max(
      0,
      ...glowKfs.map((k) => Math.abs(extractKeyframeScalar(k.value, 0, 0))),
    );
    if (maxGlow >= 0.08) {
      const glowW = roundEven(Math.max(160, outWidth / 4));
      const glowH = roundEven(Math.max(160, outHeight / 4));
      const opGlow = Math.min(0.45, maxGlow * 0.42).toFixed(2);
      const activeGlowTimes = glowKfs
        .filter((k) => Math.abs(extractKeyframeScalar(k.value, 0, 0)) >= 0.12)
        .map((k) => k.time);
      const enableExpr =
        activeGlowTimes.length > 0
          ? `:enable='between(t,${Math.max(0, Math.min(...activeGlowTimes)).toFixed(2)},${(Math.max(...activeGlowTimes) + 0.18).toFixed(2)})'`
          : '';
      filters.push(
        `split[agm${segIndex}][ags${segIndex}];[ags${segIndex}]scale=${glowW}:${glowH}:flags=fast_bilinear,gblur=sigma=5,eq=brightness=-0.14:contrast=1.55,scale=${outWidth}:${outHeight}:flags=bilinear[agb${segIndex}];[agm${segIndex}][agb${segIndex}]blend=all_mode=screen:all_opacity=${opGlow}${enableExpr}`,
      );
    }
  }

  if (blurKfs) {
    const activeBlurTimes = blurKfs
      .filter((k) => Math.abs(extractKeyframeScalar(k.value, 0, 0)) >= 0.35)
      .map((k) => k.time);
    const maxBlur = Math.max(
      0,
      ...blurKfs.map((k) => Math.abs(extractKeyframeScalar(k.value, 0, 0))),
    );
    if (maxBlur >= 0.4 && activeBlurTimes.length > 0) {
      const sigma = Math.min(4.5, maxBlur).toFixed(2);
      const bStart = Math.max(0, Math.min(...activeBlurTimes)).toFixed(2);
      const bEnd = Math.max(Number(bStart) + 0.12, Math.max(...activeBlurTimes) + 0.12).toFixed(2);
      filters.push(`gblur=sigma=${sigma}:enable='between(t,${bStart},${bEnd})'`);
    }
  }

  return filters;
}

export function buildFootballEditFilterComplex(params: {
  segments: AiEditSegment[];
  outWidth: number;
  outHeight: number;
  audioDurationSec: number;
  outFps?: number;
  denoiseStrength?: number;
  sharpenStrength?: number;
  aeSnapshot?: AePropertySnapshot | null;
  enableTransitions?: boolean;
  pureSnapshotOnly?: boolean;
}): {
  filterComplex: string;
  estimatedOutputSec: number;
} {
  const { segments, outWidth, outHeight, audioDurationSec } = params;
  const pureSnapshotOnly = Boolean(params.pureSnapshotOnly);
  const enableTransitions = params.enableTransitions !== false && !pureSnapshotOnly;
  const targetFps =
    typeof params.outFps === 'number' && Number.isFinite(params.outFps) && params.outFps >= 12
      ? Number(params.outFps.toFixed(2))
      : 60;

  const denoise = Math.max(0.5, Math.min(6, Number(params.denoiseStrength) || 2.2));
  const lumaSpatial = (denoise * 0.36).toFixed(2);
  const chromaSpatial = (denoise * 0.28).toFixed(2);
  const lumaTmp = (denoise * 0.56).toFixed(2);
  const chromaTmp = (denoise * 0.42).toFixed(2);

  const casVal = Math.max(0.2, Math.min(0.85, Number(params.sharpenStrength) || 0.48));
  const microAmt = Math.max(0.24, Math.min(0.9, casVal * 0.9)).toFixed(2);
  const macroAmt = Math.max(0.16, Math.min(0.58, casVal * 0.52)).toFixed(2);
  const darkGain = Math.max(0.04, Math.min(0.14, casVal * 0.14)).toFixed(3);
  const brightGain = Math.max(0.03, Math.min(0.11, casVal * 0.11)).toFixed(3);

  const parts: string[] = [];
  const segDurations: number[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const ptsFactor = (1 / seg.speedMultiplier).toFixed(4);
    const reverseDir: AiReverseDirection = seg.reverseDirection || 'forward';

    // Step 1: Trim + Dual-Band Dark/Bright Edge Sharpen FIRST on original frames BEFORE snapshot & transitions
    const trimAndPreEnhance = [
      `[0:v]trim=start=${seg.sourceStartSec.toFixed(3)}:end=${seg.sourceEndSec.toFixed(3)}`,
      'setpts=PTS-STARTPTS',
      `hqdn3d=luma_spatial=${lumaSpatial}:chroma_spatial=${chromaSpatial}:luma_tmp=${lumaTmp}:chroma_tmp=${chromaTmp}`,
      `cas=strength=${casVal.toFixed(2)}`,
      `unsharp=3:3:${microAmt}:3:3:0.0`,
      `unsharp=7:7:${macroAmt}:3:3:0.0`,
      `lutyuv=y='clip(val+if(lt(val,90),-(90-val)*${darkGain},0)+if(gt(val,175),(val-175)*${brightGain},0),16,235)':u=val:v=val`,
    ].join(',');

    let speedAndDirectionFilter = '';
    let durMul = 1;

    if (reverseDir === 'reverse') {
      speedAndDirectionFilter = `reverse,setpts=(PTS-STARTPTS)*${ptsFactor}`;
    } else if (reverseDir === 'boomerang') {
      speedAndDirectionFilter = `split[bf${i}][br0${i}];[br0${i}]reverse,setpts=PTS-STARTPTS[br${i}];[bf${i}][br${i}]concat=n=2:v=1:a=0,setpts=(PTS-STARTPTS)*${ptsFactor}`;
      durMul = 2;
    } else {
      speedAndDirectionFilter = `setpts=PTS*${ptsFactor}`;
    }

    // Step 2: Frame normalize -> AE Property Snapshot keyframes -> optional beat transition overlay
    const overlayFilters =
      enableTransitions && !pureSnapshotOnly
        ? buildFootballSegmentEffectFilters(seg.effect, outWidth, outHeight, i)
        : [];

    const tailFilters: string[] = [
      `fps=${targetFps}`,
      `scale=${outWidth}:${outHeight}:force_original_aspect_ratio=increase:flags=lanczos+accurate_rnd`,
      `crop=${outWidth}:${outHeight}`,
      'setsar=1',
      ...buildSnapshotFfmpegFilters(params.aeSnapshot, outWidth, outHeight, i),
      ...overlayFilters,
      'format=yuv420p',
      'setsar=1',
    ];

    parts.push(`${trimAndPreEnhance},${speedAndDirectionFilter},${tailFilters.join(',')}[v${i}]`);
    segDurations.push(((seg.sourceEndSec - seg.sourceStartSec) * durMul) / seg.speedMultiplier);
  }

  let totalDuration = segDurations[0] || 1;
  if (segments.length === 1) {
    parts.push('[v0]null[vout]');
  } else if (!enableTransitions || pureSnapshotOnly) {
    // Pure AE Mode or Transitions OFF: clean direct hard cuts without synthetic xfade overlays
    const concatInputs = segments.map((_, idx) => `[v${idx}]`).join('');
    parts.push(`${concatInputs}concat=n=${segments.length}:v=1:a=0[vout]`);
    totalDuration = segDurations.reduce((acc, d) => acc + d, 0);
  } else {
    let prevLabel = '[v0]';
    for (let i = 1; i < segments.length; i++) {
      const prevDur = segDurations[i - 1];
      const currDur = segDurations[i];
      const requestedXfade = segments[i].transitionDurationSec ?? 0.25;
      const xfadeDur = Number(
        Math.max(
          0.12,
          Math.min(0.3, Math.max(0.2, requestedXfade), prevDur * 0.38, currDur * 0.38),
        ).toFixed(3),
      );
      const offset = Number(Math.max(0.1, totalDuration - xfadeDur).toFixed(3));
      const transition = VALID_XFADES.has(segments[i].transition)
        ? segments[i].transition
        : 'hblur';
      const outLabel = i === segments.length - 1 ? '[vout]' : `[xf${i}]`;
      parts.push(
        `${prevLabel}[v${i}]xfade=transition=${transition}:duration=${xfadeDur}:offset=${offset}${outLabel}`,
      );
      totalDuration = offset + currDur;
      prevLabel = outLabel;
    }
  }

  const finalDur = Number(
    Math.max(0.5, Math.min(totalDuration, audioDurationSec || totalDuration)).toFixed(3),
  );
  const fadeOutStart = Number(Math.max(0.15, finalDur - 0.45).toFixed(3));
  parts.push(
    `[1:a]atrim=start=0:end=${finalDur.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.12,afade=t=out:st=${fadeOutStart}:d=0.35[aout]`,
  );

  return {
    filterComplex: parts.join(';'),
    estimatedOutputSec: finalDur,
  };
}

/**
 * Converts raw FFmpeg scene-cut timestamps into clean non-overlapping visual shot intervals,
 * merging flash micro-cuts (< 0.48s) and subdividing single-camera continuous footage cleanly.
 */
export function buildVisualShotsFromCutTimes(
  rawCutTimesSec: number[],
  videoDurationSec: number,
): VisualShotRange[] {
  const safeDur = Math.max(1.0, Number(videoDurationSec) || 10);
  const sortedCuts = [...rawCutTimesSec]
    .map((t) => Number(t))
    .filter((t) => Number.isFinite(t) && t > 0.4 && t < safeDur - 0.35)
    .sort((a, b) => a - b);

  // Merge cuts that are closer than 0.48s (e.g. a 2-frame white flash before a real camera cut)
  const cleanCuts: number[] = [];
  for (const t of sortedCuts) {
    if (cleanCuts.length === 0 || t - cleanCuts[cleanCuts.length - 1] >= 0.48) {
      cleanCuts.push(Number(t.toFixed(3)));
    }
  }

  if (cleanCuts.length > 0) {
    const boundaries = [0, ...cleanCuts, Number(safeDur.toFixed(3))];
    const shots: VisualShotRange[] = [];
    for (let i = 0; i < boundaries.length - 1; i++) {
      const startSec = boundaries[i];
      const endSec = boundaries[i + 1];
      const durationSec = Number((endSec - startSec).toFixed(3));
      if (durationSec < 0.35) continue;
      shots.push({
        shotIndex: shots.length + 1,
        startSec,
        endSec,
        durationSec,
        midSec: Number(((startSec + endSec) * 0.5).toFixed(3)),
        source: 'scene_cut',
      });
    }
    if (shots.length >= 2) {
      return shots;
    }
  }

  // Fallback for single-take footage: split into distinct non-overlapping visual action windows
  const targetWindows = Math.max(2, Math.min(8, Math.round(safeDur / 1.8)));
  const span = safeDur / targetWindows;
  const fallbackShots: VisualShotRange[] = [];
  for (let i = 0; i < targetWindows; i++) {
    const startSec = Number((i * span).toFixed(3));
    const endSec = Number((i === targetWindows - 1 ? safeDur : (i + 1) * span).toFixed(3));
    const durationSec = Number((endSec - startSec).toFixed(3));
    fallbackShots.push({
      shotIndex: i + 1,
      startSec,
      endSec,
      durationSec,
      midSec: Number(((startSec + endSec) * 0.5).toFixed(3)),
      source: 'action_window',
    });
  }
  return fallbackShots;
}

/**
 * Guarantees every edit segment targets a distinct visual shot (never straddling scene cuts
 * or repeating the same shot consecutively). For `viral_beat_montage`, pairs an opening buildup
 * shot into a rapid beat-synced montage of exposure flashes, whip pans, and crisp cuts.
 */
export function assignDistinctShotSegments(params: {
  visualShots: VisualShotRange[];
  beatTimes: number[];
  style: AiEditStyle;
  videoDurationSec: number;
  audioDurationSec: number;
  existingSegments?: AiEditSegment[];
  appliedPreset?: string;
}): AiEditSegment[] {
  const safeVideoDur = Math.max(1.5, Number(params.videoDurationSec) || 10);
  const safeAudioDur = Math.max(3, Math.min(40, Number(params.audioDurationSec) || 20));
  const shots =
    params.visualShots.length > 0
      ? params.visualShots
      : buildVisualShotsFromCutTimes([], safeVideoDur);

  const beats = [...(params.beatTimes || [])]
    .map((b) => Number(b))
    .filter((b) => Number.isFinite(b) && b >= 0.35 && b <= safeAudioDur)
    .sort((a, b) => a - b);

  const montageEffects: AiFootballEffectType[] = [
    'flash_impact',
    'zoom_whip_in',
    'deep_glow_hit',
    'whip_pan',
    'zoom_whip_out',
    'warp_chroma',
  ];
  const montageTransitions = ['fadewhite', 'hblur', 'smoothleft', 'squeezeh', 'hblur', 'diagtl'];

  const isViralMontage = params.style === 'viral_beat_montage';
  const existing = params.existingSegments || [];

  // Choose opening buildup shot (first shot if long enough, otherwise longest early shot)
  const openingShot = shots[0];
  const remainingShots = shots.length > 1 ? shots.slice(1) : shots;

  const targetCount = isViralMontage
    ? Math.max(4, Math.min(12, Math.max(shots.length, beats.length ? Math.min(11, beats.length) : 8)))
    : Math.max(3, Math.min(10, existing.length || Math.min(8, shots.length)));

  const segments: AiEditSegment[] = [];
  let runningOutSec = 0;
  let lastShotIdx = -1;

  for (let i = 0; i < targetCount; i++) {
    const baseSeg = existing[i];

    // Pick a genuinely distinct shot (prefer unused shots first, never repeat lastShotIdx)
    let chosenShot: VisualShotRange;
    if (i === 0 && isViralMontage) {
      chosenShot = openingShot;
    } else {
      const pool = isViralMontage && shots.length > 2 ? remainingShots : shots;
      const offset = isViralMontage && i > 0 ? i - 1 : i;
      let candidate = pool[offset % pool.length];
      if (shots.length >= 2 && candidate.shotIndex === lastShotIdx) {
        candidate = pool[(offset + 1) % pool.length];
      }
      chosenShot = candidate;
    }
    lastShotIdx = chosenShot.shotIndex;

    const padIn = chosenShot.durationSec > 0.7 ? 0.04 : 0.0;
    const padOut = chosenShot.durationSec > 0.7 ? 0.04 : 0.0;
    const usableStart = Number((chosenShot.startSec + padIn).toFixed(3));
    const usableEnd = Number(Math.max(usableStart + 0.35, chosenShot.endSec - padOut).toFixed(3));
    const usableSpan = Number((usableEnd - usableStart).toFixed(3));

    const beatAnchor =
      beats[i] ??
      Number(
        (i === 0
          ? 0
          : Math.min(safeAudioDur - 0.8, runningOutSec + 0.25)).toFixed(3),
      );

    let segStart = usableStart;
    let segEnd = usableEnd;
    let speed = baseSeg?.speedMultiplier || 1;
    let reverseDir: AiReverseDirection = baseSeg?.reverseDirection || 'forward';

    if (isViralMontage) {
      if (i === 0) {
        // Opening buildup up to 5.2s leading cleanly into the first vocal/beat drop
        const maxOpening = Math.min(usableSpan, Math.max(1.8, Math.min(5.2, safeAudioDur * 0.32)));
        segEnd = Number((segStart + maxOpening).toFixed(3));
        speed = Number(Math.max(0.85, Math.min(1.15, usableSpan / maxOpening)).toFixed(2));
        reverseDir = 'forward';
      } else {
        // Crisp 0.65s - 1.25s rapid montage cuts locked strictly within the distinct shot
        const desiredClipOut = i % 3 === 1 ? 0.92 : 0.78;
        speed =
          params.style === 'viral_beat_montage' && i % 4 === 2
            ? 0.88
            : i % 3 === 0
              ? 1.12
              : 1.0;
        const maxSrcNeeded = Math.min(usableSpan, Math.max(0.65, desiredClipOut * speed));
        const midOffset = Math.max(0, (usableSpan - maxSrcNeeded) * 0.35);
        segStart = Number((usableStart + midOffset).toFixed(3));
        segEnd = Number(Math.min(usableEnd, segStart + Math.max(0.55, maxSrcNeeded)).toFixed(3));
        reverseDir = i > 2 && i % 6 === 5 ? 'reverse' : 'forward';
      }
    } else {
      // Other styles (pro_warp_reverse, twixtor_velocity, etc.): honor distinct shot boundaries cleanly
      const maxSpan = reverseDir === 'boomerang' ? Math.min(usableSpan, 1.8) : Math.min(usableSpan, 3.6);
      const minSpan = Math.min(usableSpan, 0.72);
      const desiredSpan = baseSeg
        ? Math.max(minSpan, Math.min(maxSpan, baseSeg.sourceEndSec - baseSeg.sourceStartSec))
        : Math.max(minSpan, Math.min(maxSpan, 1.55));
      const centeredStart = Math.max(
        usableStart,
        Math.min(usableEnd - desiredSpan, chosenShot.midSec - desiredSpan * 0.5),
      );
      segStart = Number(centeredStart.toFixed(3));
      segEnd = Number(Math.min(usableEnd, segStart + desiredSpan).toFixed(3));
    }

    const durMul = reverseDir === 'boomerang' ? 2 : 1;
    const renderedDur = ((segEnd - segStart) * durMul) / Math.max(0.4, speed);
    if (segments.length >= 3 && runningOutSec + renderedDur > safeAudioDur) {
      break;
    }

    const effect: AiFootballEffectType = isViralMontage
      ? montageEffects[i % montageEffects.length]
      : baseSeg?.effect || montageEffects[i % montageEffects.length];

    const transition = isViralMontage
      ? montageTransitions[i % montageTransitions.length]
      : baseSeg?.transition || montageTransitions[i % montageTransitions.length];

    segments.push({
      index: segments.length + 1,
      sourceStartSec: segStart,
      sourceEndSec: segEnd,
      speedMultiplier: Number(speed.toFixed(2)),
      reverseDirection: reverseDir,
      effect,
      transition,
      beatTimeSec: Number(runningOutSec.toFixed(2)),
      clipType: chosenShot.source === 'scene_cut' ? `scene_shot_${chosenShot.shotIndex}` : `shot_${chosenShot.shotIndex}`,
      peakTimeSec: Number(((segStart + segEnd) * 0.5).toFixed(3)),
      nearestBeatSec: beatAnchor,
      transitionDurationSec: i === 0 ? 0.24 : 0.22,
      appliedPreset: params.appliedPreset || params.style,
      aiReason:
        baseSeg?.aiReason ||
        `Distinct visual Shot #${chosenShot.shotIndex} [${chosenShot.startSec.toFixed(2)}s-${chosenShot.endSec.toFixed(2)}s] synced to beat ${beatAnchor.toFixed(2)}s.`,
    });

    runningOutSec += renderedDur - (segments.length > 1 ? 0.22 : 0);
  }

  return segments;
}
