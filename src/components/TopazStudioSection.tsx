import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Cpu,
  Download,
  FileCode2,
  FileUp,
  FileVideo,
  Sliders,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import type {
  AiStudioJobPublic,
  TopazCodec,
  TopazImportedFileInfo,
  TopazInterpolationModel,
  TopazModelId,
  TopazResolutionPreset,
  TopazSettingsConfig,
  UserProfilePublic,
} from '../types/studio';
import type { TranslationBundle } from '../utils/i18n';
import { formatBytes, isAllowedVideoFile } from '../utils/studioRules';
import {
  DEFAULT_TOPAZ_SETTINGS,
  TOPAZ_BUILTIN_PRESETS,
  TOPAZ_MODELS,
  exportTopazPresetJson,
  parseTopazPresetFile,
  sanitizeTopazSettings,
} from '../utils/topazEngine';
import {
  probeVideoMetadata,
  uploadFileInChunks,
  type VideoProbeResult,
} from '../utils/videoUpload';
import { downloadFileViaBlob } from '../utils/fileDownload';
import { AiUpscalePreviewSlider } from './AiUpscalePreviewSlider';
import { rememberAiJobInStorage } from './TrackingSection';

const SAMPLE_TOPAZ_CLIP_URL = '/assets/aistudio/VID_20261128_150320_a4a0b44e.mp4';

interface TopazStudioSectionProps {
  t: TranslationBundle;
  userToken: string;
  currentUser: UserProfilePublic | null;
}

const RESOLUTION_OPTIONS: Array<{
  id: TopazResolutionPreset;
  label: string;
  hint: string;
}> = [
  { id: 'original', label: 'Original Size', hint: '1× Native' },
  { id: '1080p', label: '1080p FHD', hint: '1080p Short-Side' },
  { id: '2k_qhd', label: '2K QHD', hint: '1440p Short-Side' },
  { id: '4k_uhd', label: '4K UHD', hint: '2160p Short-Side' },
  { id: '2x', label: '2× Upscale', hint: 'Double W×H' },
];

export function TopazStudioSection({
  t,
  userToken,
}: TopazStudioSectionProps) {
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const presetInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState('');
  const [useSampleClip, setUseSampleClip] = useState(false);
  const [probe, setProbe] = useState<VideoProbeResult | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [settings, setSettings] = useState<TopazSettingsConfig>(DEFAULT_TOPAZ_SETTINGS);
  const [importedInfo, setImportedInfo] = useState<TopazImportedFileInfo | null>(null);
  const [presetError, setPresetError] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedText, setPastedText] = useState('');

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
            headers: userToken ? { Authorization: `Bearer ${userToken}` } : undefined,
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
        // Retry next interval
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [activeJob, userToken]);

  async function handleVideoSelect(file: File | undefined) {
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
      qualityLabel: 'Topaz Sample Footage',
    });
  }

  async function handlePresetFileSelect(file: File | undefined) {
    setPresetError('');
    if (!file) return;
    try {
      const content = await file.text();
      const parsed = parseTopazPresetFile(file.name, content);
      setSettings(parsed.settings);
      setImportedInfo(parsed.info);
      setShowPasteBox(false);
    } catch (err) {
      setImportedInfo(null);
      setPresetError(
        err instanceof Error ? err.message : 'Could not parse Topaz preset file.',
      );
    }
  }

  function handleApplyPastedPreset() {
    setPresetError('');
    try {
      const parsed = parseTopazPresetFile('pasted-topaz-config.txt', pastedText);
      setSettings(parsed.settings);
      setImportedInfo(parsed.info);
      setShowPasteBox(false);
    } catch (err) {
      setImportedInfo(null);
      setPresetError(
        err instanceof Error ? err.message : 'Could not parse pasted Topaz config.',
      );
    }
  }

  function handleExportPreset() {
    const jsonText = exportTopazPresetJson(settings);
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = settings.presetName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-|-$/g, '');
    a.download = `${safeName || 'topaz-preset'}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function applyBuiltinPreset(presetId: string) {
    const found = TOPAZ_BUILTIN_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setPresetError('');
    setImportedInfo(null);
    setSettings({ ...found.settings });
  }

  function updateSetting<K extends keyof TopazSettingsConfig>(
    key: K,
    val: TopazSettingsConfig[K],
  ) {
    setSettings((prev) => sanitizeTopazSettings({ ...prev, [key]: val }));
  }

  async function handleStartTopazRender(e: React.FormEvent) {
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
          throw new Error(initData.error || 'Could not initialize video upload.');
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

      const startRes = await fetch('/api/ai/topaz/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(userToken ? { Authorization: `Bearer ${userToken}` } : {}),
        },
        body: JSON.stringify({
          videoSessionId,
          useSampleClip,
          settings: sanitizeTopazSettings(settings),
          importedPresetName: importedInfo?.importedName || settings.presetName,
        }),
      });
      const startData = await startRes.json();
      if (!startRes.ok) {
        throw new Error(startData.error || 'Failed to launch Topaz Video AI engine.');
      }

      setActiveJob(startData.job);
      if (startData.job?.id) {
        rememberAiJobInStorage(startData.job.id, startData.job.jobToken);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Topaz processing failed.');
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
  const livePreviewSrc = useSampleClip ? SAMPLE_TOPAZ_CLIP_URL : localPreviewUrl;

  async function handleDownloadOutput() {
    if (!downloadUrl || isDownloading) return;
    setErrorMsg('');
    setIsDownloading(true);
    setDownloadPct(0);
    try {
      await downloadFileViaBlob({
        url: downloadUrl,
        fileName: activeJob?.outputVideo?.fileName || 'topaz-master.mp4',
        authToken: userToken || undefined,
        onProgress: (pct) => setDownloadPct(pct),
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not download enhanced video.',
      );
    } finally {
      setIsDownloading(false);
    }
  }

  const activeModelMeta = TOPAZ_MODELS.find((m) => m.id === settings.model);

  const paramSliders: Array<{
    key:
      | 'revertCompression'
      | 'recoverDetail'
      | 'sharpen'
      | 'reduceNoise'
      | 'antiAliasDeblur'
      | 'dehalo'
      | 'recoverOriginalDetail';
    id: string;
    label: string;
    value: number;
  }> = [
    {
      key: 'revertCompression',
      id: 'topaz-slider-compression',
      label: 'Fix Compression (Deblock)',
      value: settings.revertCompression,
    },
    {
      key: 'recoverDetail',
      id: 'topaz-slider-detail',
      label: 'Improve Detail',
      value: settings.recoverDetail,
    },
    {
      key: 'sharpen',
      id: 'topaz-slider-sharpen',
      label: 'Sharpen (Edge Clarity)',
      value: settings.sharpen,
    },
    {
      key: 'reduceNoise',
      id: 'topaz-slider-noise',
      label: 'Reduce Noise (Temporal + Spatial)',
      value: settings.reduceNoise,
    },
    {
      key: 'antiAliasDeblur',
      id: 'topaz-slider-deblur',
      label: 'Anti-Alias / Deblur',
      value: settings.antiAliasDeblur,
    },
    {
      key: 'dehalo',
      id: 'topaz-slider-dehalo',
      label: 'Dehalo (Suppression)',
      value: settings.dehalo,
    },
    {
      key: 'recoverOriginalDetail',
      id: 'topaz-slider-blend',
      label: 'Recover Original Detail (Texture Blend)',
      value: settings.recoverOriginalDetail,
    },
  ];

  return (
    <section id="topaz-studio" className="border-b border-zinc-800/80 bg-[#09090B]">
      <div className="mx-auto max-w-6xl px-6 py-14 space-y-8">
        <div className="max-w-3xl space-y-2">
          <div className="text-xs font-medium text-amber-400">
            Topaz Video AI Real FFmpeg Lab · Presets &amp; Live Parameters
          </div>
          <h2 className="font-display text-2xl font-bold text-zinc-50 sm:text-3xl">
            {t.topazTitle}
          </h2>
          <p className="text-sm leading-relaxed text-zinc-400">
            {t.topazSubtitle}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left Column: Video Source, Topaz File Importer, Real Topaz Settings */}
          <form onSubmit={handleStartTopazRender} className="space-y-5 lg:col-span-6">
            {/* 1. Video Source Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                void handleVideoSelect(e.dataTransfer.files?.[0]);
              }}
              className={`flex min-h-[175px] flex-col items-center justify-center rounded-2xl border border-dashed p-5 text-center transition-colors ${
                isDragging
                  ? 'border-amber-400 bg-amber-500/5'
                  : 'border-zinc-700 bg-[#111114] hover:border-zinc-600'
              }`}
            >
              <input
                ref={videoInputRef}
                id="topaz-video-file-input"
                type="file"
                accept="video/*,.mp4,.mov,.mkv,.webm,.avi,.mxf"
                onChange={(e) => void handleVideoSelect(e.target.files?.[0])}
                className="sr-only"
              />

              {selectedFile || useSampleClip ? (
                <div className="w-full space-y-3">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-700 bg-zinc-900">
                    <FileVideo className="h-5 w-5 text-amber-400" />
                  </div>
                  <div className="space-y-1">
                    <div className="truncate text-sm font-semibold text-zinc-100">
                      {useSampleClip ? 'Topaz_Sample_Clip.mp4' : selectedFile?.name}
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
                  <button
                    type="button"
                    onClick={() => videoInputRef.current?.click()}
                    disabled={isRunning}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {t.topazChangeVideoBtn}
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900">
                    <UploadCloud className="h-5 w-5 text-amber-400" />
                  </div>
                  <div className="text-sm font-semibold text-zinc-100">
                    {t.topazDropTitle}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => videoInputRef.current?.click()}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-semibold text-zinc-100 hover:border-amber-500/50 hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      {t.topazSelectVideoBtn}
                    </button>
                    <button
                      type="button"
                      data-testid="topaz-sample-btn"
                      onClick={handleLoadSample}
                      className="rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 transition-colors cursor-pointer"
                    >
                      {t.topazSampleBtn}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Real Topaz Preset / Settings File Importer */}
            <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
                    <FileCode2 className="h-4 w-4" />
                    <span>{t.topazImportTitle}</span>
                  </div>
                  <p className="text-xs text-zinc-400">{t.topazImportSub}</p>
                </div>
              </div>

              <input
                ref={presetInputRef}
                id="topaz-preset-file-input"
                data-testid="topaz-preset-file-input"
                type="file"
                accept=".json,.tzpreset,.topaz,.txt,.ini,.cfg"
                onChange={(e) => {
                  void handlePresetFileSelect(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="sr-only"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="topaz-import-btn"
                  onClick={() => presetInputRef.current?.click()}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 border border-amber-500/50 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span>{t.topazImportBtn}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowPasteBox((v) => !v)}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-900 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <ClipboardPaste className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{t.topazPasteBtn}</span>
                </button>

                <button
                  type="button"
                  data-testid="topaz-export-btn"
                  onClick={handleExportPreset}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-900 transition-colors cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{t.topazExportBtn}</span>
                </button>
              </div>

              {showPasteBox ? (
                <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                  <label htmlFor="topaz-paste-textarea" className="block text-[11px] font-medium text-zinc-300">
                    Paste Topaz JSON preset or FFmpeg <code className="text-amber-300">tvai_up=...</code> command:
                  </label>
                  <textarea
                    id="topaz-paste-textarea"
                    rows={3}
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder="tvai_up=model=prob-4:scale=2:compression=0.45:details=0.55:sharpen=0.72:noise=0.28"
                    className="w-full rounded-lg border border-zinc-800 bg-[#09090B] p-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={handleApplyPastedPreset}
                      className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 cursor-pointer"
                    >
                      Apply Topaz Settings
                    </button>
                  </div>
                </div>
              ) : null}

              {presetError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
                >
                  {presetError}
                </div>
              ) : null}

              {importedInfo ? (
                <div
                  data-testid="topaz-imported-badge"
                  className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-emerald-300">
                    <span>Loaded File: {importedInfo.fileName}</span>
                    <span className="font-mono text-[11px] uppercase">
                      {importedInfo.sourceFormat}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-zinc-200">
                    {importedInfo.appliedFields.join(' · ')}
                  </div>
                </div>
              ) : null}

              {/* Built-in Quick Topaz Presets */}
              <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                <div className="text-[11px] font-medium text-zinc-400">
                  Built-In Topaz Studio Presets:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {TOPAZ_BUILTIN_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() => applyBuiltinPreset(preset.id)}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                        settings.presetName === preset.settings.presetName
                          ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 3. Model & Target Resolution */}
            <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Sliders className="h-4 w-4 text-amber-400" />
                <span>{t.topazModelTitle}</span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="topaz-model-select"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    AI Model
                  </label>
                  <select
                    id="topaz-model-select"
                    data-testid="topaz-model-select"
                    disabled={isRunning}
                    value={settings.model}
                    onChange={(e) =>
                      updateSetting('model', e.target.value as TopazModelId)
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-100 focus:border-amber-500 focus:outline-none"
                  >
                    {TOPAZ_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.id}) — {m.badge}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="topaz-resolution-select"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Output Resolution
                  </label>
                  <select
                    id="topaz-resolution-select"
                    data-testid="topaz-resolution-select"
                    disabled={isRunning}
                    value={settings.resolutionPreset}
                    onChange={(e) =>
                      updateSetting(
                        'resolutionPreset',
                        e.target.value as TopazResolutionPreset,
                      )
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-100 focus:border-amber-500 focus:outline-none"
                  >
                    {RESOLUTION_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label} ({opt.hint})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {activeModelMeta ? (
                <p className="rounded-lg border border-zinc-800/80 bg-zinc-950 px-3 py-2 text-[11px] text-zinc-400">
                  <span className="font-semibold text-amber-300">{activeModelMeta.name}:</span>{' '}
                  {activeModelMeta.summary}
                </p>
              ) : null}
            </div>

            {/* 4. Genuine Topaz Parameter Sliders */}
            <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4">
              <div className="text-xs font-semibold text-zinc-100">
                {t.topazParamsTitle}
              </div>

              <div className="space-y-3.5">
                {paramSliders.map((item) => (
                  <div key={item.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor={item.id} className="text-zinc-300">
                        {item.label}
                      </label>
                      <span className="font-mono font-semibold tabular-nums text-amber-300">
                        {item.value}%
                      </span>
                    </div>
                    <input
                      id={item.id}
                      type="range"
                      min={0}
                      max={100}
                      disabled={isRunning}
                      value={item.value}
                      onChange={(e) =>
                        updateSetting(item.key, Number(e.target.value))
                      }
                      className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-amber-500 disabled:opacity-50"
                    />
                  </div>
                ))}

                {/* Free Local Neural AI Face Recovery (RetinaFace + GPEN-BFR-256) */}
                <div className="border-t border-zinc-800/80 pt-3.5 space-y-2.5">
                  <label className="flex items-start justify-between gap-3 cursor-pointer">
                    <div className="space-y-0.5">
                      <span className="block text-xs font-semibold text-amber-300">
                        {t.topazFaceRecoveryLabel}
                      </span>
                      <span className="block text-[11px] leading-relaxed text-zinc-400">
                        {t.topazFaceRecoveryDesc}
                      </span>
                    </div>
                    <input
                      id="topaz-face-recovery-toggle"
                      data-testid="topaz-face-recovery-toggle"
                      type="checkbox"
                      disabled={isRunning}
                      checked={settings.faceRecoveryEnabled}
                      onChange={(e) =>
                        updateSetting('faceRecoveryEnabled', e.target.checked)
                      }
                      className="mt-0.5 h-4 w-4 shrink-0 accent-amber-500"
                    />
                  </label>

                  {settings.faceRecoveryEnabled ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <label htmlFor="topaz-face-strength" className="text-zinc-300">
                          {t.topazFaceStrengthLabel}
                        </label>
                        <span className="font-mono font-semibold tabular-nums text-amber-300">
                          {settings.faceRecoveryStrength}%
                        </span>
                      </div>
                      <input
                        id="topaz-face-strength"
                        data-testid="topaz-face-strength"
                        type="range"
                        min={10}
                        max={100}
                        disabled={isRunning}
                        value={settings.faceRecoveryStrength}
                        onChange={(e) =>
                          updateSetting('faceRecoveryStrength', Number(e.target.value))
                        }
                        className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-amber-500 disabled:opacity-50"
                      />
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            {/* 5. Frame Interpolation, Stabilization, Film Grain, Codec */}
            <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4">
              <div className="text-xs font-semibold text-zinc-100">
                {t.topazInterpTitle}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="topaz-fps-select" className="block text-xs text-zinc-300">
                    Target Frame Rate
                  </label>
                  <select
                    id="topaz-fps-select"
                    disabled={isRunning}
                    value={settings.targetFps}
                    onChange={(e) =>
                      updateSetting('targetFps', Number(e.target.value) as 0 | 30 | 60)
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                  >
                    <option value={0}>Keep Original FPS</option>
                    <option value={30}>30 FPS Standard</option>
                    <option value={60}>60 FPS Smooth Interpolation</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="topaz-interp-model" className="block text-xs text-zinc-300">
                    Interpolation Model
                  </label>
                  <select
                    id="topaz-interp-model"
                    disabled={isRunning || settings.targetFps === 0}
                    value={settings.interpolationModel}
                    onChange={(e) =>
                      updateSetting(
                        'interpolationModel',
                        e.target.value as TopazInterpolationModel,
                      )
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none disabled:opacity-50"
                  >
                    <option value="none">None</option>
                    <option value="apo-8">Apollo v8 (MCI Motion)</option>
                    <option value="chr-2">Chronos v2</option>
                    <option value="chf-3">Chronos Fast v3 (Blend)</option>
                  </select>
                </div>
              </div>

              {/* Stabilization */}
              <div className="border-t border-zinc-800/80 pt-3 space-y-2">
                <label className="flex items-center justify-between gap-3 text-xs font-medium text-zinc-200 cursor-pointer">
                  <span>{t.topazStabLabel}</span>
                  <input
                    id="topaz-stabilize-toggle"
                    type="checkbox"
                    disabled={isRunning}
                    checked={settings.stabilizeEnabled}
                    onChange={(e) =>
                      updateSetting('stabilizeEnabled', e.target.checked)
                    }
                    className="h-4 w-4 accent-amber-500"
                  />
                </label>
                {settings.stabilizeEnabled ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-zinc-400">
                      <label htmlFor="topaz-stab-strength">Smoothing Strength</label>
                      <span className="font-mono text-amber-300">
                        {settings.stabilizeStrength}%
                      </span>
                    </div>
                    <input
                      id="topaz-stab-strength"
                      type="range"
                      min={5}
                      max={100}
                      disabled={isRunning}
                      value={settings.stabilizeStrength}
                      onChange={(e) =>
                        updateSetting('stabilizeStrength', Number(e.target.value))
                      }
                      className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-amber-500"
                    />
                  </div>
                ) : null}
              </div>

              {/* Film Grain */}
              <div className="border-t border-zinc-800/80 pt-3 space-y-2">
                <label className="flex items-center justify-between gap-3 text-xs font-medium text-zinc-200 cursor-pointer">
                  <span>{t.topazGrainLabel}</span>
                  <input
                    id="topaz-grain-toggle"
                    type="checkbox"
                    disabled={isRunning}
                    checked={settings.grainEnabled}
                    onChange={(e) =>
                      updateSetting('grainEnabled', e.target.checked)
                    }
                    className="h-4 w-4 accent-amber-500"
                  />
                </label>
                {settings.grainEnabled ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="flex justify-between text-[11px] text-zinc-400">
                        <label htmlFor="topaz-grain-amount">Amount</label>
                        <span className="font-mono text-amber-300">{settings.grainAmount}</span>
                      </div>
                      <input
                        id="topaz-grain-amount"
                        type="range"
                        min={0}
                        max={10}
                        disabled={isRunning}
                        value={settings.grainAmount}
                        onChange={(e) =>
                          updateSetting('grainAmount', Number(e.target.value))
                        }
                        className="h-2 w-full accent-amber-500"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] text-zinc-400">
                        <label htmlFor="topaz-grain-size">Size</label>
                        <span className="font-mono text-amber-300">{settings.grainSize}</span>
                      </div>
                      <input
                        id="topaz-grain-size"
                        type="range"
                        min={1}
                        max={5}
                        disabled={isRunning}
                        value={settings.grainSize}
                        onChange={(e) =>
                          updateSetting('grainSize', Number(e.target.value))
                        }
                        className="h-2 w-full accent-amber-500"
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Output Codec & CRF */}
              <div className="border-t border-zinc-800/80 pt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="topaz-codec-select" className="block text-xs text-zinc-300">
                    {t.topazCodecLabel}
                  </label>
                  <select
                    id="topaz-codec-select"
                    disabled={isRunning}
                    value={settings.codec}
                    onChange={(e) =>
                      updateSetting('codec', e.target.value as TopazCodec)
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
                  >
                    <option value="h264">H.264 High (MP4 · Universal)</option>
                    <option value="h265">H.265 HEVC (MP4 · High Bitdepth Efficiency)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-zinc-300">
                    <label htmlFor="topaz-crf-slider">CRF Quality (Lower = Higher Quality)</label>
                    <span className="font-mono font-semibold text-amber-300">
                      CRF {settings.crf}
                    </span>
                  </div>
                  <input
                    id="topaz-crf-slider"
                    type="range"
                    min={12}
                    max={24}
                    disabled={isRunning}
                    value={settings.crf}
                    onChange={(e) => updateSetting('crf', Number(e.target.value))}
                    className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-amber-500"
                  />
                </div>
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
              data-testid="topaz-start-btn"
              disabled={isRunning || (!selectedFile && !useSampleClip)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              <span>
                {isSubmitting
                  ? `Uploading Video (${uploadPct}%)...`
                  : isRunning
                    ? `Topaz Engine Rendering (${activeJob?.progressPct ?? 10}%)...`
                    : t.topazStartBtn}
              </span>
            </button>
          </form>

          {/* Right Column: Live Preview, Progress, and Verified Topaz Result */}
          <div className="space-y-5 lg:col-span-6">
            {!activeJob && livePreviewSrc ? (
              <AiUpscalePreviewSlider
                t={t}
                beforeSrc={livePreviewSrc}
                afterSrc={livePreviewSrc}
                sharpenPercent={settings.sharpen}
                onChangeSharpenPercent={(pct) => updateSetting('sharpen', pct)}
                isLivePreviewMode={true}
                beforeLabel={t.aiBeforeOriginalTag}
                afterLabel={`Topaz ${activeModelMeta?.name || settings.model} Preview`}
              />
            ) : !activeJob ? (
              <div className="flex min-h-[380px] flex-col items-center justify-center rounded-2xl border border-zinc-800 bg-[#111114] p-8 text-center space-y-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950">
                  <Cpu className="h-6 w-6 text-amber-400" />
                </div>
                <div className="max-w-md space-y-2">
                  <h3 className="font-display text-lg font-bold text-zinc-100">
                    {t.topazReadyIdleTitle}
                  </h3>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    {t.topazReadyIdleSub}
                  </p>
                </div>
              </div>
            ) : activeJob.status !== 'completed' ? (
              <div
                data-testid="topaz-progress-card"
                className="rounded-2xl border border-zinc-800 bg-[#111114] p-7 space-y-6"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Cpu className="h-5 w-5 text-amber-400" />
                    <div>
                      <div className="text-sm font-semibold text-zinc-100">
                        {activeJob.status === 'failed'
                          ? 'Topaz Render Failed'
                          : 'Topaz Video AI Engine Active'}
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
                    <div className="text-zinc-500">Model</div>
                    <div className="mt-0.5 font-mono text-amber-300">
                      {settings.model}
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-500">Target Preset</div>
                    <div className="mt-0.5 font-mono text-zinc-200">
                      {settings.resolutionPreset}
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-500">Source Size</div>
                    <div className="mt-0.5 font-mono tabular-nums text-zinc-200">
                      {formatBytes(activeJob.inputVideo.sizeBytes)}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div
                data-testid="topaz-result-card"
                className="space-y-5 rounded-2xl border border-zinc-800 bg-[#111114] p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs font-medium text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        Topaz Render Complete · {activeJob.topazReport?.modelLabel || settings.model}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                      <span className="font-mono tabular-nums">
                        {activeJob.inputVideo.width && activeJob.inputVideo.height
                          ? `${activeJob.inputVideo.width}×${activeJob.inputVideo.height}`
                          : activeJob.inputVideo.qualityLabel}
                      </span>
                      <span aria-hidden="true">→</span>
                      <span className="font-mono font-semibold tabular-nums text-amber-300">
                        {activeJob.outputVideo?.width && activeJob.outputVideo?.height
                          ? `${activeJob.outputVideo.width}×${activeJob.outputVideo.height}`
                          : activeJob.outputVideo?.qualityLabel}
                        {activeJob.outputVideo?.fps ? ` @ ${activeJob.outputVideo.fps}fps` : ''}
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
                    data-testid="topaz-download-btn"
                    onClick={() => void handleDownloadOutput()}
                    disabled={isDownloading}
                    className="flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-70"
                  >
                    <Download className="h-4 w-4" />
                    <span>
                      {isDownloading
                        ? `Downloading (${downloadPct}%)...`
                        : t.topazDownloadBtn}
                    </span>
                  </button>
                </div>

                <AiUpscalePreviewSlider
                  t={t}
                  beforeSrc={livePreviewSrc || inputStreamUrl}
                  afterSrc={outputStreamUrl}
                  sharpenPercent={settings.sharpen}
                  isLivePreviewMode={false}
                  beforeLabel={t.aiBeforeOriginalTag}
                  afterLabel={`Topaz ${activeJob.topazReport?.modelLabel || settings.model}`}
                />

                {activeJob.topazReport ? (
                  <div
                    data-testid="topaz-verified-report"
                    className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2.5 text-xs"
                  >
                    <div className="font-semibold text-zinc-100">
                      Verified Topaz Engine Execution Log
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-amber-300">
                      <span>Model: {activeJob.topazReport.modelLabel}</span>
                      <span>·</span>
                      <span>FPS: {activeJob.topazReport.interpolationApplied}</span>
                      <span>·</span>
                      <span>
                        Stabilization: {activeJob.topazReport.usedTwoPassStabilization ? '2-Pass Active' : 'Off'}
                      </span>
                      <span>·</span>
                      <span>
                        Detail Blend: {activeJob.topazReport.usedOriginalDetailBlend ? 'Active' : 'Off'}
                      </span>
                      <span>·</span>
                      <span className="text-emerald-300">
                        Face AI:{' '}
                        {activeJob.topazReport.usedNeuralFaceRecovery
                          ? `GPEN Active (${activeJob.topazReport.facesRestoredCount} face passes)`
                          : 'Off'}
                      </span>
                    </div>
                    <div className="rounded-lg border border-zinc-800/80 bg-[#09090B] p-2.5 font-mono text-[11px] leading-relaxed text-zinc-400 break-all">
                      {activeJob.topazReport.appliedFilterChain}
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
