import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FileAudio,
  FileJson,
  FileVideo,
  Film,
  Music,
  Scissors,
  Sparkles,
  Terminal,
  UploadCloud,
  Zap,
} from 'lucide-react';
import type {
  AePropertySnapshot,
  AeUnsupportedPropertyWarning,
  AiEditAspect,
  AiEditStyle,
  AiStudioJobPublic,
  BeatDetectionAnalysis,
  BeatSensitivity,
  ManualClipCut,
  SyncedBeatClip,
  UserProfilePublic,
} from '../types/studio';
import {
  AE_BUILTIN_SNAPSHOT_PRESETS,
  SAMPLE_AE_SNAPSHOT_JSON,
  parseAePropertySnapshot,
  resolveSupportedPropertyKind,
  syncClipsToAudioBeats,
} from '../utils/aeSnapshotEngine';
import { analyzeAudioPcmForBeats } from '../utils/beatDetection';
import { analyzeUploadedSongBeats } from '../utils/browserAudioBeats';
import type { TranslationBundle } from '../utils/i18n';
import {
  formatBytes,
  isAllowedAudioFile,
  isAllowedVideoFile,
} from '../utils/studioRules';
import {
  probeVideoMetadata,
  uploadFileInChunks,
  type VideoProbeResult,
} from '../utils/videoUpload';
import { downloadFileViaBlob } from '../utils/fileDownload';
import { AiEditCanvasPreview } from './AiEditCanvasPreview';
import { ClipCutterWorkspace } from './ClipCutterWorkspace';
import { RealTimeBeatAnalyzer } from './RealTimeBeatAnalyzer';
import { rememberAiJobInStorage } from './TrackingSection';

interface AiFootballEditSectionProps {
  t: TranslationBundle;
  userToken: string;
  currentUser: UserProfilePublic | null;
  pendingSnapshot?: {
    snapshot: AePropertySnapshot;
    fileName: string;
    seq: number;
  } | null;
}

const STYLE_OPTIONS: Array<{
  id: AiEditStyle;
  title: string;
  desc: string;
}> = [
  {
    id: 'viral_beat_montage',
    title: 'Viral Beat Montage (Flash + Whip + Shot Separation)',
    desc: 'Smooth buildup -> exposure flash & whip drop -> rapid beat cuts across distinct visual shots',
  },
  {
    id: 'pro_warp_reverse',
    title: 'Pro Warp Chroma + Reverse (60fps)',
    desc: 'Warp Chroma lens, reverse/boomerang rebounds, Deep Glow hits & hblur whips',
  },
  {
    id: 'after_effects_sync',
    title: 'After Effects Beat-Sync',
    desc: 'Zoom whips, Deep Glow bloom, beat flashes & camera shake',
  },
  {
    id: 'twixtor_velocity',
    title: 'Twixtor Velocity Ramps',
    desc: 'Fast 2× buildup into crisp 60fps 0.45× slow-mo drops with zoom whips',
  },
  {
    id: 'aggressive_phonk',
    title: 'Aggressive Phonk Hits',
    desc: 'Rapid beat cuts, Warp Chroma, RGB split glitch & shake warp',
  },
];

const ASPECT_OPTIONS: Array<{ id: AiEditAspect; label: string }> = [
  { id: 'original', label: 'Original W×H & FPS' },
  { id: '9:16', label: '9:16 Reels / TikTok' },
  { id: '16:9', label: '16:9 Cinema' },
  { id: '1:1', label: '1:1 Square' },
];

export function AiFootballEditSection({
  t,
  userToken,
  pendingSnapshot,
}: AiFootballEditSectionProps) {
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const snapshotInputRef = useRef<HTMLInputElement | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const loggedJobIdRef = useRef<string>('');
  const decodedPcmRef = useRef<{
    samples: Float32Array;
    sampleRate: number;
    durationSec: number;
  } | null>(null);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState('');
  const [useSampleVideo, setUseSampleVideo] = useState(false);
  const [videoProbe, setVideoProbe] = useState<VideoProbeResult | null>(null);

  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState('');
  const [beatSensitivity, setBeatSensitivity] = useState<BeatSensitivity>('balanced');
  const [beatAnalysis, setBeatAnalysis] = useState<BeatDetectionAnalysis | null>(null);
  const [isAnalyzingBeats, setIsAnalyzingBeats] = useState(false);
  const [beatError, setBeatError] = useState('');

  const [customSnapshot, setCustomSnapshot] = useState<AePropertySnapshot | null>(null);
  const [snapshotWarnings, setSnapshotWarnings] = useState<AeUnsupportedPropertyWarning[]>([]);
  const [snapshotError, setSnapshotError] = useState('');
  const [importedAeFileName, setImportedAeFileName] = useState('');
  const [strictAeMode, setStrictAeMode] = useState(true);
  const [pureSnapshotOnly, setPureSnapshotOnly] = useState(false);
  const lastImportedAeRawRef = useRef<{ buffer: ArrayBuffer; fileName: string } | null>(null);
  const [dragOverZone, setDragOverZone] = useState<'video' | 'audio' | 'ae' | null>(null);
  const [sharpenPercent, setSharpenPercent] = useState(60);

  const [enableTransitions, setEnableTransitions] = useState(true);
  const [manualCuts, setManualCuts] = useState<ManualClipCut[]>([]);
  const [livePlayheadSec, setLivePlayheadSec] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ timeSec: number; seq: number } | null>(null);

  const [style, setStyle] = useState<AiEditStyle>('viral_beat_montage');
  const [aspect, setAspect] = useState<AiEditAspect>('original');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadStageLabel, setUploadStageLabel] = useState('');
  const [uploadPct, setUploadPct] = useState(0);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadPct, setDownloadPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [activeJob, setActiveJob] = useState<AiStudioJobPublic | null>(null);

  useEffect(() => {
    return () => {
      if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    };
  }, [audioPreviewUrl]);

  useEffect(() => {
    return () => {
      if (videoPreviewUrl && videoPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(videoPreviewUrl);
      }
    };
  }, [videoPreviewUrl]);

  useEffect(() => {
    if (!pendingSnapshot) return;
    lastImportedAeRawRef.current = null;
    setCustomSnapshot(pendingSnapshot.snapshot);
    setImportedAeFileName(pendingSnapshot.fileName);
    setPureSnapshotOnly(true);
    setEnableTransitions(false);
    setSnapshotWarnings([]);
    setSnapshotError('');
  }, [pendingSnapshot]);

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
          if (
            data.job.status === 'completed' &&
            data.job.footballPlan?.debugLogs &&
            loggedJobIdRef.current !== data.job.id
          ) {
            loggedJobIdRef.current = data.job.id;
            console.info(
              '[AiFootballEdit] Clip Debug Logs:',
              data.job.footballPlan.debugLogs,
            );
          }
          if (data.job.status === 'failed' && data.job.error) {
            setErrorMsg(data.job.error);
          }
        }
      } catch {
        // Retry next interval
      }
    }, 1200);

    return () => window.clearInterval(timer);
  }, [activeJob, userToken]);

  async function handleVideoSelect(file: File | undefined) {
    setErrorMsg('');
    if (!file) return;
    if (file.size <= 0) {
      setErrorMsg('Selected football video is empty.');
      return;
    }
    if (!isAllowedVideoFile(file.name, file.type)) {
      setErrorMsg('Please choose a valid video file (MP4, MOV, MKV, WebM).');
      return;
    }
    setUseSampleVideo(false);
    setVideoFile(file);
    if (videoPreviewUrl && videoPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(videoPreviewUrl);
    }
    setVideoPreviewUrl(URL.createObjectURL(file));
    const meta = await probeVideoMetadata(file);
    setVideoProbe(meta);
    if (decodedPcmRef.current) {
      const updated = analyzeAudioPcmForBeats({
        samples: decodedPcmRef.current.samples,
        sampleRate: decodedPcmRef.current.sampleRate,
        videoDurationSec: meta?.durationSec,
        sensitivity: beatSensitivity,
      });
      setBeatAnalysis(updated);
    }
  }

  async function handleAudioSelect(file: File | undefined) {
    setErrorMsg('');
    setBeatError('');
    if (!file) return;
    if (file.size <= 0) {
      setErrorMsg('Selected song file is empty.');
      return;
    }
    if (!isAllowedAudioFile(file.name, file.type)) {
      setErrorMsg('Please choose a valid song file (MP3, WAV, M4A, AAC, OGG, FLAC).');
      return;
    }
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    setAudioFile(file);
    setAudioPreviewUrl(URL.createObjectURL(file));

    setIsAnalyzingBeats(true);
    try {
      const { analysis, pcm } = await analyzeUploadedSongBeats({
        file,
        videoDurationSec: videoProbe?.durationSec,
        sensitivity: beatSensitivity,
      });
      decodedPcmRef.current = pcm;
      setBeatAnalysis(analysis);
    } catch (err) {
      decodedPcmRef.current = null;
      setBeatAnalysis(null);
      setBeatError(
        err instanceof Error
          ? err.message
          : 'Could not decode this audio format in browser for live beat preview.',
      );
    } finally {
      setIsAnalyzingBeats(false);
    }
  }

  function handleChangeBeatSensitivity(next: BeatSensitivity) {
    setBeatSensitivity(next);
    if (decodedPcmRef.current) {
      const updated = analyzeAudioPcmForBeats({
        samples: decodedPcmRef.current.samples,
        sampleRate: decodedPcmRef.current.sampleRate,
        videoDurationSec: videoProbe?.durationSec,
        sensitivity: next,
      });
      setBeatAnalysis(updated);
    }
  }

  function handleToggleSuggestedCut(cutId: string) {
    setBeatAnalysis((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        suggestedCuts: prev.suggestedCuts.map((c) =>
          c.id === cutId ? { ...c, enabled: !c.enabled } : c,
        ),
      };
    });
  }

  function handleSeekToBeat(timeSec: number) {
    const audioEl = audioPlayerRef.current;
    if (!audioEl) return;
    audioEl.currentTime = Math.max(0, timeSec);
    void audioEl.play().catch(() => undefined);
  }

  function handleLoadSampleVideo() {
    setErrorMsg('');
    setVideoFile(null);
    setUseSampleVideo(true);
    if (videoPreviewUrl && videoPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(videoPreviewUrl);
    }
    setVideoPreviewUrl('/assets/aistudio/VID_20261128_150320_a4a0b44e.mp4');
    const sampleMeta = {
      width: 1080,
      height: 1080,
      durationSec: 9.53,
      qualityLabel: '1080p Football Sample',
    };
    setVideoProbe(sampleMeta);
    if (decodedPcmRef.current) {
      const updated = analyzeAudioPcmForBeats({
        samples: decodedPcmRef.current.samples,
        sampleRate: decodedPcmRef.current.sampleRate,
        videoDurationSec: sampleMeta.durationSec,
        sensitivity: beatSensitivity,
      });
      setBeatAnalysis(updated);
    }
  }

  async function handleSnapshotJsonUpload(file: File | undefined) {
    setSnapshotError('');
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      lastImportedAeRawRef.current = { buffer, fileName: file.name };
      const parsed = parseAePropertySnapshot(buffer, file.name, { strict: strictAeMode });
      setCustomSnapshot(parsed.snapshot);
      setSnapshotWarnings(parsed.warnings);
      setImportedAeFileName(file.name);
      setPureSnapshotOnly(true);
      setEnableTransitions(false);
      for (const w of parsed.warnings) {
        console.warn(`[AE Snapshot Warning] ${w.unsupportedReason}`);
      }
    } catch (err) {
      setSnapshotError(
        err instanceof Error
          ? err.message
          : 'Could not read After Effects file (.ffx, .aep, .aepx, .jsx, .json).',
      );
    }
  }

  function handleToggleStrictAeMode(nextStrict: boolean) {
    setStrictAeMode(nextStrict);
    setSnapshotError('');
    if (lastImportedAeRawRef.current) {
      try {
        const parsed = parseAePropertySnapshot(
          lastImportedAeRawRef.current.buffer,
          lastImportedAeRawRef.current.fileName,
          { strict: nextStrict },
        );
        setCustomSnapshot(parsed.snapshot);
        setSnapshotWarnings(parsed.warnings);
      } catch (err) {
        setSnapshotError(err instanceof Error ? err.message : 'Could not re-parse AE file.');
      }
    }
  }

  function handleLoadSampleSnapshot() {
    setSnapshotError('');
    lastImportedAeRawRef.current = null;
    const parsed = parseAePropertySnapshot(SAMPLE_AE_SNAPSHOT_JSON, 'Sample_AE_Snapshot.json', {
      strict: strictAeMode,
    });
    setCustomSnapshot(parsed.snapshot);
    setSnapshotWarnings(parsed.warnings);
    setImportedAeFileName('Sample_AE_Snapshot.json');
    setPureSnapshotOnly(true);
    setEnableTransitions(false);
    for (const w of parsed.warnings) {
      console.warn(`[AE Snapshot Warning] ${w.unsupportedReason}`);
    }
  }

  function handleClearCustomSnapshot() {
    setSnapshotError('');
    lastImportedAeRawRef.current = null;
    setCustomSnapshot(null);
    setSnapshotWarnings([]);
    setImportedAeFileName('');
    setPureSnapshotOnly(false);
  }

  const activeSnapshot = customSnapshot || AE_BUILTIN_SNAPSHOT_PRESETS[style];

  function handleSeekPreviewToTime(timeSec: number) {
    const clamped = Math.max(0, Math.min(videoProbe?.durationSec || 9.53, timeSec));
    setLivePlayheadSec(clamped);
    setSeekRequest((prev) => ({ timeSec: clamped, seq: (prev?.seq ?? 0) + 1 }));
  }

  function handlePopulateManualCutsFromBeats() {
    if (!beatAnalysis?.suggestedCuts?.length) return;
    const dur = videoProbe?.durationSec || 9.53;
    const next: ManualClipCut[] = beatAnalysis.suggestedCuts
      .filter((c) => c.enabled !== false)
      .slice(0, 12)
      .map((c, idx) => ({
        id: `beatcut-${idx + 1}-${Date.now().toString(36)}`,
        label: c.label || `Beat Cut #${idx + 1}`,
        startSec: Number(Math.max(0, Math.min(dur - 0.35, c.videoStartSec)).toFixed(2)),
        endSec: Number(Math.min(dur, Math.max(c.videoStartSec + 0.35, c.videoEndSec)).toFixed(2)),
        speedMultiplier: Number(Math.max(0.4, Math.min(2.4, c.suggestedSpeed || 1)).toFixed(2)),
        reverseDirection: c.reverseDirection || 'forward',
        applyAeFile: true,
      }));
    setManualCuts(next);
  }

  const previewSyncedClips: SyncedBeatClip[] = useMemo(() => {
    const dur = videoProbe?.durationSec || 9.53;
    const beatTimes = (beatAnalysis?.beats || []).map((b) => b.timeSec);

    if (manualCuts.length > 0) {
      return manualCuts.map((cut, idx) => {
        const peakTime = Number(((cut.startSec + cut.endSec) * 0.5).toFixed(3));
        const nearestBeat =
          beatTimes.length > 0
            ? beatTimes.reduce((best, b) =>
                Math.abs(b - peakTime) < Math.abs(best - peakTime) ? b : best,
              )
            : peakTime;
        return {
          index: idx + 1,
          clipType: cut.label || `clip_${idx + 1}`,
          start: cut.startSec,
          end: cut.endSec,
          peakTime,
          nearestBeat: Number(nearestBeat.toFixed(3)),
          beatOffsetSec: Number((nearestBeat - peakTime).toFixed(3)),
          transitionDurationSec: enableTransitions ? 0.25 : 0,
          transitionType: enableTransitions ? 'hblur' : 'none',
          speedMultiplier: cut.speedMultiplier,
          reverseDirection: cut.reverseDirection,
          effect: 'warp_chroma',
          appliedPreset: activeSnapshot.name || style,
        };
      });
    }

    const cuts = beatAnalysis?.suggestedCuts?.filter((c) => c.enabled !== false) || [];
    const shots =
      cuts.length > 0
        ? cuts.map((c, idx) => ({
            clipType: idx % 3 === 0 ? 'goal' : idx % 2 === 0 ? 'shot' : 'dribble',
            peakTime: Number(
              Math.min(dur - 0.3, Math.max(0.4, (c.videoStartSec + c.videoEndSec) * 0.5)).toFixed(3),
            ),
            speedMultiplier: c.suggestedSpeed,
            effect: c.suggestedEffect,
            reverseDirection: c.reverseDirection,
          }))
        : [
            { clipType: 'dribble', peakTime: Number((dur * 0.25).toFixed(2)) },
            { clipType: 'shot', peakTime: Number((dur * 0.55).toFixed(2)) },
            { clipType: 'goal', peakTime: Number((dur * 0.82).toFixed(2)) },
          ];
    return syncClipsToAudioBeats({
      detectedShots: shots,
      beatTimes,
      videoDurationSec: dur,
      transitionDurationSec: enableTransitions ? 0.25 : 0.2,
      appliedPreset: activeSnapshot.name || style,
    }).map((c) =>
      enableTransitions
        ? c
        : {
            ...c,
            transitionDurationSec: 0,
            transitionType: 'none',
          },
    );
  }, [
    activeSnapshot.name,
    beatAnalysis,
    enableTransitions,
    manualCuts,
    style,
    videoProbe?.durationSec,
  ]);

  async function uploadAiMediaFile(
    file: File,
    mediaKind: 'video' | 'audio',
    label: string,
  ): Promise<string> {
    setUploadStageLabel(label);
    setUploadPct(0);

    const initRes = await fetch('/api/ai/upload/init', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(userToken ? { Authorization: `Bearer ${userToken}` } : {}),
      },
      body: JSON.stringify({
        mediaKind,
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || (mediaKind === 'audio' ? 'audio/mpeg' : 'video/mp4'),
      }),
    });
    const initData = await initRes.json();
    if (!initRes.ok) {
      throw new Error(initData.error || `Could not upload ${mediaKind}.`);
    }

    await uploadFileInChunks({
      sessionId: initData.sessionId,
      file,
      authToken: userToken || undefined,
      chunkEndpointBase: '/api/ai/upload',
      onProgress: (pct) => setUploadPct(pct),
    });

    return initData.sessionId;
  }

  async function handleGenerateEdit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg('');

    if (!videoFile && !useSampleVideo) {
      setErrorMsg('Please select your football video (or load the sample clip).');
      return;
    }
    if (!audioFile && manualCuts.length === 0) {
      setErrorMsg('Please upload a song or add at least one clip cut in the Clip Cutter.');
      return;
    }

    setIsSubmitting(true);
    setActiveJob(null);

    try {
      let videoSessionId: string | undefined;
      if (videoFile) {
        videoSessionId = await uploadAiMediaFile(
          videoFile,
          'video',
          'Uploading football footage...',
        );
      }
      let audioSessionId: string | undefined;
      if (audioFile) {
        audioSessionId = await uploadAiMediaFile(
          audioFile,
          'audio',
          'Uploading your song...',
        );
      }

      setUploadStageLabel('Launching AE snapshot & single-pass render pipeline...');
      const beatTimes = (beatAnalysis?.beats || []).map((b) => b.timeSec);
      const startRes = await fetch('/api/ai/football-edit/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(userToken ? { Authorization: `Bearer ${userToken}` } : {}),
        },
        body: JSON.stringify({
          videoSessionId,
          useSampleVideo,
          audioSessionId,
          style,
          aspect,
          sharpenPercent,
          denoiseStrength: 2.4,
          enableTransitions: enableTransitions && !pureSnapshotOnly,
          pureSnapshotOnly,
          strictAeMode,
          manualCuts: manualCuts.length > 0 ? manualCuts : undefined,
          aeSnapshot: activeSnapshot,
          beatTimes,
          detectedBpm: beatAnalysis?.bpm,
          suggestedCutPoints: beatAnalysis?.suggestedCuts,
        }),
      });
      const startData = await startRes.json();
      if (!startRes.ok) {
        throw new Error(startData.error || 'Could not start AI football edit.');
      }
      setActiveJob(startData.job);
      if (startData.job?.id) {
        rememberAiJobInStorage(startData.job.id, startData.job.jobToken);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to create AI football edit.',
      );
    } finally {
      setIsSubmitting(false);
      setUploadStageLabel('');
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
  const outputVideoUrl =
    activeJob?.status === 'completed'
      ? `/api/ai/jobs/${encodeURIComponent(activeJob.id)}/stream/output${jobTokenQuery}`
      : '';
  const downloadUrl =
    activeJob?.status === 'completed'
      ? `/api/ai/jobs/${encodeURIComponent(activeJob.id)}/download${jobTokenQuery}`
      : '';

  async function handleDownloadEdit() {
    if (!downloadUrl || isDownloading) return;
    setErrorMsg('');
    setIsDownloading(true);
    setDownloadPct(0);
    try {
      await downloadFileViaBlob({
        url: downloadUrl,
        fileName: activeJob?.outputVideo?.fileName || 'ai-football-edit.mp4',
        authToken: userToken || undefined,
        onProgress: (pct) => setDownloadPct(pct),
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not save the football edit video.',
      );
    } finally {
      setIsDownloading(false);
    }
  }

  return (
    <section id="ai-edit" className="border-b border-zinc-800/80 bg-[#09090B]">
      <div className="mx-auto max-w-6xl px-6 py-14 space-y-8">
        <div className="max-w-3xl space-y-2">
          <div className="text-xs font-medium text-amber-400">
            AI Multimodal Vision + Beat Director · After Effects Style
          </div>
          <h2 className="font-display text-2xl font-bold text-zinc-50 sm:text-3xl">
            {t.aiEditTitle}
          </h2>
          <p className="text-sm leading-relaxed text-zinc-400">
            {t.aiEditSubtitle}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left: Football Video + Song Upload + Style Controls */}
          <form onSubmit={handleGenerateEdit} className="space-y-5 lg:col-span-5">
            {/* 1. Football Video */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverZone('video');
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDragOverZone(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverZone(null);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void handleVideoSelect(dropped);
              }}
              className={`rounded-2xl border bg-[#111114] p-5 space-y-3 transition-colors ${
                dragOverZone === 'video' ? 'border-amber-400 bg-amber-500/5' : 'border-zinc-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="ai-edit-video-input"
                  className="text-xs font-semibold text-zinc-100"
                >
                  {t.aiEditVideoLabel}
                </label>
                <button
                  type="button"
                  onClick={handleLoadSampleVideo}
                  disabled={isRunning}
                  className="text-xs font-medium text-amber-400 hover:text-amber-300 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {t.aiEditSampleBtn}
                </button>
              </div>

              <input
                ref={videoInputRef}
                id="ai-edit-video-input"
                type="file"
                tabIndex={-1}
                accept="video/*,.mp4,.mov,.mkv,.webm,.avi"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  void handleVideoSelect(f);
                }}
                className="sr-only"
              />

              {videoFile || useSampleVideo ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <FileVideo className="h-5 w-5 shrink-0 text-amber-400" />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-zinc-100">
                        {useSampleVideo ? 'Sample_Football_Clip.mp4' : videoFile?.name}
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-zinc-400">
                        {videoProbe?.qualityLabel ?? 'Video Ready'}
                        {videoFile ? ` · ${formatBytes(videoFile.size)}` : ''}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => videoInputRef.current?.click()}
                    disabled={isRunning}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 shrink-0 cursor-pointer"
                  >
                    Change
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => videoInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700 bg-zinc-950 px-4 py-6 text-xs font-medium text-zinc-300 hover:border-amber-500/60 hover:text-zinc-100 transition-colors cursor-pointer"
                >
                  <UploadCloud className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>{t.aiSelectVideoBtn}</span>
                </button>
              )}
            </div>

            {/* 2. User's Chosen Song */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverZone('audio');
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDragOverZone(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverZone(null);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void handleAudioSelect(dropped);
              }}
              className={`rounded-2xl border bg-[#111114] p-5 space-y-3 transition-colors ${
                dragOverZone === 'audio' ? 'border-amber-400 bg-amber-500/5' : 'border-zinc-800'
              }`}
            >
              <label
                htmlFor="ai-edit-audio-input"
                className="block text-xs font-semibold text-zinc-100"
              >
                {t.aiEditSongLabel}
              </label>

              <input
                ref={audioInputRef}
                id="ai-edit-audio-input"
                type="file"
                tabIndex={-1}
                accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  void handleAudioSelect(f);
                }}
                className="sr-only"
              />

              {audioFile ? (
                <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <FileAudio className="h-5 w-5 shrink-0 text-amber-400" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-zinc-100">
                          {audioFile.name}
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-zinc-400">
                          {formatBytes(audioFile.size)}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => audioInputRef.current?.click()}
                      disabled={isRunning}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 shrink-0 cursor-pointer"
                    >
                      Change
                    </button>
                  </div>
                  {audioPreviewUrl ? (
                    <audio
                      ref={audioPlayerRef}
                      src={audioPreviewUrl}
                      controls
                      className="h-8 w-full"
                    />
                  ) : null}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700 bg-zinc-950 px-4 py-6 text-xs font-medium text-zinc-300 hover:border-amber-500/60 hover:text-zinc-100 transition-colors cursor-pointer"
                >
                  <Music className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>{t.aiSelectSongBtn}</span>
                </button>
              )}
            </div>

            {/* 3. Edit Style & Framing */}
            <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-zinc-200">
                  {t.aiStyleTitle}
                </div>
                <div className="space-y-2">
                  {STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setStyle(opt.id)}
                      disabled={isRunning}
                      className={`w-full rounded-xl border px-3.5 py-2.5 text-start transition-colors cursor-pointer ${
                        style === opt.id
                          ? 'border-amber-500 bg-amber-500/10 text-zinc-100'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      <div className="text-xs font-semibold">{opt.title}</div>
                      <div className="mt-0.5 text-[11px] text-zinc-400">
                        {opt.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-zinc-200">
                  <label htmlFor="ai-edit-sharpen-range">
                    Pre-Effect Quality Sharpen (Before Snapshot FX)
                  </label>
                  <span className="font-mono tabular-nums text-amber-300">
                    {sharpenPercent}%
                  </span>
                </div>
                <input
                  id="ai-edit-sharpen-range"
                  type="range"
                  min={0}
                  max={100}
                  value={sharpenPercent}
                  disabled={isRunning}
                  onChange={(e) => setSharpenPercent(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-amber-500"
                />
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-zinc-200">
                  {t.aiAspectTitle}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {ASPECT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setAspect(opt.id)}
                      disabled={isRunning}
                      className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                        aspect === opt.id
                          ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 4. After Effects Preset / Snapshot Engine (.ffx, .aep, .aepx, .jsx, .json) */}
            <div
              data-testid="ae-dropzone"
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverZone('ae');
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDragOverZone(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverZone(null);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void handleSnapshotJsonUpload(dropped);
              }}
              className={`rounded-2xl border bg-[#111114] p-5 space-y-3 transition-colors ${
                dragOverZone === 'ae' ? 'border-amber-400 bg-amber-500/5' : 'border-zinc-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="ae-snapshot-json-input"
                  className="flex items-center gap-2 text-xs font-semibold text-zinc-100"
                >
                  <FileJson className="h-4 w-4 text-amber-400" />
                  <span>After Effects File (.ffx, .aep, .aepx, .jsx, .json)</span>
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleLoadSampleSnapshot}
                    disabled={isRunning}
                    className="text-xs font-medium text-amber-400 hover:text-amber-300 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Load Sample Snapshot JSON
                  </button>
                  {customSnapshot ? (
                    <button
                      type="button"
                      onClick={handleClearCustomSnapshot}
                      disabled={isRunning}
                      className="text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      Reset
                    </button>
                  ) : null}
                </div>
              </div>

              <input
                ref={snapshotInputRef}
                id="ae-snapshot-json-input"
                type="file"
                tabIndex={-1}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  void handleSnapshotJsonUpload(f);
                }}
                className="sr-only"
              />

              <div className="rounded-xl border border-dashed border-zinc-700/80 bg-zinc-950 p-3.5 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1" dir="ltr">
                    <div className="break-words font-semibold text-zinc-100">
                      {activeSnapshot.name || 'Active Preset Snapshot'}
                    </div>
                    <div className="break-all font-mono text-[11px] text-zinc-400">
                      {importedAeFileName ? `${importedAeFileName} · ` : ''}
                      origin: [{activeSnapshot.origin.join(', ')}] ·{' '}
                      {activeSnapshot.effects.length} effects
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => snapshotInputRef.current?.click()}
                    disabled={isRunning}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 shrink-0 cursor-pointer"
                  >
                    Import AE File
                  </button>
                </div>

                <div className="text-[11px] text-zinc-500">
                  Drag &amp; drop or choose any <span className="text-zinc-300">.ffx</span>,{' '}
                  <span className="text-zinc-300">.aep</span>,{' '}
                  <span className="text-zinc-300">.aepx</span>,{' '}
                  <span className="text-zinc-300">.jsx</span>, Lottie{' '}
                  <span className="text-zinc-300">.json</span>, or snapshot JSON file.
                </div>

                <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                  <label className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-[#0d0d10] px-2.5 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="pure-ae-mode-checkbox"
                      checked={pureSnapshotOnly}
                      disabled={isRunning}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPureSnapshotOnly(checked);
                        if (checked) setEnableTransitions(false);
                      }}
                      className="mt-0.5 h-3.5 w-3.5 rounded accent-amber-500"
                    />
                    <span className="min-w-0">
                      <span className="block text-[11px] font-semibold text-zinc-200">
                        Pure AE File Only
                      </span>
                      <span className="block text-[10px] leading-snug text-zinc-400">
                        No extra app FX or beat transitions mixed over your AE file.
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-[#0d0d10] px-2.5 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="strict-ae-mode-checkbox"
                      checked={strictAeMode}
                      disabled={isRunning}
                      onChange={(e) => handleToggleStrictAeMode(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 rounded accent-amber-500"
                    />
                    <span className="min-w-0">
                      <span className="block text-[11px] font-semibold text-zinc-200">
                        Strict Literal Parser
                      </span>
                      <span className="block text-[10px] leading-snug text-zinc-400">
                        Never substitute default curves when binary chunks are opaque.
                      </span>
                    </span>
                  </label>
                </div>

                {/* Real Extracted AE Keyframe Tracks Inspector */}
                {activeSnapshot.effects.length > 0 ? (
                  <div
                    data-testid="ae-keyframe-tracks"
                    className="space-y-1.5 rounded-lg border border-zinc-800 bg-[#0d0d10] p-2.5 text-[11px]"
                  >
                    <div className="font-semibold text-zinc-300">
                      Parsed AE Keyframe Tracks ({activeSnapshot.effects.length})
                    </div>
                    <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                      {activeSnapshot.effects.map((eff, eIdx) => {
                        const isSupported = Boolean(
                          resolveSupportedPropertyKind(eff.matchName, eff.name, eff.propertyName) ||
                            (eff.properties &&
                              eff.properties.some((p) =>
                                resolveSupportedPropertyKind(p.matchName || eff.matchName, eff.name, p.name),
                              )),
                        );
                        const kfs =
                          eff.keyframes && eff.keyframes.length > 0
                            ? eff.keyframes
                            : eff.properties?.[0]?.keyframes || [];
                        const kfPreview = kfs
                          .slice(0, 4)
                          .map((k) => `${k.time.toFixed(2)}s:${JSON.stringify(k.value)}`)
                          .join(' → ');
                        return (
                          <div
                            key={`${eff.matchName}-${eIdx}`}
                            className="flex flex-col gap-0.5 rounded border border-zinc-800/70 bg-zinc-950 px-2 py-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-zinc-200">
                                {eff.name}{' '}
                                <span className="font-mono text-[10px] text-zinc-500">
                                  ({eff.matchName})
                                </span>
                              </span>
                              <span
                                className={`shrink-0 font-mono text-[10px] font-semibold ${
                                  isSupported ? 'text-emerald-400' : 'text-amber-400'
                                }`}
                              >
                                {isSupported ? 'ACTIVE' : 'SKIPPED'}
                              </span>
                            </div>
                            {kfPreview ? (
                              <div className="truncate font-mono text-[10px] text-amber-300/90">
                                {kfPreview}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : customSnapshot && strictAeMode ? (
                  <div
                    data-testid="ae-strict-empty-note"
                    className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-200"
                  >
                    Strict Literal Mode parsed 0 readable keyframe tracks from this binary file (no synthetic curves injected). Uncheck Strict Literal Parser for an approximation, or convert via AEP Extractor to Snapshot JSON / JSX.
                  </div>
                ) : null}

                {snapshotError ? (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                    {snapshotError}
                  </div>
                ) : null}

                {snapshotWarnings.length > 0 ? (
                  <div
                    data-testid="ae-snapshot-warnings"
                    className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-200"
                  >
                    {snapshotWarnings.map((w, idx) => (
                      <div key={`${w.matchName}-${idx}`} className="flex items-start gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
                        <span>{w.unsupportedReason}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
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
              disabled={
                isRunning ||
                (!videoFile && !useSampleVideo) ||
                (!audioFile && manualCuts.length === 0)
              }
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500 cursor-pointer"
            >
              <Zap className="h-4 w-4" />
              <span>
                {isSubmitting
                  ? `${uploadStageLabel || 'Uploading'} (${uploadPct}%)`
                  : isRunning
                    ? `Building Edit (${activeJob?.progressPct ?? 10}%)...`
                    : t.aiEditStartBtn}
              </span>
            </button>
          </form>

          {/* Right: Live Canvas Preview + Clip Cutter + Real-Time Beat Detection + Export Result */}
          <div className="space-y-5 lg:col-span-7">
            {videoPreviewUrl && !activeJob ? (
              <AiEditCanvasPreview
                videoUrl={videoPreviewUrl}
                audioElementRef={audioPlayerRef}
                snapshot={activeSnapshot}
                syncedClips={previewSyncedClips}
                sharpenPercent={sharpenPercent}
                videoDurationSec={videoProbe?.durationSec || 9.53}
                enableTransitions={enableTransitions && !pureSnapshotOnly}
                pureSnapshotOnly={pureSnapshotOnly}
                onCurrentTimeChange={setLivePlayheadSec}
                seekRequest={seekRequest}
              />
            ) : null}

            {!activeJob ? (
              <ClipCutterWorkspace
                cuts={manualCuts}
                videoDurationSec={videoProbe?.durationSec || 9.53}
                currentTimeSec={livePlayheadSec}
                hasBeats={Boolean(beatAnalysis?.suggestedCuts?.length)}
                enableTransitions={enableTransitions}
                disabled={isRunning}
                onChangeCuts={setManualCuts}
                onToggleTransitions={setEnableTransitions}
                onSeekToTime={handleSeekPreviewToTime}
                onPopulateFromBeats={handlePopulateManualCutsFromBeats}
              />
            ) : null}

            {(audioFile || isAnalyzingBeats || beatAnalysis || beatError) && !activeJob ? (
              <RealTimeBeatAnalyzer
                t={t}
                audioElementRef={audioPlayerRef}
                analysis={beatAnalysis}
                isAnalyzing={isAnalyzingBeats}
                analyzeError={beatError}
                sensitivity={beatSensitivity}
                onChangeSensitivity={handleChangeBeatSensitivity}
                onToggleCut={handleToggleSuggestedCut}
                onSeekToBeat={handleSeekToBeat}
              />
            ) : null}

            {!activeJob ? (
              !videoPreviewUrl ? (
                <div
                  className={`flex flex-col items-center justify-center rounded-2xl border border-zinc-800 bg-[#111114] p-8 text-center space-y-4 ${
                    audioFile || beatAnalysis ? 'min-h-[200px]' : 'min-h-[420px] lg:h-full'
                  }`}
                >
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950">
                    <Film className="h-6 w-6 text-amber-400" />
                  </div>
                  <div className="max-w-md space-y-2">
                    <h3 className="font-display text-lg font-bold text-zinc-100">
                      Pro After Effects Football Edit &amp; Beat Sync
                    </h3>
                    <p className="text-xs leading-relaxed text-zinc-400">
                      Load your football footage and song to inspect live Canvas AE
                      keyframes (linear, bezier, hold), beat-locked 0.25s transitions,
                      quality-first denoise/sharpen before effects, and single-pass
                      original-FPS master export.
                    </p>
                  </div>
                </div>
              ) : null
            ) : activeJob.status !== 'completed' ? (
              <div
                data-testid="ai-edit-progress"
                className="rounded-2xl border border-zinc-800 bg-[#111114] p-8 space-y-6"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Cpu className="h-5 w-5 text-amber-400" />
                    <div>
                      <div className="text-sm font-semibold text-zinc-100">
                        {activeJob.status === 'failed'
                          ? 'AI Football Edit Stopped'
                          : 'AI Directing & Rendering Your Football Edit'}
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
              </div>
            ) : (
              <div
                data-testid="ai-edit-result"
                className="space-y-6 rounded-2xl border border-zinc-800 bg-[#111114] p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs font-medium text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>AI Football Edit Rendered &amp; Beat-Synced</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                      {activeJob.outputVideo?.width && activeJob.outputVideo?.height ? (
                        <span className="font-mono tabular-nums">
                          {activeJob.outputVideo.width}×{activeJob.outputVideo.height}
                        </span>
                      ) : null}
                      {activeJob.outputVideo?.durationSec ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {activeJob.outputVideo.durationSec}s
                          </span>
                        </>
                      ) : null}
                      {activeJob.footballPlan?.bpmEstimate ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums text-amber-300">
                            {activeJob.footballPlan.bpmEstimate} BPM Sync
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleDownloadEdit()}
                    disabled={isDownloading}
                    className="flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-70"
                  >
                    <Download className="h-4 w-4" />
                    <span>
                      {isDownloading
                        ? `Downloading (${downloadPct}%)...`
                        : 'Download Edit MP4'}
                    </span>
                  </button>
                </div>

                {/* Final Rendered Edit Video Player */}
                <div className="overflow-hidden rounded-xl border border-zinc-800 bg-black">
                  <video
                    src={outputVideoUrl}
                    controls
                    playsInline
                    className="max-h-[460px] w-full object-contain"
                  />
                </div>

                {/* AI Vision & Beat Breakdown */}
                {activeJob.footballPlan ? (
                  <div className="space-y-5">
                    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2 text-xs">
                      <div className="flex items-center gap-2 font-semibold text-zinc-100">
                        <Sparkles className="h-4 w-4 text-amber-400" />
                        <span>AI Scene &amp; Song Analysis</span>
                      </div>
                      <p className="leading-relaxed text-zinc-300">
                        {activeJob.footballPlan.videoSummary}
                      </p>
                      <div className="text-zinc-400">
                        Music Vibe: {activeJob.footballPlan.songVibe} · Tempo:{' '}
                        <span className="font-mono tabular-nums text-amber-300">
                          {activeJob.footballPlan.bpmEstimate} BPM
                        </span>
                      </div>
                    </div>

                    {activeJob.footballPlan.detectedMoments.length > 0 ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                          <Scissors className="h-4 w-4 text-amber-400" />
                          <span>
                            Recognized Football Shots ({activeJob.footballPlan.detectedMoments.length})
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {activeJob.footballPlan.detectedMoments.map((m, idx) => (
                            <div
                              key={`${m.startSec}-${idx}`}
                              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold capitalize text-amber-300">
                                  {m.momentType.replace(/_/g, ' ')}
                                </span>
                                <span className="font-mono tabular-nums text-zinc-400">
                                  {m.startSec.toFixed(1)}s – {m.endSec.toFixed(1)}s · {m.importanceScore}/10
                                </span>
                              </div>
                              <p className="text-zinc-300">{m.description}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold text-zinc-200">
                        After Effects Beat-Synced Edit Sequence ({activeJob.footballPlan.editSegments.length} Cuts)
                      </div>
                      <div className="space-y-2">
                        {activeJob.footballPlan.editSegments.map((seg) => (
                          <div
                            key={seg.index}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3 text-xs"
                          >
                            <div className="space-y-0.5 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-bold tabular-nums text-amber-400">
                                  #{seg.index}
                                </span>
                                <span className="font-mono tabular-nums text-zinc-200">
                                  Clip {seg.sourceStartSec.toFixed(2)}s–{seg.sourceEndSec.toFixed(2)}s
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-emerald-300">
                                  {seg.speedMultiplier}× Speed
                                </span>
                                {seg.reverseDirection && seg.reverseDirection !== 'forward' ? (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono uppercase text-cyan-300">
                                      {seg.reverseDirection}
                                    </span>
                                  </>
                                ) : null}
                                <span aria-hidden="true">·</span>
                                <span className="capitalize text-zinc-300">
                                  {seg.effect.replace(/_/g, ' ')}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="text-zinc-400">
                                  {seg.transition} ({seg.transitionDurationSec ?? 0.25}s)
                                </span>
                              </div>
                              <div className="text-zinc-400">{seg.aiReason}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Full Per-Clip Debug Log (renderHighQualityVideo) */}
                    {activeJob.footballPlan.debugLogs &&
                    activeJob.footballPlan.debugLogs.length > 0 ? (
                      <div
                        data-testid="ai-edit-debug-logs"
                        className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                            <Terminal className="h-4 w-4 text-emerald-400" />
                            <span>
                              Render Pipeline Debug Log ({activeJob.footballPlan.debugLogs.length} Clips)
                            </span>
                          </div>
                          {activeJob.footballPlan.exportSettings ? (
                            <span className="font-mono text-[11px] tabular-nums text-emerald-300">
                              {activeJob.footballPlan.exportSettings.width}×
                              {activeJob.footballPlan.exportSettings.height} @{' '}
                              {activeJob.footballPlan.exportSettings.fps}fps ·{' '}
                              {Math.round(
                                activeJob.footballPlan.exportSettings.bitrateKbps / 1000,
                              )}
                              Mbps · Single Pass
                            </span>
                          ) : null}
                        </div>

                        <div className="space-y-2.5">
                          {activeJob.footballPlan.debugLogs.map((log) => (
                            <div
                              key={log.clipIndex}
                              className="rounded-lg border border-zinc-800/90 bg-[#0d0d10] p-3 font-mono text-[11px] space-y-1.5 text-zinc-300"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 text-amber-300">
                                <span>
                                  Clip #{log.clipIndex} · clipType={log.clipType} · preset={log.appliedPreset}
                                </span>
                                <span className="text-emerald-300">
                                  [{log.start.toFixed(2)}s – {log.end.toFixed(2)}s] peak={log.peakTime.toFixed(2)}s → beat={log.nearestBeat.toFixed(2)}s
                                </span>
                              </div>
                              <div className="text-zinc-400">
                                exportSettings: {log.exportSettings.width}×{log.exportSettings.height} @ {log.exportSettings.fps}fps, bitrate={log.exportSettings.bitrateKbps}kbps, preEnhance={String(log.exportSettings.qualityPreEnhanced)} (denoise={log.exportSettings.denoiseStrength}, sharpen={log.exportSettings.sharpenStrength})
                              </div>
                              {log.appliedEffectsAtPeak.length > 0 ? (
                                <div className="text-zinc-300">
                                  effectsAtPeak:{' '}
                                  {log.appliedEffectsAtPeak
                                    .map(
                                      (fx) =>
                                        `${fx.effectName}(${fx.property}=${JSON.stringify(fx.valueAtPeak)})`,
                                    )
                                    .join(' | ')}
                                </div>
                              ) : null}
                              {log.warnings.length > 0 ? (
                                <div className="text-amber-200">
                                  warnings: {log.warnings.map((w) => w.unsupportedReason).join('; ')}
                                </div>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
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
