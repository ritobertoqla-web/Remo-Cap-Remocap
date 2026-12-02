import type { AiUpscaleTarget } from '../types/studio';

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
  const lumaSpatial = (denoise * 0.36).toFixed(2);
  const chromaSpatial = (denoise * 0.30).toFixed(2);
  const lumaTmp = (denoise * 0.58).toFixed(2);
  const chromaTmp = (denoise * 0.44).toFixed(2);

  const casStrength = Math.max(0.18, Math.min(0.88, Number(params.sharpenStrength) || 0.52));
  const microUnsharp = Math.max(0.24, Math.min(0.95, casStrength * 0.92)).toFixed(2);
  const macroUnsharp = Math.max(0.16, Math.min(0.62, casStrength * 0.56)).toFixed(2);

  const filters: string[] = [
    `hqdn3d=luma_spatial=${lumaSpatial}:chroma_spatial=${chromaSpatial}:luma_tmp=${lumaTmp}:chroma_tmp=${chromaTmp}`,
    `scale=${outWidth}:${outHeight}:flags=lanczos+accurate_rnd+full_chroma_inp`,
    `cas=strength=${casStrength.toFixed(2)}`,
    `unsharp=3:3:${microUnsharp}:3:3:0.0`,
    `unsharp=7:7:${macroUnsharp}:3:3:0.0`,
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

  const brightBoost = ratio * 0.015;
  const p1 = '0.167';
  const p2 = '0.333';
  const p4 = Math.min(0.72, 0.667 + brightBoost * 0.45).toFixed(3);
  const p5 = Math.min(0.92, 0.833 + brightBoost).toFixed(3);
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
