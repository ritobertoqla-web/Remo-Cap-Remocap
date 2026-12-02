import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import * as ort from 'onnxruntime-node';

const execFileAsync = promisify(execFile);

const MODELS_DIR = path.resolve(process.cwd(), '.studio-data', 'models');
const RETINAFACE_PATH = path.resolve(MODELS_DIR, 'retinaface_10g.onnx');
const GPEN_PATH = path.resolve(MODELS_DIR, 'gpen_bfr_256.onnx');

const RETINAFACE_URL =
  'https://huggingface.co/facefusion/models-3.0.0/resolve/main/retinaface_10g.onnx';
const GPEN_URL =
  'https://huggingface.co/facefusion/models-3.0.0/resolve/main/gpen_bfr_256.onnx';

export const GPEN_PATCH_SIZE = 256;
export const RETINAFACE_DET_SIZE = 480; // Multiple of 32; 98ms & highest accuracy

// Standard FFHQ 256x256 5-point template (left eye, right eye, nose, left mouth, right mouth)
export const FFHQ_256_TEMPLATE: ReadonlyArray<readonly [number, number]> = [
  [0.37691676 * GPEN_PATCH_SIZE, 0.46185483 * GPEN_PATCH_SIZE],
  [0.62272620 * GPEN_PATCH_SIZE, 0.46185483 * GPEN_PATCH_SIZE],
  [0.50123859 * GPEN_PATCH_SIZE, 0.61331904 * GPEN_PATCH_SIZE],
  [0.39308822 * GPEN_PATCH_SIZE, 0.72411998 * GPEN_PATCH_SIZE],
  [0.60876621 * GPEN_PATCH_SIZE, 0.72411998 * GPEN_PATCH_SIZE],
];

export type Point2D = [number, number];
export type Affine2x3 = [number, number, number, number, number, number];

export interface DetectedFace {
  score: number;
  box: [number, number, number, number]; // x1, y1, x2, y2 in frame coordinates
  landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D];
}

let modelEnsurePromise: Promise<void> | null = null;
let detSessionPromise: Promise<ort.InferenceSession> | null = null;
let gpenSessionPromise: Promise<ort.InferenceSession> | null = null;

async function downloadFileAtomic(url: string, destPath: string): Promise<void> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download neural model (${res.status}) from ${url}`);
  }
  const tmpPath = `${destPath}.tmp`;
  const arrayBuf = await res.arrayBuffer();
  fs.writeFileSync(tmpPath, Buffer.from(arrayBuf));
  fs.renameSync(tmpPath, destPath);
}

export async function ensureFaceModels(): Promise<void> {
  if (!modelEnsurePromise) {
    modelEnsurePromise = (async () => {
      const hasDet =
        fs.existsSync(RETINAFACE_PATH) && fs.statSync(RETINAFACE_PATH).size > 1_000_000;
      const hasGpen =
        fs.existsSync(GPEN_PATH) && fs.statSync(GPEN_PATH).size > 1_000_000;

      if (!hasDet) {
        await downloadFileAtomic(RETINAFACE_URL, RETINAFACE_PATH);
      }
      if (!hasGpen) {
        await downloadFileAtomic(GPEN_URL, GPEN_PATH);
      }
    })().catch((err) => {
      modelEnsurePromise = null;
      throw err;
    });
  }
  await modelEnsurePromise;
}

async function getSessions(): Promise<{
  detSession: ort.InferenceSession;
  gpenSession: ort.InferenceSession;
}> {
  await ensureFaceModels();
  if (!detSessionPromise) {
    detSessionPromise = ort.InferenceSession.create(RETINAFACE_PATH, {
      intraOpNumThreads: 4,
      logSeverityLevel: 3,
    }).catch((err) => {
      detSessionPromise = null;
      throw err;
    });
  }
  if (!gpenSessionPromise) {
    gpenSessionPromise = ort.InferenceSession.create(GPEN_PATH, {
      intraOpNumThreads: 4,
      logSeverityLevel: 3,
    }).catch((err) => {
      gpenSessionPromise = null;
      throw err;
    });
  }
  const [detSession, gpenSession] = await Promise.all([
    detSessionPromise,
    gpenSessionPromise,
  ]);
  return { detSession, gpenSession };
}

/**
 * Computes closed-form 2D Umeyama similarity matrix M ([a, -b, tx, b, a, ty])
 * mapping 5 detected landmarks -> canonical 256x256 FFHQ template.
 */
export function estimateSimilarityMatrix5pt(
  srcPts: ReadonlyArray<readonly [number, number]>,
  dstPts: ReadonlyArray<readonly [number, number]> = FFHQ_256_TEMPLATE,
): Affine2x3 {
  const n = Math.min(srcPts.length, dstPts.length);
  let sxm = 0;
  let sym = 0;
  let dxm = 0;
  let dym = 0;
  for (let i = 0; i < n; i++) {
    sxm += srcPts[i][0];
    sym += srcPts[i][1];
    dxm += dstPts[i][0];
    dym += dstPts[i][1];
  }
  sxm /= n;
  sym /= n;
  dxm /= n;
  dym /= n;

  let srcVar = 0;
  let aSum = 0;
  let bSum = 0;
  for (let i = 0; i < n; i++) {
    const sx = srcPts[i][0] - sxm;
    const sy = srcPts[i][1] - sym;
    const dx = dstPts[i][0] - dxm;
    const dy = dstPts[i][1] - dym;
    srcVar += sx * sx + sy * sy;
    aSum += sx * dx + sy * dy;
    bSum += sx * dy - sy * dx;
  }

  const denom = srcVar > 1e-6 ? srcVar : 1e-6;
  const a = aSum / denom;
  const b = bSum / denom;
  const tx = dxm - (a * sxm - b * sym);
  const ty = dym - (b * sxm + a * sym);
  return [a, -b, tx, b, a, ty];
}

export function invertAffine2x3(m: Affine2x3): Affine2x3 {
  const [a, b, c, d, e, f] = m;
  const rawDet = a * e - b * d;
  const det = Math.abs(rawDet) > 1e-9 ? rawDet : 1e-9;
  return [
    e / det,
    -b / det,
    (b * f - c * e) / det,
    -d / det,
    a / det,
    (c * d - a * f) / det,
  ];
}

export function computeIoU(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): number {
  const xx1 = Math.max(a[0], b[0]);
  const yy1 = Math.max(a[1], b[1]);
  const xx2 = Math.min(a[2], b[2]);
  const yy2 = Math.min(a[3], b[3]);
  const w = Math.max(0, xx2 - xx1);
  const h = Math.max(0, yy2 - yy1);
  const inter = w * h;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const denom = areaA + areaB - inter;
  return denom > 0 ? inter / denom : 0;
}

export function computeNms(
  candidates: DetectedFace[],
  iouThreshold = 0.4,
  maxFaces = 4,
): DetectedFace[] {
  const sorted = [...candidates].sort((x, y) => y.score - x.score);
  const kept: DetectedFace[] = [];
  for (const cand of sorted) {
    let suppressed = false;
    for (const prev of kept) {
      if (computeIoU(cand.box, prev.box) > iouThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(cand);
      if (kept.length >= maxFaces) break;
    }
  }
  return kept;
}

export function decodeRetinaFaceOutputs(
  outputs: Record<string, { data: Float32Array }>,
  detSize: number,
  detScale: number,
  scoreThreshold = 0.46,
): DetectedFace[] {
  const strides = [8, 16, 32];
  const rawFaces: DetectedFace[] = [];

  for (let sIdx = 0; sIdx < strides.length; sIdx++) {
    const stride = strides[sIdx];
    const scores = outputs[String(sIdx)]?.data;
    const bboxes = outputs[String(sIdx + 3)]?.data;
    const kpss = outputs[String(sIdx + 6)]?.data;
    if (!scores || !bboxes || !kpss) continue;

    const gridCols = Math.ceil(detSize / stride);
    for (let i = 0; i < scores.length; i++) {
      const score = scores[i];
      if (score < scoreThreshold) continue;

      const cellIdx = Math.floor(i / 2);
      const y = Math.floor(cellIdx / gridCols);
      const x = cellIdx % gridCols;
      const cx = x * stride;
      const cy = y * stride;

      const x1 = (cx - bboxes[i * 4] * stride) / detScale;
      const y1 = (cy - bboxes[i * 4 + 1] * stride) / detScale;
      const x2 = (cx + bboxes[i * 4 + 2] * stride) / detScale;
      const y2 = (cy + bboxes[i * 4 + 3] * stride) / detScale;

      if (x2 - x1 < 18 || y2 - y1 < 18) continue;

      const lm: [Point2D, Point2D, Point2D, Point2D, Point2D] = [
        [(cx + kpss[i * 10] * stride) / detScale, (cy + kpss[i * 10 + 1] * stride) / detScale],
        [(cx + kpss[i * 10 + 2] * stride) / detScale, (cy + kpss[i * 10 + 3] * stride) / detScale],
        [(cx + kpss[i * 10 + 4] * stride) / detScale, (cy + kpss[i * 10 + 5] * stride) / detScale],
        [(cx + kpss[i * 10 + 6] * stride) / detScale, (cy + kpss[i * 10 + 7] * stride) / detScale],
        [(cx + kpss[i * 10 + 8] * stride) / detScale, (cy + kpss[i * 10 + 9] * stride) / detScale],
      ];

      rawFaces.push({
        score,
        box: [x1, y1, x2, y2],
        landmarks: lm,
      });
    }
  }

  return computeNms(rawFaces, 0.4, 4);
}

/**
 * Resizes RGB24 frame with aspect-preserving letterbox into BGR Float32 NCHW tensor
 * normalized as (val - 127.5) / 128.0 for RetinaFace 10G.
 */
function buildRetinaFaceInputTensor(
  rgb: Uint8Array,
  frameW: number,
  frameH: number,
  detSize: number,
): { tensor: Float32Array; detScale: number } {
  const detScale = detSize / Math.max(frameW, frameH);
  const nw = Math.min(detSize, Math.max(1, Math.round(frameW * detScale)));
  const nh = Math.min(detSize, Math.max(1, Math.round(frameH * detScale)));
  const plane = detSize * detSize;
  const tensor = new Float32Array(3 * plane);
  const padVal = -127.5 / 128.0;
  tensor.fill(padVal);

  const invScale = 1 / detScale;
  for (let dy = 0; dy < nh; dy++) {
    const sy = Math.min(frameH - 1, Math.floor(dy * invScale));
    const dstRow = dy * detSize;
    const srcRow = sy * frameW;
    for (let dx = 0; dx < nw; dx++) {
      const sx = Math.min(frameW - 1, Math.floor(dx * invScale));
      const srcIdx = (srcRow + sx) * 3;
      const pIdx = dstRow + dx;
      tensor[pIdx] = (rgb[srcIdx + 2] - 127.5) / 128.0; // B
      tensor[plane + pIdx] = (rgb[srcIdx + 1] - 127.5) / 128.0; // G
      tensor[2 * plane + pIdx] = (rgb[srcIdx] - 127.5) / 128.0; // R
    }
  }
  return { tensor, detScale };
}

function warpCropRgb256(
  srcRgb: Uint8Array,
  srcW: number,
  srcH: number,
  invM: Affine2x3,
): Uint8Array {
  const out = new Uint8Array(GPEN_PATCH_SIZE * GPEN_PATCH_SIZE * 3);
  const [a, b, c, d, e, f] = invM;
  for (let y = 0; y < GPEN_PATCH_SIZE; y++) {
    for (let x = 0; x < GPEN_PATCH_SIZE; x++) {
      const sx = a * x + b * y + c;
      const sy = d * x + e * y + f;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const cx0 = Math.min(srcW - 1, Math.max(0, x0));
      const cy0 = Math.min(srcH - 1, Math.max(0, y0));
      const cx1 = Math.min(srcW - 1, Math.max(0, x0 + 1));
      const cy1 = Math.min(srcH - 1, Math.max(0, y0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (cy0 * srcW + cx0) * 3;
      const i10 = (cy0 * srcW + cx1) * 3;
      const i01 = (cy1 * srcW + cx0) * 3;
      const i11 = (cy1 * srcW + cx1) * 3;
      const dstIdx = (y * GPEN_PATCH_SIZE + x) * 3;

      out[dstIdx] = Math.round(
        srcRgb[i00] * w00 + srcRgb[i10] * w10 + srcRgb[i01] * w01 + srcRgb[i11] * w11,
      );
      out[dstIdx + 1] = Math.round(
        srcRgb[i00 + 1] * w00 +
          srcRgb[i10 + 1] * w10 +
          srcRgb[i01 + 1] * w01 +
          srcRgb[i11 + 1] * w11,
      );
      out[dstIdx + 2] = Math.round(
        srcRgb[i00 + 2] * w00 +
          srcRgb[i10 + 2] * w10 +
          srcRgb[i01 + 2] * w01 +
          srcRgb[i11 + 2] * w11,
      );
    }
  }
  return out;
}

export function buildFeatheredEllipticalMask(size = GPEN_PATCH_SIZE): Float32Array {
  const mask = new Float32Array(size * size);
  const half = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Smooth box-edge feather (outer 14% fades cleanly to 0) + subtle corner rounding
      const nx = Math.abs(x - half) / half;
      const ny = Math.abs(y - half) / half;
      const boxDist = Math.max(nx, ny);
      const radialDist = Math.hypot(nx * 0.92, ny * 0.92);
      const d = Math.max(boxDist, radialDist);

      let alpha = 0;
      if (d <= 0.72) {
        alpha = 1;
      } else if (d < 0.98) {
        const t = (d - 0.72) / (0.98 - 0.72);
        alpha = 0.5 * (1 + Math.cos(Math.PI * t));
      }
      mask[y * size + x] = alpha;
    }
  }
  return mask;
}

const DEFAULT_FEATHER_MASK = buildFeatheredEllipticalMask(GPEN_PATCH_SIZE);

/**
 * Projects a restored 256x256 RGB patch back onto dstRgb via forwardAffine2x3,
 * automatically preserving scene luminance so faces NEVER darken or wash out.
 */
export function applyLumaMatchedFeatherBlend(params: {
  dstRgb: Uint8Array;
  frameW: number;
  frameH: number;
  restoredPatchRgb: Uint8Array;
  forwardAffine: Affine2x3;
  strength01: number;
  patchSize?: number;
}): void {
  const {
    dstRgb,
    frameW,
    frameH,
    restoredPatchRgb,
    forwardAffine,
    strength01,
  } = params;
  const patchSize = params.patchSize ?? GPEN_PATCH_SIZE;
  const mask =
    patchSize === GPEN_PATCH_SIZE
      ? DEFAULT_FEATHER_MASK
      : buildFeatheredEllipticalMask(patchSize);

  const clampedStrength = Math.max(0, Math.min(1, strength01));
  if (clampedStrength <= 0.001) return;

  const inv = invertAffine2x3(forwardAffine);
  const [ia, ib, ic, id, ie, if_] = inv;
  const corners = [
    [0, 0],
    [patchSize - 1, 0],
    [0, patchSize - 1],
    [patchSize - 1, patchSize - 1],
  ];
  let minX = frameW;
  let minY = frameH;
  let maxX = 0;
  let maxY = 0;
  for (const [cx, cy] of corners) {
    const px = ia * cx + ib * cy + ic;
    const py = id * cx + ie * cy + if_;
    minX = Math.min(minX, Math.floor(px));
    minY = Math.min(minY, Math.floor(py));
    maxX = Math.max(maxX, Math.ceil(px));
    maxY = Math.max(maxY, Math.ceil(py));
  }
  minX = Math.max(0, minX);
  minY = Math.max(0, minY);
  maxX = Math.min(frameW - 1, maxX);
  maxY = Math.min(frameH - 1, maxY);

  const [a, b, c, d, e, f] = forwardAffine;

  // Pass 1: Measure weighted luminance delta inside face mask so restored face matches scene lighting
  let origLumaSum = 0;
  let restLumaSum = 0;
  let weightSum = 0;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const u = a * x + b * y + c;
      const v = d * x + e * y + f;
      if (u < 0 || v < 0 || u >= patchSize - 1 || v >= patchSize - 1) continue;
      const ui = Math.floor(u);
      const vi = Math.floor(v);
      const mVal = mask[vi * patchSize + ui];
      if (mVal < 0.25) continue;

      const dIdx = (y * frameW + x) * 3;
      const pIdx = (vi * patchSize + ui) * 3;
      const origY =
        0.299 * dstRgb[dIdx] + 0.587 * dstRgb[dIdx + 1] + 0.114 * dstRgb[dIdx + 2];
      const restY =
        0.299 * restoredPatchRgb[pIdx] +
        0.587 * restoredPatchRgb[pIdx + 1] +
        0.114 * restoredPatchRgb[pIdx + 2];
      origLumaSum += origY * mVal;
      restLumaSum += restY * mVal;
      weightSum += mVal;
    }
  }

  const rawLumaBias =
    weightSum > 10 ? (origLumaSum - restLumaSum) / weightSum : 0;
  // Preserve natural face highlights/shadows without washing out or darkening
  const lumaBias = Math.max(-20, Math.min(24, rawLumaBias * 0.85));

  // Pass 2: Bilinear sample restored face patch + feather alpha blend
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const u = a * x + b * y + c;
      const v = d * x + e * y + f;
      if (u < 0 || v < 0 || u >= patchSize - 1 || v >= patchSize - 1) continue;

      const u0 = Math.floor(u);
      const v0 = Math.floor(v);
      const u1 = u0 + 1;
      const v1 = v0 + 1;
      const fu = u - u0;
      const fv = v - v0;

      const w00 = (1 - fu) * (1 - fv);
      const w10 = fu * (1 - fv);
      const w01 = (1 - fu) * fv;
      const w11 = fu * fv;

      const m00 = mask[v0 * patchSize + u0];
      const m10 = mask[v0 * patchSize + u1];
      const m01 = mask[v1 * patchSize + u0];
      const m11 = mask[v1 * patchSize + u1];
      const alpha = (m00 * w00 + m10 * w10 + m01 * w01 + m11 * w11) * clampedStrength;
      if (alpha <= 0.004) continue;

      const p00 = (v0 * patchSize + u0) * 3;
      const p10 = (v0 * patchSize + u1) * 3;
      const p01 = (v1 * patchSize + u0) * 3;
      const p11 = (v1 * patchSize + u1) * 3;

      const rRest =
        restoredPatchRgb[p00] * w00 +
        restoredPatchRgb[p10] * w10 +
        restoredPatchRgb[p01] * w01 +
        restoredPatchRgb[p11] * w11 +
        lumaBias;
      const gRest =
        restoredPatchRgb[p00 + 1] * w00 +
        restoredPatchRgb[p10 + 1] * w10 +
        restoredPatchRgb[p01 + 1] * w01 +
        restoredPatchRgb[p11 + 1] * w11 +
        lumaBias;
      const bRest =
        restoredPatchRgb[p00 + 2] * w00 +
        restoredPatchRgb[p10 + 2] * w10 +
        restoredPatchRgb[p01 + 2] * w01 +
        restoredPatchRgb[p11 + 2] * w11 +
        lumaBias;

      const dIdx = (y * frameW + x) * 3;
      const invAlpha = 1 - alpha;
      dstRgb[dIdx] = Math.max(
        0,
        Math.min(255, Math.round(dstRgb[dIdx] * invAlpha + rRest * alpha)),
      );
      dstRgb[dIdx + 1] = Math.max(
        0,
        Math.min(255, Math.round(dstRgb[dIdx + 1] * invAlpha + gRest * alpha)),
      );
      dstRgb[dIdx + 2] = Math.max(
        0,
        Math.min(255, Math.round(dstRgb[dIdx + 2] * invAlpha + bRest * alpha)),
      );
    }
  }
}

async function runGpenOnAlignedCrop(
  gpenSession: ort.InferenceSession,
  cropRgb: Uint8Array,
): Promise<Uint8Array> {
  const plane = GPEN_PATCH_SIZE * GPEN_PATCH_SIZE;
  const gpenInput = new Float32Array(3 * plane);

  // Empirically verified on FaceFusion gpen_bfr_256.onnx: RGB channel order normalized [-1, 1]
  for (let i = 0; i < plane; i++) {
    gpenInput[i] = cropRgb[i * 3] / 127.5 - 1.0;
    gpenInput[plane + i] = cropRgb[i * 3 + 1] / 127.5 - 1.0;
    gpenInput[2 * plane + i] = cropRgb[i * 3 + 2] / 127.5 - 1.0;
  }

  const outMap = await gpenSession.run({
    [gpenSession.inputNames[0]]: new ort.Tensor('float32', gpenInput, [
      1,
      3,
      GPEN_PATCH_SIZE,
      GPEN_PATCH_SIZE,
    ]),
  });

  const outTensor = outMap[gpenSession.outputNames[0]].data as Float32Array;
  const outRgb = new Uint8Array(plane * 3);
  for (let i = 0; i < plane; i++) {
    const r = Math.max(-1, Math.min(1, outTensor[i]));
    const g = Math.max(-1, Math.min(1, outTensor[plane + i]));
    const b = Math.max(-1, Math.min(1, outTensor[2 * plane + i]));
    outRgb[i * 3] = Math.round((r + 1.0) * 127.5);
    outRgb[i * 3 + 1] = Math.round((g + 1.0) * 127.5);
    outRgb[i * 3 + 2] = Math.round((b + 1.0) * 127.5);
  }
  return outRgb;
}

export async function detectFacesInRgbFrame(
  rgb: Uint8Array,
  width: number,
  height: number,
): Promise<DetectedFace[]> {
  const { detSession } = await getSessions();
  const { tensor, detScale } = buildRetinaFaceInputTensor(
    rgb,
    width,
    height,
    RETINAFACE_DET_SIZE,
  );
  const detOut = await detSession.run({
    [detSession.inputNames[0]]: new ort.Tensor('float32', tensor, [
      1,
      3,
      RETINAFACE_DET_SIZE,
      RETINAFACE_DET_SIZE,
    ]),
  });
  return decodeRetinaFaceOutputs(
    detOut as unknown as Record<string, { data: Float32Array }>,
    RETINAFACE_DET_SIZE,
    detScale,
    0.5,
  );
}

export async function restoreFacesInRgbFrame(params: {
  rgb: Uint8Array;
  width: number;
  height: number;
  strength01: number;
  cachedFaces?: DetectedFace[];
  cachedPatches?: Uint8Array[];
  runDetector: boolean;
  runGpen: boolean;
  landmarkRedrawThresholdPx?: number;
  prevKeyframeFaces?: DetectedFace[];
}): Promise<{
  faces: DetectedFace[];
  patches: Uint8Array[];
  restoredCount: number;
  didRunGpen: boolean;
}> {
  const { gpenSession } = await getSessions();
  let faces = params.cachedFaces || [];

  if (params.runDetector || faces.length === 0) {
    const decoded = await detectFacesInRgbFrame(params.rgb, params.width, params.height);
    if (decoded.length > 0) {
      faces = decoded;
    } else if (!params.runDetector) {
      faces = params.cachedFaces || [];
    } else {
      faces = [];
    }
  }

  if (faces.length === 0) {
    return { faces: [], patches: [], restoredCount: 0, didRunGpen: false };
  }

  const shiftedTooFar =
    params.landmarkRedrawThresholdPx !== undefined &&
    params.prevKeyframeFaces &&
    (faces.length !== params.prevKeyframeFaces.length ||
      landmarkShiftPx(faces, params.prevKeyframeFaces) > params.landmarkRedrawThresholdPx);

  const needGpen =
    params.runGpen ||
    Boolean(shiftedTooFar) ||
    !params.cachedPatches ||
    params.cachedPatches.length !== faces.length;

  const patches: Uint8Array[] = [];
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i];
    const forwardM = estimateSimilarityMatrix5pt(face.landmarks, FFHQ_256_TEMPLATE);
    let patchRgb: Uint8Array;
    if (needGpen) {
      const invM = invertAffine2x3(forwardM);
      const crop = warpCropRgb256(params.rgb, params.width, params.height, invM);
      patchRgb = await runGpenOnAlignedCrop(gpenSession, crop);
    } else {
      patchRgb = params.cachedPatches![i];
    }
    patches.push(patchRgb);

    applyLumaMatchedFeatherBlend({
      dstRgb: params.rgb,
      frameW: params.width,
      frameH: params.height,
      restoredPatchRgb: patchRgb,
      forwardAffine: forwardM,
      strength01: params.strength01,
    });
  }

  return {
    faces,
    patches,
    restoredCount: faces.length,
    didRunGpen: needGpen,
  };
}

function landmarkShiftPx(a: DetectedFace[], b: DetectedFace[]): number {
  if (a.length === 0 || a.length !== b.length) return 999;
  let maxDist = 0;
  for (let i = 0; i < a.length; i++) {
    for (let k = 0; k < 5; k++) {
      const d = Math.hypot(
        a[i].landmarks[k][0] - b[i].landmarks[k][0],
        a[i].landmarks[k][1] - b[i].landmarks[k][1],
      );
      if (d > maxDist) maxDist = d;
    }
  }
  return maxDist;
}

/**
 * Convenience helper for single-image face restoration verification (no video stream overhead).
 */
export async function restoreFacesInImageFile(params: {
  inputImagePath: string;
  outputImagePath: string;
  width: number;
  height: number;
  strength01: number;
}): Promise<{ restoredFaces: number }> {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-i',
      params.inputImagePath,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-v',
      'error',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 },
  );

  const rgb = new Uint8Array(stdout);
  const res = await restoreFacesInRgbFrame({
    rgb,
    width: params.width,
    height: params.height,
    strength01: params.strength01,
    runDetector: true,
    runGpen: true,
  });

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-y',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        `${params.width}x${params.height}`,
        '-i',
        'pipe:0',
        params.outputImagePath,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );
    let stderr = '';
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg image write failed: ${stderr}`));
    });
    proc.stdin.end(Buffer.from(rgb));
  });

  return { restoredFaces: res.restoredCount };
}

/**
 * Streams video frames via FFmpeg (rgb24), redraws facial details using free local
 * RetinaFace + GPEN-BFR-256 ONNX neural networks, and pipes directly into the final
 * Topaz FFmpeg filter/encoder pipeline with audio preserved cleanly from inputVideoPath.
 */
export async function restoreVideoFacesWithTopazEncoder(params: {
  inputVideoPath: string;
  width: number;
  height: number;
  srcFps: number;
  durationSec: number;
  strength01: number;
  hasAudio: boolean;
  preFilterChainBeforeAudio?: string[];
  encoderTailArgs: string[];
  outputVideoPath: string;
  startPct: number;
  endPct: number;
  onProgress: (pct: number, label: string) => void;
}): Promise<{ facesRestoredCount: number; framesProcessed: number }> {
  await getSessions();

  const w = params.width;
  const h = params.height;
  const srcFps = Math.max(12, Math.min(120, params.srcFps || 30));
  const estFrames = Math.max(1, Math.round((params.durationSec || 5) * srcFps));
  const gpenKeyStride =
    estFrames <= 150 ? 1 : estFrames <= 320 ? 2 : Math.min(4, Math.ceil(estFrames / 150));
  const detStride = estFrames <= 200 ? 1 : 2;

  const decoderArgs = [
    '-v',
    'error',
    '-i',
    params.inputVideoPath,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ];

  // Input 0 = restored RGB24 video pipe; Input 1 = original file (for audio track + timing)
  const encoderInputArgs = [
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    `${w}x${h}`,
    '-r',
    String(srcFps),
    '-i',
    'pipe:0',
  ];
  if (params.hasAudio) {
    encoderInputArgs.push('-i', params.inputVideoPath);
  }
  const fullEncoderArgs = [
    ...encoderInputArgs,
    ...(params.preFilterChainBeforeAudio || []),
    ...params.encoderTailArgs,
    params.outputVideoPath,
  ];

  const dec = spawn('ffmpeg', decoderArgs, {
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const enc = spawn('ffmpeg', fullEncoderArgs, {
    shell: false,
    stdio: ['pipe', 'ignore', 'pipe'],
  });

  let decStderr = '';
  let encStderr = '';
  dec.stderr.on('data', (c: Buffer) => {
    decStderr = (decStderr + c.toString('utf8')).slice(-3000);
  });
  enc.stderr.on('data', (c: Buffer) => {
    encStderr = (encStderr + c.toString('utf8')).slice(-3000);
  });

  const decExitPromise = once(dec, 'close') as Promise<[number | null]>;
  const encExitPromise = once(enc, 'close') as Promise<[number | null]>;

  const frameByteLength = w * h * 3;
  let leftover: Buffer = Buffer.alloc(0);
  let frameIndex = 0;
  let totalFacesRestored = 0;
  let cachedFaces: DetectedFace[] = [];
  let cachedPatches: Uint8Array[] = [];
  let prevKeyframeFaces: DetectedFace[] = [];

  try {
    for await (const rawChunk of dec.stdout) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      leftover = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : Buffer.from(chunk);

      while (leftover.length >= frameByteLength) {
        const frameBuf = Buffer.from(leftover.subarray(0, frameByteLength));
        leftover = Buffer.from(leftover.subarray(frameByteLength));

        const rgb = new Uint8Array(frameBuf.buffer, frameBuf.byteOffset, frameBuf.byteLength);
        const shouldDetect = frameIndex % detStride === 0 || cachedFaces.length === 0;
        const shouldGpen =
          frameIndex % gpenKeyStride === 0 || cachedPatches.length === 0;

        const res = await restoreFacesInRgbFrame({
          rgb,
          width: w,
          height: h,
          strength01: params.strength01,
          cachedFaces,
          cachedPatches,
          runDetector: shouldDetect,
          runGpen: shouldGpen,
          landmarkRedrawThresholdPx: 4.0,
          prevKeyframeFaces,
        });
        cachedFaces = res.faces;
        cachedPatches = res.patches;
        if (res.didRunGpen) {
          prevKeyframeFaces = res.faces;
        }
        totalFacesRestored += res.restoredCount;

        if (!enc.stdin.write(frameBuf)) {
          await once(enc.stdin, 'drain');
        }

        frameIndex++;
        if (frameIndex === 1 || frameIndex % 6 === 0 || frameIndex === estFrames) {
          const frac = Math.min(1, frameIndex / Math.max(estFrames, frameIndex));
          const pct = Math.round(params.startPct + frac * (params.endPct - params.startPct));
          params.onProgress(
            pct,
            `Neural Face AI redrawing frame ${frameIndex}/${Math.max(estFrames, frameIndex)} (${totalFacesRestored} faces restored)...`,
          );
        }
      }
    }

    enc.stdin.end();
    const [[decCode], [encCode]] = await Promise.all([decExitPromise, encExitPromise]);
    if (decCode !== 0) {
      throw new Error(`FFmpeg frame decoder failed (${decCode}): ${decStderr}`);
    }
    if (encCode !== 0) {
      throw new Error(`FFmpeg encoder failed (${encCode}): ${encStderr}`);
    }
  } catch (err) {
    try {
      dec.kill('SIGKILL');
    } catch {
      // ignore
    }
    try {
      enc.kill('SIGKILL');
    } catch {
      // ignore
    }
    throw err;
  }

  return {
    facesRestoredCount: totalFacesRestored,
    framesProcessed: frameIndex,
  };
}
