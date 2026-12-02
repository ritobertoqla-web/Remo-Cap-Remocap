import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type, type Part } from '@google/genai';
import type {
  AiMediaMeta,
  AiUpscaleAnalysis,
  AiUpscaleTarget,
  TopazRenderReport,
  TopazSettingsConfig,
} from '../src/types/studio';
import {
  buildUpscaleFilterGraph,
  clampAiSharpenPercent,
  computeRealtimeSharpenKernel,
} from '../src/utils/aiStudioRules';
import { detectQualityLabel } from '../src/utils/studioRules';
import {
  buildTopazFfmpegPlan,
  sanitizeTopazSettings,
} from '../src/utils/topazEngine';
import { restoreVideoFacesWithTopazEncoder } from './neuralFaceRestorer';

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

export async function runTopazRealPipeline(params: {
  inputVideoPath: string;
  outputVideoPath: string;
  previewVideoPath?: string;
  inputMeta: AiMediaMeta & { hasAudio: boolean };
  settings: TopazSettingsConfig;
  importedPresetName?: string;
  onStage: (status: 'rendering_ffmpeg', pct: number, label: string) => void;
}): Promise<{
  outputMeta: AiMediaMeta;
  report: TopazRenderReport;
  previewGenerated: boolean;
}> {
  const cleanSettings = sanitizeTopazSettings(params.settings);
  const plan = buildTopazFfmpegPlan(cleanSettings, {
    width: params.inputMeta.width,
    height: params.inputMeta.height,
    fps: params.inputMeta.fps,
    durationSec: params.inputMeta.durationSec,
  });

  const trfPath = plan.needsTwoPassStab
    ? `${params.outputVideoPath}.trf`
    : undefined;

  try {
    const durationSec = params.inputMeta.durationSec || 10;

    if (plan.needsTwoPassStab && trfPath) {
      params.onStage(
        'rendering_ffmpeg',
        12,
        `Topaz Stabilization Pass 1 (${plan.modelLabel}): analyzing camera shake...`,
      );
      const escapedTrf = trfPath.replace(/\\/g, '/').replace(/:/g, '\\:');
      await runFfmpegWithProgress(
        [
          '-i',
          params.inputVideoPath,
          '-vf',
          `vidstabdetect=shakiness=6:accuracy=12:result='${escapedTrf}'`,
          '-f',
          'null',
          '-',
        ],
        durationSec,
        12,
        34,
        (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
        'Topaz Stabilization Pass 1: computing motion vectors...',
      );
    }

    const renderStartPct = plan.needsTwoPassStab ? 36 : 18;
    const needsPreviewProxy = Boolean(
      params.previewVideoPath &&
        (plan.outWidth > 1440 ||
          plan.outHeight > 1440 ||
          plan.targetFps > 60 ||
          plan.codec === 'h265'),
    );
    const renderEndPct = needsPreviewProxy ? 86 : 96;

    const graph = plan.buildFilterGraph(trfPath);

    const encoderTailArgs: string[] = [];
    if (plan.codec === 'h265') {
      encoderTailArgs.push(
        '-c:v',
        'libx265',
        '-crf',
        String(plan.crf),
        '-preset',
        'faster',
        '-tag:v',
        'hvc1',
        '-pix_fmt',
        'yuv420p',
      );
    } else {
      encoderTailArgs.push(
        '-c:v',
        'libx264',
        '-crf',
        String(plan.crf),
        '-preset',
        'faster',
        '-profile:v',
        'high',
        '-level:v',
        '5.1',
        '-pix_fmt',
        'yuv420p',
      );
    }

    if (params.inputMeta.hasAudio) {
      encoderTailArgs.push('-c:a', 'aac', '-b:a', '256k');
    } else {
      encoderTailArgs.push('-an');
    }
    encoderTailArgs.push('-movflags', '+faststart');

    let usedNeuralFaceRecovery = false;
    let facesRestoredCount = 0;

    if (
      plan.faceRecoveryEnabled &&
      params.inputMeta.width &&
      params.inputMeta.height
    ) {
      usedNeuralFaceRecovery = true;
      params.onStage(
        'rendering_ffmpeg',
        renderStartPct,
        `Topaz ${plan.modelLabel} + Neural Face AI: initializing RetinaFace & GPEN-BFR...`,
      );

      const filterArgs: string[] = [];
      if (graph.useFilterComplex) {
        filterArgs.push(
          '-filter_complex',
          graph.graphString,
          '-map',
          graph.outputPad || '[vout]',
        );
        if (params.inputMeta.hasAudio) {
          filterArgs.push('-map', '1:a?');
        }
      } else {
        filterArgs.push('-vf', graph.graphString, '-map', '0:v');
        if (params.inputMeta.hasAudio) {
          filterArgs.push('-map', '1:a?');
        }
      }

      const faceRes = await restoreVideoFacesWithTopazEncoder({
        inputVideoPath: params.inputVideoPath,
        width: params.inputMeta.width,
        height: params.inputMeta.height,
        srcFps: params.inputMeta.fps || 30,
        durationSec,
        strength01: plan.faceRecoveryStrength / 100,
        hasAudio: params.inputMeta.hasAudio,
        preFilterChainBeforeAudio: filterArgs,
        encoderTailArgs,
        outputVideoPath: params.outputVideoPath,
        startPct: renderStartPct,
        endPct: renderEndPct,
        onProgress: (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
      });
      facesRestoredCount = faceRes.facesRestoredCount;
    } else {
      params.onStage(
        'rendering_ffmpeg',
        renderStartPct,
        `Rendering Topaz ${plan.modelLabel} (${plan.outWidth}×${plan.outHeight} @ ${plan.targetFps}fps, ${plan.codec.toUpperCase()})...`,
      );

      const args: string[] = ['-i', params.inputVideoPath];

      if (graph.useFilterComplex) {
        args.push(
          '-filter_complex',
          graph.graphString,
          '-map',
          graph.outputPad || '[vout]',
        );
        if (params.inputMeta.hasAudio) {
          args.push('-map', '0:a?');
        }
      } else {
        args.push('-vf', graph.graphString);
      }

      args.push(...encoderTailArgs, params.outputVideoPath);

      await runFfmpegWithProgress(
        args,
        durationSec,
        renderStartPct,
        renderEndPct,
        (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
        `Topaz ${plan.modelLabel}: processing ${plan.outWidth}×${plan.outHeight}...`,
      );
    }

    let previewGenerated = false;
    if (needsPreviewProxy && params.previewVideoPath) {
      const previewScale =
        plan.outWidth >= plan.outHeight
          ? 'scale=1280:-2:flags=lanczos'
          : 'scale=-2:1280:flags=lanczos';
      const previewFps = Math.min(60, Math.max(24, plan.targetFps));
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
        durationSec,
        86,
        97,
        (pct, label) => params.onStage('rendering_ffmpeg', pct, label),
        'Preparing browser-compatible Before/After preview stream...',
      );
      previewGenerated = fs.existsSync(params.previewVideoPath);
    }

    const baseFileName = params.inputMeta.fileName.replace(/\.[^.]+$/, '');
    const probedOut = await probeMediaFile(
      params.outputVideoPath,
      `topaz-${cleanSettings.model}-${baseFileName}.mp4`,
      'video/mp4',
    );

    return {
      outputMeta: probedOut,
      report: {
        modelLabel: plan.modelLabel,
        appliedFilterChain: usedNeuralFaceRecovery
          ? `RetinaFace-10G + GPEN-BFR-256 (${plan.faceRecoveryStrength}%) → ${graph.summaryChain}`
          : graph.summaryChain,
        usedTwoPassStabilization: plan.needsTwoPassStab,
        usedOriginalDetailBlend: plan.usedOriginalDetailBlend,
        usedNeuralFaceRecovery,
        facesRestoredCount,
        interpolationApplied: plan.interpolationApplied,
        importedPresetName: params.importedPresetName || cleanSettings.presetName,
      },
      previewGenerated,
    };
  } finally {
    if (trfPath) {
      try {
        if (fs.existsSync(trfPath)) fs.unlinkSync(trfPath);
      } catch {
        // Ignore temp file cleanup error
      }
    }
  }
}
