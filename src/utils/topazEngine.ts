import type {
  TopazCodec,
  TopazImportedFileInfo,
  TopazInterpolationModel,
  TopazModelId,
  TopazResolutionPreset,
  TopazSettingsConfig,
} from '../types/studio';

export interface TopazModelDescriptor {
  id: TopazModelId;
  name: string;
  badge: string;
  summary: string;
}

export const TOPAZ_MODELS: TopazModelDescriptor[] = [
  {
    id: 'prob-4',
    name: 'Proteus v4',
    badge: 'Manual Fine-Tune',
    summary: 'Full manual control over Compression, Detail, Sharpen, Noise, Deblur & Dehalo.',
  },
  {
    id: 'ahq-12',
    name: 'Artemis HQ v12',
    badge: 'High Quality',
    summary: 'Clean sharpening & detail recovery for already-decent 1080p/720p footage.',
  },
  {
    id: 'amq-13',
    name: 'Artemis MQ v13',
    badge: 'Medium Quality',
    summary: 'Balanced de-compression & edge clarity for compressed social/broadcast clips.',
  },
  {
    id: 'alq-13',
    name: 'Artemis LQ v13',
    badge: 'Low Quality',
    summary: 'Aggressive block/artifact cleanup + restoration for heavily compressed videos.',
  },
  {
    id: 'iris-3',
    name: 'Iris v3',
    badge: 'Face & Low-Res',
    summary: 'Restores low-resolution clarity and natural facial micro-detail without harsh ringing.',
  },
  {
    id: 'nyx-3',
    name: 'Nyx v3',
    badge: 'High-ISO Denoise',
    summary: 'Temporal multi-frame noise removal for dark, grainy, or high-ISO clips.',
  },
  {
    id: 'ghq-5',
    name: 'Gaia HQ v5',
    badge: '4K Cinema Scale',
    summary: 'Spline36 precision upscaling preserving natural texture and clean film edges.',
  },
  {
    id: 'rhea-1',
    name: 'Rhea 4×',
    badge: 'Ultra Detail',
    summary: 'High-density micro-texture reconstruction for crisp 4K masters.',
  },
];

export const DEFAULT_TOPAZ_SETTINGS: TopazSettingsConfig = {
  presetName: 'Proteus v4 · Balanced Pro Master',
  model: 'prob-4',
  resolutionPreset: '2k_qhd',
  revertCompression: 35,
  recoverDetail: 48,
  sharpen: 58,
  reduceNoise: 24,
  dehalo: 18,
  antiAliasDeblur: 22,
  recoverOriginalDetail: 15,
  targetFps: 0,
  interpolationModel: 'none',
  stabilizeEnabled: false,
  stabilizeStrength: 35,
  grainEnabled: false,
  grainAmount: 2,
  grainSize: 2,
  codec: 'h264',
  crf: 16,
  faceRecoveryEnabled: true,
  faceRecoveryStrength: 80,
};

export const TOPAZ_BUILTIN_PRESETS: Array<{
  id: string;
  label: string;
  description: string;
  settings: TopazSettingsConfig;
}> = [
  {
    id: 'proteus_4k_pro',
    label: 'Proteus v4 · 4K Crisp',
    description: 'Removes TikTok/WhatsApp compression blocks + 4K sharp edges',
    settings: {
      ...DEFAULT_TOPAZ_SETTINGS,
      presetName: 'Proteus v4 · 4K Crisp',
      model: 'prob-4',
      resolutionPreset: '4k_uhd',
      revertCompression: 45,
      recoverDetail: 55,
      sharpen: 66,
      reduceNoise: 28,
      dehalo: 22,
      antiAliasDeblur: 28,
      recoverOriginalDetail: 18,
      faceRecoveryEnabled: true,
      faceRecoveryStrength: 80,
    },
  },
  {
    id: 'artemis_hq_clean',
    label: 'Artemis HQ · Clean 2K',
    description: 'Clean upscale preserving natural film texture',
    settings: {
      ...DEFAULT_TOPAZ_SETTINGS,
      presetName: 'Artemis HQ · Clean 2K',
      model: 'ahq-12',
      resolutionPreset: '2k_qhd',
      revertCompression: 20,
      recoverDetail: 52,
      sharpen: 54,
      reduceNoise: 16,
      dehalo: 25,
      antiAliasDeblur: 18,
      recoverOriginalDetail: 25,
      faceRecoveryEnabled: true,
      faceRecoveryStrength: 75,
    },
  },
  {
    id: 'iris_lowres_rescue',
    label: 'Iris v3 · Low-Res Rescue',
    description: 'Heavy compression fix + neural AI face redrawing for blurry faces',
    settings: {
      ...DEFAULT_TOPAZ_SETTINGS,
      presetName: 'Iris v3 · Low-Res Rescue',
      model: 'iris-3',
      resolutionPreset: '2x',
      revertCompression: 68,
      recoverDetail: 62,
      sharpen: 52,
      reduceNoise: 42,
      dehalo: 35,
      antiAliasDeblur: 46,
      recoverOriginalDetail: 12,
      faceRecoveryEnabled: true,
      faceRecoveryStrength: 88,
    },
  },
  {
    id: 'nyx_night_denoise',
    label: 'Nyx v3 · Night Denoise',
    description: 'Temporal noise cleanup + natural grain',
    settings: {
      ...DEFAULT_TOPAZ_SETTINGS,
      presetName: 'Nyx v3 · Night Denoise',
      model: 'nyx-3',
      resolutionPreset: 'original',
      revertCompression: 30,
      recoverDetail: 38,
      sharpen: 40,
      reduceNoise: 72,
      dehalo: 20,
      antiAliasDeblur: 14,
      recoverOriginalDetail: 20,
      grainEnabled: true,
      grainAmount: 2,
      grainSize: 2,
      faceRecoveryEnabled: true,
      faceRecoveryStrength: 75,
    },
  },
  {
    id: 'apollo_60fps_sports',
    label: 'Apollo 60fps · Sports Smooth',
    description: '60fps motion interpolation + crisp sports edges',
    settings: {
      ...DEFAULT_TOPAZ_SETTINGS,
      presetName: 'Apollo 60fps · Sports Smooth',
      model: 'prob-4',
      resolutionPreset: '1080p',
      revertCompression: 36,
      recoverDetail: 50,
      sharpen: 64,
      reduceNoise: 22,
      dehalo: 20,
      antiAliasDeblur: 24,
      recoverOriginalDetail: 14,
      targetFps: 60,
      interpolationModel: 'apo-8',
      faceRecoveryEnabled: true,
      faceRecoveryStrength: 80,
    },
  },
];

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function roundEven(n: number): number {
  const r = Math.max(2, Math.round(n));
  return r % 2 === 0 ? r : r + 1;
}

export function normalizeTopazModelId(raw: unknown): TopazModelId | null {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('prob') || s.includes('proteus')) return 'prob-4';
  if (s.includes('ahq') || (s.includes('artemis') && s.includes('hq'))) return 'ahq-12';
  if (s.includes('amq') || (s.includes('artemis') && s.includes('mq'))) return 'amq-13';
  if (s.includes('alq') || (s.includes('artemis') && s.includes('lq'))) return 'alq-13';
  if (s.includes('artemis')) return 'ahq-12';
  if (s.includes('iris')) return 'iris-3';
  if (s.includes('nyx')) return 'nyx-3';
  if (s.includes('ghq') || s.includes('gaia')) return 'ghq-5';
  if (s.includes('rhea')) return 'rhea-1';
  return null;
}

export function normalizeInterpolationModel(raw: unknown): TopazInterpolationModel {
  const s = String(raw || '').trim().toLowerCase();
  if (s.includes('apo') || s.includes('apollo')) return 'apo-8';
  if (s.includes('chf') || s.includes('fast')) return 'chf-3';
  if (s.includes('chr') || s.includes('chronos')) return 'chr-2';
  return 'none';
}

export function sanitizeTopazSettings(raw: Partial<TopazSettingsConfig> | null | undefined): TopazSettingsConfig {
  const src = raw || {};
  const model = normalizeTopazModelId(src.model) ?? DEFAULT_TOPAZ_SETTINGS.model;
  const resRaw = String(src.resolutionPreset || '');
  const resolutionPreset: TopazResolutionPreset =
    resRaw === 'original' ||
    resRaw === '1080p' ||
    resRaw === '2k_qhd' ||
    resRaw === '4k_uhd' ||
    resRaw === '2x'
      ? resRaw
      : DEFAULT_TOPAZ_SETTINGS.resolutionPreset;

  const targetFpsRaw = Number(src.targetFps);
  const targetFps: 0 | 30 | 60 =
    targetFpsRaw === 60 ? 60 : targetFpsRaw === 30 ? 30 : 0;

  let interpolationModel = normalizeInterpolationModel(src.interpolationModel);
  if (targetFps > 0 && interpolationModel === 'none') {
    interpolationModel = 'apo-8';
  }
  if (targetFps === 0) {
    interpolationModel = 'none';
  }

  const codec: TopazCodec = src.codec === 'h265' ? 'h265' : 'h264';

  return {
    presetName: String(src.presetName || DEFAULT_TOPAZ_SETTINGS.presetName)
      .trim()
      .slice(0, 80) || DEFAULT_TOPAZ_SETTINGS.presetName,
    model,
    resolutionPreset,
    revertCompression: clampInt(src.revertCompression, 0, 100, DEFAULT_TOPAZ_SETTINGS.revertCompression),
    recoverDetail: clampInt(src.recoverDetail, 0, 100, DEFAULT_TOPAZ_SETTINGS.recoverDetail),
    sharpen: clampInt(src.sharpen, 0, 100, DEFAULT_TOPAZ_SETTINGS.sharpen),
    reduceNoise: clampInt(src.reduceNoise, 0, 100, DEFAULT_TOPAZ_SETTINGS.reduceNoise),
    dehalo: clampInt(src.dehalo, 0, 100, DEFAULT_TOPAZ_SETTINGS.dehalo),
    antiAliasDeblur: clampInt(src.antiAliasDeblur, 0, 100, DEFAULT_TOPAZ_SETTINGS.antiAliasDeblur),
    recoverOriginalDetail: clampInt(
      src.recoverOriginalDetail,
      0,
      100,
      DEFAULT_TOPAZ_SETTINGS.recoverOriginalDetail,
    ),
    targetFps,
    interpolationModel,
    stabilizeEnabled: Boolean(src.stabilizeEnabled),
    stabilizeStrength: clampInt(src.stabilizeStrength, 5, 100, DEFAULT_TOPAZ_SETTINGS.stabilizeStrength),
    grainEnabled: Boolean(src.grainEnabled),
    grainAmount: clampInt(src.grainAmount, 0, 10, DEFAULT_TOPAZ_SETTINGS.grainAmount),
    grainSize: clampInt(src.grainSize, 1, 5, DEFAULT_TOPAZ_SETTINGS.grainSize),
    codec,
    crf: clampInt(src.crf, 12, 24, DEFAULT_TOPAZ_SETTINGS.crf),
    faceRecoveryEnabled:
      src.faceRecoveryEnabled === undefined
        ? DEFAULT_TOPAZ_SETTINGS.faceRecoveryEnabled
        : Boolean(src.faceRecoveryEnabled),
    faceRecoveryStrength: clampInt(
      src.faceRecoveryStrength,
      0,
      100,
      DEFAULT_TOPAZ_SETTINGS.faceRecoveryStrength,
    ),
  };
}

function normalizePercentNumber(raw: unknown, preferUnitScale: boolean): number | undefined {
  const num = Number(raw);
  if (!Number.isFinite(num)) return undefined;
  if (preferUnitScale && num >= 0 && num <= 1) {
    return Math.round(num * 100);
  }
  if (!preferUnitScale && num > 0 && num < 1) {
    return Math.round(num * 100);
  }
  if (num < 0) {
    // Topaz relative sliders can be -100..100; shift gently above 0
    return Math.max(0, Math.round(50 + num * 0.5));
  }
  return Math.max(0, Math.min(100, Math.round(num)));
}

function inferResolutionPreset(rawScale: unknown, rawWidth: unknown, rawHeight: unknown): TopazResolutionPreset | undefined {
  const w = Number(rawWidth);
  const h = Number(rawHeight);
  const longSide = Math.max(Number.isFinite(w) ? w : 0, Number.isFinite(h) ? h : 0);
  if (longSide >= 3600) return '4k_uhd';
  if (longSide >= 2400) return '2k_qhd';
  if (longSide >= 1800) return '1080p';

  const s = String(rawScale || '').trim().toLowerCase();
  if (s === '4k' || s === '4k_uhd' || s === '3840x2160') return '4k_uhd';
  if (s === '2k' || s === '2k_qhd' || s === '2560x1440') return '2k_qhd';
  if (s === '1080p' || s === 'fhd' || s === '1920x1080') return '1080p';
  if (s === 'original' || s === '1' || s === '1x') return 'original';
  if (s === '2' || s === '2x') return '2x';
  if (s === '4' || s === '4x') return '4k_uhd';
  return undefined;
}

/**
 * Parses real Topaz Video AI preset files (.json, .tzpreset, .topaz),
 * Topaz CLI / FFmpeg filter commands (tvai_up=..., tvai_fi=..., tvai_stb=...),
 * or INI/key=value Topaz settings files.
 */
export function parseTopazPresetFile(
  fileName: string,
  rawContent: string,
): {
  settings: TopazSettingsConfig;
  info: TopazImportedFileInfo;
} {
  const trimmed = String(rawContent || '').trim();
  if (!trimmed) {
    throw new Error('Topaz preset file is empty.');
  }
  if (/^\s*<!doctype\s+html/i.test(trimmed) || /^\s*<html/i.test(trimmed)) {
    throw new Error('This file is an HTML webpage, not a Topaz preset file.');
  }

  const baseName = fileName.replace(/\.[^.]+$/, '') || 'Imported Topaz Preset';
  const appliedFields: string[] = [];
  const notes: string[] = [];
  const draft: Partial<TopazSettingsConfig> = {
    presetName: baseName,
  };
  let detectedModelRaw: string | undefined;

  const applyParamPair = (
    keyRaw: string,
    valRaw: unknown,
    preferUnitScale: boolean,
  ) => {
    const key = keyRaw.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (key === 'model' || key === 'tvaimodel' || key === 'enhancementmodel') {
      const m = normalizeTopazModelId(valRaw);
      if (m) {
        draft.model = m;
        detectedModelRaw = String(valRaw);
        appliedFields.push(`Model=${m}`);
      }
      return;
    }
    if (key === 'compression' || key === 'revertcompression' || key === 'fixcompression') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.revertCompression = v;
        appliedFields.push(`Fix Compression=${v}%`);
      }
      return;
    }
    if (key === 'details' || key === 'detail' || key === 'recoverdetail' || key === 'improvedetail') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.recoverDetail = v;
        appliedFields.push(`Improve Detail=${v}%`);
      }
      return;
    }
    if (key === 'sharpen' || key === 'sharpness' || key === 'sharpening') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.sharpen = v;
        appliedFields.push(`Sharpen=${v}%`);
      }
      return;
    }
    if (key === 'noise' || key === 'reducenoise' || key === 'denoise') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.reduceNoise = v;
        appliedFields.push(`Reduce Noise=${v}%`);
      }
      return;
    }
    if (key === 'halo' || key === 'dehalo') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.dehalo = v;
        appliedFields.push(`Dehalo=${v}%`);
      }
      return;
    }
    if (key === 'blur' || key === 'deblur' || key === 'antialiasdeblur' || key === 'preblur') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.antiAliasDeblur = v;
        appliedFields.push(`Deblur=${v}%`);
      }
      return;
    }
    if (key === 'blend' || key === 'recoveroriginaldetail' || key === 'originaldetail') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.recoverOriginalDetail = v;
        appliedFields.push(`Recover Original Detail=${v}%`);
      }
      return;
    }
    if (key === 'scale' || key === 'resolutionpreset' || key === 'resolution') {
      const r = inferResolutionPreset(valRaw, undefined, undefined);
      if (r) {
        draft.resolutionPreset = r;
        appliedFields.push(`Resolution=${r}`);
      }
      return;
    }
    if (key === 'fps' || key === 'targetfps' || key === 'framerate') {
      const fpsNum = Math.round(Number(valRaw));
      if (fpsNum >= 50) {
        draft.targetFps = 60;
        appliedFields.push('Target FPS=60');
      } else if (fpsNum >= 28 && fpsNum < 50) {
        draft.targetFps = 30;
        appliedFields.push('Target FPS=30');
      }
      return;
    }
    if (key === 'interpolationmodel' || key === 'fimodel') {
      draft.interpolationModel = normalizeInterpolationModel(valRaw);
      appliedFields.push(`Interpolation=${draft.interpolationModel}`);
      return;
    }
    if (key === 'grain' || key === 'grainenabled' || key === 'addgrain') {
      draft.grainEnabled = Boolean(valRaw === true || String(valRaw).toLowerCase() === 'true' || Number(valRaw) > 0);
      appliedFields.push(`Film Grain=${draft.grainEnabled ? 'ON' : 'OFF'}`);
      return;
    }
    if (key === 'grainamount') {
      draft.grainEnabled = true;
      draft.grainAmount = clampInt(valRaw, 0, 10, 2);
      appliedFields.push(`Grain Amount=${draft.grainAmount}`);
      return;
    }
    if (key === 'grainsize') {
      draft.grainSize = clampInt(valRaw, 1, 5, 2);
      return;
    }
    if (key === 'stabilize' || key === 'stabilizeenabled' || key === 'stabilization') {
      draft.stabilizeEnabled = Boolean(valRaw === true || String(valRaw).toLowerCase() === 'true' || Number(valRaw) > 0);
      appliedFields.push(`Stabilization=${draft.stabilizeEnabled ? 'ON' : 'OFF'}`);
      return;
    }
    if (key === 'smoothness' || key === 'stabilizestrength') {
      draft.stabilizeEnabled = true;
      const n = Number(valRaw);
      draft.stabilizeStrength = n <= 12 ? clampInt(n * 8, 10, 100, 40) : clampInt(n, 5, 100, 40);
      appliedFields.push(`Stabilize Strength=${draft.stabilizeStrength}%`);
      return;
    }
    if (key === 'codec' || key === 'encoder') {
      const c = String(valRaw).toLowerCase();
      draft.codec = c.includes('265') || c.includes('hevc') ? 'h265' : 'h264';
      appliedFields.push(`Codec=${draft.codec.toUpperCase()}`);
      return;
    }
    if (key === 'crf') {
      draft.crf = clampInt(valRaw, 12, 24, 16);
      appliedFields.push(`CRF=${draft.crf}`);
      return;
    }
    if (key === 'facerecovery' || key === 'facerecoveryenabled' || key === 'faceenabled' || key === 'face') {
      const enabled = Boolean(
        valRaw === true ||
          String(valRaw).toLowerCase() === 'true' ||
          String(valRaw).toLowerCase() === 'on' ||
          Number(valRaw) > 0,
      );
      draft.faceRecoveryEnabled = enabled;
      if (typeof valRaw === 'number' && valRaw > 0 && valRaw <= 1) {
        draft.faceRecoveryStrength = Math.round(valRaw * 100);
      } else if (typeof valRaw === 'number' && valRaw > 1 && valRaw <= 100) {
        draft.faceRecoveryStrength = Math.round(valRaw);
      }
      appliedFields.push(`Face Recovery=${enabled ? 'ON' : 'OFF'}`);
      return;
    }
    if (key === 'facerecoverystrength' || key === 'facestrength') {
      const v = normalizePercentNumber(valRaw, preferUnitScale);
      if (v !== undefined) {
        draft.faceRecoveryStrength = v;
        if (v > 0 && draft.faceRecoveryEnabled === undefined) {
          draft.faceRecoveryEnabled = true;
        }
        appliedFields.push(`Face Strength=${v}%`);
      }
    }
  };

  // 1. Try JSON Topaz Preset (.json / .tzpreset)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('Invalid JSON syntax in Topaz preset file.');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Topaz preset JSON must be a JSON object.');
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.name === 'string' && obj.name.trim()) {
      draft.presetName = obj.name.trim().slice(0, 80);
    } else if (typeof obj.presetName === 'string' && obj.presetName.trim()) {
      draft.presetName = obj.presetName.trim().slice(0, 80);
    }

    // Check if nested `settings` object exists (exported from topazedent or Topaz wrapper)
    const flatSource =
      obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
        ? (obj.settings as Record<string, unknown>)
        : obj;

    const hasUnitFloats = Object.values(flatSource).some(
      (v) => typeof v === 'number' && v > 0 && v < 1,
    );

    // Parse Topaz official `filters` array if present
    const filtersArr = Array.isArray(obj.filters) ? obj.filters : [];
    let isOfficialSchema = filtersArr.length > 0;

    for (const rawF of filtersArr) {
      if (!rawF || typeof rawF !== 'object') continue;
      const f = rawF as Record<string, unknown>;
      const fId = String(f.id || f.name || f.filter || '').toLowerCase();
      const paramsObj =
        f.params && typeof f.params === 'object' && !Array.isArray(f.params)
          ? (f.params as Record<string, unknown>)
          : f;

      const filterUnitFloats = Object.values(paramsObj).some(
        (v) => typeof v === 'number' && v > 0 && v < 1,
      );

      if (fId.includes('fi') || fId.includes('interp') || fId === 'tvai_fi') {
        const fiModel = normalizeInterpolationModel(paramsObj.model);
        if (fiModel !== 'none') draft.interpolationModel = fiModel;
        if (paramsObj.fps !== undefined) applyParamPair('fps', paramsObj.fps, false);
        else if (paramsObj.slowmo !== undefined && Number(paramsObj.slowmo) >= 2) {
          draft.targetFps = 60;
          appliedFields.push('Target FPS=60');
        }
      } else if (fId.includes('stb') || fId.includes('stab') || fId === 'tvai_stb') {
        draft.stabilizeEnabled = paramsObj.enabled !== false;
        if (paramsObj.smoothness !== undefined) {
          applyParamPair('smoothness', paramsObj.smoothness, false);
        } else if (paramsObj.strength !== undefined) {
          applyParamPair('stabilizeStrength', paramsObj.strength, filterUnitFloats);
        } else {
          appliedFields.push('Stabilization=ON');
        }
      } else if (fId.includes('grain')) {
        draft.grainEnabled = paramsObj.enabled !== false;
        if (paramsObj.amount !== undefined) applyParamPair('grainAmount', paramsObj.amount, false);
        if (paramsObj.size !== undefined) applyParamPair('grainSize', paramsObj.size, false);
      } else {
        for (const [k, v] of Object.entries(paramsObj)) {
          if (k === 'id' || k === 'name' || k === 'filter' || k === 'enabled') continue;
          applyParamPair(k, v, filterUnitFloats || hasUnitFloats);
        }
        const inferred = inferResolutionPreset(paramsObj.scale, paramsObj.width ?? paramsObj.w, paramsObj.height ?? paramsObj.h);
        if (inferred) {
          draft.resolutionPreset = inferred;
          appliedFields.push(`Resolution=${inferred}`);
        }
      }
    }

    // Parse `enhancement` / `interpolation` / `stabilization` / `grain` / `output` sections
    if (obj.enhancement && typeof obj.enhancement === 'object') {
      isOfficialSchema = true;
      const enh = obj.enhancement as Record<string, unknown>;
      const enhUnitFloats = Object.values(enh).some((v) => typeof v === 'number' && v > 0 && v < 1);
      for (const [k, v] of Object.entries(enh)) {
        applyParamPair(k, v, enhUnitFloats);
      }
    }
    if (obj.interpolation && typeof obj.interpolation === 'object') {
      isOfficialSchema = true;
      const interp = obj.interpolation as Record<string, unknown>;
      if (interp.enabled !== false) {
        if (interp.model) applyParamPair('interpolationModel', interp.model, false);
        if (interp.fps) applyParamPair('fps', interp.fps, false);
      }
    }
    if (obj.stabilization && typeof obj.stabilization === 'object') {
      isOfficialSchema = true;
      const stb = obj.stabilization as Record<string, unknown>;
      if (stb.enabled !== false) {
        draft.stabilizeEnabled = true;
        if (stb.strength !== undefined) applyParamPair('stabilizeStrength', stb.strength, false);
      }
    }
    if (obj.grain && typeof obj.grain === 'object') {
      isOfficialSchema = true;
      const gr = obj.grain as Record<string, unknown>;
      if (gr.enabled !== false) {
        draft.grainEnabled = true;
        if (gr.amount !== undefined) applyParamPair('grainAmount', gr.amount, false);
        if (gr.size !== undefined) applyParamPair('grainSize', gr.size, false);
      }
    }
    if (obj.output && typeof obj.output === 'object') {
      const out = obj.output as Record<string, unknown>;
      const r = inferResolutionPreset(out.scale ?? out.resolutionPreset, out.width, out.height);
      if (r) {
        draft.resolutionPreset = r;
        appliedFields.push(`Resolution=${r}`);
      }
      if (out.codec) applyParamPair('codec', out.codec, false);
      if (out.crf !== undefined) applyParamPair('crf', out.crf, false);
    }

    // Also parse flat fields (direct Topaz JSON or exported topazedent JSON)
    for (const [k, v] of Object.entries(flatSource)) {
      if (typeof v === 'object' && v !== null) continue;
      applyParamPair(k, v, hasUnitFloats);
    }
    const flatRes = inferResolutionPreset(flatSource.scale, flatSource.width ?? flatSource.w, flatSource.height ?? flatSource.h);
    if (flatRes && !draft.resolutionPreset) {
      draft.resolutionPreset = flatRes;
      appliedFields.push(`Resolution=${flatRes}`);
    }

    if (appliedFields.length === 0) {
      throw new Error(
        'JSON file does not contain recognized Topaz Video AI parameters (model, sharpen, details, compression, noise, tvai_up).',
      );
    }

    const sanitized = sanitizeTopazSettings(draft);
    notes.push(`Parsed ${appliedFields.length} Topaz parameter(s) from ${fileName}.`);

    return {
      settings: sanitized,
      info: {
        fileName,
        sourceFormat: isOfficialSchema ? 'topaz_json_preset' : 'topaz_flat_json',
        importedName: sanitized.presetName,
        detectedModelRaw,
        appliedFields: Array.from(new Set(appliedFields)),
        notes,
      },
    };
  }

  // 2. Try Topaz Video AI CLI / FFmpeg filter string (`tvai_up=...`, `tvai_fi=...`, `tvai_stb=...`)
  if (/tvai_(up|fi|stb)\s*=/i.test(trimmed)) {
    const tvaiUpMatch = trimmed.match(/tvai_up\s*=\s*([^\s,"']+)/i);
    if (tvaiUpMatch) {
      const pairs = tvaiUpMatch[1].split(':');
      let wVal: number | undefined;
      let hVal: number | undefined;
      let scaleVal: string | undefined;
      for (const pair of pairs) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx === -1) continue;
        const k = pair.slice(0, eqIdx).trim();
        const v = pair.slice(eqIdx + 1).trim();
        if (k === 'w') wVal = Number(v);
        else if (k === 'h') hVal = Number(v);
        else if (k === 'scale') scaleVal = v;
        else applyParamPair(k, v, true);
      }
      const inferred = inferResolutionPreset(scaleVal, wVal, hVal);
      if (inferred) {
        draft.resolutionPreset = inferred;
        appliedFields.push(`Resolution=${inferred}`);
      }
    }

    const tvaiFiMatch = trimmed.match(/tvai_fi\s*=\s*([^\s,"']+)/i);
    if (tvaiFiMatch) {
      for (const pair of tvaiFiMatch[1].split(':')) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx === -1) continue;
        const k = pair.slice(0, eqIdx).trim();
        const v = pair.slice(eqIdx + 1).trim();
        if (k === 'model') applyParamPair('interpolationModel', v, false);
        else if (k === 'fps') applyParamPair('fps', v, false);
      }
    }

    const tvaiStbMatch = trimmed.match(/tvai_stb\s*=\s*([^\s,"']+)/i);
    if (tvaiStbMatch) {
      draft.stabilizeEnabled = true;
      for (const pair of tvaiStbMatch[1].split(':')) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx === -1) continue;
        const k = pair.slice(0, eqIdx).trim();
        const v = pair.slice(eqIdx + 1).trim();
        if (k === 'smoothness') applyParamPair('smoothness', v, false);
      }
    }

    if (/hevc|libx265|h265/i.test(trimmed)) {
      draft.codec = 'h265';
      appliedFields.push('Codec=H265');
    }
    const crfMatch = trimmed.match(/-crf\s+(\d+)/i);
    if (crfMatch) {
      applyParamPair('crf', crfMatch[1], false);
    }

    if (appliedFields.length === 0) {
      throw new Error('Detected tvai_ filter tag, but no valid Topaz parameters could be read.');
    }

    const sanitized = sanitizeTopazSettings(draft);
    notes.push(`Parsed real Topaz FFmpeg CLI command (${appliedFields.length} parameters).`);
    return {
      settings: sanitized,
      info: {
        fileName,
        sourceFormat: 'topaz_cli_command',
        importedName: sanitized.presetName,
        detectedModelRaw,
        appliedFields: Array.from(new Set(appliedFields)),
        notes,
      },
    };
  }

  // 3. Try Key=Value / INI text format
  const lines = trimmed.split(/\r?\n/);
  const kvPairs: Array<[string, string]> = [];
  for (const line of lines) {
    const cleanLine = line.trim();
    if (!cleanLine || cleanLine.startsWith('#') || cleanLine.startsWith(';') || cleanLine.startsWith('[')) {
      continue;
    }
    const match = cleanLine.match(/^([a-zA-Z0-9_.\-\s]+?)\s*[:=]\s*(.+)$/);
    if (match) {
      kvPairs.push([match[1].trim(), match[2].trim().replace(/^["']|["']$/g, '')]);
    }
  }

  if (kvPairs.length > 0) {
    const preferUnit = kvPairs.some(([, v]) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 && n < 1;
    });
    for (const [k, v] of kvPairs) {
      applyParamPair(k, v, preferUnit);
    }
  }

  if (appliedFields.length === 0) {
    throw new Error(
      'Unrecognized Topaz file format. Upload a Topaz Video AI preset (.json, .tzpreset) or a Topaz CLI command file (.txt) containing tvai_up parameters.',
    );
  }

  const sanitized = sanitizeTopazSettings(draft);
  notes.push(`Parsed ${appliedFields.length} Topaz settings from text config.`);
  return {
    settings: sanitized,
    info: {
      fileName,
      sourceFormat: 'topaz_kv_ini',
      importedName: sanitized.presetName,
      detectedModelRaw,
      appliedFields: Array.from(new Set(appliedFields)),
      notes,
    },
  };
}

/**
 * Exports a genuine Topaz Video AI compatible JSON preset file that also
 * round-trips 100% cleanly when imported back into topazedent.hup.
 */
export function exportTopazPresetJson(rawSettings: TopazSettingsConfig): string {
  const s = sanitizeTopazSettings(rawSettings);
  const filters: Array<Record<string, unknown>> = [
    {
      id: 'enhancement',
      filter: 'tvai_up',
      model: s.model,
      scale: s.resolutionPreset === '2x' ? 2 : s.resolutionPreset === '4k_uhd' ? 4 : 1,
      compression: Number((s.revertCompression / 100).toFixed(2)),
      details: Number((s.recoverDetail / 100).toFixed(2)),
      sharpen: Number((s.sharpen / 100).toFixed(2)),
      noise: Number((s.reduceNoise / 100).toFixed(2)),
      halo: Number((s.dehalo / 100).toFixed(2)),
      blur: Number((s.antiAliasDeblur / 100).toFixed(2)),
      blend: Number((s.recoverOriginalDetail / 100).toFixed(2)),
      faceRecovery: s.faceRecoveryEnabled,
      faceStrength: Number((s.faceRecoveryStrength / 100).toFixed(2)),
    },
  ];

  if (s.targetFps > 0) {
    filters.push({
      id: 'interpolation',
      filter: 'tvai_fi',
      model: s.interpolationModel === 'none' ? 'apo-8' : s.interpolationModel,
      fps: s.targetFps,
    });
  }

  if (s.stabilizeEnabled) {
    filters.push({
      id: 'stabilization',
      filter: 'tvai_stb',
      model: 'thm-2',
      enabled: true,
      strength: Number((s.stabilizeStrength / 100).toFixed(2)),
    });
  }

  if (s.grainEnabled) {
    filters.push({
      id: 'grain',
      enabled: true,
      amount: s.grainAmount,
      size: s.grainSize,
    });
  }

  return JSON.stringify(
    {
      topazPresetVersion: 2,
      name: s.presetName,
      filters,
      output: {
        resolutionPreset: s.resolutionPreset,
        codec: s.codec,
        crf: s.crf,
      },
      settings: s,
    },
    null,
    2,
  );
}

export function resolveTopazOutputDimensions(
  srcWidth: number,
  srcHeight: number,
  preset: TopazResolutionPreset,
): { width: number; height: number } {
  const safeW = Math.max(320, Math.round(srcWidth || 1280));
  const safeH = Math.max(240, Math.round(srcHeight || 720));
  const aspect = safeW / safeH;

  if (preset === 'original') {
    return { width: roundEven(safeW), height: roundEven(safeH) };
  }
  if (preset === '2x') {
    const outW = roundEven(Math.min(3840, safeW * 2));
    const outH = roundEven(Math.min(3840, safeH * 2));
    return { width: outW, height: outH };
  }

  const desiredShortSide =
    preset === '4k_uhd' ? 2160 : preset === '2k_qhd' ? 1440 : 1080;

  if (safeW >= safeH) {
    // Landscape or 1:1 square: short side is height (e.g. 16:9 -> 1920x1080, 2560x1440, 3840x2160; 1:1 -> 1080x1080)
    const outH = roundEven(desiredShortSide);
    const outW = roundEven(Math.min(3840, outH * aspect));
    return { width: outW, height: outH };
  }
  // Portrait: short side is width (e.g. 9:16 -> 1080x1920, 1440x2560, 2160x3840)
  const outW = roundEven(desiredShortSide);
  const outH = roundEven(Math.min(3840, outW / aspect));
  return { width: outW, height: outH };
}

export interface TopazFfmpegPlan {
  outWidth: number;
  outHeight: number;
  targetFps: number;
  codec: TopazCodec;
  crf: number;
  needsTwoPassStab: boolean;
  stabSmoothing: number;
  usedOriginalDetailBlend: boolean;
  faceRecoveryEnabled: boolean;
  faceRecoveryStrength: number;
  modelLabel: string;
  interpolationApplied: string;
  /** Filter chain BEFORE stabilization transform (or full chain if single pass) */
  buildFilterGraph: (stabTransformPath?: string) => {
    useFilterComplex: boolean;
    graphString: string;
    outputPad?: string;
    summaryChain: string;
  };
}

/**
 * Translates real Topaz Video AI parameters into an authentic, verifiable FFmpeg
 * restoration & super-resolution graph.
 */
export function buildTopazFfmpegPlan(
  rawSettings: TopazSettingsConfig,
  inputMeta: {
    width?: number;
    height?: number;
    fps?: number;
    durationSec?: number;
  },
): TopazFfmpegPlan {
  const s = sanitizeTopazSettings(rawSettings);
  const srcWidth = inputMeta.width || 1280;
  const srcHeight = inputMeta.height || 720;
  const srcFps =
    inputMeta.fps && Number.isFinite(inputMeta.fps) && inputMeta.fps >= 12
      ? Number(inputMeta.fps.toFixed(2))
      : 30;
  const durationSec = Math.max(1, Number(inputMeta.durationSec) || 8);

  const { width: outWidth, height: outHeight } = resolveTopazOutputDimensions(
    srcWidth,
    srcHeight,
    s.resolutionPreset,
  );

  // Model-specific calibration curves (grounded in Proteus/Artemis/Iris/Nyx/Gaia behavior)
  let modelDenoiseBoost = 0;
  let modelDetailBoost = 0;
  let modelSharpenBoost = 0;
  let scaleFlags = 'lanczos+accurate_rnd+full_chroma_inp';

  switch (s.model) {
    case 'alq-13':
      modelDenoiseBoost = 1.2;
      modelDetailBoost = 0.08;
      break;
    case 'amq-13':
      modelDenoiseBoost = 0.7;
      modelDetailBoost = 0.1;
      break;
    case 'ahq-12':
      modelSharpenBoost = 0.06;
      modelDetailBoost = 0.12;
      break;
    case 'iris-3':
      modelDenoiseBoost = 0.9;
      modelDetailBoost = 0.16;
      modelSharpenBoost = 0.05;
      break;
    case 'nyx-3':
      modelDenoiseBoost = 1.8;
      break;
    case 'ghq-5':
      scaleFlags = 'spline+accurate_rnd+full_chroma_inp';
      modelDetailBoost = 0.1;
      break;
    case 'rhea-1':
      scaleFlags = 'lanczos+accurate_rnd+full_chroma_inp';
      modelDetailBoost = 0.18;
      modelSharpenBoost = 0.08;
      break;
    case 'prob-4':
    default:
      break;
  }

  const dehaloAttenuation = 1 - (s.dehalo / 100) * 0.36;
  const lumaSpatial = (0.4 + (s.reduceNoise / 100) * 3.4 + (s.revertCompression / 100) * 1.4 + modelDenoiseBoost).toFixed(2);
  const chromaSpatial = (0.35 + (s.reduceNoise / 100) * 2.8 + (s.revertCompression / 100) * 1.1 + modelDenoiseBoost * 0.75).toFixed(2);
  const lumaTmp = (0.6 + (s.reduceNoise / 100) * 4.5 + modelDenoiseBoost * 1.2).toFixed(2);
  const chromaTmp = (0.45 + (s.reduceNoise / 100) * 3.2 + modelDenoiseBoost * 0.85).toFixed(2);

  const casStrength = Number(
    Math.max(
      0.08,
      Math.min(
        0.92,
        (0.12 + (s.sharpen / 100) * 0.68 + modelSharpenBoost) * dehaloAttenuation,
      ),
    ).toFixed(2),
  );

  const microEdgeAmt = Number(
    Math.max(
      0.05,
      Math.min(
        1.1,
        ((s.sharpen / 100) * 0.55 + (s.antiAliasDeblur / 100) * 0.45) * dehaloAttenuation,
      ),
    ).toFixed(2),
  );

  const structureDetailAmt = Number(
    Math.max(
      0.04,
      Math.min(
        0.85,
        ((s.recoverDetail / 100) * 0.62 + modelDetailBoost) * dehaloAttenuation,
      ),
    ).toFixed(2),
  );

  const targetFps = s.targetFps > 0 ? s.targetFps : Math.round(srcFps);
  const needsInterpolation = s.targetFps > 0 && s.targetFps > Math.round(srcFps) + 1;
  const interpolationApplied = needsInterpolation
    ? `${s.interpolationModel === 'none' ? 'apo-8' : s.interpolationModel} → ${s.targetFps}fps`
    : `Native ${srcFps}fps`;

  const stabSmoothing = Math.max(4, Math.min(30, Math.round(4 + (s.stabilizeStrength / 100) * 24)));
  const usedOriginalDetailBlend = s.recoverOriginalDetail > 0;
  const modelInfo = TOPAZ_MODELS.find((m) => m.id === s.model);

  const buildFilterGraph = (stabTransformPath?: string) => {
    const procSteps: string[] = [];

    if (stabTransformPath) {
      const escaped = stabTransformPath.replace(/\\/g, '/').replace(/:/g, '\\:');
      procSteps.push(
        `vidstabtransform=input='${escaped}':smoothing=${stabSmoothing}:interpol=bicubic:crop=keep:zoom=2`,
      );
    }

    // 1. Temporal + Spatial Noise & Compression Cleanup
    if (s.reduceNoise >= 45 || s.model === 'nyx-3') {
      procSteps.push('atadenoise=0a=0.02:0b=0.04:1a=0.02:1b=0.04:s=7');
    }
    procSteps.push(
      `hqdn3d=luma_spatial=${lumaSpatial}:chroma_spatial=${chromaSpatial}:luma_tmp=${lumaTmp}:chroma_tmp=${chromaTmp}`,
    );

    if (s.revertCompression >= 15) {
      const gradStr = (0.8 + (s.revertCompression / 100) * 1.9).toFixed(2);
      procSteps.push(`gradfun=strength=${gradStr}:radius=8`);
    }

    // 2. Precision Super-Resolution Scaling
    procSteps.push(`scale=${outWidth}:${outHeight}:flags=${scaleFlags}`);

    // 3. Contrast-Adaptive Sharpening + Deblur + Structural Detail Recovery
    if (s.sharpen > 0) {
      procSteps.push(`cas=strength=${casStrength.toFixed(2)}`);
    }
    if (s.sharpen > 5 || s.antiAliasDeblur > 5) {
      procSteps.push(`unsharp=3:3:${microEdgeAmt.toFixed(2)}:3:3:0.0`);
    }
    if (s.recoverDetail > 5) {
      procSteps.push(`unsharp=7:7:${structureDetailAmt.toFixed(2)}:3:3:0.0`);
    }

    // 4. Frame Interpolation (Apollo / Chronos)
    if (needsInterpolation) {
      // Use full motion-compensated MCI for Apo/Chronos on <=16s clips, fast blend for longer clips or Chronos Fast
      const useMci = s.interpolationModel !== 'chf-3' && durationSec <= 16;
      if (useMci) {
        procSteps.push(
          `minterpolate=fps=${s.targetFps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`,
        );
      } else {
        procSteps.push(`minterpolate=fps=${s.targetFps}:mi_mode=blend`);
      }
    }

    // 5. Optional Film Grain
    if (s.grainEnabled && s.grainAmount > 0) {
      const alls = Math.max(1, Math.min(20, Math.round(s.grainAmount * 1.6 + (s.grainSize - 1) * 1.1)));
      procSteps.push(`noise=alls=${alls}:allf=t+u`);
    }

    procSteps.push('setsar=1', 'format=yuv420p');

    const summaryChain = procSteps.join(',');

    if (usedOriginalDetailBlend) {
      const origWeight = Math.max(0.02, Math.min(0.65, (s.recoverOriginalDetail / 100) * 0.55));
      const procWeight = Number((1 - origWeight).toFixed(3));
      const origSteps = [
        `scale=${outWidth}:${outHeight}:flags=${scaleFlags}`,
        ...(needsInterpolation ? [`fps=${s.targetFps}`] : []),
        'setsar=1',
        'format=yuv420p',
      ].join(',');

      const complex =
        `[0:v]split=2[tz_src][tz_orig];` +
        `[tz_src]${summaryChain}[tz_enh];` +
        `[tz_orig]${origSteps}[tz_ref];` +
        `[tz_enh][tz_ref]mix=inputs=2:weights='${procWeight} ${origWeight.toFixed(3)}'[vout]`;

      return {
        useFilterComplex: true,
        graphString: complex,
        outputPad: '[vout]',
        summaryChain: `${summaryChain} + recoverOriginalDetail(${s.recoverOriginalDetail}%)`,
      };
    }

    return {
      useFilterComplex: false,
      graphString: summaryChain,
      summaryChain,
    };
  };

  return {
    outWidth,
    outHeight,
    targetFps,
    codec: s.codec,
    crf: s.crf,
    needsTwoPassStab: s.stabilizeEnabled,
    stabSmoothing,
    usedOriginalDetailBlend,
    faceRecoveryEnabled: s.faceRecoveryEnabled && s.faceRecoveryStrength > 0,
    faceRecoveryStrength: s.faceRecoveryStrength,
    modelLabel: modelInfo ? `${modelInfo.name} (${modelInfo.badge})` : s.model,
    interpolationApplied,
    buildFilterGraph,
  };
}
