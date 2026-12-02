import type {
  IntakeMode,
  IntakeWindowStatus,
  JobStatus,
  StudioView,
  TrackingStage,
} from '../types/studio';

export const INTAKE_START_HOUR = 18;
export const INTAKE_END_HOUR = 20;
export const MIN_WAIT_MINUTES = 10;
export const MIN_WAIT_MS = MIN_WAIT_MINUTES * 60 * 1000;

const ALLOWED_VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.webm',
  '.mxf',
  '.ts',
  '.m2ts',
  '.mts',
  '.prores',
  '.r3d',
  '.braw',
  '.flv',
  '.wmv',
  '.3gp',
  '.m4v',
  '.hevc',
  '.h265',
  '.mpg',
  '.mpeg',
  '.mpg4',
  '.vob',
  '.ogv',
  '.dv',
  '.f4v',
  '.asf',
  '.divx',
  '.tod',
  '.mod',
]);

export function formatCountdown(ms: number): string {
  const safeMs = Math.max(0, ms);
  const totalSeconds = Math.ceil(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function evaluateIntakeWindow(
  now: Date,
  mode: IntakeMode = 'auto',
): IntakeWindowStatus {
  const windowLabel = '18:00 — 20:00';

  if (mode === 'open') {
    return {
      isOpen: true,
      mode,
      reason: 'override_open',
      msUntilTransition: 0,
      formattedTransition: '00:00',
      windowLabel,
    };
  }

  if (mode === 'closed') {
    return {
      isOpen: false,
      mode,
      reason: 'override_closed',
      msUntilTransition: 0,
      formattedTransition: '00:00',
      windowLabel,
    };
  }

  const hour = now.getHours();
  const isOpen = hour >= INTAKE_START_HOUR && hour < INTAKE_END_HOUR;

  const nextTransition = new Date(now.getTime());
  if (isOpen) {
    nextTransition.setHours(INTAKE_END_HOUR, 0, 0, 0);
  } else {
    if (hour >= INTAKE_END_HOUR) {
      nextTransition.setDate(nextTransition.getDate() + 1);
    }
    nextTransition.setHours(INTAKE_START_HOUR, 0, 0, 0);
  }

  const msUntilTransition = Math.max(0, nextTransition.getTime() - now.getTime());

  return {
    isOpen,
    mode,
    reason: isOpen ? 'scheduled_open' : 'scheduled_closed',
    msUntilTransition,
    formattedTransition: formatCountdown(msUntilTransition),
    windowLabel,
  };
}

export interface TrackingEvaluation {
  unlockAtMs: number;
  remainingWaitMs: number;
  isWaitPeriodComplete: boolean;
  canRevealResult: boolean;
  stage: TrackingStage;
  formattedCountdown: string;
}

export function evaluateTrackingVisibility(
  job: {
    submittedAt: number;
    status: JobStatus;
    hasEnhancedFile: boolean;
  },
  nowMs: number,
  options?: { immediateWhenCompleted?: boolean },
): TrackingEvaluation {
  if (options?.immediateWhenCompleted && job.status === 'completed' && job.hasEnhancedFile) {
    return {
      unlockAtMs: job.submittedAt,
      remainingWaitMs: 0,
      isWaitPeriodComplete: true,
      canRevealResult: true,
      stage: 'ready',
      formattedCountdown: '00:00',
    };
  }

  const unlockAtMs = job.submittedAt + MIN_WAIT_MS;
  const remainingWaitMs = Math.max(0, unlockAtMs - nowMs);
  const isWaitPeriodComplete = remainingWaitMs === 0;
  const canRevealResult =
    isWaitPeriodComplete && job.status === 'completed' && job.hasEnhancedFile;

  let stage: TrackingStage;
  if (!isWaitPeriodComplete) {
    stage = 'waiting_timer';
  } else if (canRevealResult) {
    stage = 'ready';
  } else {
    stage = 'awaiting_specialist';
  }

  return {
    unlockAtMs,
    remainingWaitMs,
    isWaitPeriodComplete,
    canRevealResult,
    stage,
    formattedCountdown: formatCountdown(remainingWaitMs),
  };
}

export function sanitizePersonCode(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-')
    .replace(/[^A-Z0-9_-]/g, '');
  if (cleaned.length < 3 || cleaned.length > 24) {
    return '';
  }
  return cleaned;
}

export function generatePersonCode(): string {
  const digits = Math.floor(1000 + Math.random() * 9000);
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const suffix =
    letters[Math.floor(Math.random() * letters.length)] +
    letters[Math.floor(Math.random() * letters.length)];
  return `NK-${digits}-${suffix}`;
}

export function detectQualityLabel(width?: number, height?: number): string {
  if (!width || !height) {
    return 'Original Quality';
  }
  const maxDim = Math.max(width, height);
  const minDim = Math.min(width, height);
  if (maxDim >= 7680 || minDim >= 4320) {
    return '8K UHD';
  }
  if (maxDim >= 3840 || minDim >= 2160) {
    return '4K UHD';
  }
  if (maxDim >= 2560 || minDim >= 1440) {
    return '2K QHD';
  }
  if (maxDim >= 1920 || minDim >= 1080) {
    return '1080p FHD';
  }
  if (maxDim >= 1280 || minDim >= 720) {
    return '720p HD';
  }
  return `${width}×${height}`;
}

export function clampSharpenPercent(enabled: boolean, percent: unknown): number {
  if (!enabled) return 0;
  const num = Number(percent);
  if (!Number.isFinite(num)) return 50;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function validateChatText(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  return text.slice(0, 1000);
}

export function isAllowedVideoFile(fileName: string, mimeType = ''): boolean {
  const mime = (mimeType || '').toLowerCase().trim();
  if (mime.startsWith('video/') || mime === 'application/mxf') {
    return true;
  }
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx === -1) {
    return false;
  }
  const ext = fileName.slice(dotIdx).toLowerCase();
  return ALLOWED_VIDEO_EXTENSIONS.has(ext);
}

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

export function isAllowedImageFile(fileName: string, mimeType = ''): boolean {
  const mime = mimeType.toLowerCase();
  if (
    mime === 'image/jpeg' ||
    mime === 'image/png' ||
    mime === 'image/webp' ||
    mime === 'image/gif'
  ) {
    return true;
  }
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return ALLOWED_IMAGE_EXTENSIONS.has(fileName.slice(dotIdx).toLowerCase());
}

export function calculateUsageScore(counts: {
  videosSubmitted: number;
  bookingsCount: number;
  messagesCount: number;
}): number {
  const videos = Math.max(0, Math.floor(counts.videosSubmitted || 0));
  const bookings = Math.max(0, Math.floor(counts.bookingsCount || 0));
  const messages = Math.max(0, Math.floor(counts.messagesCount || 0));
  return videos * 10 + bookings * 5 + messages;
}

export function rankUsersForLeaderboard<
  T extends { usageScore: number; videosSubmitted: number; createdAt: number },
>(users: T[]): T[] {
  return [...users].sort((a, b) => {
    if (b.usageScore !== a.usageScore) return b.usageScore - a.usageScore;
    if (b.videosSubmitted !== a.videosSubmitted) {
      return b.videosSubmitted - a.videosSubmitted;
    }
    return a.createdAt - b.createdAt;
  });
}

export function getLanguageDirection(lang: string): 'rtl' | 'ltr' {
  return lang === 'ar' ? 'rtl' : 'ltr';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function clampSplitPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function formatResolutionLabel(meta: {
  width?: number;
  height?: number;
  qualityLabel?: string;
}): string {
  const label = (meta.qualityLabel || '').trim() || 'Original Quality';
  if (meta.width && meta.height) {
    const dims = `${meta.width}×${meta.height}`;
    return label === dims ? dims : `${dims} · ${label}`;
  }
  return label;
}

export function validateChunkOffset(
  offset: number,
  chunkLength: number,
  expectedSize: number,
): { ok: boolean; error?: string } {
  if (!Number.isInteger(offset) || offset < 0) {
    return { ok: false, error: 'Invalid chunk byte offset.' };
  }
  if (!Number.isInteger(chunkLength) || chunkLength <= 0) {
    return { ok: false, error: 'Empty video chunk payload.' };
  }
  if (!Number.isFinite(expectedSize) || expectedSize <= 0) {
    return { ok: false, error: 'Invalid expected video size.' };
  }
  if (offset + chunkLength > expectedSize) {
    return { ok: false, error: 'Video chunk exceeds expected file size.' };
  }
  return { ok: true };
}

export function verifyUploadCompleteness(
  expectedSize: number,
  actualSize: number,
): { ok: boolean; error?: string } {
  if (!Number.isFinite(actualSize) || actualSize <= 0) {
    return { ok: false, error: 'No video data was received.' };
  }
  if (!Number.isFinite(expectedSize) || expectedSize <= 0) {
    return { ok: false, error: 'Invalid expected video size.' };
  }
  if (actualSize !== expectedSize) {
    return {
      ok: false,
      error: `Upload transfer incomplete (${formatBytes(actualSize)} of ${formatBytes(expectedSize)} received). Please retry so full quality is preserved.`,
    };
  }
  return { ok: true };
}

export function isRetryableHttpStatus(status: number): boolean {
  return (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

export function buildShareableAppUrl(origin: string, pathname = '/'): string {
  const rawOrigin = String(origin || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(rawOrigin)) {
    return '';
  }
  let normalizedOrigin = rawOrigin;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.hostname.toLowerCase().startsWith('ais-dev-')) {
      parsed.hostname = `ais-pre-${parsed.hostname.slice('ais-dev-'.length)}`;
    }
    normalizedOrigin = parsed.origin;
  } catch {
    return '';
  }
  const cleanPath = String(pathname || '/').trim() || '/';
  const normalizedPath = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
  return `${normalizedOrigin}${normalizedPath === '/' ? '/' : normalizedPath}`;
}

export function filterItemsForOwner<T extends { userId?: string }>(
  items: T[],
  ownerUserId: string,
): T[] {
  if (!ownerUserId) return [];
  return items.filter((item) => item.userId === ownerUserId);
}

export function resolveSenderProfileForItem<
  T extends {
    id: string;
    username: string;
    displayName: string;
    country: string;
    avatarUrl: string | null;
    isVip: boolean;
  },
>(userId: string | undefined, usersById: ReadonlyMap<string, T>) {
  if (!userId) return null;
  const found = usersById.get(userId);
  if (!found) return null;
  return {
    id: found.id,
    username: found.username,
    displayName: found.displayName,
    country: found.country,
    avatarUrl: found.avatarUrl,
    isVip: Boolean(found.isVip),
  };
}

const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.flac',
  '.wma',
  '.webm',
]);

export function isAllowedAudioFile(fileName: string, mimeType = ''): boolean {
  const mime = (mimeType || '').toLowerCase().trim();
  if (mime.startsWith('audio/')) {
    return true;
  }
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return ALLOWED_AUDIO_EXTENSIONS.has(fileName.slice(dotIdx).toLowerCase());
}

export function parseStudioViewFromHash(hash: string): StudioView {
  const clean = String(hash || '')
    .trim()
    .replace(/^#/, '')
    .toLowerCase();
  if (
    clean === 'topaz-studio' ||
    clean === 'topaz' ||
    clean === 'topaz-settings' ||
    clean === 'topaz-video-ai'
  ) {
    return 'topaz-studio';
  }
  if (clean === 'ai-upscale' || clean === 'upscale') return 'ai-upscale';
  if (clean === 'submit' || clean === 'submit-video') return 'submit';
  if (clean === 'results' || clean === 'track-order' || clean === 'my-videos')
    return 'results';
  if (clean === 'reserve' || clean === 'reserve-video') return 'reserve';
  if (clean === 'community' || clean === 'vip') return 'community';
  if (clean === 'chat' || clean === 'owner-chat') return 'chat';
  if (
    clean === 'public-chat' ||
    clean === 'global-chat' ||
    clean === 'community-chat' ||
    clean === 'people-chat'
  ) {
    return 'public-chat';
  }
  if (clean === 'app' || clean === 'download-app') return 'app';
  return 'home';
}

export function isSafeAvatarDataUrl(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed.length === 0 || trimmed.length > 750_000) return false;
  return /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(
    trimmed,
  );
}




