import { detectQualityLabel, isRetryableHttpStatus } from './studioRules';

export interface VideoProbeResult {
  width?: number;
  height?: number;
  durationSec?: number;
  qualityLabel: string;
}

const DEFAULT_CHUNK_SIZE = 1536 * 1024; // 1.5 MB chunks for reliable mobile & cellular 8K transfers
const MAX_CHUNK_ATTEMPTS = 5;
const CHUNK_TIMEOUT_MS = 120_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export async function probeVideoMetadata(file: File): Promise<VideoProbeResult> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    let settled = false;

    const cleanup = () => {
      try {
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute('src');
        video.load();
      } catch {
        // Ignore cleanup errors
      }
      URL.revokeObjectURL(url);
    };

    const finish = (result: VideoProbeResult) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      cleanup();
      resolve(result);
    };

    const timeout = window.setTimeout(() => {
      finish({ qualityLabel: 'Raw / Full Quality' });
    }, 2500);

    video.onloadedmetadata = () => {
      const width = video.videoWidth || undefined;
      const height = video.videoHeight || undefined;
      const durationSec = Number.isFinite(video.duration)
        ? Math.round(video.duration)
        : undefined;
      finish({
        width,
        height,
        durationSec,
        qualityLabel: detectQualityLabel(width, height),
      });
    };

    video.onerror = () => {
      finish({ qualityLabel: 'Raw Video (8K/RAW)' });
    };

    video.src = url;
  });
}

async function uploadSingleChunkWithRetry(options: {
  sessionId: string;
  blob: Blob;
  offset: number;
  authToken?: string;
  chunkEndpointBase?: string;
}): Promise<void> {
  const {
    sessionId,
    blob,
    offset,
    authToken,
    chunkEndpointBase = '/api/uploads',
  } = options;
  const endpoint = `${chunkEndpointBase}/${encodeURIComponent(sessionId)}/chunk`;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= MAX_CHUNK_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CHUNK_TIMEOUT_MS);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'X-Chunk-Offset': String(offset),
        'X-Chunk-Size': String(blob.size),
      };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }

      const payloadBytes =
        typeof blob.arrayBuffer === 'function'
          ? new Uint8Array(await blob.arrayBuffer())
          : blob;

      const res = await fetch(endpoint, {
        method: 'PUT',
        headers,
        body: payloadBytes,
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const message = errData.error || `Chunk transfer error (${res.status}).`;
        if (!isRetryableHttpStatus(res.status) || attempt === MAX_CHUNK_ATTEMPTS) {
          throw new Error(message);
        }
        lastError = new Error(message);
      } else {
        const ack = await res.json().catch(() => ({}));
        if (
          typeof ack.writtenBytes === 'number' &&
          ack.writtenBytes !== blob.size
        ) {
          throw new Error('Server chunk byte count mismatch.');
        }
        return;
      }
    } catch (err) {
      const errorObj =
        err instanceof Error
          ? err.name === 'AbortError'
            ? new Error('Connection timed out while sending a video chunk.')
            : err
          : new Error('Network interruption during video upload.');

      const retryable =
        err instanceof Error &&
        (err.name === 'AbortError' ||
          err.name === 'TypeError' ||
          errorObj === lastError);

      if (!retryable && attempt === MAX_CHUNK_ATTEMPTS) {
        throw errorObj;
      }
      if (
        err instanceof Error &&
        err.name !== 'AbortError' &&
        err.name !== 'TypeError' &&
        err !== lastError &&
        !/chunk transfer error|mismatch/i.test(err.message)
      ) {
        throw err;
      }
      lastError = errorObj;
      if (attempt === MAX_CHUNK_ATTEMPTS) {
        throw errorObj;
      }
    } finally {
      window.clearTimeout(timer);
    }

    const backoffMs = Math.min(5000, 800 * Math.pow(2, attempt - 1));
    await sleep(backoffMs);
  }

  throw lastError || new Error('Failed to upload video chunk after retries.');
}

export async function uploadFileInChunks(options: {
  sessionId: string;
  file: File;
  authToken?: string;
  chunkEndpointBase?: string;
  onProgress: (percent: number, uploadedBytes: number) => void;
}): Promise<void> {
  const { sessionId, file, authToken, chunkEndpointBase, onProgress } = options;
  const totalBytes = file.size;
  if (totalBytes <= 0) {
    throw new Error('Selected video file is empty (0 bytes).');
  }

  let offset = 0;
  while (offset < totalBytes) {
    const end = Math.min(offset + DEFAULT_CHUNK_SIZE, totalBytes);
    const blob = file.slice(offset, end);

    await uploadSingleChunkWithRetry({
      sessionId,
      blob,
      offset,
      authToken,
      chunkEndpointBase,
    });

    offset = end;
    const percent = Math.min(100, Math.round((offset / totalBytes) * 100));
    onProgress(percent, offset);
  }
}
