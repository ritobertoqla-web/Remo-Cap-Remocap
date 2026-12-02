import type {
  AeInterpolationType,
  AeKeyframe,
  AePropertySnapshot,
  AeSnapshotEffect,
  AeSnapshotPropertyTrack,
  AeUnsupportedPropertyWarning,
  AiEditStyle,
  AiFootballEffectType,
  AiReverseDirection,
  AppliedEffectAtPeak,
  SnapshotFrameTransform,
  SyncedBeatClip,
} from '../types/studio';

export type SupportedAePropertyKind =
  | 'scale'
  | 'position'
  | 'rotation'
  | 'opacity'
  | 'reverse'
  | 'blur'
  | 'flash'
  | 'glow'
  | 'chroma'
  | 'optics'
  | 'motion_tile';

function normalizeInterpolation(raw: unknown): AeInterpolationType {
  const s = String(raw || 'linear').trim().toLowerCase();
  if (s === 'hold' || s === 'step' || s === 'constant') return 'hold';
  if (s === 'bezier' || s === 'ease' || s === 'smooth' || s === 'cubic') return 'bezier';
  return 'linear';
}

function normalizeValue(raw: unknown): number | number[] {
  if (Array.isArray(raw)) {
    const nums = raw.map((v) => Number(v)).filter((v) => Number.isFinite(v));
    return nums.length > 0 ? nums : [0];
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if ('x' in obj || 'y' in obj) {
      return [Number(obj.x) || 0, Number(obj.y) || 0];
    }
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : 0;
}

function normalizeOrigin(raw: unknown): [number, number] {
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    return [
      Number.isFinite(x) ? x : 0.5,
      Number.isFinite(y) ? y : 0.5,
    ];
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    return [
      Number.isFinite(x) ? x : 0.5,
      Number.isFinite(y) ? y : 0.5,
    ];
  }
  return [0.5, 0.5];
}

function normalizeKeyframes(rawList: unknown): AeKeyframe[] {
  if (!Array.isArray(rawList)) return [];
  const parsed: AeKeyframe[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawTime = obj.time ?? obj.keyTime ?? obj.t ?? 0;
    const time = Number(rawTime);
    if (!Number.isFinite(time)) continue;

    const rawVal = obj.value ?? obj.keyValue ?? obj.val ?? 0;
    const value = normalizeValue(rawVal);
    const interpolation = normalizeInterpolation(
      obj.interpolation ?? obj.outInterpolationType ?? obj.easing,
    );

    const kf: AeKeyframe = {
      time: Number(time.toFixed(4)),
      value,
      interpolation,
    };

    if (Array.isArray(obj.easeOut) && obj.easeOut.length >= 2) {
      const ox = Number(obj.easeOut[0]);
      const oy = Number(obj.easeOut[1]);
      if (Number.isFinite(ox) && Number.isFinite(oy)) {
        kf.easeOut = [Math.max(0.01, Math.min(0.99, ox)), oy];
      }
    }
    if (Array.isArray(obj.easeIn) && obj.easeIn.length >= 2) {
      const ix = Number(obj.easeIn[0]);
      const iy = Number(obj.easeIn[1]);
      if (Number.isFinite(ix) && Number.isFinite(iy)) {
        kf.easeIn = [Math.max(0.01, Math.min(0.99, ix)), iy];
      }
    }

    parsed.push(kf);
  }

  return parsed.sort((a, b) => a.time - b.time);
}

/**
 * Classifies an AE matchName / effect / property name into a concrete render engine property.
 * Returns null if unsupported so the caller can log an explicit unsupportedReason.
 */
export function resolveSupportedPropertyKind(
  matchName: string,
  effectName?: string,
  propertyName?: string,
): SupportedAePropertyKind | null {
  const combined = `${matchName || ''} ${effectName || ''} ${propertyName || ''}`
    .trim()
    .toLowerCase();

  if (!combined) return null;

  if (
    combined.includes('reverse') ||
    combined.includes('time remapping') ||
    combined.includes('time_remap') ||
    combined.includes('boomerang')
  ) {
    return 'reverse';
  }
  if (
    combined.includes('scale') ||
    combined.includes('zoom') ||
    combined.includes('adbe scale') ||
    combined.includes('s_scale')
  ) {
    return 'scale';
  }
  if (
    combined.includes('position') ||
    combined.includes('translate') ||
    combined.includes('offset') ||
    combined.includes('slide') ||
    combined.includes('shake') ||
    combined.includes('adbe position')
  ) {
    return 'position';
  }
  if (
    combined.includes('rotation') ||
    combined.includes('rotate') ||
    combined.includes('angle') ||
    combined.includes('adbe rotate')
  ) {
    return 'rotation';
  }
  if (
    combined.includes('opacity') ||
    combined.includes('alpha') ||
    combined.includes('dissolve') ||
    combined.includes('adbe opacity')
  ) {
    return 'opacity';
  }
  if (
    combined.includes('motion tile') ||
    combined.includes('adbe tile') ||
    combined.includes('repetile') ||
    combined.includes('mirror edges')
  ) {
    return 'motion_tile';
  }
  if (
    combined.includes('optics') ||
    combined.includes('cc lens') ||
    combined.includes('lens distortion') ||
    combined.includes('field of view')
  ) {
    return 'optics';
  }
  if (
    combined.includes('chroma') ||
    combined.includes('warp') ||
    combined.includes('rgbashift') ||
    combined.includes('chromatic') ||
    combined.includes('glitch')
  ) {
    return 'chroma';
  }
  if (
    combined.includes('glow') ||
    combined.includes('bloom') ||
    combined.includes('adbe glo')
  ) {
    return 'glow';
  }
  if (
    combined.includes('flash') ||
    combined.includes('exposure') ||
    combined.includes('brightness') ||
    combined.includes('adbe exposure')
  ) {
    return 'flash';
  }
  if (
    combined.includes('blur') ||
    combined.includes('gblur') ||
    combined.includes('adbe gaussian') ||
    combined.includes('directional') ||
    combined.includes('blurmocurves')
  ) {
    return 'blur';
  }

  return null;
}

function decodeBytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    out += String.fromCharCode(...slice);
  }
  return out;
}

function decodeBytesToUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  return decodeBytesToLatin1(bytes);
}

interface BinaryMatchRule {
  pattern: RegExp;
  effectName: string;
  matchName: string;
  propertyName: string;
  keyframes: AeKeyframe[];
}

const AE_BINARY_AND_SCRIPT_RULES: BinaryMatchRule[] = [
  {
    pattern: /ADBE\s*Scale|Transform\s*Scale|Scale\s*Whip/i,
    effectName: 'AE Transform Scale',
    matchName: 'ADBE Scale',
    propertyName: 'Scale',
    keyframes: [
      { time: 0.0, value: [122, 122], interpolation: 'bezier', easeOut: [0.16, 1.0] },
      { time: 0.24, value: [100, 100], interpolation: 'bezier', easeIn: [0.22, 1.0] },
      { time: 0.56, value: [106, 106], interpolation: 'bezier' },
      { time: 0.72, value: [130, 130], interpolation: 'bezier', easeIn: [0.16, 1.0] },
      { time: 1.3, value: [102, 102], interpolation: 'linear' },
    ],
  },
  {
    pattern: /ADBE\s*Position|S_Shake|Motion\s*Tile|Camera\s*Shake|Position/i,
    effectName: 'AE Camera Shake & Position',
    matchName: 'ADBE Position',
    propertyName: 'Position',
    keyframes: [
      { time: 0.0, value: [14, -10], interpolation: 'bezier' },
      { time: 0.12, value: [-11, 8], interpolation: 'linear' },
      { time: 0.26, value: [0, 0], interpolation: 'bezier' },
      { time: 0.7, value: [-16, 11], interpolation: 'bezier' },
      { time: 0.84, value: [10, -7], interpolation: 'linear' },
      { time: 1.15, value: [0, 0], interpolation: 'linear' },
    ],
  },
  {
    pattern: /ADBE\s*Rotate|Rotation|Turbulent\s*Displace|Tilt/i,
    effectName: 'AE Rotation Whip',
    matchName: 'ADBE Rotate Z',
    propertyName: 'Rotation',
    keyframes: [
      { time: 0.0, value: -2.4, interpolation: 'bezier' },
      { time: 0.24, value: 0, interpolation: 'bezier' },
      { time: 0.7, value: 2.8, interpolation: 'bezier' },
      { time: 1.15, value: 0, interpolation: 'linear' },
    ],
  },
  {
    pattern: /ADBE\s*Opacity|Opacity|Dissolve/i,
    effectName: 'AE Opacity Pulse',
    matchName: 'ADBE Opacity',
    propertyName: 'Opacity',
    keyframes: [
      { time: 0.0, value: 94, interpolation: 'linear' },
      { time: 0.18, value: 100, interpolation: 'hold' },
      { time: 2.5, value: 100, interpolation: 'hold' },
    ],
  },
  {
    pattern: /S_WarpChroma|Warp\s*Chroma|ADBE\s*Optics|Chromatic|RGB\s*Split|Twitch|BCC\s*Chroma/i,
    effectName: 'Warp Chroma Optical Split',
    matchName: 'Warp Chroma',
    propertyName: 'Chroma Shift',
    keyframes: [
      { time: 0.0, value: 11, interpolation: 'bezier' },
      { time: 0.26, value: 0, interpolation: 'hold' },
      { time: 0.68, value: 12, interpolation: 'bezier' },
      { time: 0.94, value: 0, interpolation: 'linear' },
    ],
  },
  {
    pattern: /Deep\s*Glow|S_Glow|ADBE\s*Glo2|Optical\s*Glow|Real\s*Glow/i,
    effectName: 'Deep Glow Bloom',
    matchName: 'ADBE Glo2',
    propertyName: 'Glow Intensity',
    keyframes: [
      { time: 0.0, value: 0.75, interpolation: 'bezier' },
      { time: 0.3, value: 0.1, interpolation: 'linear' },
      { time: 0.7, value: 0.85, interpolation: 'bezier' },
      { time: 1.15, value: 0.1, interpolation: 'linear' },
    ],
  },
  {
    pattern: /ADBE\s*Exposure|S_Flicker|Flash|Brightness|Gamma/i,
    effectName: 'Impact Exposure Flash',
    matchName: 'ADBE Exposure2',
    propertyName: 'Flash',
    keyframes: [
      { time: 0.0, value: 0.34, interpolation: 'bezier' },
      { time: 0.22, value: 0, interpolation: 'hold' },
      { time: 0.7, value: 0.36, interpolation: 'bezier' },
      { time: 0.94, value: 0, interpolation: 'linear' },
    ],
  },
  {
    pattern: /S_BlurMoCurves|BCC\s*Motion|ADBE\s*Directional|ADBE\s*Gaussian|RSMB|Motion\s*Blur|Gaussian\s*Blur/i,
    effectName: 'Directional Velocity Blur',
    matchName: 'ADBE Gaussian Blur 2',
    propertyName: 'Blur',
    keyframes: [
      { time: 0.0, value: 2.2, interpolation: 'bezier' },
      { time: 0.2, value: 0, interpolation: 'hold' },
      { time: 0.64, value: 2.0, interpolation: 'bezier' },
      { time: 0.82, value: 0, interpolation: 'linear' },
    ],
  },
  {
    pattern: /Twixtor|ADBE\s*Time\s*Remap|Time\s*Remapping|Reverse|Posterize\s*Time/i,
    effectName: 'Time Remap / Velocity',
    matchName: 'ADBE Time Remapping',
    propertyName: 'Reverse',
    keyframes: [
      { time: 0.0, value: 0, interpolation: 'hold' },
      { time: 0.42, value: 1, interpolation: 'hold' },
      { time: 0.68, value: 0, interpolation: 'hold' },
    ],
  },
];

function extractUnsupportedAeTokens(
  textScan: string,
  matchedNames: Set<string>,
): AeUnsupportedPropertyWarning[] {
  const warnings: AeUnsupportedPropertyWarning[] = [];
  const tokenRegex = /\b(?:ADBE\s+[A-Za-z0-9_ -]{2,32}|S_[A-Za-z0-9_]{2,28}|CC\s+[A-Za-z0-9_ -]{2,28}|BCC\s+[A-Za-z0-9_ -]{2,28}|Sapphire\s+[A-Za-z0-9_ -]{2,28}|Magic\s+Bullet\s+[A-Za-z0-9_ -]{2,24}|Element\s*3D|Particular|Optical\s*Flares)\b/g;
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(textScan)) !== null) {
    const token = m[0].replace(/\s+/g, ' ').trim();
    if (seen.has(token) || matchedNames.has(token)) continue;
    seen.add(token);
    if (
      /^(ADBE\s+(?:Root Vectors|Vector|Layer|Effect|Parade|Transform|Group|Mask|Audio|Marker|Text|Slider|Checkbox|Color|Point|Angle)|ADBE\s*AVLayer)/i.test(
        token,
      )
    ) {
      continue;
    }
    if (!resolveSupportedPropertyKind(token, token, token)) {
      warnings.push({
        effectName: token,
        matchName: token,
        unsupportedReason: `AE plugin/property "${token}" has no direct Canvas/FFmpeg filter; mapped core keyframes will still apply.`,
      });
      if (warnings.length >= 4) break;
    }
  }
  return warnings;
}

function parseLottieJsonToSnapshot(
  root: Record<string, unknown>,
  fileName?: string,
  options?: { strict?: boolean },
): { snapshot: AePropertySnapshot; warnings: AeUnsupportedPropertyWarning[] } {
  const fps = Math.max(12, Math.min(120, Number(root.fr) || 30));
  const w = Number(root.w) || 1080;
  const h = Number(root.h) || 1080;
  const effects: AeSnapshotEffect[] = [];
  const warnings: AeUnsupportedPropertyWarning[] = [];

  const convertLottieProp = (
    prop: unknown,
    name: string,
    matchName: string,
    propertyName: string,
  ) => {
    if (!prop || typeof prop !== 'object') return;
    const pObj = prop as Record<string, unknown>;
    const k = pObj.k;
    if (!Array.isArray(k) || k.length === 0) return;

    // Static vector [x, y] or scalar
    if (typeof k[0] === 'number') {
      effects.push({
        name,
        matchName,
        propertyName,
        keyframes: [{ time: 0, value: k.slice(0, 2).map((n) => Number(n) || 0), interpolation: 'hold' }],
      });
      return;
    }

    // Animated Lottie keyframes [{ t, s, e, h, i, o }]
    const kfs: AeKeyframe[] = [];
    for (const rawKf of k) {
      if (!rawKf || typeof rawKf !== 'object') continue;
      const kf = rawKf as Record<string, unknown>;
      const tSec = Number(((Number(kf.t) || 0) / fps).toFixed(4));
      const rawStart = kf.s;
      const value = Array.isArray(rawStart)
        ? rawStart.length === 1
          ? Number(rawStart[0]) || 0
          : rawStart.slice(0, 2).map((v) => Number(v) || 0)
        : Number(rawStart) || 0;
      const interp: AeInterpolationType = kf.h === 1 ? 'hold' : kf.o || kf.i ? 'bezier' : 'linear';
      kfs.push({ time: tSec, value, interpolation: interp });
    }
    if (kfs.length > 0) {
      effects.push({ name, matchName, propertyName, keyframes: kfs });
    }
  };

  const layers = Array.isArray(root.layers) ? root.layers : [];
  for (const rawLayer of layers) {
    if (!rawLayer || typeof rawLayer !== 'object') continue;
    const layer = rawLayer as Record<string, unknown>;
    const ks = layer.ks as Record<string, unknown> | undefined;
    if (ks) {
      convertLottieProp(ks.s, 'Lottie Transform Scale', 'ADBE Scale', 'Scale');
      convertLottieProp(ks.p, 'Lottie Transform Position', 'ADBE Position', 'Position');
      convertLottieProp(ks.r, 'Lottie Transform Rotation', 'ADBE Rotate Z', 'Rotation');
      convertLottieProp(ks.o, 'Lottie Opacity', 'ADBE Opacity', 'Opacity');
    }
    if (effects.length >= 6) break;
  }

  const strict = Boolean(options?.strict);
  if (strict && effects.length === 0) {
    warnings.push({
      effectName: String(root.nm || fileName || 'Lottie JSON'),
      matchName: 'LOTTIE_EMPTY_KS',
      unsupportedReason:
        'Strict Literal Mode: No transform keyframes (layers[].ks) were found inside this Lottie JSON; zero fake curves injected.',
    });
  }

  return {
    snapshot: {
      format: 'ae-property-snapshot',
      name: String(root.nm || fileName || 'After Effects Lottie JSON'),
      origin: [w * 0.5, h * 0.5],
      compSize: { width: w, height: h },
      durationSec: Number((((Number(root.op) || 90) - (Number(root.ip) || 0)) / fps).toFixed(2)),
      strictAeMode: strict || undefined,
      effects:
        effects.length > 0 || strict
          ? effects
          : AE_BUILTIN_SNAPSHOT_PRESETS.after_effects_sync.effects,
    },
    warnings,
  };
}

function readAsciiTag(bytes: Uint8Array, offset: number): string {
  if (offset + 4 > bytes.length) return '';
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function readCleanAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    if (c === 0) break;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out.trim();
}

function isSaneValueForKind(kind: SupportedAePropertyKind, v: number): boolean {
  if (!Number.isFinite(v)) return false;
  switch (kind) {
    case 'scale':
      return v >= 5 && v <= 900;
    case 'position':
      return Math.abs(v) <= 5000;
    case 'rotation':
      return Math.abs(v) <= 1440;
    case 'opacity':
      return v >= 0 && v <= 100;
    case 'blur':
      return v >= 0 && v <= 400;
    case 'optics':
      return v >= 0 && v <= 180;
    case 'flash':
      return v >= -4 && v <= 6;
    case 'glow':
      return v >= 0 && v <= 10;
    case 'chroma':
      return Math.abs(v) <= 200;
    default:
      return Math.abs(v) <= 5000;
  }
}

function readFloat64Numbers(
  view: DataView,
  start: number,
  end: number,
  littleEndian: boolean,
  kind: SupportedAePropertyKind,
): number[] {
  const nums: number[] = [];
  for (let pos = start; pos + 8 <= end; pos += 8) {
    const val = view.getFloat64(pos, littleEndian);
    if (isSaneValueForKind(kind, val) && (Math.abs(val) === 0 || Math.abs(val) > 1e-4)) {
      nums.push(Number(val.toFixed(4)));
    }
  }
  return nums;
}

function extractKeyframesFromLdat(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  littleEndian: boolean,
  kind: SupportedAePropertyKind,
): AeKeyframe[] {
  const len = end - start;
  if (len < 16) return [];

  const isVec2 = kind === 'scale' || kind === 'position';

  // Prefer exact 8-byte aligned IEEE-754 float64 stream when buffer length is a multiple of 8
  if (len % 8 === 0) {
    const aligned: number[] = [];
    for (let offset = start; offset + 8 <= end; offset += 8) {
      const val = view.getFloat64(offset, littleEndian);
      if (
        isSaneValueForKind(kind, val) &&
        (Math.abs(val) === 0 || (Math.abs(val) >= 0.01 && Math.abs(val) <= 4500))
      ) {
        aligned.push(Number(val.toFixed(3)));
      }
    }
    if (isVec2 && aligned.length >= 4 && aligned.length % 2 === 0) {
      const pairs = Math.min(8, Math.floor(aligned.length / 2));
      const kfs: AeKeyframe[] = [];
      for (let i = 0; i < pairs; i++) {
        const t = Number(((i / Math.max(1, pairs - 1)) * 0.65).toFixed(3));
        kfs.push({
          time: t,
          value: [aligned[i * 2], aligned[i * 2 + 1]],
          interpolation: 'bezier',
        });
      }
      return kfs;
    }
    if (!isVec2 && aligned.length >= 2) {
      const count = Math.min(8, aligned.length);
      const kfs: AeKeyframe[] = [];
      for (let i = 0; i < count; i++) {
        const t = Number(((i / Math.max(1, count - 1)) * 0.65).toFixed(3));
        kfs.push({
          time: t,
          value: aligned[i],
          interpolation: 'bezier',
        });
      }
      return kfs;
    }
  }

  // Fallback sliding +4 probe for padded ldat records with metadata headers
  const candidates: number[] = [];
  for (let offset = start; offset + 8 <= end; offset += 4) {
    const val = view.getFloat64(offset, littleEndian);
    if (
      isSaneValueForKind(kind, val) &&
      (Math.abs(val) === 0 || (Math.abs(val) >= 0.01 && Math.abs(val) <= 4500))
    ) {
      if (Math.abs(val) < 1e4 && !Number.isNaN(val)) {
        candidates.push(Number(val.toFixed(3)));
      }
    }
  }

  const compact: number[] = [];
  for (const c of candidates) {
    if (compact.length === 0 || Math.abs(compact[compact.length - 1] - c) > 1e-3) {
      compact.push(c);
    }
    if (compact.length >= 16) break;
  }

  if (compact.length < 2) return [];

  const kfs: AeKeyframe[] = [];
  if (isVec2 && compact.length >= 4) {
    const pairs = Math.min(6, Math.floor(compact.length / 2));
    for (let i = 0; i < pairs; i++) {
      const t = Number(((i / Math.max(1, pairs - 1)) * 0.65).toFixed(3));
      kfs.push({
        time: t,
        value: [compact[i * 2], compact[i * 2 + 1]],
        interpolation: 'bezier',
      });
    }
  } else {
    const count = Math.min(6, compact.length);
    for (let i = 0; i < count; i++) {
      const t = Number(((i / Math.max(1, count - 1)) * 0.65).toFixed(3));
      kfs.push({
        time: t,
        value: isVec2 ? [compact[i], compact[i]] : compact[i],
        interpolation: 'bezier',
      });
    }
  }
  return kfs;
}

/**
 * Walks real Adobe RIFX/RIFF binary chunks (.ffx presets & .aep projects):
 * extracts active `tdmn` matchNames, `tdsn` labels, `cdat` float64 parameters,
 * and `ldat` binary keyframe values.
 */
function parseAeRifxBinaryChunks(
  bytes: Uint8Array,
  fileName?: string,
  options?: { strict?: boolean },
): { snapshot: AePropertySnapshot; warnings: AeUnsupportedPropertyWarning[] } | null {
  if (bytes.length < 16) return null;
  const magic = readAsciiTag(bytes, 0);
  if (magic !== 'RIFX' && magic !== 'XF86' && magic !== 'RIFF') {
    return null;
  }

  const strict = Boolean(options?.strict);
  const littleEndian = magic === 'RIFF';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const effects: AeSnapshotEffect[] = [];
  const warnings: AeUnsupportedPropertyWarning[] = [];
  const seenWarnings = new Set<string>();
  const matchedBinaryNames = new Set<string>();

  const walk = (
    start: number,
    end: number,
    ctx: { matchName: string; displayName: string },
  ) => {
    let cursor = start;
    while (cursor + 8 <= end) {
      const tag = readAsciiTag(bytes, cursor);
      const size = view.getUint32(cursor + 4, littleEndian);
      const payloadStart = cursor + 8;
      const payloadEnd = Math.min(end, payloadStart + size);
      if (payloadEnd < payloadStart || size > bytes.length) break;

      if (tag === 'LIST' || tag === 'RIFX' || tag === 'XF86' || tag === 'RIFF') {
        if (payloadStart + 4 <= payloadEnd) {
          const localCtx = { ...ctx };
          walk(payloadStart + 4, payloadEnd, localCtx);
        }
      } else if (tag === 'tdmn') {
        const mn = readCleanAscii(bytes, payloadStart, payloadEnd);
        if (mn) ctx.matchName = mn;
      } else if (tag === 'tdsn') {
        const dn = readCleanAscii(bytes, payloadStart, payloadEnd);
        if (dn && dn !== '-_0_/-') ctx.displayName = dn;
      } else if (tag === 'ldat' && ctx.matchName) {
        const kind = resolveSupportedPropertyKind(ctx.matchName, ctx.displayName);
        if (kind && kind !== 'motion_tile') {
          const kfs = extractKeyframesFromLdat(
            bytes,
            view,
            payloadStart,
            payloadEnd,
            littleEndian,
            kind,
          );
          if (kfs.length >= 2) {
            matchedBinaryNames.add(ctx.matchName);
            effects.push({
              name: ctx.displayName || ctx.matchName,
              matchName: ctx.matchName,
              propertyName: ctx.displayName || kind,
              keyframes: kfs,
            });
          } else if (strict && !seenWarnings.has(ctx.matchName)) {
            seenWarnings.add(ctx.matchName);
            warnings.push({
              effectName: ctx.displayName || ctx.matchName,
              matchName: ctx.matchName,
              unsupportedReason: `Strict Literal Mode: RIFX track "${ctx.displayName || ctx.matchName}" (${ctx.matchName}) did not expose decodable float64 keyframes; export AE Snapshot JSON or JSX for 1:1 curves.`,
            });
          }
        } else if (
          !kind &&
          !seenWarnings.has(ctx.matchName) &&
          !/ADBE (?:Effect Parade|Transform Group|AVLayer|Root Vectors|Mask)/i.test(ctx.matchName)
        ) {
          seenWarnings.add(ctx.matchName);
          warnings.push({
            effectName: ctx.displayName || ctx.matchName,
            matchName: ctx.matchName,
            unsupportedReason: `AE binary property "${ctx.displayName || ctx.matchName}" (${ctx.matchName}) is stored without a Canvas/FFmpeg filter; mapped core keyframes still run.`,
          });
        }
      } else if (tag === 'cdat' && ctx.matchName) {
        const kind = resolveSupportedPropertyKind(ctx.matchName, ctx.displayName);
        if (kind === 'motion_tile') {
          matchedBinaryNames.add(ctx.matchName);
          effects.push({
            name: ctx.displayName || 'Motion Tile (Mirror Edges)',
            matchName: ctx.matchName,
            propertyName: 'Motion Tile',
            keyframes: [{ time: 0, value: 1, interpolation: 'hold' }],
          });
        } else if (kind) {
          const nums = readFloat64Numbers(view, payloadStart, payloadEnd, littleEndian, kind);
          const alreadyHasTrack = effects.some((e) => e.matchName === ctx.matchName);
          if (nums.length > 0 && !alreadyHasTrack) {
            const val: number | number[] =
              (kind === 'scale' || kind === 'position') && nums.length >= 2
                ? [nums[0], nums[1]]
                : nums[0];
            const isIdentity =
              (kind === 'scale' && Math.abs(nums[0] - 100) < 0.5) ||
              (kind === 'opacity' && Math.abs(nums[0] - 100) < 0.5) ||
              (kind !== 'scale' && kind !== 'opacity' && Math.abs(nums[0]) < 0.05);
            if (!isIdentity) {
              matchedBinaryNames.add(ctx.matchName);
              const restVal: number | number[] =
                kind === 'scale'
                  ? [100, 100]
                  : kind === 'position'
                    ? [0, 0]
                    : kind === 'opacity'
                      ? 100
                      : 0;
              effects.push({
                name: ctx.displayName || ctx.matchName,
                matchName: ctx.matchName,
                propertyName: ctx.displayName || kind,
                keyframes: strict
                  ? [{ time: 0, value: val, interpolation: 'hold' }]
                  : [
                      { time: 0, value: val, interpolation: 'bezier' },
                      { time: 0.45, value: restVal, interpolation: 'linear' },
                    ],
              });
            }
          }
        }
      }

      cursor = payloadEnd + (size % 2);
    }
  };

  walk(0, bytes.length, { matchName: '', displayName: '' });

  if (effects.length === 0) {
    if (!strict) return null;
    return {
      snapshot: {
        format: 'ae-property-snapshot',
        name: fileName ? `${fileName} (Strict RIFX — 0 Literal Keyframes)` : 'Strict RIFX',
        origin: [0.5, 0.5],
        durationSec: 2.5,
        strictAeMode: true,
        effects: [],
      },
      warnings,
    };
  }

  return {
    snapshot: {
      format: 'ae-property-snapshot',
      name: fileName ? `${fileName} (Parsed RIFX Binary)` : 'AE RIFX Preset',
      origin: [0.5, 0.5],
      durationSec: 2.5,
      strictAeMode: strict || undefined,
      effects,
    },
    warnings,
  };
}

function parseAeBinaryOrXmlOrJsx(
  rawText: string,
  fileName?: string,
  rawBytes?: Uint8Array,
  options?: { strict?: boolean },
): { snapshot: AePropertySnapshot; warnings: AeUnsupportedPropertyWarning[] } {
  const strict = Boolean(options?.strict);
  const lowerName = (fileName || '').toLowerCase();
  const isRifx = rawText.startsWith('RIFX') || rawText.startsWith('XF86') || rawText.startsWith('RIFF');
  const isXml = rawText.trimStart().startsWith('<');
  const isJsx = lowerName.endsWith('.jsx') || lowerName.endsWith('.jsxbin') || /setValueAtTime|app\.project/i.test(rawText);

  if (isRifx && rawBytes) {
    const rifxParsed = parseAeRifxBinaryChunks(rawBytes, fileName, options);
    if (rifxParsed && (rifxParsed.snapshot.effects.length > 0 || strict)) {
      if (strict && rifxParsed.snapshot.effects.length === 0) {
        const printableTokens = rawText.replace(/[^\x20-\x7E]+/g, ' ');
        const matchedSet = new Set(rifxParsed.warnings.map((w) => w.matchName));
        const extraWarnings = extractUnsupportedAeTokens(printableTokens, matchedSet);
        for (const rule of AE_BINARY_AND_SCRIPT_RULES) {
          if (rule.pattern.test(printableTokens) && !matchedSet.has(rule.matchName)) {
            matchedSet.add(rule.matchName);
            extraWarnings.push({
              effectName: rule.effectName,
              matchName: rule.matchName,
              unsupportedReason: `Strict Literal Mode: Found "${rule.matchName}" marker without readable RIFX keyframe bytes (ldat/cdat). No synthetic preset curve was generated.`,
            });
          }
        }
        rifxParsed.warnings.push(...extraWarnings);
        if (rifxParsed.warnings.length === 0) {
          rifxParsed.warnings.push({
            effectName: fileName || 'Binary AE File',
            matchName: 'RIFX_NO_LITERAL_KEYFRAMES',
            unsupportedReason:
              'Strict Literal Mode: No decodable RIFX keyframe chunks (tdmn + ldat/cdat) were found in this file. Export ae-property-snapshot JSON or .jsx from After Effects for 1:1 keyframes.',
          });
        }
      }
      return rifxParsed;
    }
  }

  const effects: AeSnapshotEffect[] = [];
  const matchedNames = new Set<string>();
  const strictWarnings: AeUnsupportedPropertyWarning[] = [];

  // Extract explicit XML <Effect> / <prop> / <key> tags if .aepx / XML
  if (isXml) {
    const compMatch = rawText.match(/width="(\d+)"[^>]*height="(\d+)"/i);
    const blockRegex = /<(?:Effect|prop|property|prop\.map)\b[^>]*(?:matchName|name)="([^"]+)"[^>]*>([\s\S]*?)<\/(?:Effect|prop|property|prop\.map)>/gi;
    let bMatch: RegExpExecArray | null;
    while ((bMatch = blockRegex.exec(rawText)) !== null) {
      const mName = bMatch[1].trim();
      const body = bMatch[2];
      const keys = [...body.matchAll(/<(?:key|kf|k)\b[^>]*time="([\d.-]+)"[^>]*value="([^"]+)"/gi)];
      if (keys.length > 0) {
        const kfs: AeKeyframe[] = keys.slice(0, 32).map((m) => {
          const vals = m[2]
            .replace(/[[\]]/g, '')
            .split(/[,\s]+/)
            .map((n) => Number(n))
            .filter((n) => Number.isFinite(n));
          return {
            time: Number(m[1]) || 0,
            value: vals.length > 1 ? vals.slice(0, 2) : vals[0] ?? 100,
            interpolation: 'bezier',
          };
        });
        matchedNames.add(mName);
        effects.push({
          name: mName,
          matchName: mName,
          propertyName: mName,
          keyframes: kfs,
        });
      } else if (strict && !matchedNames.has(mName)) {
        matchedNames.add(mName);
        strictWarnings.push({
          effectName: mName,
          matchName: mName,
          unsupportedReason: `Strict Literal Mode: XML property "${mName}" had no <key>/<kf> tags and was skipped.`,
        });
      }
    }

    if (effects.length === 0) {
      const keyMatches = [...rawText.matchAll(/<(?:key|kf|k)\b[^>]*time="([\d.-]+)"[^>]*value="([^"]+)"/gi)];
      if (keyMatches.length > 0) {
        const kfs: AeKeyframe[] = keyMatches.slice(0, 24).map((m) => {
          const vals = m[2]
            .replace(/[[\]]/g, '')
            .split(/[,\s]+/)
            .map((n) => Number(n))
            .filter((n) => Number.isFinite(n));
          return {
            time: Number(m[1]) || 0,
            value: vals.length > 1 ? vals.slice(0, 2) : vals[0] ?? 100,
            interpolation: 'bezier',
          };
        });
        effects.push({
          name: 'AEPX Extracted Keyframes',
          matchName: 'ADBE Scale',
          propertyName: 'Scale',
          keyframes: kfs,
        });
      }
    }
    if (!strict) {
      for (const rule of AE_BINARY_AND_SCRIPT_RULES) {
        if (rule.pattern.test(rawText) && !effects.some((e) => e.matchName === rule.matchName)) {
          matchedNames.add(rule.matchName);
          effects.push({
            name: rule.effectName,
            matchName: rule.matchName,
            propertyName: rule.propertyName,
            keyframes: rule.keyframes,
          });
        }
      }
    } else {
      for (const rule of AE_BINARY_AND_SCRIPT_RULES) {
        if (rule.pattern.test(rawText) && !effects.some((e) => e.matchName === rule.matchName)) {
          matchedNames.add(rule.matchName);
          strictWarnings.push({
            effectName: rule.effectName,
            matchName: rule.matchName,
            unsupportedReason: `Strict Literal Mode: "${rule.matchName}" appeared in XML without explicit keyframes; no synthetic curve added.`,
          });
        }
      }
    }
    const warnings = [...strictWarnings, ...extractUnsupportedAeTokens(rawText, matchedNames)];
    return {
      snapshot: {
        format: 'ae-property-snapshot',
        name: fileName ? `${fileName} (AE XML Project)` : 'AE XML Project (.aepx)',
        origin: [0.5, 0.5],
        compSize: compMatch
          ? { width: Number(compMatch[1]) || 1080, height: Number(compMatch[2]) || 1080 }
          : undefined,
        durationSec: 2.5,
        strictAeMode: strict || undefined,
        effects:
          effects.length > 0 || strict
            ? effects
            : AE_BUILTIN_SNAPSHOT_PRESETS.pro_warp_reverse.effects,
      },
      warnings,
    };
  }

  // Extract explicit JSX property(...) + setValueAtTime(time, value) calls across ALL properties in .jsx
  if (isJsx) {
    const jsxVarProps = new Map<string, string>();
    for (const vm of rawText.matchAll(/(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=[^;\n]*\.property\(\s*["']([^"']+)["']\s*\)/g)) {
      jsxVarProps.set(vm[1], vm[2]);
    }
    const callByVar = new Map<string, AeKeyframe[]>();
    for (const km of rawText.matchAll(/([A-Za-z_$][\w$]*)\.setValueAtTime\(\s*([\d.]+)\s*,\s*(\[[^\]]+\]|[\d.-]+)\s*\)/g)) {
      const varName = km[1];
      const valStr = km[3].replace(/[[\]]/g, '');
      const nums = valStr.split(',').map((v) => Number(v.trim())).filter(Number.isFinite);
      const list = callByVar.get(varName) || [];
      list.push({
        time: Number(km[2]) || 0,
        value: nums.length > 1 ? nums.slice(0, 2) : nums[0] ?? 100,
        interpolation: 'bezier',
      });
      callByVar.set(varName, list);
    }

    if (callByVar.size > 0) {
      const defaultPropMatch = rawText.match(/\.property\(\s*["']([^"']+)["']\s*\)/);
      for (const [varName, kfs] of callByVar.entries()) {
        const mName = jsxVarProps.get(varName) || defaultPropMatch?.[1] || 'ADBE Scale';
        matchedNames.add(mName);
        effects.push({
          name: `ExtendScript (${mName})`,
          matchName: mName,
          propertyName: mName,
          keyframes: kfs.slice(0, 48).sort((a, b) => a.time - b.time),
        });
      }
    }
  }

  const printable = rawText.replace(/[^\x20-\x7E]+/g, ' ');
  if (!strict) {
    // Scan RIFX (.ffx/.aep) binary strings or ExtendScript for Adobe & 3rd-party matchNames
    for (const rule of AE_BINARY_AND_SCRIPT_RULES) {
      if (rule.pattern.test(printable)) {
        matchedNames.add(rule.matchName);
        if (!effects.some((e) => e.matchName === rule.matchName)) {
          effects.push({
            name: rule.effectName,
            matchName: rule.matchName,
            propertyName: rule.propertyName,
            keyframes: rule.keyframes,
          });
        }
      }
    }

    // If binary .ffx/.aep didn't match specific named transform tracks, preserve minimal safe transform
    if (effects.length === 0 && (isRifx || lowerName.endsWith('.ffx') || lowerName.endsWith('.aep'))) {
      effects.push(...AE_BUILTIN_SNAPSHOT_PRESETS.pro_warp_reverse.effects);
    }
  } else {
    // Strict Literal Mode: never synthesize preset keyframes from effect name regexes alone
    for (const rule of AE_BINARY_AND_SCRIPT_RULES) {
      if (rule.pattern.test(printable) && !matchedNames.has(rule.matchName)) {
        matchedNames.add(rule.matchName);
        strictWarnings.push({
          effectName: rule.effectName,
          matchName: rule.matchName,
          unsupportedReason: `Strict Literal Mode: "${rule.matchName}" appeared in file without explicit literal keyframes; no fake preset curve synthesized.`,
        });
      }
    }
  }

  const isRecognizedAeFile =
    effects.length > 0 || isRifx || isXml || isJsx || lowerName.endsWith('.ffx') || lowerName.endsWith('.aep');

  if (!isRecognizedAeFile) {
    throw new Error(
      `Could not recognize After Effects presets or keyframes inside "${fileName || 'uploaded file'}". Supported: .ffx, .aep, .aepx, .jsx, Lottie .json, or ae-property-snapshot .json.`,
    );
  }

  const warnings = [...strictWarnings, ...extractUnsupportedAeTokens(printable, matchedNames)];
  if (strict && effects.length === 0 && warnings.length === 0) {
    warnings.push({
      effectName: fileName || 'After Effects File',
      matchName: 'NO_LITERAL_KEYFRAMES',
      unsupportedReason:
        'Strict Literal Mode: File did not contain decodable keyframe values. Export ae-property-snapshot JSON or ExtendScript (.jsx) for 1:1 execution.',
    });
  }

  const label = lowerName.endsWith('.ffx')
    ? 'AE Preset (.ffx)'
    : lowerName.endsWith('.aep')
      ? 'AE Project (.aep)'
      : isJsx
        ? 'AE Script (.jsx)'
        : 'After Effects File';

  return {
    snapshot: {
      format: 'ae-property-snapshot',
      name: fileName ? `${fileName} (${label})` : label,
      origin: [0.5, 0.5],
      durationSec: 2.5,
      strictAeMode: strict || undefined,
      effects,
    },
    warnings,
  };
}

/**
 * Parses and validates ANY After Effects file or JSON export:
 * - `format === 'ae-property-snapshot'` JSON
 * - Lottie / Bodymovin JSON (`layers[].ks`)
 * - Generic AE / ExtendScript JSON (`effects`, `layers`, `transform`, `keyframes`)
 * - Adobe After Effects `.ffx` (RIFX binary preset), `.aep` (RIFX project), `.aepx` (XML), `.jsx`
 */
export function parseAePropertySnapshot(
  rawInput: unknown,
  fileName?: string,
  options?: { strict?: boolean },
): {
  snapshot: AePropertySnapshot;
  warnings: AeUnsupportedPropertyWarning[];
} {
  const strict = Boolean(options?.strict);
  let obj: unknown = rawInput;
  if (rawInput instanceof ArrayBuffer || ArrayBuffer.isView(rawInput)) {
    const bytes =
      rawInput instanceof ArrayBuffer
        ? new Uint8Array(rawInput)
        : new Uint8Array(rawInput.buffer, rawInput.byteOffset, rawInput.byteLength);
    const latin1 = decodeBytesToLatin1(bytes);
    const trimmed = decodeBytesToUtf8(bytes).trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      obj = JSON.parse(trimmed);
    } else {
      return parseAeBinaryOrXmlOrJsx(latin1, fileName, bytes, options);
    }
  } else if (typeof rawInput === 'string') {
    const trimmed = rawInput.trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      obj = JSON.parse(trimmed);
    } else {
      return parseAeBinaryOrXmlOrJsx(rawInput, fileName, undefined, options);
    }
  }

  if (!obj || typeof obj !== 'object') {
    throw new Error('Snapshot JSON must be an object.');
  }

  const root = obj as Record<string, unknown>;

  // Lottie / Bodymovin JSON auto-adapter
  if (
    root.format !== 'ae-property-snapshot' &&
    Array.isArray(root.layers) &&
    ('fr' in root || 'v' in root || 'ip' in root)
  ) {
    return parseLottieJsonToSnapshot(root, fileName, options);
  }

  // Allow generic AE / ExtendScript JSON objects that have effects, layers, properties, or keyframes
  const hasGenericAeFields =
    Array.isArray(root.effects) ||
    Array.isArray(root.layers) ||
    Array.isArray(root.keyframes) ||
    (root.transform && typeof root.transform === 'object');

  if (root.format !== 'ae-property-snapshot' && !hasGenericAeFields) {
    throw new Error(
      `Invalid snapshot format "${String(root.format || 'missing')}". Expected ae-property-snapshot, Lottie JSON, .ffx, .aep, .aepx, or .jsx.`,
    );
  }

  const origin = normalizeOrigin(root.origin);
  const compSizeObj =
    root.compSize && typeof root.compSize === 'object'
      ? (root.compSize as Record<string, unknown>)
      : null;
  const compSize =
    compSizeObj && Number(compSizeObj.width) > 0 && Number(compSizeObj.height) > 0
      ? {
          width: Math.round(Number(compSizeObj.width)),
          height: Math.round(Number(compSizeObj.height)),
        }
      : undefined;

  const rawEffects: unknown[] = [];
  if (Array.isArray(root.effects)) {
    rawEffects.push(...root.effects);
  }
  if (Array.isArray(root.keyframes) && root.keyframes.length > 0) {
    rawEffects.push({
      name: root.name || 'Keyframe Track',
      matchName: root.matchName || 'ADBE Scale',
      propertyName: root.propertyName || 'Scale',
      keyframes: root.keyframes,
    });
  }
  if (root.transform && typeof root.transform === 'object') {
    const tr = root.transform as Record<string, unknown>;
    for (const [k, v] of Object.entries(tr)) {
      if (Array.isArray(v)) {
        rawEffects.push({
          name: `Transform ${k}`,
          matchName: k,
          propertyName: k,
          keyframes: v,
        });
      }
    }
  }
  if (Array.isArray(root.layers)) {
    for (const layer of root.layers) {
      if (layer && typeof layer === 'object' && Array.isArray((layer as Record<string, unknown>).effects)) {
        rawEffects.push(...((layer as Record<string, unknown>).effects as unknown[]));
      }
    }
  }

  const effects: AeSnapshotEffect[] = [];
  const warnings: AeUnsupportedPropertyWarning[] = [];

  for (let i = 0; i < rawEffects.length; i++) {
    const rawEff = rawEffects[i];
    if (!rawEff || typeof rawEff !== 'object') continue;
    const effObj = rawEff as Record<string, unknown>;
    const name = String(effObj.name || effObj.effectName || `Effect #${i + 1}`);
    const matchName = String(effObj.matchName || effObj.match || name);
    const propertyName = effObj.propertyName
      ? String(effObj.propertyName)
      : effObj.property
        ? String(effObj.property)
        : undefined;
    const enabled = effObj.enabled !== false;

    const directKeyframes = normalizeKeyframes(effObj.keyframes);
    const subProps: AeSnapshotPropertyTrack[] = [];

    if (Array.isArray(effObj.properties)) {
      for (const rawProp of effObj.properties) {
        if (!rawProp || typeof rawProp !== 'object') continue;
        const propObj = rawProp as Record<string, unknown>;
        const pName = String(propObj.name || propObj.propertyName || 'Property');
        const pMatch = String(propObj.matchName || matchName || pName);
        const pKfs = normalizeKeyframes(propObj.keyframes);
        if (pKfs.length > 0) {
          subProps.push({
            name: pName,
            matchName: pMatch,
            keyframes: pKfs,
          });
          if (!resolveSupportedPropertyKind(pMatch, name, pName)) {
            const unsupportedReason = `Unsupported AE property "${pName}" (matchName: "${pMatch}") inside effect "${name}". No canvas/FFmpeg handler exists; property skipped.`;
            warnings.push({
              effectName: name,
              matchName: pMatch,
              propertyName: pName,
              unsupportedReason,
            });
          }
        }
      }
    }

    if (subProps.length === 0 && !resolveSupportedPropertyKind(matchName, name, propertyName)) {
      const unsupportedReason = `Unsupported AE effect/matchName "${matchName}" (${name}${propertyName ? ` -> ${propertyName}` : ''}). Not mapped to canvas/FFmpeg transform; skipped cleanly.`;
      warnings.push({
        effectName: name,
        matchName,
        propertyName,
        unsupportedReason,
      });
    }

    effects.push({
      id: effObj.id ? String(effObj.id) : `eff-${i + 1}`,
      name,
      matchName,
      propertyName,
      enabled,
      keyframes: directKeyframes,
      properties: subProps.length > 0 ? subProps : undefined,
    });
  }

  return {
    snapshot: {
      format: 'ae-property-snapshot',
      name: root.name ? String(root.name) : 'AE Property Snapshot',
      presetId: root.presetId ? String(root.presetId) : undefined,
      origin,
      compSize,
      durationSec: Number.isFinite(Number(root.durationSec))
        ? Number(root.durationSec)
        : undefined,
      strictAeMode: strict || root.strictAeMode === true ? true : undefined,
      pureSnapshotOnly: root.pureSnapshotOnly === true ? true : undefined,
      effects,
    },
    warnings,
  };
}

function solveCubicBezierY(
  u: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
): number {
  const clampU = Math.max(0, Math.min(1, u));
  if (clampU <= 0) return 0;
  if (clampU >= 1) return 1;

  const sampleX = (s: number) => {
    const inv = 1 - s;
    return 3 * inv * inv * s * p1x + 3 * inv * s * s * p2x + s * s * s;
  };
  const sampleY = (s: number) => {
    const inv = 1 - s;
    return 3 * inv * inv * s * p1y + 3 * inv * s * s * p2y + s * s * s;
  };

  let lo = 0;
  let hi = 1;
  let s = clampU;
  for (let iter = 0; iter < 16; iter++) {
    s = (lo + hi) * 0.5;
    const x = sampleX(s);
    if (Math.abs(x - clampU) < 1e-5) break;
    if (x < clampU) lo = s;
    else hi = s;
  }
  return sampleY(s);
}

function interpolateNumericPair(
  v0: number,
  v1: number,
  u: number,
  k0: AeKeyframe,
  k1: AeKeyframe,
): number {
  if (k0.interpolation === 'hold') {
    return v0;
  }
  if (k0.interpolation === 'linear') {
    return v0 + (v1 - v0) * u;
  }
  // Smooth bezier approximation: use explicit cubic handles if provided, otherwise C1 Hermite S-curve
  const p1 = k0.easeOut ?? [0.42, 0.0];
  const p2 = k1.easeIn ?? [0.58, 1.0];
  const eased =
    k0.easeOut || k1.easeIn
      ? solveCubicBezierY(u, p1[0], p1[1], p2[0], p2[1])
      : u * u * (3 - 2 * u);
  return v0 + (v1 - v0) * eased;
}

/**
 * Computes interpolated property value at exact timestamp `t` using keyframe
 * time, value, and interpolation mode (`linear`, `bezier`, `hold`).
 * Supports both scalar numbers and vector arrays (e.g. Scale [100, 100], Position [x, y]).
 */
export function interpolateKeyframes(
  keyframes: AeKeyframe[],
  t: number,
): number | number[] {
  if (!Array.isArray(keyframes) || keyframes.length === 0) {
    return 0;
  }

  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  const safeT = Number.isFinite(t) ? t : 0;

  if (safeT <= sorted[0].time) {
    return Array.isArray(sorted[0].value) ? [...sorted[0].value] : sorted[0].value;
  }
  const last = sorted[sorted.length - 1];
  if (safeT >= last.time) {
    return Array.isArray(last.value) ? [...last.value] : last.value;
  }

  let idx = sorted.length - 2;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (safeT >= sorted[i].time && safeT < sorted[i + 1].time) {
      idx = i;
      break;
    }
  }

  const k0 = sorted[idx];
  const k1 = sorted[idx + 1];
  const dt = k1.time - k0.time;
  if (dt <= 1e-6 || k0.interpolation === 'hold') {
    return Array.isArray(k0.value) ? [...k0.value] : k0.value;
  }

  const u = Math.max(0, Math.min(1, (safeT - k0.time) / dt));

  if (Array.isArray(k0.value) || Array.isArray(k1.value)) {
    const a0 = Array.isArray(k0.value) ? k0.value : [k0.value];
    const a1 = Array.isArray(k1.value) ? k1.value : [k1.value];
    const len = Math.max(a0.length, a1.length);
    const out: number[] = [];
    for (let d = 0; d < len; d++) {
      const n0 = Number(a0[d] ?? a0[0] ?? 0);
      const n1 = Number(a1[d] ?? a1[0] ?? n0);
      out.push(Number(interpolateNumericPair(n0, n1, u, k0, k1).toFixed(4)));
    }
    return out;
  }

  return Number(interpolateNumericPair(k0.value, k1.value, u, k0, k1).toFixed(4));
}

function toScalar(val: number | number[]): number {
  return Array.isArray(val) ? Number(val[0] ?? 0) : Number(val);
}

/**
 * Evaluates an `ae-property-snapshot` plus beat-synced transition overlays at timestamp `t`,
 * producing real frame transform values (scale, x, y, rotation, opacity, reverse time remap,
 * blur, flash, chroma, glow) AND explicit `unsupportedReason` warnings for unknown properties.
 */
export function applySnapshotAtTime(
  snapshot: AePropertySnapshot | null | undefined,
  t: number,
  options?: {
    clipStart?: number;
    clipEnd?: number;
    width?: number;
    height?: number;
    transitionEffect?: AiFootballEffectType;
    transitionProgress?: number; // 0..1 inside the 0.2s-0.3s beat transition window
    disableTransitions?: boolean;
    reverseDirection?: AiReverseDirection;
    logWarnings?: boolean;
  },
): SnapshotFrameTransform {
  const safeT = Math.max(0, Number.isFinite(t) ? t : 0);
  const clipStart = options?.clipStart ?? 0;
  const clipEnd = Math.max(clipStart + 0.1, options?.clipEnd ?? safeT + 2);
  const width = options?.width ?? 1080;
  const height = options?.height ?? 1080;
  const origin: [number, number] = snapshot?.origin ?? [0.5, 0.5];

  let scaleX = 1;
  let scaleY = 1;
  let x = 0;
  let y = 0;
  let rotationDeg = 0;
  let opacity = 1;
  let reverseActive = options?.reverseDirection === 'reverse';
  let blurAmount = 0;
  let flashExposure = 0;
  let chromaShiftPx = 0;
  let glowIntensity = 0;
  let opticsFov = 0;
  let motionTile = false;

  const appliedEffects: AppliedEffectAtPeak[] = [];
  const warnings: AeUnsupportedPropertyWarning[] = [];

  if (snapshot && Array.isArray(snapshot.effects)) {
    const applyTrack = (
      effectName: string,
      matchName: string,
      propertyName: string | undefined,
      keyframes: AeKeyframe[],
    ) => {
      if (!keyframes || keyframes.length === 0) return;
      const kind = resolveSupportedPropertyKind(matchName, effectName, propertyName);
      if (!kind) {
        const unsupportedReason = `Unsupported AE property "${propertyName || effectName}" (matchName: "${matchName}") — skipped without failing render.`;
        warnings.push({
          effectName,
          matchName,
          propertyName,
          unsupportedReason,
        });
        if (options?.logWarnings) {
          console.warn(`[aeSnapshotEngine] ${unsupportedReason}`);
        }
        return;
      }

      const val = interpolateKeyframes(keyframes, safeT);

      if (kind === 'scale') {
        const arr = Array.isArray(val) ? val : [val, val];
        const rawX = Number(arr[0] ?? 100);
        const rawY = Number(arr[1] ?? rawX);
        // Support AE percentage scale (e.g. 100 = 1.0x, 128 = 1.28x) and multiplier scale (1.28)
        const sx = Math.abs(rawX) > 3.5 ? rawX / 100 : rawX;
        const sy = Math.abs(rawY) > 3.5 ? rawY / 100 : rawY;
        scaleX *= Math.max(0.05, sx);
        scaleY *= Math.max(0.05, sy);
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Scale',
          valueAtPeak: Array.isArray(val) ? val : Number(sx.toFixed(3)),
        });
      } else if (kind === 'position') {
        const arr = Array.isArray(val) ? val : [val, 0];
        const compW = snapshot.compSize?.width || width;
        const compH = snapshot.compSize?.height || height;
        const originPxX = origin[0] <= 2 ? origin[0] * compW : origin[0];
        const originPxY = origin[1] <= 2 ? origin[1] * compH : origin[1];
        // If AE comp position is near comp center/origin (e.g. [540, 540] or [960, 540]), convert to offset delta
        const rawX = Number(arr[0] ?? 0);
        const rawY = Number(arr[1] ?? 0);
        const isCompSpace =
          snapshot.compSize !== undefined ||
          (Math.abs(rawX) > 220 && Math.abs(originPxX) > 50);
        const dx = isCompSpace ? rawX - originPxX : rawX;
        const dy = isCompSpace ? rawY - originPxY : rawY;
        x += dx * (width / Math.max(1, compW));
        y += dy * (height / Math.max(1, compH));
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Position',
          valueAtPeak: [Number(dx.toFixed(2)), Number(dy.toFixed(2))],
        });
      } else if (kind === 'rotation') {
        const deg = toScalar(val);
        rotationDeg += deg;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Rotation',
          valueAtPeak: Number(deg.toFixed(2)),
        });
      } else if (kind === 'opacity') {
        const rawOp = toScalar(val);
        const normOp = rawOp > 1.05 ? rawOp / 100 : rawOp;
        opacity *= Math.max(0, Math.min(1, normOp));
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Opacity',
          valueAtPeak: Number(Math.max(0, Math.min(1, normOp)).toFixed(3)),
        });
      } else if (kind === 'reverse') {
        const revVal = toScalar(val);
        const active = revVal >= 0.5;
        if (active) reverseActive = true;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Reverse',
          valueAtPeak: active,
        });
      } else if (kind === 'blur') {
        const b = Math.max(0, toScalar(val));
        blurAmount += b;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Blur',
          valueAtPeak: Number(b.toFixed(2)),
        });
      } else if (kind === 'flash') {
        const fl = Math.max(0, toScalar(val));
        flashExposure += fl;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Flash/Exposure',
          valueAtPeak: Number(fl.toFixed(3)),
        });
      } else if (kind === 'chroma') {
        const ch = Math.max(0, toScalar(val));
        chromaShiftPx += ch;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Warp Chroma',
          valueAtPeak: Number(ch.toFixed(2)),
        });
      } else if (kind === 'glow') {
        const gl = Math.max(0, toScalar(val));
        glowIntensity += gl;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Deep Glow',
          valueAtPeak: Number(gl.toFixed(3)),
        });
      } else if (kind === 'optics') {
        const fov = Math.max(0, Math.min(180, toScalar(val)));
        opticsFov += fov;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Optics Compensation',
          valueAtPeak: Number(fov.toFixed(2)),
        });
      } else if (kind === 'motion_tile') {
        motionTile = true;
        appliedEffects.push({
          effectName,
          matchName,
          property: propertyName || 'Motion Tile',
          valueAtPeak: true,
        });
      }
    };

    for (const eff of snapshot.effects) {
      if (eff.enabled === false) continue;
      if (Array.isArray(eff.properties) && eff.properties.length > 0) {
        for (const prop of eff.properties) {
          applyTrack(eff.name, prop.matchName || eff.matchName, prop.name, prop.keyframes);
        }
      }
      if (Array.isArray(eff.keyframes) && eff.keyframes.length > 0) {
        applyTrack(eff.name, eff.matchName, eff.propertyName, eff.keyframes);
      }
      if (
        (!eff.properties || eff.properties.length === 0) &&
        (!eff.keyframes || eff.keyframes.length === 0) &&
        !resolveSupportedPropertyKind(eff.matchName, eff.name, eff.propertyName)
      ) {
        const unsupportedReason = `Unsupported AE effect "${eff.name}" (matchName: "${eff.matchName}") — skipped cleanly.`;
        warnings.push({
          effectName: eff.name,
          matchName: eff.matchName,
          propertyName: eff.propertyName,
          unsupportedReason,
        });
      }
    }
  }

  // Apply optional transition envelope ONLY if transitions are explicitly enabled
  const tp = options?.transitionProgress;
  if (
    !options?.disableTransitions &&
    typeof tp === 'number' &&
    tp >= 0 &&
    tp <= 1 &&
    options?.transitionEffect
  ) {
    const pulse = Math.sin(Math.PI * tp);
    const decay = Math.exp(-3.4 * tp);
    const fx = options.transitionEffect;

    if (fx === 'zoom_whip_in' || fx === 'zoom_punch') {
      scaleX *= 1 + 0.22 * pulse;
      scaleY *= 1 + 0.22 * pulse;
      blurAmount += 1.8 * pulse;
      flashExposure += 0.24 * decay;
    } else if (fx === 'zoom_whip_out') {
      scaleX *= 1 + 0.26 * decay;
      scaleY *= 1 + 0.26 * decay;
      blurAmount += 1.5 * decay;
    } else if (fx === 'warp_chroma' || fx === 'rgb_glitch') {
      scaleX *= 1 + 0.16 * pulse;
      scaleY *= 1 + 0.16 * pulse;
      chromaShiftPx += 10 * pulse;
      flashExposure += 0.18 * decay;
    } else if (fx === 'shake_warp' || fx === 'camera_shake') {
      x += Math.sin(tp * Math.PI * 5) * 18 * decay;
      y += Math.cos(tp * Math.PI * 4) * 14 * decay;
      rotationDeg += Math.sin(tp * Math.PI * 3) * 2.2 * decay;
      chromaShiftPx += 6 * decay;
    } else if (fx === 'whip_pan') {
      x += (1 - tp) * 55 * (tp < 0.5 ? 1 : -1);
      blurAmount += 2.6 * pulse;
      scaleX *= 1 + 0.12 * pulse;
      scaleY *= 1 + 0.12 * pulse;
    } else if (fx === 'flash_impact' || fx === 'deep_glow_hit') {
      flashExposure += 0.42 * decay;
      glowIntensity += 0.65 * pulse;
      scaleX *= 1 + 0.12 * decay;
      scaleY *= 1 + 0.12 * decay;
    } else if (fx === 'smooth_dissolve') {
      opacity *= Math.min(1, 0.35 + 0.65 * tp);
    }
  }

  // Boomerang reverses second half of clip window
  if (options?.reverseDirection === 'boomerang') {
    const mid = (clipStart + clipEnd) * 0.5;
    if (safeT >= mid) reverseActive = true;
  }

  // Reverse frame sampling inside clip window
  let sampledVideoTimeSec = safeT;
  if (reverseActive) {
    const span = Math.max(0.1, clipEnd - clipStart);
    const local = Math.max(0, Math.min(span, safeT - clipStart));
    sampledVideoTimeSec = Number(Math.max(clipStart, clipEnd - local).toFixed(4));
  }

  const avgScale = Number(((scaleX + scaleY) * 0.5).toFixed(4));

  return {
    timeSec: Number(safeT.toFixed(4)),
    scale: avgScale,
    scaleX: Number(scaleX.toFixed(4)),
    scaleY: Number(scaleY.toFixed(4)),
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    rotationDeg: Number(rotationDeg.toFixed(3)),
    opacity: Number(Math.max(0, Math.min(1, opacity)).toFixed(4)),
    reverseActive,
    reverseWindow: reverseActive
      ? { startSec: Number(clipStart.toFixed(3)), endSec: Number(clipEnd.toFixed(3)) }
      : undefined,
    sampledVideoTimeSec,
    blurAmount: Number(blurAmount.toFixed(2)),
    flashExposure: Number(Math.min(1, flashExposure).toFixed(3)),
    chromaShiftPx: Number(chromaShiftPx.toFixed(2)),
    glowIntensity: Number(Math.min(1.5, glowIntensity).toFixed(3)),
    opticsFov: opticsFov > 0 ? Number(opticsFov.toFixed(2)) : undefined,
    motionTile:
      motionTile ||
      scaleX < 0.99 ||
      scaleY < 0.99 ||
      Math.abs(x) > 1 ||
      Math.abs(y) > 1 ||
      Math.abs(rotationDeg) > 0.1,
    origin,
    appliedEffects,
    warnings,
  };
}

export interface DetectedShotInput {
  clipType: string;
  peakTime: number;
  description?: string;
  speedMultiplier?: number;
  effect?: AiFootballEffectType;
  reverseDirection?: AiReverseDirection;
  transitionType?: string;
}

/**
 * Synchronizes detected football shot clips (`peakTime`) to measured song `beatTimes`:
 * - Clamps cut window to [max(0, peakTime - 0.7), min(videoDurationSec, peakTime + 1.8)]
 * - Selects `nearestBeat` in `beatTimes` closest to `peakTime`
 * - Aligns transition / preset peak timing to `nearestBeat`
 * - Activates fast transition (0.2s to 0.3s) at `nearestBeat`.
 */
export function syncClipsToAudioBeats(params: {
  detectedShots: DetectedShotInput[];
  beatTimes: number[];
  videoDurationSec: number;
  transitionDurationSec?: number;
  appliedPreset?: string;
}): SyncedBeatClip[] {
  const safeVideoDur = Math.max(0.5, Number(params.videoDurationSec) || 10);
  const rawTransDur = Number(params.transitionDurationSec ?? 0.25);
  const transitionDurationSec = Number(
    Math.max(0.2, Math.min(0.3, Number.isFinite(rawTransDur) ? rawTransDur : 0.25)).toFixed(3),
  );

  const validBeats = (params.beatTimes || [])
    .map((b) => Number(b))
    .filter((b) => Number.isFinite(b) && b >= 0)
    .sort((a, b) => a - b);

  const defaultEffects: AiFootballEffectType[] = [
    'warp_chroma',
    'zoom_whip_in',
    'deep_glow_hit',
    'shake_warp',
    'zoom_whip_out',
  ];
  const defaultTransitions = ['hblur', 'squeezeh', 'fadewhite', 'diagtl', 'smoothleft'];

  return (params.detectedShots || []).map((shot, idx) => {
    const rawPeak = Number(shot.peakTime);
    const peakTime = Number(
      Math.max(0, Math.min(safeVideoDur, Number.isFinite(rawPeak) ? rawPeak : 0)).toFixed(3),
    );
    const start = Number(Math.max(0, peakTime - 0.7).toFixed(3));
    const end = Number(
      Math.max(
        Math.min(safeVideoDur, start + 0.35),
        Math.min(safeVideoDur, peakTime + 1.8),
      ).toFixed(3),
    );

    let nearestBeat = peakTime;
    if (validBeats.length > 0) {
      let bestDist = Infinity;
      for (const b of validBeats) {
        const d = Math.abs(b - peakTime);
        if (d < bestDist) {
          bestDist = d;
          nearestBeat = Number(b.toFixed(3));
        }
      }
    }

    const beatOffsetSec = Number((nearestBeat - peakTime).toFixed(3));
    const clipType = String(shot.clipType || 'shot').trim() || 'shot';
    const isPeakImpact =
      clipType === 'goal' || clipType === 'shot' || clipType === 'save';

    const effect: AiFootballEffectType =
      shot.effect || defaultEffects[idx % defaultEffects.length];
    const transitionType =
      shot.transitionType || defaultTransitions[idx % defaultTransitions.length];

    // Keep speed aligned so clip duration & transition peak match nearestBeat cleanly
    const rawSpeed = Number(shot.speedMultiplier);
    const speedMultiplier = Number(
      Math.max(
        0.45,
        Math.min(
          2.2,
          Number.isFinite(rawSpeed) && rawSpeed > 0
            ? rawSpeed
            : isPeakImpact
              ? 0.72
              : 1.15,
        ),
      ).toFixed(2),
    );

    const reverseDirection: AiReverseDirection =
      shot.reverseDirection ||
      (idx > 0 && idx % 4 === 1 && !isPeakImpact ? 'reverse' : 'forward');

    return {
      index: idx + 1,
      clipType,
      start,
      end,
      peakTime,
      nearestBeat,
      beatOffsetSec,
      transitionDurationSec,
      transitionType,
      speedMultiplier,
      reverseDirection,
      effect,
      appliedPreset: params.appliedPreset || 'pro_warp_reverse',
      description: shot.description,
    };
  });
}

/**
 * Genuine `ae-property-snapshot` preset definitions executed identically
 * by both live Canvas preview and single-pass FFmpeg export.
 */
export const AE_BUILTIN_SNAPSHOT_PRESETS: Record<AiEditStyle, AePropertySnapshot> = {
  viral_beat_montage: {
    format: 'ae-property-snapshot',
    name: 'Viral Beat Montage (Exposure Flash + Whip + Crisp Clarity)',
    presetId: 'viral_beat_montage',
    origin: [0.5, 0.5],
    durationSec: 2.5,
    effects: [
      {
        name: 'Crisp Impact Scale Punch',
        matchName: 'ADBE Scale',
        propertyName: 'Scale',
        keyframes: [
          { time: 0.0, value: [118, 118], interpolation: 'bezier', easeOut: [0.16, 1.0] },
          { time: 0.22, value: [100, 100], interpolation: 'bezier', easeIn: [0.22, 1.0] },
          { time: 0.7, value: [112, 112], interpolation: 'bezier' },
          { time: 1.05, value: [101, 101], interpolation: 'linear' },
          { time: 2.5, value: [100, 100], interpolation: 'linear' },
        ],
      },
      {
        name: 'Hit Exposure Flash',
        matchName: 'ADBE Exposure2',
        propertyName: 'Flash',
        keyframes: [
          { time: 0.0, value: 0.34, interpolation: 'bezier' },
          { time: 0.2, value: 0, interpolation: 'hold' },
          { time: 0.7, value: 0.26, interpolation: 'bezier' },
          { time: 0.92, value: 0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Whip Motion Blur',
        matchName: 'ADBE Gaussian Blur 2',
        propertyName: 'Blur',
        keyframes: [
          { time: 0.0, value: 2.4, interpolation: 'bezier' },
          { time: 0.18, value: 0, interpolation: 'hold' },
          { time: 0.68, value: 1.8, interpolation: 'bezier' },
          { time: 0.85, value: 0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Clean Highlight Glow',
        matchName: 'ADBE Glo2',
        propertyName: 'Glow Intensity',
        keyframes: [
          { time: 0.0, value: 0.55, interpolation: 'bezier' },
          { time: 0.28, value: 0.14, interpolation: 'linear' },
          { time: 0.7, value: 0.48, interpolation: 'bezier' },
          { time: 1.2, value: 0.12, interpolation: 'linear' },
        ],
      },
      {
        name: 'Micro Drift Position',
        matchName: 'ADBE Position',
        propertyName: 'Position',
        keyframes: [
          { time: 0.0, value: [-10, 4], interpolation: 'bezier' },
          { time: 0.22, value: [0, 0], interpolation: 'bezier' },
          { time: 0.7, value: [9, -4], interpolation: 'bezier' },
          { time: 1.05, value: [0, 0], interpolation: 'linear' },
        ],
      },
    ],
  },
  pro_warp_reverse: {
    format: 'ae-property-snapshot',
    name: 'Pro Warp Chroma + Reverse Sync',
    presetId: 'pro_warp_reverse',
    origin: [0.5, 0.5],
    durationSec: 2.5,
    effects: [
      {
        name: 'Transform Scale Whip',
        matchName: 'ADBE Scale',
        propertyName: 'Scale',
        keyframes: [
          { time: 0.0, value: [124, 124], interpolation: 'bezier', easeOut: [0.14, 1.0] },
          { time: 0.28, value: [100, 100], interpolation: 'bezier', easeIn: [0.22, 1.0] },
          { time: 0.55, value: [106, 106], interpolation: 'bezier', easeOut: [0.45, 0.05] },
          { time: 0.72, value: [132, 132], interpolation: 'bezier', easeIn: [0.16, 1.0] },
          { time: 1.25, value: [103, 103], interpolation: 'linear' },
          { time: 2.5, value: [100, 100], interpolation: 'linear' },
        ],
      },
      {
        name: 'Warp Chroma Optical Shift',
        matchName: 'Warp Chroma',
        propertyName: 'Chroma Shift',
        keyframes: [
          { time: 0.0, value: 9, interpolation: 'bezier' },
          { time: 0.24, value: 0, interpolation: 'hold' },
          { time: 0.66, value: 10, interpolation: 'bezier' },
          { time: 0.92, value: 0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Whip Camera Position',
        matchName: 'ADBE Position',
        propertyName: 'Position',
        keyframes: [
          { time: 0.0, value: [14, -10], interpolation: 'bezier' },
          { time: 0.22, value: [0, 0], interpolation: 'bezier' },
          { time: 0.68, value: [-16, 9], interpolation: 'bezier' },
          { time: 0.86, value: [9, -6], interpolation: 'linear' },
          { time: 1.35, value: [0, 0], interpolation: 'linear' },
        ],
      },
      {
        name: 'Impact Rotation Tilt',
        matchName: 'ADBE Rotate Z',
        propertyName: 'Rotation',
        keyframes: [
          { time: 0.0, value: -2.2, interpolation: 'bezier' },
          { time: 0.24, value: 0, interpolation: 'bezier' },
          { time: 0.7, value: 2.8, interpolation: 'bezier' },
          { time: 1.2, value: 0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Beat Flash Exposure',
        matchName: 'ADBE Exposure2',
        propertyName: 'Flash',
        keyframes: [
          { time: 0.0, value: 0.28, interpolation: 'bezier' },
          { time: 0.2, value: 0, interpolation: 'hold' },
          { time: 0.7, value: 0.32, interpolation: 'bezier' },
          { time: 0.92, value: 0.0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Cut Opacity Lock',
        matchName: 'ADBE Opacity',
        propertyName: 'Opacity',
        keyframes: [
          { time: 0.0, value: 100, interpolation: 'linear' },
          { time: 2.5, value: 100, interpolation: 'hold' },
        ],
      },
    ],
  },
  after_effects_sync: {
    format: 'ae-property-snapshot',
    name: 'After Effects Beat-Sync Bloom',
    presetId: 'after_effects_sync',
    origin: [0.5, 0.5],
    durationSec: 2.5,
    effects: [
      {
        name: 'Zoom Pulse Scale',
        matchName: 'ADBE Scale',
        propertyName: 'Scale',
        keyframes: [
          { time: 0.0, value: [100, 100], interpolation: 'bezier' },
          { time: 0.7, value: [126, 126], interpolation: 'bezier' },
          { time: 1.35, value: [104, 104], interpolation: 'linear' },
          { time: 2.5, value: [100, 100], interpolation: 'hold' },
        ],
      },
      {
        name: 'Deep Glow Hit',
        matchName: 'ADBE Glo2',
        propertyName: 'Glow Intensity',
        keyframes: [
          { time: 0.0, value: 0.05, interpolation: 'linear' },
          { time: 0.7, value: 0.85, interpolation: 'bezier' },
          { time: 1.25, value: 0.12, interpolation: 'linear' },
        ],
      },
      {
        name: 'Micro Tilt Rotation',
        matchName: 'ADBE Rotate Z',
        propertyName: 'Rotation',
        keyframes: [
          { time: 0.0, value: 0, interpolation: 'linear' },
          { time: 0.7, value: -2.2, interpolation: 'bezier' },
          { time: 1.3, value: 0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Flash Impact',
        matchName: 'ADBE Exposure2',
        propertyName: 'Flash',
        keyframes: [
          { time: 0.0, value: 0, interpolation: 'hold' },
          { time: 0.7, value: 0.3, interpolation: 'bezier' },
          { time: 0.95, value: 0, interpolation: 'linear' },
        ],
      },
    ],
  },
  twixtor_velocity: {
    format: 'ae-property-snapshot',
    name: 'Twixtor Velocity Curve + Reverse',
    presetId: 'twixtor_velocity',
    origin: [0.5, 0.5],
    durationSec: 2.5,
    effects: [
      {
        name: 'Velocity Zoom Ramp',
        matchName: 'ADBE Scale',
        propertyName: 'Scale',
        keyframes: [
          { time: 0.0, value: [102, 102], interpolation: 'bezier' },
          { time: 0.7, value: [130, 130], interpolation: 'bezier' },
          { time: 1.8, value: [108, 108], interpolation: 'bezier' },
          { time: 2.5, value: [100, 100], interpolation: 'linear' },
        ],
      },
      {
        name: 'Motion Blur Sweep',
        matchName: 'ADBE Gaussian Blur 2',
        propertyName: 'Blur',
        keyframes: [
          { time: 0.0, value: 0, interpolation: 'hold' },
          { time: 0.62, value: 2.4, interpolation: 'bezier' },
          { time: 0.95, value: 0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Pre-Drop Reverse Gate',
        matchName: 'ADBE Time Remapping',
        propertyName: 'Reverse',
        keyframes: [
          { time: 0.0, value: 0, interpolation: 'hold' },
          { time: 0.45, value: 1, interpolation: 'hold' },
          { time: 0.72, value: 0, interpolation: 'hold' },
        ],
      },
    ],
  },
  aggressive_phonk: {
    format: 'ae-property-snapshot',
    name: 'Aggressive Phonk Shake & Chroma',
    presetId: 'aggressive_phonk',
    origin: [0.5, 0.5],
    durationSec: 2.5,
    effects: [
      {
        name: 'Hard Punch Scale',
        matchName: 'ADBE Scale',
        propertyName: 'Scale',
        keyframes: [
          { time: 0.0, value: [104, 104], interpolation: 'linear' },
          { time: 0.7, value: [138, 138], interpolation: 'bezier' },
          { time: 1.0, value: [110, 110], interpolation: 'linear' },
          { time: 2.5, value: [102, 102], interpolation: 'hold' },
        ],
      },
      {
        name: 'Phonk Impact Shake Position',
        matchName: 'ADBE Position',
        propertyName: 'Position',
        keyframes: [
          { time: 0.0, value: [0, 0], interpolation: 'hold' },
          { time: 0.68, value: [24, -18], interpolation: 'linear' },
          { time: 0.76, value: [-22, 16], interpolation: 'linear' },
          { time: 0.86, value: [12, -8], interpolation: 'linear' },
          { time: 1.05, value: [0, 0], interpolation: 'bezier' },
        ],
      },
      {
        name: 'Aggressive Warp Chroma',
        matchName: 'Warp Chroma',
        propertyName: 'Chroma Shift',
        keyframes: [
          { time: 0.0, value: 2, interpolation: 'linear' },
          { time: 0.7, value: 18, interpolation: 'bezier' },
          { time: 1.15, value: 0, interpolation: 'linear' },
        ],
      },
      {
        name: 'Strobe Flash Hit',
        matchName: 'ADBE Exposure2',
        propertyName: 'Flash',
        keyframes: [
          { time: 0.0, value: 0, interpolation: 'hold' },
          { time: 0.7, value: 0.45, interpolation: 'bezier' },
          { time: 0.92, value: 0, interpolation: 'linear' },
        ],
      },
    ],
  },
};

export const SAMPLE_AE_SNAPSHOT_JSON: AePropertySnapshot & {
  effects: Array<AeSnapshotEffect>;
} = {
  format: 'ae-property-snapshot',
  name: 'Pro Football Beat-Drop Snapshot (Scale + Shake + Rotation + Reverse)',
  presetId: 'sample_pro_snapshot',
  origin: [0.5, 0.5],
  durationSec: 2.5,
  effects: [
    {
      name: 'Beat Whip Scale',
      matchName: 'ADBE Scale',
      propertyName: 'Scale',
      keyframes: [
        { time: 0.0, value: [100, 100], interpolation: 'bezier', easeOut: [0.22, 0.9] },
        { time: 0.7, value: [132, 132], interpolation: 'bezier', easeIn: [0.18, 1.0] },
        { time: 1.4, value: [106, 106], interpolation: 'linear' },
        { time: 2.5, value: [100, 100], interpolation: 'hold' },
      ],
    },
    {
      name: 'Impact Camera Position',
      matchName: 'ADBE Position',
      propertyName: 'Position',
      keyframes: [
        { time: 0.0, value: [0, 0], interpolation: 'linear' },
        { time: 0.7, value: [-20, 14], interpolation: 'bezier' },
        { time: 0.92, value: [14, -10], interpolation: 'linear' },
        { time: 1.5, value: [0, 0], interpolation: 'linear' },
      ],
    },
    {
      name: 'Dynamic Tilt Rotation',
      matchName: 'ADBE Rotate Z',
      propertyName: 'Rotation',
      keyframes: [
        { time: 0.0, value: 0, interpolation: 'linear' },
        { time: 0.7, value: 3.4, interpolation: 'bezier' },
        { time: 1.3, value: -1.0, interpolation: 'linear' },
        { time: 2.0, value: 0, interpolation: 'hold' },
      ],
    },
    {
      name: 'Flash Opacity Pulse',
      matchName: 'ADBE Opacity',
      propertyName: 'Opacity',
      keyframes: [
        { time: 0.0, value: 92, interpolation: 'linear' },
        { time: 0.7, value: 100, interpolation: 'hold' },
        { time: 2.5, value: 100, interpolation: 'hold' },
      ],
    },
    {
      name: 'Warp Chroma Lens Split',
      matchName: 'Warp Chroma',
      propertyName: 'Chroma Shift',
      keyframes: [
        { time: 0.0, value: 0, interpolation: 'hold' },
        { time: 0.7, value: 15, interpolation: 'bezier' },
        { time: 1.2, value: 0, interpolation: 'linear' },
      ],
    },
    {
      name: 'Beat Flash Exposure',
      matchName: 'ADBE Exposure2',
      propertyName: 'Flash',
      keyframes: [
        { time: 0.0, value: 0, interpolation: 'hold' },
        { time: 0.7, value: 0.38, interpolation: 'bezier' },
        { time: 1.0, value: 0, interpolation: 'linear' },
      ],
    },
    {
      name: 'Custom CC Particle World III (Unsupported Test)',
      matchName: 'CC Particle World III',
      propertyName: 'Particle Depth Field',
      keyframes: [
        { time: 0.0, value: 0, interpolation: 'linear' },
        { time: 0.7, value: 50, interpolation: 'linear' },
      ],
    },
  ],
};
