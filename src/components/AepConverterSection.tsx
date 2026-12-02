import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Binary,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileJson,
  FolderArchive,
  Layers,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import type { AePropertySnapshot, AepExtractionResult } from '../types/studio';
import {
  buildSampleAepBinary,
  extractAndConvertAepFile,
} from '../utils/aepExtractor';
import { sanitizeDownloadFileName } from '../utils/fileDownload';
import type { TranslationBundle } from '../utils/i18n';
import { formatBytes } from '../utils/studioRules';

interface AepConverterSectionProps {
  t: TranslationBundle;
  onSendSnapshotToEdit: (snapshot: AePropertySnapshot, fileName: string) => void;
}

type OutputTab = 'snapshotJson' | 'lottieJson' | 'extendScriptJsx' | 'ffmpegFilterTxt';

const OUTPUT_TAB_META: Array<{
  id: OutputTab;
  label: string;
  ext: string;
  mime: string;
  icon: typeof FileJson;
}> = [
  {
    id: 'snapshotJson',
    label: 'Snapshot JSON',
    ext: '.snapshot.json',
    mime: 'application/json',
    icon: FileJson,
  },
  {
    id: 'lottieJson',
    label: 'Lottie / Bodymovin JSON',
    ext: '.lottie.json',
    mime: 'application/json',
    icon: Sparkles,
  },
  {
    id: 'extendScriptJsx',
    label: 'ExtendScript (.jsx)',
    ext: '.jsx',
    mime: 'application/javascript',
    icon: FileCode2,
  },
  {
    id: 'ffmpegFilterTxt',
    label: 'FFmpeg Filtergraph',
    ext: '.ffmpeg.txt',
    mime: 'text/plain',
    icon: Code2,
  },
];

export function AepConverterSection({
  t,
  onSendSnapshotToEdit,
}: AepConverterSectionProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [result, setResult] = useState<AepExtractionResult | null>(null);
  const [activeOutputTab, setActiveOutputTab] = useState<OutputTab>('snapshotJson');
  const [copiedTab, setCopiedTab] = useState<string>('');

  async function processFile(file: File | undefined) {
    setErrorMsg('');
    if (!file) return;
    if (file.size <= 0) {
      setErrorMsg('The selected file is empty (0 bytes).');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const extracted = extractAndConvertAepFile(buffer, file.name);
      setResult(extracted);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not inspect this After Effects file.',
      );
    }
  }

  function handleLoadSampleAep() {
    setErrorMsg('');
    const sampleBytes = buildSampleAepBinary('Football_Warp_Chroma_Pro.aep');
    const extracted = extractAndConvertAepFile(
      sampleBytes,
      'Football_Warp_Chroma_Pro.aep',
    );
    setResult(extracted);
  }

  function handleDownloadSampleBinaryAep() {
    const sampleBytes = buildSampleAepBinary('Football_Warp_Chroma_Pro.aep');
    const copy = new Uint8Array(sampleBytes.byteLength);
    copy.set(sampleBytes);
    const blob = new Blob([copy], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Football_Warp_Chroma_Pro.aep';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function getActiveOutputContent(): { text: string; meta: (typeof OUTPUT_TAB_META)[number] } {
    const meta =
      OUTPUT_TAB_META.find((tab) => tab.id === activeOutputTab) || OUTPUT_TAB_META[0];
    if (!result) return { text: '', meta };
    return {
      text: result.converted[meta.id],
      meta,
    };
  }

  async function handleCopyOutput() {
    const { text, meta } = getActiveOutputContent();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTab(meta.id);
      window.setTimeout(() => setCopiedTab(''), 1800);
    } catch {
      setErrorMsg('Clipboard copy was blocked by the browser.');
    }
  }

  function handleDownloadConverted() {
    if (!result) return;
    const { text, meta } = getActiveOutputContent();
    const baseName = result.fileName.replace(/\.[^.]+$/, '') || 'converted_project';
    const fileName = sanitizeDownloadFileName(`${baseName}${meta.ext}`, `export${meta.ext}`);
    const blob = new Blob([text], { type: meta.mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  const activeOut = getActiveOutputContent();

  return (
    <section id="aep-converter" className="border-b border-zinc-800/80 bg-[#09090B]">
      <div className="mx-auto max-w-6xl px-6 py-14 space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-3xl space-y-2">
            <div className="text-xs font-medium text-amber-400">
              Binary RIFX · AEPX XML · FFX Preset · ExtendScript JSX · Lottie JSON
            </div>
            <h2 className="font-display text-2xl font-bold text-zinc-50 sm:text-3xl">
              {t.aepConverterTitle}
            </h2>
            <p className="text-sm leading-relaxed text-zinc-400">
              {t.aepConverterSubtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="aep-load-sample-btn"
              onClick={handleLoadSampleAep}
              className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderArchive className="h-4 w-4" />
              <span>Test Sample Binary .aep</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadSampleBinaryAep}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download Sample .aep</span>
            </button>
          </div>
        </div>

        {/* Upload Dropzone */}
        <div
          data-testid="aep-dropzone"
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            void processFile(e.dataTransfer.files?.[0]);
          }}
          className={`flex flex-col items-center justify-center rounded-2xl border border-dashed p-8 text-center transition-colors ${
            isDragging
              ? 'border-amber-400 bg-amber-500/5'
              : 'border-zinc-700 bg-[#111114] hover:border-zinc-600'
          }`}
        >
          <input
            ref={fileInputRef}
            id="aep-extractor-input"
            data-testid="aep-file-input"
            type="file"
            accept=".aep,.aepx,.ffx,.jsx,.json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void processFile(f);
            }}
            className="sr-only"
          />

          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-amber-400">
            <UploadCloud className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-semibold text-zinc-100">
              Drop any .aep, .aepx, .ffx, .jsx, or .json project file here
            </div>
            <p className="text-xs text-zinc-400">
              Parses RIFX chunks, XML trees, matchNames, float64 keyframes, and footage/font assets locally in real time.
            </p>
          </div>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 rounded-lg bg-amber-500 px-5 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer"
          >
            Choose .aep / .ffx / .aepx File
          </button>
        </div>

        {errorMsg ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            {errorMsg}
          </div>
        ) : null}

        {result ? (
          <div className="space-y-6" data-testid="aep-extraction-results">
            {/* Summary Metrics */}
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="rounded-xl border border-zinc-800 bg-[#111114] p-4 space-y-1">
                <div className="text-[11px] text-zinc-400">Detected Container</div>
                <div className="font-mono text-sm font-bold text-amber-400 truncate">
                  {result.sourceFormat}
                  {result.headerMagic ? ` (${result.headerMagic})` : ''}
                </div>
                <div className="font-mono text-[11px] text-zinc-500 truncate">
                  {result.fileName} · {formatBytes(result.fileSizeBytes)}
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-[#111114] p-4 space-y-1">
                <div className="text-[11px] text-zinc-400">Composition &amp; Frame</div>
                <div className="font-mono text-sm font-bold tabular-nums text-zinc-100">
                  {result.compSize.width}×{result.compSize.height} · {result.fps}fps
                </div>
                <div className="font-mono text-[11px] tabular-nums text-zinc-500">
                  Duration: {result.durationSec.toFixed(2)}s
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-[#111114] p-4 space-y-1">
                <div className="text-[11px] text-zinc-400">Extracted Motion Tracks</div>
                <div className="font-mono text-sm font-bold tabular-nums text-emerald-400">
                  {result.effects.length} Effects · {result.totalKeyframes} Keyframes
                </div>
                <div className="font-mono text-[11px] tabular-nums text-zinc-500">
                  {result.expressionsCount} Expressions detected
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-[#111114] p-4 flex flex-col justify-between gap-2">
                <div className="text-[11px] text-zinc-400">Direct Studio Action</div>
                <button
                  type="button"
                  data-testid="aep-send-to-edit-btn"
                  onClick={() => onSendSnapshotToEdit(result.snapshot, result.fileName)}
                  className="flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer"
                >
                  <span>Apply in AI Football Edit</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left 5 cols: Extracted Project Inspector */}
              <div className="space-y-5 lg:col-span-5">
                {/* Compositions & Layers & Assets */}
                <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                    <Layers className="h-4 w-4 text-amber-400" />
                    <span>Extracted Compositions, Layers &amp; Assets</span>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div>
                      <div className="mb-1 text-[11px] text-zinc-400">Compositions</div>
                      <div className="flex flex-wrap gap-1.5">
                        {result.compositions.map((comp) => (
                          <span
                            key={comp}
                            className="rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-200"
                          >
                            {comp}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 text-[11px] text-zinc-400">Layers</div>
                      <div className="flex flex-wrap gap-1.5">
                        {result.layers.map((layer) => (
                          <span
                            key={layer}
                            className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-300"
                          >
                            {layer}
                          </span>
                        ))}
                      </div>
                    </div>

                    {result.assets.length > 0 ? (
                      <div>
                        <div className="mb-1 text-[11px] text-zinc-400">
                          Referenced Footage, Audio &amp; Fonts ({result.assets.length})
                        </div>
                        <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                          {result.assets.map((asset) => (
                            <div
                              key={`${asset.kind}-${asset.name}`}
                              className="flex items-center justify-between gap-2 rounded border border-zinc-800/80 bg-zinc-950 px-2.5 py-1.5"
                            >
                              <span className="truncate font-mono text-[11px] text-zinc-200">
                                {asset.name}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] uppercase text-amber-400">
                                {asset.kind}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Extracted Effects & Keyframes */}
                <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-3">
                  <div className="text-xs font-semibold text-zinc-100">
                    Extracted Effects &amp; Keyframes ({result.effects.length})
                  </div>
                  <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                    {result.effects.map((eff, idx) => (
                      <div
                        key={`${eff.matchName}-${idx}`}
                        className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-zinc-100 truncate">
                            {eff.name}
                          </span>
                          <span
                            className={`font-mono text-[10px] font-semibold ${
                              eff.supported ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          >
                            {eff.supported ? `READY (${eff.keyframeCount} KF)` : 'PLUGIN WARNING'}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          matchName: {eff.matchName}
                        </div>
                        {eff.keyframes.length > 0 ? (
                          <div className="truncate font-mono text-[10px] text-amber-300/90">
                            {eff.keyframes
                              .slice(0, 4)
                              .map((k) => `${k.time.toFixed(2)}s:${JSON.stringify(k.value)}`)
                              .join(' → ')}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  {result.warnings.length > 0 ? (
                    <div className="space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-200">
                      {result.warnings.map((w, i) => (
                        <div key={`${w.matchName}-${i}`} className="flex items-start gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
                          <span>{w.unsupportedReason}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Binary Chunk Structure */}
                {result.chunks.length > 0 ? (
                  <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-5 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                      <Binary className="h-4 w-4 text-amber-400" />
                      <span>RIFX Binary Chunk Tree ({result.chunks.length})</span>
                    </div>
                    <div className="max-h-48 space-y-1 overflow-y-auto pr-1 font-mono text-[11px]">
                      {result.chunks.map((c) => (
                        <div
                          key={c.tag}
                          className="flex items-center justify-between gap-2 rounded border border-zinc-800/80 bg-zinc-950 px-2.5 py-1.5"
                        >
                          <span className="font-semibold text-amber-300 truncate">
                            {c.tag}
                            {c.sample ? ` (${c.sample})` : ''}
                          </span>
                          <span className="shrink-0 tabular-nums text-zinc-400">
                            ×{c.count} · {formatBytes(c.totalBytes)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Right 7 cols: Multi-Format Conversion Output */}
              <div className="lg:col-span-7 flex flex-col rounded-2xl border border-zinc-800 bg-[#111114] overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3.5 bg-[#0D0D10]">
                  <div className="flex flex-wrap items-center gap-1">
                    {OUTPUT_TAB_META.map((tab) => {
                      const Icon = tab.icon;
                      const active = activeOutputTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setActiveOutputTab(tab.id)}
                          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-amber-500 text-zinc-950'
                              : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyOutput()}
                      className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      {copiedTab === activeOut.meta.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedTab === activeOut.meta.id ? 'Copied' : 'Copy'}</span>
                    </button>

                    <button
                      type="button"
                      data-testid="aep-download-converted-btn"
                      onClick={handleDownloadConverted}
                      className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 transition-colors cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download {activeOut.meta.ext}</span>
                    </button>
                  </div>
                </div>

                <pre
                  data-testid="aep-converted-output"
                  className="flex-1 min-h-[420px] max-h-[620px] overflow-auto bg-[#09090B] p-5 font-mono text-xs leading-relaxed text-zinc-200 select-all"
                >
                  {activeOut.text}
                </pre>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
