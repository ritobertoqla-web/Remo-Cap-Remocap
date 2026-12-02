import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type, type Part } from '@google/genai';
import type {
  AePropertySnapshot,
  AeUnsupportedPropertyWarning,
  AiEditAspect,
  AiEditSegment,
  AiEditStyle,
  AiFootballEditPlan,
  AiMediaMeta,
  AiUpscaleAnalysis,
  AiUpscaleTarget,
  ClipDebugLog,
  ExportQualitySettings,
  ManualClipCut,
  SuggestedCutPoint,
  SyncedBeatClip,
  VisualShotRange,
} from '../src/types/studio';
import {
  AE_BUILTIN_SNAPSHOT_PRESETS,
  applySnapshotAtTime,
  parseAePropertySnapshot,
  syncClipsToAudioBeats,
} from '../src/utils/aeSnapshotEngine';
import {
  assignDistinctShotSegments,
  buildFootballEditFilterComplex,
  buildUpscaleFilterGraph,
  buildVisualShotsFromCutTimes,
  clampAiSharpenPercent,
  computeRealtimeSharpenKernel,
  resolveAspectDimensions,
  sanitizeAiEditPlan,
} from '../src/utils/aiStudioRules';
import { detectQualityLabel } from '../src/utils/studioRules';

const execFileAsync = promisify(execFile);

const GEMINI_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
const INLINE_MEDIA_MAX_BYTES = 7 * 1024 * 1024;
const GEMINI_REQUEST_TIMEOUT_MS = 32_000;

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'Gemini API key is not configured. Please check or select your API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: GEMINI_REQUEST_TIMEOUT_MS,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractUpstreamErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Gemini AI request failed.');
  const jsonStart = raw.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart)) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (parsed?.error?.message) {
        const codePart = parsed.error.code ? ` (${parsed.error.code})` : '';
        return `${parsed.error.message}${codePart}`;
      }
    } catch {
      // Keep original string if not JSON
    }
  }
  return raw;
}

function isRetryableOrFallbackError(err: unknown): boolean {
  const msg = extractUpstreamErrorMessage(err).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('500') ||
    msg.includes('internal') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('abort') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  request: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'> & {
    thinkingLevel?: ThinkingLevel;
  },
  onProgressNote?: (label: string) => void,
) {
  let lastError: unknown;
  const { thinkingLevel, config, ...baseRequest } = request;

  for (let mIdx = 0; mIdx < GEMINI_MODELS.length; mIdx++) {
    const model = GEMINI_MODELS[mIdx];
    const maxAttemptsForModel = mIdx === 0 ? 2 : 3;

    for (let attempt = 1; attempt <= maxAttemptsForModel; attempt++) {
      try {
        const modelConfig = { ...(config || {}) } as Record<string, unknown>;
        if (model === 'gemini-4-hydrogen' && thinkingLevel) {
          modelConfig.thinkingConfig = { thinkingLevel };
        } else {
          delete modelConfig.thinkingConfig;
        }

        return await withTimeout(
          ai.models.generateContent({
            ...baseRequest,
            model,
            config: modelConfig,
          }),
          GEMINI_REQUEST_TIMEOUT_MS + 4000,
          `Gemini (${model})`,
        );
      } catch (err) {
        lastError = err;
        const canRecover = isRetryableOrFallbackError(err);
        if (!canRecover) {
          throw err;
        }

        if (attempt < maxAttemptsForModel) {
          if (onProgressNote) {
            onProgressNote(
              `AI server busy on ${model} — retrying (${attempt + 1}/${maxAttemptsForModel})...`,
            );
          }
          const delayMs = 1100 * attempt + Math.round(Math.random() * 350);
          await new Promise((r) => setTimeout(r, delayMs));
        } else if (mIdx < GEMINI_MODELS.length - 1) {
          if (onProgressNote) {
            onProgressNote(
              `Primary AI model busy — switching automatically to ${GEMINI_MODELS[mIdx + 1]}...`,
            );
          }
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    }
  }
  throw lastError;
}

function formatGeminiErrorMessage(err: unknown): string {
  const cleaned = extractUpstreamErrorMessage(err);
  const lower = cleaned.toLowerCase();
  if (
    lower.includes('permission_denied') ||
    lower.includes('api_key_invalid') ||
    lower.includes('403') ||
    lower.includes('400')
  ) {
    return `${cleaned} Please verify your Gemini API key in Settings > Secrets.`;
  }
  if (lower.includes('resource_exhausted') || lower.includes('429')) {
    return 'Gemini API quota exceeded (429). Please wait briefly or select a billing-enabled API key in Settings > Secrets.';
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return 'Gemini AI servers are experiencing temporary high demand (503). Automatic retries ran; please try again in a few moments.';
  }
  return cleaned;
}

export async function probeMediaFile(
  filePath: string,
  fileName: string,
  mimeType: string,
): Promise<AiMediaMeta & { hasAudio: boolean }> {
  const stat = fs.statSync(filePath);
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration,size,bit_rate:stream=codec_type,width,height,r_frame_rate,codec_name',
      '-of',
      'json',
      filePath,
    ],
    { shell: false, timeout: 25_000 },
  );

  const parsed = JSON.parse(stdout || '{}');
  const streams: Array<Record<string, unknown>> = Array.isArray(parsed.streams)
    ? parsed.streams
    : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const width = videoStream?.width ? Number(videoStream.width) : undefined;
  const height = videoStream?.height ? Number(videoStream.height) : undefined;
  let fps: number | undefined;
  if (typeof videoStream?.r_frame_rate === 'string') {
    const [numStr, denStr] = videoStream.r_frame_rate.split('/');
    const num = Number(numStr);
    const den = Number(denStr) || 1;
    if (Number.isFinite(num) && num > 0 && den > 0) {
      fps = Number((num / den).toFixed(2));
    }
  }

  const durationRaw = Number(parsed?.format?.duration);
  const durationSec = Number.isFinite(durationRaw) && durationRaw > 0
    ? Number(durationRaw.toFixed(2))
    : undefined;
  const bitRateRaw = Number(parsed?.format?.bit_rate);
  const bitRate = Number.isFinite(bitRateRaw) && bitRateRaw > 0
    ? Math.round(bitRateRaw)
    : undefined;

  return {
    fileName,
    mimeType,
    sizeBytes: stat.size,
    width,
    height,
    fps,
    durationSec,
    bitRate,
    hasAudio: Boolean(audioStream),
    qualityLabel: videoStream
      ? detectQualityLabel(width, height)
      : 'Audio Track',
  };
}

function normalizeMimeForGemini(mimeType: string, filePath: string, kind: 'video' | 'audio'): string {
  const clean = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (kind === 'video') {
    if (clean === 'video/mp4' || clean === 'video/quicktime' || clean === 'video/webm') {
      return clean;
    }
    if (filePath.toLowerCase().endsWith('.mov')) return 'video/quicktime';
    if (filePath.toLowerCase().endsWith('.webm')) return 'video/webm';
    return 'video/mp4';
  }
  if (
    clean === 'audio/mpeg' ||
    clean === 'audio/mp3' ||
    clean === 'audio/wav' ||
    clean === 'audio/x-wav' ||
    clean === 'audio/mp4' ||
    clean === 'audio/aac' ||
    clean === 'audio/ogg' ||
    clean === 'audio/flac'
  ) {
    return clean === 'audio/x-wav' ? 'audio/wav' : clean === 'audio/mp3' ? 'audio/mpeg' : clean;
  }
  if (filePath.toLowerCase().endsWith('.wav')) return 'audio/wav';
  if (filePath.toLowerCase().endsWith('.m4a') || filePath.toLowerCase().endsWith('.aac')) {
    return 'audio/aac';
  }
  if (filePath.toLowerCase().endsWith('.ogg')) return 'audio/ogg';
  return 'audio/mpeg';
}

async function prepareGeminiMediaPart(
  ai: GoogleGenAI,
  filePath: string,
  mimeType: string,
  kind: 'video' | 'audio',
): Promise<{ part: Part; uploadedName?: string }> {
  const safeMime = normalizeMimeForGemini(mimeType, filePath, kind);
  const stat = fs.statSync(filePath);

  if (stat.size <= INLINE_MEDIA_MAX_BYTES) {
    const b64 = fs.readFileSync(filePath).toString('base64');
    return {
      part: {
        inlineData: {
          mimeType: safeMime,
          data: b64,
        },
      },
    };
  }

  let uploaded: Awaited<ReturnType<GoogleGenAI['files']['upload']>> | undefined;
  for (let upAttempt = 1; upAttempt <= 3; upAttempt++) {
    try {
      uploaded = await withTimeout(
        ai.files.upload({
          file: filePath,
          config: { mimeType: safeMime },
        }),
        45_000,
        'Gemini file upload',
      );
      break;
    } catch (err) {
      if (!isRetryableOrFallbackError(err) || upAttempt >= 3) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1200 * upAttempt));
    }
  }

  if (!uploaded?.name) {
    throw new Error('Failed to register media file with Gemini AI.');
  }

  let current = uploaded;
  const started = Date.now();
  while (current.state === 'PROCESSING') {
    if (Date.now() - started > 90_000) {
      throw new Error('Timed out waiting for Gemini AI to index uploaded media.');
    }
    await new Promise((r) => setTimeout(r, 1500));
    current = await ai.files.get({ name: uploaded.name });
  }

  if (current.state === 'FAILED' || !current.uri) {
    throw new Error('Gemini AI could not read this media encoding.');
  }

  return {
    uploadedName: current.name,
    part: {
      fileData: {
        fileUri: current.uri,
        mimeType: current.mimeType || safeMime,
      },
    },
  };
}

async function cleanupUploadedFiles(ai: GoogleGenAI, names: Array<string | undefined>): Promise<void> {
  for (const name of names) {
    if (!name) continue;
    try {
      await ai.files.delete({ name });
    } catch {
      // Ignore cleanup errors
    }
  }
}

async function runFfmpegWithProgress(
  args: string[],
  expectedDurationSec: number,
  startPct: number,
  endPct: number,
  onProgress: (pct: number, label: string) => void,
  stageLabel: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-y', '-progress', 'pipe:1', '-nostats', ...args], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrBuf = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      const match = text.match(/out_time_ms=(\d+)/);
      if (match && expectedDurationSec > 0) {
        const outSec = Number(match[1]) / 1_000_000;
        const frac = Math.max(0, Math.min(1, outSec / expectedDurationSec));
        const pct = Math.round(startPct + frac * (endPct - startPct));
        onProgress(pct, stageLabel);
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 6000) {
        stderrBuf = stderrBuf.slice(-4000);
      }
    });

    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const tail = stderrBuf.trim().split('\n').slice(-4).join(' ');
        reject(new Error(`FFmpeg render failed (code ${code}): ${tail}`));
      }
    });
  });
}

/**
 * Inspects actual video frames via FFmpeg `select=gt(scene,...)` + `showinfo`
 * to detect real camera shot cuts so edits separate distinct visual shots instead
 * of overlapping or repeating the same scene.
 */
export async function detectVideoShotBoundaries(
  inputVideoPath: string,
  videoDurationSec: number,
): Promise<VisualShotRange[]> {
  const probeSceneCuts = async (threshold: number): Promise<number[]> => {
    try {
      const { stderr } = await execFileAsync(
        'ffmpeg',
        [
          '-v',
          'info',
          '-i',
          inputVideoPath,
          '-vf',
          `fps=12,scale=320:-2,select='gt(scene,${threshold})',showinfo`,
          '-f',
          'null',
          '-',
        ],
        { shell: false, timeout: 25_000, maxBuffer: 4 * 1024 * 1024 },
      );
      const matches = [...(stderr || '').matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/g)];
      return matches.map((m) => Number(m[1])).filter((n) => Number.isFinite(n));
    } catch {
      return [];
    }
  };

  let rawCuts = await probeSceneCuts(0.16);
  if (rawCuts.length < 2 && videoDurationSec > 4) {
    const subtleCuts = await probeSceneCuts(0.09);
    if (subtleCuts.length > rawCuts.length) {
      rawCuts = subtleCuts;
    }
  }

  const shots = buildVisualShotsFromCutTimes(rawCuts, videoDurationSec);
  console.log(
    `[detectVideoShotBoundaries] Found ${shots.length} distinct visual shots (${shots[0]?.source || 'none'}): ${shots
      .map((s) => `#${s.shotIndex}[${s.startSec.toFixed(2)}-${s.endSec.toFixed(2)}s]`)
      .join(', ')}`,
  );
  return shots;
}

export async function runAiUpscalePipeline(params: {
  inputVideoPath: string;
  outputVideoPath: string;
  previewVideoPath?: string;
  inputMeta: AiMediaMeta & { hasAudio: boolean };
  target: AiUpscaleTarget;
  sharpenPercent?: number;
  onStage: (status: 'analyzing_ai' | 'rendering_ffmpeg', pct: number, label: string) => void;
}): Promise<{
  analysis: AiUpscaleAnalysis;
  outputMeta: AiMediaMeta;
  previewGenerated: boolean;
}> {
  const ai = createGeminiClient();
  const uploadedNames: Array<string | undefined> = [];

  try {
    params.onStage('analyzing_ai', 15, 'Gemini AI inspecting frames, compression blocks & edge sharpness...');
    const media = await prepareGeminiMediaPart(
      ai,
      params.inputVideoPath,
      params.inputMeta.mimeType,
      'video',
    );
    uploadedNames.push(media.uploadedName);

    const promptText = `You are a cinema video restoration & super-resolution engineer.
Inspect this actual video carefully (metadata: ${params.inputMeta.width || '?'}x${params.inputMeta.height || '?'} @ ${params.inputMeta.fps || 30}fps, duration ${params.inputMeta.durationSec || '?'}s, user target: ${params.target}).

Analyze TRUE visual quality defects — NEVER recommend fake color filters, color saturation boosts, or LUT tints. Focus strictly on real quality reconstruction: compression macroblocks, mosquito noise, edge softness, motion blur, grain, and detail recovery.
Return calibrated JSON parameters:
- recommendedDenoise: number between 1.0 and 7.0 (higher only if noisy/blocky)
- recommendedSharpen: number between 0.25 and 0.80 (contrast-adaptive sharpness strength without ringing/halos)
- recommendedTarget: one of "native_master", "2k_qhd", "4k_uhd", "60fps_smooth"
- detectedIssues: 2-5 concise technical defects observed directly in this video
- sceneSummary: 1-2 sentences describing what appears in the video
- preserveNaturalColorsNote: confirm natural color fidelity preservation without color distortion
- aiTechnicalPlan: concise explanation of the reconstruction pipeline.`;

    const response = await generateContentWithRetry(
      ai,
      {
        contents: {
          parts: [media.part, { text: promptText }],
        },
        thinkingLevel: ThinkingLevel.LOW,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              sceneSummary: { type: Type.STRING },
              detectedIssues: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              recommendedDenoise: { type: Type.NUMBER },
              recommendedSharpen: { type: Type.NUMBER },
              recommendedTarget: { type: Type.STRING },
              preserveNaturalColorsNote: { type: Type.STRING },
              aiTechnicalPlan: { type: Type.STRING },
            },
            required: [
              'sceneSummary',
              'detectedIssues',
              'recommendedDenoise',
              'recommendedSharpen',
              'recommendedTarget',
              'preserveNaturalColorsNote',
              'aiTechnicalPlan',
            ],
          },
        },
      },
      (note) => {
        params.onStage('analyzing_ai', 18, note);
      },
    );

    const rawJson = (response.text || '{}').trim();
    const parsed = JSON.parse(rawJson) as Partial<AiUpscaleAnalysis>;
    const validTarget: AiUpscaleTarget =
      parsed.recommendedTarget === '4k_uhd' ||
      parsed.recommendedTarget === '2k_qhd' ||
      parsed.recommendedTarget === '60fps_smooth' ||
      parsed.recommendedTarget === 'native_master'
        ? parsed.recommendedTarget
        : params.target;

    const analysis: AiUpscaleAnalysis = {
      sceneSummary: String(parsed.sceneSummary || 'Video analyzed for super-resolution clarity reconstruction.'),
      detectedIssues: Array.isArray(parsed.detectedIssues) && parsed.detectedIssues.length > 0
        ? parsed.detectedIssues.map((s) => String(s)).slice(0, 6)
        : ['H.264 compression softness', 'Fine texture loss'],
      recommendedDenoise: Math.max(1.0, Math.min(7.0, Number(parsed.recommendedDenoise) || 2.8)),
      recommendedSharpen: Math.max(0.25, Math.min(0.8, Number(parsed.recommendedSharpen) || 0.55)),
      recommendedTarget: validTarget,
      preserveNaturalColorsNote: String(
        parsed.preserveNaturalColorsNote || 'Original colorimetry preserved untouched (no LUTs or oversaturation).',
      ),
      aiTechnicalPlan: String(
        parsed.aiTechnicalPlan || 'Multi-stage Lanczos super-scaling + temporal denoise + contrast-adaptive micro-detail restoration.',
      ),
    };

    params.onStage(
      'rendering_ffmpeg',
      38,
      'Reconstructing micro-detail, edge clarity & resolution (preserving natural color)...',
    );

    const hasUserSharpen =
      typeof params.sharpenPercent === 'number' && Number.isFinite(params.sharpenPercent);
    const effectiveCasStrength = hasUserSharpen
      ? Number(
          (
            computeRealtimeSharpenKernel(clampAiSharpenPercent(params.sharpenPercent)).ffmpegCasStrength *
              0.7 +
            analysis.recommendedSharpen * 0.3
          ).toFixed(2),
        )
      : analysis.recommendedSharpen;

    analysis.recommendedSharpen = Math.max(0.15, Math.min(0.88, effectiveCasStrength));

    const graph = buildUpscaleFilterGraph({
      srcWidth: params.inputMeta.width || 1280,
      srcHeight: params.inputMeta.height || 720,
      target: params.target,
      denoiseStrength: analysis.recommendedDenoise,
      sharpenStrength: analysis.recommendedSharpen,
    });

    const needsPreviewProxy = Boolean(
      params.previewVideoPath &&
        (graph.outWidth > 1440 || graph.outHeight > 1440 || (params.inputMeta.fps || 30) > 60),
    );
    const masterEndPct = needsPreviewProxy ? 86 : 96;

    const args: string[] = [
      '-i',
      params.inputVideoPath,
      '-vf',
      graph.filterChain,
      '-c:v',
      'libx264',
      '-crf',
      '16',
      '-preset',
      'fast',
      '-profile:v',
      'high',
      '-level:v',
      '5.1',
      '-pix_fmt',
      'yuv420p',
    ];

    if (params.target !== '60fps_smooth' && (params.inputMeta.fps || 30) > 60) {
      args.push('-r', '60');
    }

    if (params.inputMeta.hasAudio) {
      args.push('-c:a', 'aac', '-b:a', '256k');
    } else {
      args.push('-an');
    }
    args.push('-movflags', '+faststart', params.outputVideoPath);

    await runFfmpegWithProgress(
      args,
      params.inputMeta.durationSec || 10,
      38,
      masterEndPct,
      (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
      `Rendering ${graph.outWidth}×${graph.outHeight} enhanced master...`,
    );

    let previewGenerated = false;
    if (needsPreviewProxy && params.previewVideoPath) {
      const previewScale =
        graph.outWidth >= graph.outHeight
          ? 'scale=1280:-2:flags=lanczos'
          : 'scale=-2:1280:flags=lanczos';
      const previewFps =
        params.target === '60fps_smooth'
          ? 60
          : Math.min(60, Math.max(24, Math.round(params.inputMeta.fps || 30)));
      await runFfmpegWithProgress(
        [
          '-i',
          params.outputVideoPath,
          '-vf',
          `${previewScale},fps=${previewFps},format=yuv420p`,
          '-c:v',
          'libx264',
          '-crf',
          '19',
          '-preset',
          'veryfast',
          '-profile:v',
          'main',
          '-level:v',
          '4.1',
          '-an',
          '-movflags',
          '+faststart',
          params.previewVideoPath,
        ],
        params.inputMeta.durationSec || 10,
        86,
        97,
        (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
        'Preparing mobile-compatible Before/After comparison preview...',
      );
      previewGenerated = fs.existsSync(params.previewVideoPath);
    }

    const probedOut = await probeMediaFile(
      params.outputVideoPath,
      `ai-enhanced-${params.inputMeta.fileName.replace(/\.[^.]+$/, '')}.mp4`,
      'video/mp4',
    );

    return {
      analysis,
      outputMeta: probedOut,
      previewGenerated,
    };
  } catch (err) {
    throw new Error(formatGeminiErrorMessage(err));
  } finally {
    await cleanupUploadedFiles(ai, uploadedNames);
  }
}

function computeHighMasterBitrateKbps(
  width: number,
  height: number,
  fps: number,
  inputBitRateBps?: number,
): number {
  const pixelsPerSec = Math.max(1, width * height * fps);
  // ~0.22 bits per pixel for crisp master football motion without compression blocking
  const pixelBasedKbps = Math.round((pixelsPerSec * 0.22) / 1000);
  const sourceKbps = inputBitRateBps ? Math.round((inputBitRateBps / 1000) * 1.45) : 0;
  return Math.max(14_000, Math.min(48_000, Math.max(pixelBasedKbps, sourceKbps)));
}

/**
 * Single-pass high-quality renderer:
 * 1. Restores original frame quality FIRST (hqdn3d denoise + cas/unsharp) before AE snapshot/transitions
 * 2. Executes keyframe-interpolated `ae-property-snapshot` + beat-synced 0.2-0.3s transitions in one pass
 * 3. Preserves original width, height (when aspect === 'original'), and fps at high bitrate
 * 4. Synchronizes audio stream cleanly without drift & emits full per-clip Debug Logs.
 */
export async function renderHighQualityVideo(params: {
  inputVideoPath: string;
  inputAudioPath?: string;
  outputVideoPath: string;
  videoMeta: AiMediaMeta & { hasAudio: boolean };
  audioMeta?: AiMediaMeta;
  segments: AiEditSegment[];
  syncedClips: SyncedBeatClip[];
  aspect: AiEditAspect;
  aeSnapshot: AePropertySnapshot;
  snapshotWarnings?: AeUnsupportedPropertyWarning[];
  denoiseStrength?: number;
  sharpenStrength?: number;
  enableTransitions?: boolean;
  pureSnapshotOnly?: boolean;
  onProgress: (pct: number, label: string) => void;
}): Promise<{
  outputMeta: AiMediaMeta;
  exportSettings: ExportQualitySettings;
  debugLogs: ClipDebugLog[];
}> {
  const pureSnapshotOnly = Boolean(params.pureSnapshotOnly);
  const enableTransitions = Boolean(params.enableTransitions) && !pureSnapshotOnly;
  const srcWidth = params.videoMeta.width || 1080;
  const srcHeight = params.videoMeta.height || 1080;
  const srcFps =
    params.videoMeta.fps && Number.isFinite(params.videoMeta.fps) && params.videoMeta.fps >= 12
      ? Number(params.videoMeta.fps.toFixed(2))
      : 30;

  const { width: outWidth, height: outHeight } = resolveAspectDimensions(
    srcWidth,
    srcHeight,
    params.aspect,
  );
  const outFps = srcFps;

  const denoiseStrength = Math.max(0.5, Math.min(6, Number(params.denoiseStrength) || 2.4));
  const sharpenStrength = Math.max(0.2, Math.min(0.85, Number(params.sharpenStrength) || 0.52));
  const bitrateKbps = computeHighMasterBitrateKbps(
    outWidth,
    outHeight,
    outFps,
    params.videoMeta.bitRate,
  );

  const exportSettings: ExportQualitySettings = {
    width: outWidth,
    height: outHeight,
    fps: outFps,
    bitrateKbps,
    crf: 13,
    singlePass: true,
    qualityPreEnhanced: true,
    denoiseStrength: Number(denoiseStrength.toFixed(2)),
    sharpenStrength: Number(sharpenStrength.toFixed(2)),
    audioSynced: Boolean(params.inputAudioPath),
  };

  const audioDur = Math.max(2, params.audioMeta?.durationSec || 30);
  const { filterComplex, estimatedOutputSec } = buildFootballEditFilterComplex({
    segments: params.segments,
    outWidth,
    outHeight,
    outFps,
    audioDurationSec: audioDur,
    denoiseStrength,
    sharpenStrength,
    aeSnapshot: params.aeSnapshot,
    enableTransitions,
    pureSnapshotOnly,
  });

  const audioInputArgs = params.inputAudioPath
    ? ['-stream_loop', '-1', '-i', params.inputAudioPath]
    : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'];

  const args: string[] = [
    '-i',
    params.inputVideoPath,
    ...audioInputArgs,
    '-filter_complex',
    filterComplex,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-b:v',
    `${bitrateKbps}k`,
    '-maxrate',
    `${Math.round(bitrateKbps * 1.35)}k`,
    '-bufsize',
    `${bitrateKbps * 2}k`,
    '-preset',
    'fast',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(outFps),
    '-c:a',
    'aac',
    '-b:a',
    '256k',
    '-ar',
    '48000',
    '-shortest',
    '-movflags',
    '+faststart',
    params.outputVideoPath,
  ];

  await runFfmpegWithProgress(
    args,
    estimatedOutputSec,
    42,
    97,
    params.onProgress,
    `Single-pass master ${outWidth}×${outHeight} @ ${outFps}fps (${Math.round(bitrateKbps / 1000)} Mbps)...`,
  );

  const probedOut = await probeMediaFile(
    params.outputVideoPath,
    `ai-football-edit-${Date.now()}.mp4`,
    'video/mp4',
  );

  const actualExportSettings: ExportQualitySettings = {
    ...exportSettings,
    width: probedOut.width || outWidth,
    height: probedOut.height || outHeight,
    fps: probedOut.fps || outFps,
    bitrateKbps: probedOut.bitRate ? Math.round(probedOut.bitRate / 1000) : bitrateKbps,
  };

  // Build complete Debug Log for every clip
  const debugLogs: ClipDebugLog[] = params.syncedClips.map((clip, idx) => {
    const evalT = Number(Math.max(0, clip.peakTime - clip.start).toFixed(3));
    const snapEval = applySnapshotAtTime(params.aeSnapshot, evalT, {
      clipStart: clip.start,
      clipEnd: clip.end,
      width: actualExportSettings.width,
      height: actualExportSettings.height,
      transitionEffect: clip.effect,
      transitionProgress: enableTransitions ? 0.5 : undefined,
      disableTransitions: !enableTransitions,
      reverseDirection: clip.reverseDirection,
      logWarnings: true,
    });

    const combinedWarnings = [...(params.snapshotWarnings || []), ...snapEval.warnings];
    const dedupWarnings = combinedWarnings.filter(
      (w, wIdx, arr) =>
        arr.findIndex(
          (o) => o.matchName === w.matchName && o.propertyName === w.propertyName,
        ) === wIdx,
    );

    const appliedEffectsAtPeak = [
      ...snapEval.appliedEffects,
      {
        effectName: pureSnapshotOnly
          ? 'Pure AE File Only (App FX Disabled)'
          : enableTransitions
            ? `Transition (${clip.transitionType})`
            : 'Direct Cut (Transitions OFF)',
        matchName: pureSnapshotOnly
          ? 'PURE_AE_SNAPSHOT'
          : enableTransitions
            ? `XFADE:${clip.transitionType}`
            : 'DIRECT_CONCAT',
        property: 'Duration',
        valueAtPeak: enableTransitions
          ? `${clip.transitionDurationSec}s @ beat ${clip.nearestBeat.toFixed(2)}s`
          : '0s',
      },
      {
        effectName: enableTransitions
          ? `Segment FX (${clip.effect})`
          : `AE Snapshot Transform`,
        matchName: enableTransitions ? `FX:${clip.effect}` : 'AE_SNAPSHOT',
        property: 'Scale / Transform at Peak',
        valueAtPeak: `scale=${snapEval.scale}x, pos=[${snapEval.x},${snapEval.y}], rot=${snapEval.rotationDeg}deg, opacity=${snapEval.opacity}, rev=${snapEval.reverseActive}`,
      },
    ];

    return {
      clipIndex: idx + 1,
      clipType: clip.clipType,
      start: clip.start,
      end: clip.end,
      peakTime: clip.peakTime,
      nearestBeat: clip.nearestBeat,
      transitionDurationSec: enableTransitions ? clip.transitionDurationSec : 0,
      appliedPreset: clip.appliedPreset,
      warnings: dedupWarnings,
      exportSettings: actualExportSettings,
      appliedEffectsAtPeak,
    };
  });

  console.log(
    `[renderHighQualityVideo] Exported ${actualExportSettings.width}x${actualExportSettings.height} @ ${actualExportSettings.fps}fps (${actualExportSettings.bitrateKbps} kbps). Clip Debug Logs:\n${JSON.stringify(debugLogs, null, 2)}`,
  );

  return {
    outputMeta: probedOut,
    exportSettings: actualExportSettings,
    debugLogs,
  };
}

export async function runAiFootballEditPipeline(params: {
  inputVideoPath: string;
  inputAudioPath?: string;
  outputVideoPath: string;
  videoMeta: AiMediaMeta & { hasAudio: boolean };
  audioMeta?: AiMediaMeta;
  style: AiEditStyle;
  aspect: AiEditAspect;
  aeSnapshotRaw?: unknown;
  beatTimes?: number[];
  denoiseStrength?: number;
  sharpenPercent?: number;
  enableTransitions?: boolean;
  pureSnapshotOnly?: boolean;
  strictAeMode?: boolean;
  manualCuts?: ManualClipCut[];
  beatHints?: {
    bpm?: number;
    suggestedCuts?: SuggestedCutPoint[];
  };
  onStage: (status: 'analyzing_ai' | 'rendering_ffmpeg', pct: number, label: string) => void;
}): Promise<{
  plan: AiFootballEditPlan;
  outputMeta: AiMediaMeta;
}> {
  const pureSnapshotOnly = Boolean(params.pureSnapshotOnly);
  const strictAeMode = Boolean(params.strictAeMode);
  const enableTransitions = Boolean(params.enableTransitions) && !pureSnapshotOnly;

  // Parse & validate optional user ae-property-snapshot JSON or load built-in preset snapshot
  let activeSnapshot: AePropertySnapshot = AE_BUILTIN_SNAPSHOT_PRESETS[params.style];
  let snapshotWarnings: AeUnsupportedPropertyWarning[] = [];
  if (params.aeSnapshotRaw) {
    const parsedSnap = parseAePropertySnapshot(params.aeSnapshotRaw, undefined, {
      strict: strictAeMode,
    });
    activeSnapshot = parsedSnap.snapshot;
    snapshotWarnings = parsedSnap.warnings;
    for (const w of snapshotWarnings) {
      console.warn(`[runAiFootballEditPipeline] ${w.unsupportedReason}`);
    }
  }

  const videoDur = params.videoMeta.durationSec || 10;
  const sharpenStr =
    typeof params.sharpenPercent === 'number' && Number.isFinite(params.sharpenPercent)
      ? computeRealtimeSharpenKernel(clampAiSharpenPercent(params.sharpenPercent)).ffmpegCasStrength
      : 0.52;

  // Fast direct path when the user trimmed explicit clips in Clip Cutter
  if (Array.isArray(params.manualCuts) && params.manualCuts.length > 0) {
    const beatList = (params.beatTimes || []).filter((t) => Number.isFinite(t) && t >= 0);
    const manualSyncedClips: SyncedBeatClip[] = params.manualCuts.map((cut, idx) => {
      const start = Number(Math.max(0, Math.min(videoDur - 0.25, cut.startSec)).toFixed(3));
      const end = Number(Math.min(videoDur, Math.max(start + 0.25, cut.endSec)).toFixed(3));
      const peakTime = Number(((start + end) * 0.5).toFixed(3));
      const nearestBeat =
        beatList.length > 0
          ? Number(
              beatList
                .reduce((best, b) =>
                  Math.abs(b - peakTime) < Math.abs(best - peakTime) ? b : best,
                )
                .toFixed(3),
            )
          : peakTime;
      return {
        index: idx + 1,
        clipType: cut.label || `Manual Cut #${idx + 1}`,
        start,
        end,
        peakTime,
        nearestBeat,
        beatOffsetSec: Number((nearestBeat - peakTime).toFixed(3)),
        transitionDurationSec: enableTransitions ? 0.25 : 0,
        transitionType: enableTransitions ? 'hblur' : 'none',
        speedMultiplier: Math.max(0.25, Math.min(3, Number(cut.speedMultiplier) || 1)),
        reverseDirection: cut.reverseDirection || 'forward',
        effect: 'warp_chroma',
        appliedPreset: activeSnapshot.name || params.style,
        description: `User trimmed clip [${start.toFixed(2)}s–${end.toFixed(2)}s]`,
      };
    });

    const manualSegments: AiEditSegment[] = manualSyncedClips.map((sc) => ({
      index: sc.index,
      sourceStartSec: sc.start,
      sourceEndSec: sc.end,
      speedMultiplier: sc.speedMultiplier,
      reverseDirection: sc.reverseDirection,
      effect: sc.effect,
      transition: sc.transitionType,
      beatTimeSec: sc.nearestBeat,
      aiReason: sc.description || `Clip #${sc.index}`,
      clipType: sc.clipType,
      peakTimeSec: sc.peakTime,
      nearestBeatSec: sc.nearestBeat,
      transitionDurationSec: sc.transitionDurationSec,
      appliedPreset: sc.appliedPreset,
    }));

    params.onStage(
      'rendering_ffmpeg',
      42,
      `Rendering ${manualSegments.length} trimmed clips with pre-enhance & ${activeSnapshot.name || 'AE Snapshot'} (${enableTransitions ? 'Transitions ON' : 'Transitions OFF'})...`,
    );

    const rendered = await renderHighQualityVideo({
      inputVideoPath: params.inputVideoPath,
      inputAudioPath: params.inputAudioPath,
      outputVideoPath: params.outputVideoPath,
      videoMeta: params.videoMeta,
      audioMeta: params.audioMeta,
      segments: manualSegments,
      syncedClips: manualSyncedClips,
      aspect: params.aspect,
      aeSnapshot: activeSnapshot,
      snapshotWarnings,
      denoiseStrength: params.denoiseStrength ?? 2.4,
      sharpenStrength: sharpenStr,
      enableTransitions,
      pureSnapshotOnly,
      onProgress: (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
    });

    return {
      plan: {
        videoSummary: `Rendered ${manualSegments.length} custom trimmed clips directly with ${activeSnapshot.name || 'After Effects preset'}.`,
        songVibe: params.inputAudioPath ? 'User audio track synced' : 'Direct cut timeline',
        bpmEstimate: params.beatHints?.bpm || 128,
        detectedMoments: manualSyncedClips.map((c) => ({
          startSec: c.start,
          endSec: c.end,
          momentType: 'shot',
          description: c.clipType,
          importanceScore: 9,
          suggestedAction: `${c.speedMultiplier}x ${c.reverseDirection}`,
        })),
        beatMarkers: [],
        editSegments: manualSegments,
        appliedSnapshotName: activeSnapshot.name || params.style,
        syncedClips: manualSyncedClips,
        snapshotWarnings,
        exportSettings: rendered.exportSettings,
        debugLogs: rendered.debugLogs,
      },
      outputMeta: rendered.outputMeta,
    };
  }

  const ai = createGeminiClient();
  const uploadedNames: Array<string | undefined> = [];

  try {
    params.onStage(
      'analyzing_ai',
      15,
      'Gemini AI watching every football shot & listening to your song beats...',
    );

    if (!params.inputAudioPath || !params.audioMeta) {
      throw new Error('Please upload a song or add clip cuts in the Clip Cutter.');
    }

    const [videoPartRes, audioPartRes, visualShots] = await Promise.all([
      prepareGeminiMediaPart(ai, params.inputVideoPath, params.videoMeta.mimeType, 'video'),
      prepareGeminiMediaPart(ai, params.inputAudioPath, params.audioMeta.mimeType, 'audio'),
      detectVideoShotBoundaries(params.inputVideoPath, videoDur),
    ]);
    uploadedNames.push(videoPartRes.uploadedName, audioPartRes.uploadedName);

    const audioDur = params.audioMeta.durationSec || 20;

    const styleDesc =
      params.style === 'viral_beat_montage'
        ? 'Viral TikTok/Reels Football Edit (Reference Style): open with a clean smooth buildup shot leading right into the first vocal/beat hit, fire a bright exposure flash ("flash_impact" + "fadewhite") and whip blur ("hblur" / "whip_pan"), then cut rapidly (0.65s-1.15s) across STRICTLY DISTINCT visual shots with punchy zoom whips, clean glow hits, and razor-sharp dark+bright clarity.'
        : params.style === 'pro_warp_reverse'
          ? 'Modern Pro After Effects football edit: combine Warp Chroma lens/chromatic drops ("warp_chroma"), crisp Deep Glow hits ("deep_glow_hit"), directional Zoom Whip In/Out ("zoom_whip_in", "zoom_whip_out"), strategic REVERSE & BOOMERANG rebound cuts right before drops, and swish blur / squeeze whip transitions ("hblur", "squeezeh", "fadewhite", "diagtl").'
          : params.style === 'twixtor_velocity'
            ? 'Smooth Twixtor velocity ramps: fast 1.8x-2.4x zoom_whip_in buildups with reverse pre-drop rebounds into razor-sharp 0.45x-0.62x slow-motion on skill/goal beat drops.'
            : params.style === 'aggressive_phonk'
              ? 'High-energy aggressive phonk football edit: rapid beat cuts, heavy warp_chroma, shake_warp, rgb_glitch, flash_impact, and punchy reverse echoes on bass hits.'
              : 'After Effects Beat-Sync pro football edit: balanced zoom_whip_in buildups, warp_chroma & deep_glow_hit on beat drops, shake_warp on shots/goals, and clean shot separation.';

    const shotsSection =
      visualShots.length > 0
        ? `\nDETECTED DISTINCT VISUAL CAMERA SHOTS IN SOURCE VIDEO (${visualShots.length} shots):\n${visualShots
            .slice(0, 14)
            .map(
              (s) =>
                `- Shot #${s.shotIndex}: ${s.startSec.toFixed(2)}s to ${s.endSec.toFixed(2)}s (${s.durationSec.toFixed(2)}s, ${s.source})`,
            )
            .join('\n')}\nCRITICAL RULE: Every edit segment MUST stay strictly inside ONE distinct Shot range above and NEVER repeat the same shot consecutively.\n`
        : '';

    const activeHints = (params.beatHints?.suggestedCuts || []).filter((c) => c.enabled !== false);
    const beatHintsSection =
      activeHints.length > 0
        ? `\nMEASURED REAL-TIME AUDIO BEAT GRID (${params.beatHints?.bpm || 128} BPM):\nUse these measured optimal beat cut timestamps as rhythmic anchors for your cut transitions, reverse rebounds & speed ramps:\n${activeHints
            .slice(0, 12)
            .map(
              (c) =>
                `- Beat #${c.index} @ ${c.beatTimeSec.toFixed(2)}s (${c.intensity}, ${c.suggestedSpeed}x, dir=${c.reverseDirection || 'forward'}, fx=${c.suggestedEffect})`,
            )
            .join('\n')}\n`
        : '';

    const promptText = `You are an elite After Effects football video editor powered by multimodal vision + audio beat intelligence.
You are given:
1. A football video (duration strictly ${videoDur.toFixed(2)} seconds).
2. A music track chosen by the user (duration ${audioDur.toFixed(2)} seconds).
Requested editing style: ${styleDesc}
${shotsSection}${beatHintsSection}
TASKS:
1. Watch the ENTIRE football video and distinguish every distinct moment/shot (detectedMoments): goals, shots, dribbles, skill moves, tackles, passes, sprints, celebrations, crowd reactions, or slow buildup.
2. Listen closely to the uploaded song and identify its BPM, mood, and exact beat hits / drops (beatMarkers).
3. Design an exciting, non-boring After Effects edit sequence (editSegments, between 4 and 11 cuts):
   - Separate and select distinct camera shots from the video (never overlap or repeat the same visual shot twice in a row).
   - Sync dramatic moments & beat drops with crisp exposure flashes ("flash_impact"), whip pans ("whip_pan"), zoom whips ("zoom_whip_in"/"zoom_whip_out"), and Deep Glow hits ("deep_glow_hit").
   - Use reverseDirection strategically ("reverse" or "boomerang" on 1 to 2 anticipation cuts and "forward" for primary action & slow-mo drops).
   - All sourceStartSec and sourceEndSec MUST stay strictly between 0 and ${videoDur.toFixed(2)}.
   - Choose effect per segment ONLY from: "warp_chroma", "zoom_whip_in", "zoom_whip_out", "deep_glow_hit", "shake_warp", "zoom_punch", "flash_impact", "camera_shake", "rgb_glitch", "whip_pan", "smooth_dissolve".
   - Choose transition ONLY from: "hblur", "squeezeh", "squeezev", "smoothleft", "smoothright", "smoothup", "radial", "diagtl", "diagbr", "circleopen", "fadewhite", "fadeblack".
   - Explain clearly in aiReason which distinct shot is happening and why this effect & timing syncs with the song beat.`;

    const response = await generateContentWithRetry(
      ai,
      {
        contents: {
          parts: [videoPartRes.part, audioPartRes.part, { text: promptText }],
        },
        thinkingLevel: ThinkingLevel.MEDIUM,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              videoSummary: { type: Type.STRING },
              songVibe: { type: Type.STRING },
              bpmEstimate: { type: Type.NUMBER },
              detectedMoments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    startSec: { type: Type.NUMBER },
                    endSec: { type: Type.NUMBER },
                    momentType: { type: Type.STRING },
                    description: { type: Type.STRING },
                    importanceScore: { type: Type.NUMBER },
                    suggestedAction: { type: Type.STRING },
                  },
                  required: ['startSec', 'endSec', 'momentType', 'description', 'importanceScore'],
                },
              },
              beatMarkers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    timeSec: { type: Type.NUMBER },
                    intensity: { type: Type.STRING },
                    label: { type: Type.STRING },
                  },
                  required: ['timeSec', 'intensity', 'label'],
                },
              },
              editSegments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    sourceStartSec: { type: Type.NUMBER },
                    sourceEndSec: { type: Type.NUMBER },
                    speedMultiplier: { type: Type.NUMBER },
                    reverseDirection: { type: Type.STRING },
                    effect: { type: Type.STRING },
                    transition: { type: Type.STRING },
                    beatTimeSec: { type: Type.NUMBER },
                    aiReason: { type: Type.STRING },
                  },
                  required: [
                    'sourceStartSec',
                    'sourceEndSec',
                    'speedMultiplier',
                    'reverseDirection',
                    'effect',
                    'transition',
                    'aiReason',
                  ],
                },
              },
            },
            required: [
              'videoSummary',
              'songVibe',
              'bpmEstimate',
              'detectedMoments',
              'beatMarkers',
              'editSegments',
            ],
          },
        },
      },
      (note) => {
        params.onStage('analyzing_ai', 18, note);
      },
    );

    const rawJson = (response.text || '{}').trim();
    const parsed = JSON.parse(rawJson) as Partial<AiFootballEditPlan>;
    const cleanPlan = sanitizeAiEditPlan(parsed, videoDur, Math.max(audioDur, 12));

    // Combine measured audio beats + Gemini beat markers for accurate beatTimes[]
    const combinedBeatTimes = Array.from(
      new Set([
        ...(params.beatTimes || []),
        ...activeHints.map((c) => c.beatTimeSec),
        ...cleanPlan.beatMarkers.map((b) => b.timeSec),
      ]),
    )
      .filter((t) => Number.isFinite(t) && t >= 0)
      .sort((a, b) => a - b);

    // Enforce genuine visual shot separation using FFmpeg-detected shot boundaries
    const distinctSegments = assignDistinctShotSegments({
      visualShots,
      beatTimes: combinedBeatTimes,
      style: params.style,
      videoDurationSec: videoDur,
      audioDurationSec: Math.max(audioDur, 12),
      existingSegments: cleanPlan.editSegments,
      appliedPreset: activeSnapshot.name || params.style,
    });

    const syncedMetaClips = syncClipsToAudioBeats({
      detectedShots: distinctSegments.map((seg) => ({
        clipType: seg.clipType || 'shot',
        peakTime: Number(((seg.sourceStartSec + seg.sourceEndSec) * 0.5).toFixed(3)),
        description: seg.aiReason,
        speedMultiplier: seg.speedMultiplier,
        effect: seg.effect,
        reverseDirection: seg.reverseDirection,
        transitionType: seg.transition,
      })),
      beatTimes: combinedBeatTimes,
      videoDurationSec: videoDur,
      transitionDurationSec: 0.24,
      appliedPreset: activeSnapshot.name || params.style,
    });

    // Preserve strict camera-cut boundaries [sourceStartSec, sourceEndSec] from distinctSegments
    const syncedClips: SyncedBeatClip[] = syncedMetaClips.map((sc, idx) => {
      const seg = distinctSegments[idx];
      return {
        ...sc,
        start: seg.sourceStartSec,
        end: seg.sourceEndSec,
        peakTime: Number(((seg.sourceStartSec + seg.sourceEndSec) * 0.5).toFixed(3)),
        transitionDurationSec: enableTransitions ? seg.transitionDurationSec || sc.transitionDurationSec : 0,
        transitionType: enableTransitions ? seg.transition || sc.transitionType : 'none',
      };
    });

    const syncedRenderSegments: AiEditSegment[] = distinctSegments.map((seg, idx) => ({
      ...seg,
      index: idx + 1,
      beatTimeSec: syncedClips[idx]?.nearestBeat ?? seg.beatTimeSec,
      nearestBeatSec: syncedClips[idx]?.nearestBeat ?? seg.nearestBeatSec,
      transitionDurationSec: syncedClips[idx]?.transitionDurationSec ?? (enableTransitions ? 0.24 : 0),
    }));

    cleanPlan.editSegments = syncedRenderSegments;
    cleanPlan.syncedClips = syncedClips;
    cleanPlan.appliedSnapshotName = activeSnapshot.name || params.style;
    cleanPlan.snapshotWarnings = snapshotWarnings;

    params.onStage(
      'rendering_ffmpeg',
      42,
      `Rendering ${syncedRenderSegments.length} beat-synced clips with pre-denoise/sharpen & ${activeSnapshot.name || 'AE Snapshot'}...`,
    );

    const rendered = await renderHighQualityVideo({
      inputVideoPath: params.inputVideoPath,
      inputAudioPath: params.inputAudioPath,
      outputVideoPath: params.outputVideoPath,
      videoMeta: params.videoMeta,
      audioMeta: params.audioMeta,
      segments: syncedRenderSegments,
      syncedClips,
      aspect: params.aspect,
      aeSnapshot: activeSnapshot,
      snapshotWarnings,
      denoiseStrength: params.denoiseStrength ?? 2.4,
      sharpenStrength: sharpenStr,
      enableTransitions,
      pureSnapshotOnly,
      onProgress: (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
    });

    cleanPlan.exportSettings = rendered.exportSettings;
    cleanPlan.debugLogs = rendered.debugLogs;

    return {
      plan: cleanPlan,
      outputMeta: rendered.outputMeta,
    };
  } catch (err) {
    throw new Error(formatGeminiErrorMessage(err));
  } finally {
    await cleanupUploadedFiles(ai, uploadedNames);
  }
}
