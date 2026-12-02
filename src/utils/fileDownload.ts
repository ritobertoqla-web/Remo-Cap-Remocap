export function parseContentLengthHeader(raw: string | null): number {
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function sanitizeDownloadFileName(raw: string | undefined, fallback = 'video-output.mp4'): string {
  const cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .trim();
  return cleaned || fallback;
}

export async function downloadFileViaBlob(params: {
  url: string;
  fileName: string;
  authToken?: string;
  onProgress?: (pct: number) => void;
}): Promise<void> {
  const safeName = sanitizeDownloadFileName(params.fileName);

  // Inside the native Android APK WebView, stream server URLs directly via Android DownloadManager
  const win =
    typeof window !== 'undefined'
      ? (window as unknown as {
          AndroidStudioBridge?: {
            downloadUrl?: (url: string, fileName: string, authToken: string) => void;
          };
        })
      : null;

  if (
    win?.AndroidStudioBridge?.downloadUrl &&
    (params.url.startsWith('/') || /^https?:\/\//i.test(params.url))
  ) {
    const absoluteUrl = params.url.startsWith('/')
      ? `${window.location.origin}${params.url}`
      : params.url;
    if (params.onProgress) {
      params.onProgress(100);
    }
    win.AndroidStudioBridge.downloadUrl(absoluteUrl, safeName, params.authToken || '');
    return;
  }

  const headers: Record<string, string> = {};
  if (params.authToken) {
    headers.Authorization = `Bearer ${params.authToken}`;
  }

  const response = await fetch(params.url, {
    method: 'GET',
    headers,
    credentials: 'include',
    cache: 'no-store',
  });

  if (!response.ok) {
    let msg = `Download failed (${response.status})`;
    try {
      const data = await response.clone().json();
      if (data?.error) msg = String(data.error);
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(msg);
  }

  const totalBytes = parseContentLengthHeader(response.headers.get('content-length'));
  const contentType = response.headers.get('content-type') || 'video/mp4';

  let blob: Blob;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        chunks.push(copy);
        received += value.byteLength;
        if (params.onProgress && totalBytes > 0) {
          const pct = Math.max(1, Math.min(99, Math.round((received / totalBytes) * 100)));
          params.onProgress(pct);
        }
      }
    }
    blob = new Blob(chunks, { type: contentType });
  } else {
    blob = await response.blob();
  }

  if (params.onProgress) {
    params.onProgress(100);
  }

  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = safeName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Keep Blob URL alive long enough for mobile Chrome DownloadManager to finish reading memory
  window.setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 60_000);
}
