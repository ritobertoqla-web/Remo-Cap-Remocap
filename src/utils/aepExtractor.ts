import type {
  AePropertySnapshot,
  AeSnapshotEffect,
  AeUnsupportedPropertyWarning,
  AepChunkSummary,
  AepConversionOutputs,
  AepExtractedAsset,
  AepExtractedEffectInfo,
  AepExtractionResult,
} from '../types/studio';
import {
  interpolateKeyframes,
  parseAePropertySnapshot,
  resolveSupportedPropertyKind,
} from './aeSnapshotEngine';

function readAscii4(bytes: Uint8Array, offset: number): string {
  if (offset + 4 > bytes.length) return '';
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step));
    out += String.fromCharCode(...slice);
  }
  return out;
}

function detectSourceFormat(
  bytes: Uint8Array,
  fileName: string,
  textSample: string,
): AepExtractionResult['sourceFormat'] {
  const lower = fileName.toLowerCase();
  const magic = readAscii4(bytes, 0);
  if (magic === 'RIFX' || magic === 'XF86' || magic === 'RIFF') {
    return lower.endsWith('.ffx') ? 'ffx_binary' : 'aep_binary';
  }
  if (
    lower.endsWith('.aepx') ||
    /<\s*AfterEffectsProject\b/i.test(textSample) ||
    /<\s*prop\.map\b/i.test(textSample)
  ) {
    return 'aepx_xml';
  }
  if (lower.endsWith('.jsx') || lower.endsWith('.jsxbin')) {
    return 'jsx_script';
  }
  const trimmed = textSample.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.layers) && 'fr' in parsed) {
        return 'lottie_json';
      }
      return 'snapshot_json';
    } catch {
      // Fall through
    }
  }
  if (lower.endsWith('.ffx')) return 'ffx_binary';
  if (lower.endsWith('.aep')) return 'aep_binary';
  return 'unknown';
}

function inspectRifxChunks(bytes: Uint8Array): {
  headerMagic: string;
  subFormat: string;
  chunks: AepChunkSummary[];
  strings: string[];
} {
  const magic = readAscii4(bytes, 0);
  if (magic !== 'RIFX' && magic !== 'XF86' && magic !== 'RIFF') {
    return {
      headerMagic: '',
      subFormat: '',
      chunks: [],
      strings: [],
    };
  }

  const littleEndian = magic === 'RIFF';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const counts = new Map<string, { count: number; totalBytes: number; sample?: string }>();
  const strings: string[] = [];

  const recordChunk = (tag: string, size: number, sample?: string) => {
    const prev = counts.get(tag) || { count: 0, totalBytes: 0 };
    prev.count += 1;
    prev.totalBytes += size;
    if (!prev.sample && sample) prev.sample = sample;
    counts.set(tag, prev);
  };

  const readText = (start: number, end: number): string => {
    let out = '';
    for (let i = start; i < end && out.length < 160; i++) {
      const c = bytes[i];
      if (c === 0) {
        if (out.length > 0) break;
        continue;
      }
      if (c >= 32 && c <= 126) out += String.fromCharCode(c);
    }
    return out.trim();
  };

  let subFormat = '';
  const walk = (start: number, end: number, depth: number) => {
    if (depth > 14) return;
    let cursor = start;
    while (cursor + 8 <= end) {
      const tag = readAscii4(bytes, cursor);
      if (!/^[\x20-\x7e]{4}$/.test(tag)) break;
      const size = view.getUint32(cursor + 4, littleEndian);
      const payloadStart = cursor + 8;
      const payloadEnd = Math.min(end, payloadStart + size);
      if (payloadEnd < payloadStart || size > bytes.length) break;

      if (tag === 'RIFX' || tag === 'XF86' || tag === 'RIFF' || tag === 'LIST') {
        const listType = payloadStart + 4 <= payloadEnd ? readAscii4(bytes, payloadStart) : '';
        if (!subFormat && (tag === 'RIFX' || tag === 'XF86' || tag === 'RIFF')) {
          subFormat = listType;
        }
        recordChunk(`${tag}:${listType || 'root'}`, size, listType || undefined);
        if (payloadStart + 4 <= payloadEnd) {
          walk(payloadStart + 4, payloadEnd, depth + 1);
        }
      } else {
        const sampleText =
          tag === 'tdmn' ||
          tag === 'tdsn' ||
          tag === 'Utf8' ||
          tag === 'Pin ' ||
          tag === 'alas' ||
          tag === 'fnam' ||
          tag === 'name' ||
          tag === 'exp '
            ? readText(payloadStart, payloadEnd)
            : undefined;
        if (sampleText && sampleText.length >= 2) {
          strings.push(`${tag}:${sampleText}`);
        }
        recordChunk(tag, size, sampleText || undefined);
      }

      const padded = size + (size % 2);
      cursor = payloadStart + padded;
      if (padded === 0 && tag !== 'LIST') break;
    }
  };

  walk(0, bytes.length, 0);

  const chunks: AepChunkSummary[] = Array.from(counts.entries())
    .map(([tag, info]) => ({
      tag,
      count: info.count,
      totalBytes: info.totalBytes,
      sample: info.sample,
    }))
    .slice(0, 40);

  return { headerMagic: magic, subFormat, chunks, strings };
}

function extractAssetsAndCompositions(
  text: string,
  chunkStrings: string[],
  snapshot: AePropertySnapshot,
  fileName: string,
): {
  assets: AepExtractedAsset[];
  compositions: string[];
  layers: string[];
  expressionsCount: number;
} {
  const combined = `${text}\n${chunkStrings.join('\n')}`;
  const assets: AepExtractedAsset[] = [];
  const seenAssets = new Set<string>();

  const addAsset = (name: string, kind: AepExtractedAsset['kind']) => {
    const clean = name.replace(/[\x00-\x1f]/g, '').trim();
    if (!clean || clean.length < 3 || seenAssets.has(clean.toLowerCase())) return;
    seenAssets.add(clean.toLowerCase());
    assets.push({ name: clean.slice(0, 140), kind });
  };

  const mediaRe = /[A-Za-z0-9_ ./\\:-]{2,110}\.(?:mp4|mov|mkv|avi|webm|mxf|png|jpg|jpeg|webp|psd|ai|exr|wav|mp3|aac|m4a|flac)/gi;
  let m: RegExpExecArray | null;
  while ((m = mediaRe.exec(combined)) !== null) {
    const val = m[0].trim();
    const ext = val.split('.').pop()?.toLowerCase() || '';
    const kind: AepExtractedAsset['kind'] =
      ['wav', 'mp3', 'aac', 'm4a', 'flac'].includes(ext)
        ? 'audio'
        : ['png', 'jpg', 'jpeg', 'webp', 'psd', 'ai', 'exr'].includes(ext)
          ? 'image'
          : 'footage';
    addAsset(val, kind);
    if (assets.length >= 24) break;
  }

  const fontRe = /[A-Za-z0-9_ .-]{2,60}\.(?:ttf|otf|woff2?)|Font[:=]\s*"?([A-Za-z0-9_ -]{3,48})"?/gi;
  while ((m = fontRe.exec(combined)) !== null) {
    addAsset((m[1] || m[0]).trim(), 'font');
    if (assets.length >= 30) break;
  }

  const comps = new Set<string>();
  const layers = new Set<string>();

  for (const s of chunkStrings) {
    if (s.startsWith('Utf8:')) {
      const val = s.slice(5).trim();
      if (/comp/i.test(val)) comps.add(val);
      else if (val.length >= 2 && val.length <= 64 && !val.includes('.')) layers.add(val);
    }
  }

  const xmlCompRe = /<(?:Item|Comp)\b[^>]*\bname="([^"]+)"/gi;
  while ((m = xmlCompRe.exec(text)) !== null) {
    comps.add(m[1].trim());
  }
  const xmlLayerRe = /<Layer\b[^>]*\bname="([^"]+)"/gi;
  while ((m = xmlLayerRe.exec(text)) !== null) {
    layers.add(m[1].trim());
  }

  if (comps.size === 0) {
    comps.add(snapshot.name || fileName.replace(/\.[^.]+$/, '') || 'Main Composition');
  }
  if (layers.size === 0) {
    layers.add('AE Footage Layer 1');
    if (snapshot.effects.length > 0) {
      layers.add('AE Adjustment Layer (FX)');
    }
  }

  const expMatches = combined.match(/\b(?:wiggle|loopOut|time\s*\*|valueAtTime|ease|linear)\s*\(/g);

  return {
    assets,
    compositions: Array.from(comps).slice(0, 12),
    layers: Array.from(layers).slice(0, 24),
    expressionsCount: expMatches ? expMatches.length : 0,
  };
}

function buildLottieFromSnapshot(snapshot: AePropertySnapshot): string {
  const fps = 30;
  const w = snapshot.compSize?.width || 1080;
  const h = snapshot.compSize?.height || 1080;
  const durationSec = Math.max(1, snapshot.durationSec || 3);
  const op = Math.round(durationSec * fps);

  const findTrackByKind = (targetKind: string) => {
    for (const eff of snapshot.effects) {
      const k = resolveSupportedPropertyKind(eff.matchName, eff.name, eff.propertyName);
      if (k === targetKind && eff.keyframes.length > 0) return eff.keyframes;
      if (eff.properties) {
        for (const p of eff.properties) {
          const pk = resolveSupportedPropertyKind(p.matchName || eff.matchName, eff.name, p.name);
          if (pk === targetKind && p.keyframes.length > 0) return p.keyframes;
        }
      }
    }
    return null;
  };

  const toLottieProp = (
    kfs: ReturnType<typeof findTrackByKind>,
    fallbackVec: number[] | number,
  ) => {
    if (!kfs || kfs.length === 0) {
      return { a: 0, k: fallbackVec };
    }
    if (kfs.length === 1) {
      const val = Array.isArray(kfs[0].value) ? kfs[0].value : [kfs[0].value];
      return {
        a: 0,
        k: Array.isArray(fallbackVec)
          ? [val[0] ?? fallbackVec[0], val[1] ?? val[0] ?? fallbackVec[1], 100].slice(0, fallbackVec.length)
          : val[0] ?? fallbackVec,
      };
    }

    const animated = kfs.map((kf, idx) => {
      const next = kfs[idx + 1] ?? kf;
      const toArr = (raw: number | number[]) => {
        if (Array.isArray(raw)) {
          return Array.isArray(fallbackVec)
            ? [raw[0] ?? fallbackVec[0], raw[1] ?? raw[0] ?? fallbackVec[1], 100].slice(0, fallbackVec.length)
            : [raw[0] ?? 0];
        }
        return Array.isArray(fallbackVec)
          ? [raw, raw, 100].slice(0, fallbackVec.length)
          : [raw];
      };
      const entry: Record<string, unknown> = {
        t: Math.round(kf.time * fps),
        s: toArr(kf.value),
        e: toArr(next.value),
      };
      if (kf.interpolation === 'hold') {
        entry.h = 1;
      } else if (kf.interpolation === 'bezier') {
        entry.o = { x: [kf.easeOut?.[0] ?? 0.33], y: [kf.easeOut?.[1] ?? 0.0] };
        entry.i = { x: [kf.easeIn?.[0] ?? 0.67], y: [kf.easeIn?.[1] ?? 1.0] };
      } else {
        entry.o = { x: [0.5], y: [0.5] };
        entry.i = { x: [0.5], y: [0.5] };
      }
      return entry;
    });

    return { a: 1, k: animated };
  };

  const scaleTrack = findTrackByKind('scale');
  const posTrack = findTrackByKind('position');
  const rotTrack = findTrackByKind('rotation');
  const opTrack = findTrackByKind('opacity');

  const lottie = {
    v: '5.9.0',
    fr: fps,
    ip: 0,
    op,
    w,
    h,
    nm: snapshot.name || 'Converted AE Composition',
    ddd: 0,
    assets: [],
    layers: [
      {
        ddd: 0,
        ind: 1,
        ty: 4,
        nm: 'Converted AE Transform Layer',
        sr: 1,
        ks: {
          o: toLottieProp(opTrack, 100),
          r: toLottieProp(rotTrack, 0),
          p: toLottieProp(posTrack, [w / 2, h / 2, 0]),
          a: { a: 0, k: [w / 2, h / 2, 0] },
          s: toLottieProp(scaleTrack, [100, 100, 100]),
        },
        ao: 0,
        ip: 0,
        op,
        st: 0,
        bm: 0,
      },
    ],
  };

  return JSON.stringify(lottie, null, 2);
}

function buildExtendScriptJsx(snapshot: AePropertySnapshot): string {
  const compName = (snapshot.name || 'Converted_AE_Edit').replace(/"/g, '\\"');
  const w = snapshot.compSize?.width || 1080;
  const h = snapshot.compSize?.height || 1080;
  const dur = Math.max(2, Number(snapshot.durationSec || 5));

  const lines: string[] = [
    '// Auto-generated ExtendScript (.jsx) from AEP / FFX Extractor',
    'app.beginUndoGroup("Apply Converted AEP Effects");',
    `(function () {`,
    `  var comp = app.project.activeItem;`,
    `  if (!(comp instanceof CompItem)) {`,
    `    comp = app.project.items.addComp("${compName}", ${w}, ${h}, 1.0, ${dur}, 60);`,
    `  }`,
    `  var layer = comp.selectedLayers.length > 0 ? comp.selectedLayers[0] : comp.layers.addSolid([0.1, 0.1, 0.12], "AE Target Layer", comp.width, comp.height, 1.0, comp.duration);`,
    `  var transform = layer.property("ADBE Transform Group");`,
  ];

  const writeKeyframes = (propExpr: string, eff: AeSnapshotEffect, isVec2: boolean) => {
    if (!eff.keyframes || eff.keyframes.length === 0) return;
    lines.push(`  var prop_${eff.matchName.replace(/[^A-Za-z0-9]/g, '_')} = ${propExpr};`);
    const varName = `prop_${eff.matchName.replace(/[^A-Za-z0-9]/g, '_')}`;
    for (const kf of eff.keyframes) {
      const valLiteral = isVec2
        ? `[${Array.isArray(kf.value) ? `${kf.value[0] ?? 100}, ${kf.value[1] ?? kf.value[0] ?? 100}` : `${kf.value}, ${kf.value}`}]`
        : `${Array.isArray(kf.value) ? kf.value[0] ?? 0 : kf.value}`;
      lines.push(`  ${varName}.setValueAtTime(${kf.time.toFixed(3)}, ${valLiteral});`);
    }
  };

  for (const eff of snapshot.effects) {
    const kind = resolveSupportedPropertyKind(eff.matchName, eff.name, eff.propertyName);
    if (kind === 'scale') {
      writeKeyframes('transform.property("ADBE Scale")', eff, true);
    } else if (kind === 'position') {
      lines.push(`  // Relative position offset mapped around comp center`);
      writeKeyframes('transform.property("ADBE Position")', {
        ...eff,
        keyframes: eff.keyframes.map((k) => ({
          ...k,
          value: Array.isArray(k.value)
            ? [Math.round(w / 2 + (k.value[0] || 0)), Math.round(h / 2 + (k.value[1] || 0))]
            : [w / 2, h / 2],
        })),
      }, true);
    } else if (kind === 'rotation') {
      writeKeyframes('transform.property("ADBE Rotate Z")', eff, false);
    } else if (kind === 'opacity') {
      writeKeyframes('transform.property("ADBE Opacity")', eff, false);
    } else {
      lines.push(`  // Effect "${eff.name}" (${eff.matchName}) keyframes=${eff.keyframes.length}`);
    }
  }

  lines.push(`})();`);
  lines.push('app.endUndoGroup();');
  return lines.join('\n');
}

function buildFfmpegFilterText(snapshot: AePropertySnapshot): string {
  const parts: string[] = [];
  const scaleEff = snapshot.effects.find(
    (e) => resolveSupportedPropertyKind(e.matchName, e.name, e.propertyName) === 'scale',
  );
  const blurEff = snapshot.effects.find(
    (e) => resolveSupportedPropertyKind(e.matchName, e.name, e.propertyName) === 'blur',
  );
  const chromaEff = snapshot.effects.find(
    (e) => resolveSupportedPropertyKind(e.matchName, e.name, e.propertyName) === 'chroma',
  );
  const flashEff = snapshot.effects.find(
    (e) => resolveSupportedPropertyKind(e.matchName, e.name, e.propertyName) === 'flash',
  );

  parts.push('# Single-Pass Pre-Sharpen + Extracted AEP Transform Filtergraph');
  parts.push('unsharp=luma_msize_x=5:luma_msize_y=5:luma_amount=1.15:chroma_amount=0.35,');

  if (scaleEff && scaleEff.keyframes.length > 0) {
    const startVal = interpolateKeyframes(scaleEff.keyframes, 0);
    const s = Array.isArray(startVal) ? Number(startVal[0] || 100) / 100 : Number(startVal || 100) / 100;
    const clamped = Math.max(1.0, Math.min(2.0, s)).toFixed(2);
    parts.push(`crop=iw/${clamped}:ih/${clamped},scale=iw:ih:flags=lanczos+accurate_rnd,`);
  }

  if (chromaEff && chromaEff.keyframes.length > 0) {
    parts.push('rgbashift=rh=5:bh=-5:edge=smear,');
  }

  if (flashEff && flashEff.keyframes.length > 0) {
    parts.push("eq=brightness='0.14*exp(-pow((t-0.12)/0.14,2))':contrast=1.06,");
  }

  if (blurEff && blurEff.keyframes.length > 0) {
    parts.push("gblur=sigma='1.6*exp(-pow(t/0.18,2))',");
  }

  parts.push('format=yuv420p');
  return parts.join('\n');
}

export function extractAndConvertAepFile(
  input: ArrayBuffer | Uint8Array | string,
  fileName = 'project.aep',
  options?: { strict?: boolean },
): AepExtractionResult {
  const bytes =
    typeof input === 'string'
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);

  const textUtf8 = decodeUtf8(bytes);
  const textLatin1 = decodeLatin1(bytes);
  const sourceFormat = detectSourceFormat(bytes, fileName, textUtf8);

  const rifxInfo = inspectRifxChunks(bytes);
  const parsed = parseAePropertySnapshot(bytes, fileName, { strict: options?.strict });
  const snapshot = parsed.snapshot;
  const warnings: AeUnsupportedPropertyWarning[] = parsed.warnings;

  const { assets, compositions, layers, expressionsCount } =
    extractAssetsAndCompositions(
      textUtf8.includes('<') || sourceFormat !== 'aep_binary' ? textUtf8 : textLatin1,
      rifxInfo.strings,
      snapshot,
      fileName,
    );

  const effects: AepExtractedEffectInfo[] = snapshot.effects.map((eff) => {
    const kind = resolveSupportedPropertyKind(eff.matchName, eff.name, eff.propertyName);
    const kfs =
      eff.keyframes && eff.keyframes.length > 0
        ? eff.keyframes
        : eff.properties?.[0]?.keyframes || [];
    return {
      name: eff.name,
      matchName: eff.matchName,
      propertyName: eff.propertyName || eff.properties?.[0]?.name || 'Value',
      supported: Boolean(kind),
      kind: kind || 'unsupported',
      keyframeCount: kfs.length,
      keyframes: kfs,
    };
  });

  const totalKeyframes = effects.reduce((sum, e) => sum + e.keyframeCount, 0);

  const converted: AepConversionOutputs = {
    snapshotJson: JSON.stringify(snapshot, null, 2),
    lottieJson: buildLottieFromSnapshot(snapshot),
    extendScriptJsx: buildExtendScriptJsx(snapshot),
    ffmpegFilterTxt: buildFfmpegFilterText(snapshot),
  };

  return {
    fileName,
    fileSizeBytes: bytes.byteLength,
    sourceFormat,
    headerMagic: rifxInfo.headerMagic || undefined,
    subFormat: rifxInfo.subFormat || undefined,
    compSize: snapshot.compSize || { width: 1080, height: 1080 },
    durationSec: snapshot.durationSec || 3,
    fps: 60,
    compositions,
    layers,
    assets,
    expressionsCount,
    chunks: rifxInfo.chunks,
    effects,
    warnings,
    totalKeyframes,
    snapshot,
    converted,
  };
}

/**
 * Generates a real binary Adobe RIFX `.aep` project file containing valid big-endian
 * chunks (`RIFX` -> `Egg!`, `LIST` Comp, `tdmn`, `tdsn`, `ldat` IEEE-754 float64 keyframes,
 * `Utf8` composition/layer/footage references) for immediate extraction and conversion testing.
 */
export function buildSampleAepBinary(projectName = 'Football_Warp_Chroma_Sample.aep'): Uint8Array {
  const encoder = new TextEncoder();

  const beChunk = (tag: string, payload: Uint8Array): Uint8Array => {
    const pad = payload.length % 2;
    const out = new Uint8Array(8 + payload.length + pad);
    for (let i = 0; i < 4; i++) out[i] = tag.charCodeAt(i);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, payload.length, false);
    out.set(payload, 8);
    return out;
  };

  const beList = (listType: string, children: Uint8Array[]): Uint8Array => {
    const innerLen = 4 + children.reduce((s, c) => s + c.length, 0);
    const payload = new Uint8Array(innerLen);
    for (let i = 0; i < 4; i++) payload[i] = listType.charCodeAt(i);
    let offset = 4;
    for (const c of children) {
      payload.set(c, offset);
      offset += c.length;
    }
    return beChunk('LIST', payload);
  };

  const float64Ldat = (values: number[]): Uint8Array => {
    const buf = new Uint8Array(values.length * 8);
    const dv = new DataView(buf.buffer);
    values.forEach((v, idx) => dv.setFloat64(idx * 8, v, false));
    return beChunk('ldat', buf);
  };

  const makeProp = (matchName: string, displayName: string, values: number[]) =>
    beList('tdgp', [
      beChunk('tdmn', encoder.encode(`${matchName}\0`)),
      beChunk('tdsn', encoder.encode(`${displayName}\0`)),
      float64Ldat(values),
    ]);

  const compList = beList('Comp', [
    beChunk('Utf8', encoder.encode('Main_Football_Edit_Comp\0')),
    beChunk('Utf8', encoder.encode('Match_Highlight_Raw.mp4\0')),
    beChunk('Utf8', encoder.encode('Stadium_Phonk_Beat.mp3\0')),
    beChunk('Utf8', encoder.encode('Montserrat-Bold.ttf\0')),
    makeProp('ADBE Scale', 'Scale', [124, 124, 100, 100, 118, 118, 102, 102]),
    makeProp('ADBE Position', 'Position', [14, -10, 0, 0, -12, 8, 0, 0]),
    makeProp('ADBE Rotate Z', 'Rotation', [-2.2, 0, 2.5, 0]),
    makeProp('S_WarpChroma', 'Warp Chroma', [11, 0, 14, 0]),
    makeProp('ADBE Glo2', 'Deep Glow', [0.85, 0.12, 0.92, 0.1]),
    makeProp('ADBE Gaussian Blur 2', 'Directional Velocity Blur', [2.4, 0, 2.1, 0]),
    makeProp('Particular', 'Trapcode Particular Sparkles', [100, 250]),
  ]);

  const rootChildren = [
    beChunk('Utf8', encoder.encode(`${projectName}\0`)),
    compList,
  ];
  const rootBodyLen = 4 + rootChildren.reduce((s, c) => s + c.length, 0);
  const root = new Uint8Array(8 + rootBodyLen);
  for (let i = 0; i < 4; i++) root[i] = 'RIFX'.charCodeAt(i);
  new DataView(root.buffer).setUint32(4, rootBodyLen, false);
  for (let i = 0; i < 4; i++) root[8 + i] = 'Egg!'.charCodeAt(i);
  let pos = 12;
  for (const child of rootChildren) {
    root.set(child, pos);
    pos += child.length;
  }
  return root;
}
