import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FileVideo,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import type {
  AiStudioJobPublic,
  AiUpscaleTarget,
  UserProfilePublic,
} from '../types/studio';
import { clampAiSharpenPercent } from '../utils/aiStudioRules';
import type { TranslationBundle } from '../utils/i18n';
import {
  formatBytes,
  isAllowedVideoFile,
} from '../utils/studioRules';
import { probeVideoMetadata, uploadFileInChunks, type VideoProbeResult } from '../utils/videoUpload';
import { downloadFileViaBlob } from '../utils/fileDownload';
import { AiUpscalePreviewSlider } from './AiUpscalePreviewSlider';
import { rememberAiJobInStorage } from './TrackingSection';

const SAMPLE_UPSCALE_CLIP_URL = '/assets/aistudio/YouCut_20261128_202950133_84585821.mp4';

interface AiUpscaleSectionProps {
  t: TranslationBundle;
  userToken: string;
  currentUser: UserProfilePublic | null;
}

const TARGET_OPTIONS: Array<{
  id: AiUpscaleTarget;
  title: string;
  detail: string;
}> = [
  {
    id: '2k_qhd',
    title: '2K QHD Reconstruction',
    detail: '2560px super-scaled + denoise + contrast-adaptive sharpness',
  },
  {
    id: '4k_uhd',
    title: '4K UHD Master',
    detail: '3840px cinema upscale + micro-detail & debanding',
  },
  {
    id: 'native_master',
    title: 'Native Detail Clean',
    detail: 'Restore sharpness & clean blocks at source resolution',
  },
  {
    id: '60fps_smooth',
    title: '60fps Smooth + Detail',
    detail: 'Motion-blended 60fps fluidity + edge sharpening',
  },
];

export function AiUpscaleSection({
  t,
  userToken,
}: AiUpscaleSectionProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState('');
  const [useSampleClip, setUseSampleClip] = useState(false);
  const [probe, setProbe] = useState<VideoProbeResult | null>(null);
  const [target, setTarget] = useState<AiUpscaleTarget>('2k_qhd');
  const [sharpenPercent, setSharpenPercent] = useState(55);
  const [isDragging, setIsDragging] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadPct, setDownloadPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [activeJob, setActiveJob] = useState<AiStudioJobPublic | null>(null);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  useEffect(() => {
    if (
      !activeJob ||
      !activeJob.jobToken ||
      activeJob.status === 'completed' ||
      activeJob.status === 'failed'
    ) {
      return;
    }

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(
          `/api/ai/jobs/${encodeURIComponent(activeJob.id)}?jobToken=${encodeURIComponent(activeJob.jobToken || '')}`,
          {
            headers: userToken
              ? { Authorization: `Bearer ${userToken}` }
              : undefined,
            cache: 'no-store',
          },
        );
        if (!res.ok) return;
        const data = await res.json();
        if (data.job) {
          setActiveJob(data.job);
          if (data.job.status === 'failed' && data.job.error) {
            setErrorMsg(data.job.error);
          }
        }
      } catch {
        // Retry next tick
      }
    }, 1200);

    return () => window.clearInterval(timer);
  }, [activeJob, userToken]);

  async function handleFileSelect(file: File | undefined) {
    setErrorMsg('');
    if (!file) return;
    if (file.size <= 0) {
      setErrorMsg('Selected video file is empty.');
      return;
    }
    if (!isAllowedVideoFile(file.name, file.type)) {
      setErrorMsg('Please select a valid video file (MP4, MOV, MKV, WebM, MXF).');
      return;
    }
    if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    setUseSampleClip(false);
    setSelectedFile(file);
    setLocalPreviewUrl(URL.createObjectURL(file));
    setActiveJob(null);
    const meta = await probeVideoMetadata(file);
    setProbe(meta);
  }

  function handleLoadSample() {
    setErrorMsg('');
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl('');
    }
    setSelectedFile(null);
    setUseSampleClip(true);
    setActiveJob(null);
    setProbe({
      qualityLabel: 'Studio Sample MP4',
    });
  }

  async function handleStartUpscale(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg('');

    if (!selectedFile && !useSampleClip) {
      setErrorMsg('Please select a video file or load the sample clip first.');
      return;
    }

    setIsSubmitting(true);
    setUploadPct(0);
    setActiveJob(null);

    try {
      let videoSessionId: string | undefined;

      if (selectedFile) {
        const initRes = await fetch('/api/ai/upload/init', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(userToken ? { Authorization: `Bearer ${userToken}` } : {}),
          },
          body: JSON.stringify({
            mediaKind: 'video',
            fileName: selectedFile.name,
            fileSize: selectedFile.size,
            mimeType: selectedFile.type || 'video/mp4',
          }),
        });
        const initData = await initRes.json();
        if (!initRes.ok) {
          throw new Error(initData.error || 'Could not initialize AI video upload.');
        }

        await uploadFileInChunks({
          sessionId: initData.sessionId,
          file: selectedFile,
          authToken: userToken || undefined,
          chunkEndpointBase: '/api/ai/upload',
          onProgress: (pct) => setUploadPct(pct),
        });
        videoSessionId = initData.sessionId;
      }

      const startRes = await fetch('/api/ai/upscale/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(userToken ? { Authorization: `Bearer ${userToken}` } : {}),
        },
        body: JSON.stringify({
          videoSessionId,
          useSampleClip,
          target,
          sharpenPercent: clampAiSharpenPercent(sharpenPercent),
        }),
      });
      const startData = await startRes.json();
      if (!startRes.ok) {
        throw new Error(startData.error || 'Failed to launch AI enhancement.');
      }

      setActiveJob(startData.job);
      if (startData.job?.id) {
        rememberAiJobInStorage(startData.job.id, startData.job.jobToken);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI enhancement failed.');
    } finally {
      setIsSubmitting(false);
    }
  }

  const isRunning =
    isSubmitting ||
    activeJob?.status === 'queued' ||
    activeJob?.status === 'analyzing_ai' ||
    activeJob?.status === 'rendering_ffmpeg';

  const jobTokenQuery = activeJob?.jobToken
    ? `?jobToken=${encodeURIComponent(activeJob.jobToken)}`
    : '';
  const previewTokenQuery = activeJob?.jobToken
    ? `?jobToken=${encodeURIComponent(activeJob.jobToken)}&preview=1`
    : '?preview=1';
  const inputStreamUrl = activeJob
    ? `/api/ai/jobs/${encodeURIComponent(activeJob.id)}/stream/input${jobTokenQuery}`
    : '';
  const outputStreamUrl =
    activeJob?.status === 'completed'
      ? `/api/ai/jobs/${encodeURIComponent(activeJob.id)}/stream/output${previewTokenQuery}`
      : '';
  const downloadUrl =
    activeJob?.status === 'completed'
      ? `/api/ai/jobs/${encodeURIComponent(activeJob.id)}/download${jobTokenQuery}`
      : '';
  const livePreviewSrc = useSampleClip ? SAMPLE_UPSCALE_CLIP_URL : localPreviewUrl;

  async function handleDownloadOutput() {
    if (!downloadUrl || isDownloading) return;
    setErrorMsg('');
    setIsDownloading(true);
    setDownloadPct(0);
    try {
      await downloadFileViaBlob({
        url: downloadUrl,
        fileName: activeJob?.outputVideo?.fileName || 'ai-enhanced.mp4',
        authToken: userToken || undefined,
        onProgress: (pct) => setDownloadPct(pct),
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not save the enhanced video.',
      );
    } finally {
      setIsDownloading(false);
    }
  }

  return (
    <section id="ai-upscale" className="border-b border-zinc-800/80 bg-[#09090B]">
      <div className="mx-auto max-w-6xl px-6 py-14 space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl space-y-2">
            <div className="text-xs font-medium text-amber-400">
              AI Video Quality Lab · Available 24/7
            </div>
            <h2 className="font-display text-2xl font-bold text-zinc-50 sm:text-3xl">
              {t.aiUpscaleTitle}
            </h2>
            <p className="text-sm leading-relaxed text-zinc-400">
              {t.aiUpscaleSubtitle}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left: Video input + Target restoration preset */}
          <form onSubmit={handleStartUpscale} className="space-y-5 lg:col-span-5">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                void handleFileSelect(e.dataTransfer.files?.[0]);
              }}
              className={`flex min-h-[220px] flex-col items-center justify-center rounded-2xl border border-dashed p-6 text-center transition-colors ${
                isDragging
                  ? 'border-amber-400 bg-amber-500/5'
                  : 'border-zinc-700 bg-[#111114] hover:border-zinc-600'
              }`}
            >
              <input
                ref={fileInputRef}
                id="ai-upscale-file-input"
                type="file"
                accept="video/*,.mp4,.mov,.mkv,.webm,.avi,.mxf"
                onChange={(e) => void handleFileSelect(e.target.files?.[0])}
                className="sr-only"
              />

              {selectedFile || useSampleClip ? (
                <div className="w-full space-y-3">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-700 bg-zinc-900">
                    <FileVideo className="h-5 w-5 text-amber-400" />
                  </div>
                  <div className="space-y-1">
                    <div className="truncate text-sm font-semibold text-zinc-100">
                      {useSampleClip ? 'Studio_Sample_Footage.mp4' : selectedFile?.name}
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-zinc-400">
                      <span className="font-mono tabular-nums text-amber-300">
                        {probe?.qualityLabel ?? 'Video Ready'}
                      </span>
                      {selectedFile ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatBytes(selectedFile.size)}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isRunning}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Change Video
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900">
                    <UploadCloud className="h-5 w-5 text-amber-400" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-zinc-100">
                      Drop your video or choose from device
                    </div>
                    <div className="text-xs text-zinc-400">
                      AI inspects frames and boosts real detail &amp; resolution
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-semibold text-zinc-100 hover:border-amber-500/50 hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      Select Video
                    </button>
                    <button
                      type="button"
                      onClick={handleLoadSample}
                      className="rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 transition-colors cursor-pointer"
                    >
                      {t.aiUpscaleSampleBtn}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-3">
              <div className="text-xs font-semibold text-zinc-200">
                {t.aiUpscaleModeTitle}
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {TARGET_OPTIONS.map((opt) => {
                  const selected = target === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTarget(opt.id)}
                      disabled={isRunning}
                      className={`rounded-xl border p-3 text-start transition-colors cursor-pointer ${
                        selected
                          ? 'border-amber-500 bg-amber-500/10 text-zinc-100'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      <div className="text-xs font-semibold text-zinc-100">
                        {opt.title}
                      </div>
                      <div className="mt-1 text-[11px] leading-snug text-zinc-400">
                        {opt.detail}
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <label
                    htmlFor="ai-upscale-form-sharpen"
                    className="font-semibold text-zinc-200"
                  >
                    {t.aiSharpenIntensityLabel}
                  </label>
                  <span className="font-mono font-semibold tabular-nums text-amber-300">
                    {sharpenPercent}%
                  </span>
                </div>
                <input
                  id="ai-upscale-form-sharpen"
                  type="range"
                  min={0}
                  max={100}
                  disabled={isRunning}
                  value={sharpenPercent}
                  onChange={(e) =>
                    setSharpenPercent(clampAiSharpenPercent(Number(e.target.value)))
                  }
                  className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-amber-500 disabled:opacity-50"
                />
              </div>
            </div>

            {errorMsg ? (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
              >
                {errorMsg}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={isRunning || (!selectedFile && !useSampleClip)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              <span>
                {isSubmitting
                  ? `Uploading Video (${uploadPct}%)...`
                  : isRunning
                    ? `AI Enhancing (${activeJob?.progressPct ?? 10}%)...`
                    : t.aiUpscaleStartBtn}
              </span>
            </button>
          </form>

          {/* Right: Live AI Inspection + Real-Time Interactive Before/After Slider */}
          <div className="space-y-5 lg:col-span-7">
            {!activeJob && livePreviewSrc ? (
              <AiUpscalePreviewSlider
                t={t}
                beforeSrc={livePreviewSrc}
                afterSrc={livePreviewSrc}
                sharpenPercent={sharpenPercent}
                onChangeSharpenPercent={(pct) => setSharpenPercent(clampAiSharpenPercent(pct))}
                isLivePreviewMode={true}
                beforeLabel={t.aiBeforeOriginalTag}
                afterLabel={t.aiAfterSharpenTag}
              />
            ) : !activeJob ? (
              <div className="flex min-h-[380px] lg:h-full flex-col items-center justify-center rounded-2xl border border-zinc-800 bg-[#111114] p-8 text-center space-y-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950">
                  <Cpu className="h-6 w-6 text-amber-400" />
                </div>
                <div className="max-w-md space-y-1.5">
                  <h3 className="font-display text-lg font-bold text-zinc-100">
                    True AI Frame Inspection &amp; Super-Resolution
                  </h3>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    Gemini AI examines compression blocks, blur, and soft edges in
                    your video, then runs multi-stage Lanczos upscaling, temporal
                    denoising, and contrast-adaptive sharpening while keeping
                    natural colors intact.
                  </p>
                </div>
              </div>
            ) : activeJob.status !== 'completed' ? (
              <div
                data-testid="ai-upscale-progress"
                className="rounded-2xl border border-zinc-800 bg-[#111114] p-8 space-y-6"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Cpu className="h-5 w-5 text-amber-400" />
                    <div>
                      <div className="text-sm font-semibold text-zinc-100">
                        {activeJob.status === 'failed'
                          ? 'AI Processing Stopped'
                          : 'AI Quality Restoration Running'}
                      </div>
                      <div className="text-xs text-zinc-400">
                        {activeJob.stageLabel}
                      </div>
                    </div>
                  </div>
                  <span className="font-mono text-lg font-bold tabular-nums text-amber-400">
                    {activeJob.progressPct}%
                  </span>
                </div>

                <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-900">
                  <div
                    className={`h-full transition-all duration-300 ${
                      activeJob.status === 'failed' ? 'bg-rose-500' : 'bg-amber-500'
                    }`}
                    style={{ width: `${activeJob.progressPct}%` }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-4 border-t border-zinc-800 pt-4 text-xs text-zinc-400 sm:grid-cols-3">
                  <div>
                    <div className="text-zinc-500">Source Resolution</div>
                    <div className="mt-0.5 font-mono tabular-nums text-zinc-200">
                      {activeJob.inputVideo.width && activeJob.inputVideo.height
                        ? `${activeJob.inputVideo.width}×${activeJob.inputVideo.height}`
                        : activeJob.inputVideo.qualityLabel}
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-500">Source Size</div>
                    <div className="mt-0.5 font-mono tabular-nums text-zinc-200">
                      {formatBytes(activeJob.inputVideo.sizeBytes)}
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-500">Pipeline Stage</div>
                    <div className="mt-0.5 font-mono text-amber-300">
                      {activeJob.status}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div
                data-testid="ai-upscale-result"
                className="space-y-5 rounded-2xl border border-zinc-800 bg-[#111114] p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs font-medium text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>AI Detail &amp; Resolution Restoration Complete</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                      <span className="font-mono tabular-nums">
                        Before:{' '}
                        {activeJob.inputVideo.width && activeJob.inputVideo.height
                          ? `${activeJob.inputVideo.width}×${activeJob.inputVideo.height}`
                          : activeJob.inputVideo.qualityLabel}
                      </span>
                      <span aria-hidden="true">→</span>
                      <span className="font-mono font-semibold tabular-nums text-amber-300">
                        After:{' '}
                        {activeJob.outputVideo?.width && activeJob.outputVideo?.height
                          ? `${activeJob.outputVideo.width}×${activeJob.outputVideo.height}`
                          : activeJob.outputVideo?.qualityLabel}
                      </span>
                      {activeJob.outputVideo ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatBytes(activeJob.outputVideo.sizeBytes)}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleDownloadOutput()}
                    disabled={isDownloading}
                    className="flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-70"
                  >
                    <Download className="h-4 w-4" />
                    <span>
                      {isDownloading
                        ? `Downloading (${downloadPct}%)...`
                        : 'Download Enhanced MP4'}
                    </span>
                  </button>
                </div>

                {/* Interactive Before / After Comparison Slider */}
                <AiUpscalePreviewSlider
                  t={t}
                  beforeSrc={livePreviewSrc || inputStreamUrl}
                  afterSrc={outputStreamUrl}
                  sharpenPercent={sharpenPercent}
                  isLivePreviewMode={false}
                  beforeLabel={t.aiBeforeOriginalTag}
                  afterLabel={t.aiAfterRestoredTag}
                />

                {/* Gemini Inspection Report */}
                {activeJob.upscaleAnalysis ? (
                  <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 text-xs">
                    <div className="font-semibold text-zinc-100">
                      AI Video Diagnostic Report
                    </div>
                    <p className="leading-relaxed text-zinc-400">
                      {activeJob.upscaleAnalysis.sceneSummary}
                    </p>
                    <div className="text-zinc-300">
                      <span className="text-zinc-500">Detected defects: </span>
                      {activeJob.upscaleAnalysis.detectedIssues.join(' · ')}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-amber-300">
                      <span>
                        Denoise: {activeJob.upscaleAnalysis.recommendedDenoise.toFixed(1)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        CAS Sharpen:{' '}
                        {Math.round(activeJob.upscaleAnalysis.recommendedSharpen * 100)}%
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-sans text-emerald-300">
                        {activeJob.upscaleAnalysis.preserveNaturalColorsNote}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
