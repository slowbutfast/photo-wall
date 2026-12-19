'use client';

/**
 * Admin-only video preparation, direct Bunny Stream TUS upload, local dev XHR
 * upload, and encoding status polling.
 *
 * Strictly under `src/components/admin/*` so `tus-js-client` adds 0 bytes to
 * the public `/photos` bundle (`publicBoundaryAudit.test.ts`).
 */

import { rgbaToThumbHash } from 'thumbhash';
import * as tus from 'tus-js-client';

import type { AdminPhotoDto } from '@/db/repository';
import { withBase } from '@/lib/basePath';

import { isSupportedVideoFileName } from './folderReader';
import {
  formatUploadHttpError,
  UploadHttpError,
  type CompressorCanvas,
} from './imageCompressor';

export const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024;
const POSTER_MAX_EDGE = 2048;
const POLL_INTERVAL_MS = 3000;

export class VideoPreparationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoPreparationError';
  }
}

export interface PreparedVideo {
  posterBlob: Blob;
  posterFilename: string;
  width: number;
  height: number;
  durationSec: number | null;
  thumbHash: string | null;
  dominantColor: string | null;
}

export interface ExtractedVideoFrame {
  width: number;
  height: number;
  durationSec: number | null;
  source: CanvasImageSource;
  cleanup: () => void;
}

export interface VideoPreparerAdapters {
  extractFrame(file: File, signal?: AbortSignal): Promise<ExtractedVideoFrame>;
  createCanvas(width: number, height: number): CompressorCanvas;
  encodeCanvas(canvas: CompressorCanvas, type: string, quality?: number): Promise<Blob | null>;
}

export type VideoInitResponse =
  | {
      mode: 'bunny_stream';
      photo: AdminPhotoDto;
      tus?: {
        endpoint: string;
        libraryId: string;
        videoId: string;
        authorizationSignature: string;
        authorizationExpire: number;
      };
    }
  | {
      mode: 'local';
      uploadUrl: string;
    };

export interface VideoUploadAdapters {
  initRequest(form: FormData, albumId: string, signal: AbortSignal): Promise<VideoInitResponse>;
  tusUpload(
    file: File,
    tusInfo: NonNullable<Extract<VideoInitResponse, { mode: 'bunny_stream' }>['tus']>,
    onProgress: (fraction: number) => void,
    signal: AbortSignal,
  ): Promise<void>;
  localUpload(
    uploadUrl: string,
    form: FormData,
    onProgress: (fraction: number) => void,
    signal: AbortSignal,
  ): Promise<AdminPhotoDto>;
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function scaleToFit(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function posterFilenameFor(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return `${base}-poster.jpg`;
}

function computeMetadata(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  allocateCanvas: (w: number, h: number) => CompressorCanvas,
): { thumbHash: string | null; dominantColor: string | null } {
  const scale = Math.min(32 / Math.max(1, srcWidth), 32 / Math.max(1, srcHeight), 1);
  const w = Math.max(1, Math.round(srcWidth * scale));
  const h = Math.max(1, Math.round(srcHeight * scale));
  const canvas = allocateCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return { thumbHash: null, dominantColor: null };
  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 16) {
    if (data[i + 3] === 0) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    count += 1;
  }
  const dominantColor =
    count === 0
      ? null
      : `#${[r / count, g / count, b / count]
          .map((c) => Math.round(c).toString(16).padStart(2, '0'))
          .join('')}`;

  const thumbHash = encodeBase64(rgbaToThumbHash(w, h, data));
  return { thumbHash, dominantColor };
}

const DEFAULT_PREPARER_ADAPTERS: VideoPreparerAdapters = {
  extractFrame: (file, signal) =>
    new Promise<ExtractedVideoFrame>((resolve, reject) => {
      if (typeof document === 'undefined' || typeof URL === 'undefined') {
        reject(new VideoPreparationError('Video preview APIs are unavailable in this environment.'));
        return;
      }
      const objectUrl = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      let settled = false;

      const cleanup = () => {
        video.removeEventListener('loadedmetadata', onMetadata);
        video.removeEventListener('seeked', onFrameReady);
        video.removeEventListener('loadeddata', onDataFallback);
        video.removeEventListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
        video.removeAttribute('src');
        video.load?.();
        URL.revokeObjectURL(objectUrl);
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        resolve({
          width: video.videoWidth || 1,
          height: video.videoHeight || 1,
          durationSec: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null,
          source: video,
          cleanup,
        });
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(abortError());
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new VideoPreparationError(`Could not decode ${file.name} in this browser.`));
      };

      const onFrameReady = () => finish();

      const onDataFallback = () => {
        if (video.currentTime === 0 && Number.isFinite(video.duration) && video.duration > 0) {
          return; // wait for seeked
        }
        finish();
      };

      const onMetadata = () => {
        const target =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.min(0.1, video.duration / 2)
            : 0;
        if (target > 0) {
          try {
            video.currentTime = target;
          } catch {
            finish();
          }
        } else if (video.readyState >= 2) {
          finish();
        }
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      video.addEventListener('loadedmetadata', onMetadata);
      video.addEventListener('seeked', onFrameReady);
      video.addEventListener('loadeddata', onDataFallback);
      video.addEventListener('error', onError);
      video.src = objectUrl;
    }),
  createCanvas: (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  },
  encodeCanvas: (canvas, type, quality) =>
    new Promise<Blob | null>((resolve) => {
      (canvas as unknown as HTMLCanvasElement).toBlob((blob) => resolve(blob), type, quality);
    }),
};

export async function prepareVideoFile(
  file: File,
  options: { signal?: AbortSignal; adapters?: Partial<VideoPreparerAdapters> } = {},
): Promise<PreparedVideo> {
  const { signal } = options;
  throwIfAborted(signal);

  if (!isSupportedVideoFileName(file.name)) {
    throw new VideoPreparationError(
      `Unsupported video format for ${file.name}. Use MP4, MOV, M4V, or WebM.`,
    );
  }
  if (file.size > MAX_VIDEO_UPLOAD_BYTES) {
    throw new VideoPreparationError(
      `${file.name} exceeds the 100 MB video upload limit.`,
    );
  }

  const adapters: VideoPreparerAdapters = { ...DEFAULT_PREPARER_ADAPTERS, ...options.adapters };
  const canvases: CompressorCanvas[] = [];
  let frame: ExtractedVideoFrame | null = null;

  const allocateCanvas = (w: number, h: number): CompressorCanvas => {
    const canvas = adapters.createCanvas(w, h);
    canvases.push(canvas);
    return canvas;
  };

  try {
    frame = await adapters.extractFrame(file, signal);
    throwIfAborted(signal);

    const posterSize = scaleToFit(frame.width, frame.height, POSTER_MAX_EDGE);
    const posterCanvas = allocateCanvas(posterSize.width, posterSize.height);
    const ctx = posterCanvas.getContext('2d');
    if (!ctx) {
      throw new VideoPreparationError(`Could not create a canvas to extract poster for ${file.name}.`);
    }
    ctx.drawImage(frame.source, 0, 0, posterSize.width, posterSize.height);

    const posterBlob = await adapters.encodeCanvas(posterCanvas, 'image/jpeg', 0.85);
    if (!posterBlob) {
      throw new VideoPreparationError(`Could not encode poster frame for ${file.name}.`);
    }

    let thumbHash: string | null = null;
    let dominantColor: string | null = null;
    try {
      const meta = computeMetadata(frame.source, frame.width, frame.height, allocateCanvas);
      thumbHash = meta.thumbHash;
      dominantColor = meta.dominantColor;
    } catch {
      thumbHash = null;
      dominantColor = null;
    }

    throwIfAborted(signal);
    return {
      posterBlob,
      posterFilename: posterFilenameFor(file.name),
      width: frame.width,
      height: frame.height,
      durationSec: frame.durationSec,
      thumbHash,
      dominantColor,
    };
  } finally {
    frame?.cleanup();
    for (const canvas of canvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

async function computeFingerprintHex(file: File): Promise<string> {
  const sampleSize = 64 * 1024;
  const head = new Uint8Array(await file.slice(0, sampleSize).arrayBuffer());
  const tailStart = Math.max(0, file.size - sampleSize);
  const tail =
    tailStart > sampleSize
      ? new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer())
      : new Uint8Array(0);
  const meta = new TextEncoder().encode(`${file.name}|${file.size}|${file.lastModified}`);
  const combined = new Uint8Array(meta.length + head.length + tail.length);
  combined.set(meta, 0);
  combined.set(head, meta.length);
  combined.set(tail, meta.length + head.length);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', combined);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${file.size}-${file.lastModified}-${file.name}`;
}

const DEFAULT_UPLOAD_ADAPTERS: VideoUploadAdapters = {
  initRequest: async (form, albumId, signal) => {
    const response = await fetch(
      withBase(`/api/admin/albums/${encodeURIComponent(albumId)}/videos/init`),
      {
        method: 'POST',
        credentials: 'same-origin',
        body: form,
        signal,
      },
    );
    if (!response.ok) {
      throw new UploadHttpError(response.status, formatUploadHttpError(response.status, await response.text()));
    }
    return (await response.json()) as VideoInitResponse;
  },
  tusUpload: (file, tusInfo, onProgress, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError());
        return;
      }
      const upload = new tus.Upload(file, {
        endpoint: tusInfo.endpoint,
        retryDelays: [0, 3000, 5000],
        headers: {
          AuthorizationSignature: tusInfo.authorizationSignature,
          AuthorizationExpire: String(tusInfo.authorizationExpire),
          LibraryId: tusInfo.libraryId,
          VideoId: tusInfo.videoId,
        },
        metadata: {
          filetype: file.type || 'video/mp4',
          title: file.name,
        },
        onError: (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
        onProgress: (bytesUploaded, bytesTotal) => {
          if (bytesTotal > 0) onProgress(bytesUploaded / bytesTotal);
        },
        onSuccess: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
      });
      const onAbort = () => {
        void upload.abort();
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      upload.start();
    }),
  localUpload: (uploadUrl, form, onProgress, signal) =>
    new Promise<AdminPhotoDto>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError());
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', uploadUrl);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
      };
      const onAbort = () => xhr.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => signal.removeEventListener('abort', onAbort);
      xhr.onload = () => {
        cleanup();
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(JSON.parse(xhr.responseText) as AdminPhotoDto);
          return;
        }
        reject(new UploadHttpError(xhr.status, formatUploadHttpError(xhr.status, xhr.responseText)));
      };
      xhr.onerror = () => {
        cleanup();
        reject(new Error('network_error'));
      };
      xhr.ontimeout = () => {
        cleanup();
        reject(new Error('timeout'));
      };
      xhr.onabort = () => {
        cleanup();
        reject(abortError());
      };
      xhr.send(form);
    }),
};

export async function uploadPreparedVideo(options: {
  albumId: string;
  photoId: string;
  file: File;
  prepared: PreparedVideo;
  sortOrder?: number;
  onProgress: (progress: number) => void;
  signal: AbortSignal;
  adapters?: Partial<VideoUploadAdapters>;
}): Promise<{ photo: AdminPhotoDto; needsEncodingPoll: boolean }> {
  const { albumId, photoId, file, prepared, sortOrder, onProgress, signal } = options;
  const adapters: VideoUploadAdapters = { ...DEFAULT_UPLOAD_ADAPTERS, ...options.adapters };

  throwIfAborted(signal);
  onProgress(0.05);

  const fingerprint = await computeFingerprintHex(file);
  const initForm = new FormData();
  initForm.append('photoId', photoId);
  initForm.append('filename', file.name);
  initForm.append('contentHash', fingerprint);
  initForm.append('width', String(prepared.width));
  initForm.append('height', String(prepared.height));
  if (prepared.durationSec !== null) initForm.append('durationSec', String(prepared.durationSec));
  if (prepared.thumbHash) initForm.append('thumbHash', prepared.thumbHash);
  if (prepared.dominantColor) initForm.append('dominantColor', prepared.dominantColor);
  if (sortOrder !== undefined) initForm.append('sortOrder', String(sortOrder));
  initForm.append('poster', prepared.posterBlob, prepared.posterFilename);

  const init = await adapters.initRequest(initForm, albumId, signal);
  onProgress(0.15);

  if (init.mode === 'bunny_stream') {
    if (!init.tus) {
      onProgress(1);
      return { photo: init.photo, needsEncodingPoll: init.photo.videoStatus !== 'ready' };
    }
    await adapters.tusUpload(
      file,
      init.tus,
      (fraction) => onProgress(0.15 + fraction * 0.85),
      signal,
    );
    onProgress(1);
    return { photo: init.photo, needsEncodingPoll: true };
  }

  const localForm = new FormData();
  localForm.append('file', file, file.name);
  localForm.append('poster', prepared.posterBlob, prepared.posterFilename);
  localForm.append('photoId', photoId);
  localForm.append('width', String(prepared.width));
  localForm.append('height', String(prepared.height));
  if (prepared.durationSec !== null) localForm.append('durationSec', String(prepared.durationSec));
  if (prepared.thumbHash) localForm.append('thumbHash', prepared.thumbHash);
  if (prepared.dominantColor) localForm.append('dominantColor', prepared.dominantColor);
  if (sortOrder !== undefined) localForm.append('sortOrder', String(sortOrder));

  const created = await adapters.localUpload(
    init.uploadUrl,
    localForm,
    (fraction) => onProgress(0.15 + fraction * 0.85),
    signal,
  );
  onProgress(1);
  return { photo: created, needsEncodingPoll: false };
}

export async function pollVideoUntilReady(
  photoId: string,
  options: {
    signal?: AbortSignal;
    onUpdate?: (photo: AdminPhotoDto, encodeProgress: number) => void;
    intervalMs?: number;
  } = {},
): Promise<AdminPhotoDto | null> {
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  while (!options.signal?.aborted) {
    try {
      const response = await fetch(
        withBase(`/api/admin/videos/${encodeURIComponent(photoId)}/status`),
        { credentials: 'same-origin', signal: options.signal },
      );
      if (response.ok) {
        const payload = (await response.json()) as {
          photo: AdminPhotoDto;
          encodeProgress: number;
        };
        options.onUpdate?.(payload.photo, payload.encodeProgress);
        if (payload.photo.videoStatus === 'ready' || payload.photo.videoStatus === 'failed') {
          return payload.photo;
        }
      }
    } catch {
      if (options.signal?.aborted) return null;
    }
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, intervalMs);
      options.signal?.addEventListener(
        'abort',
        () => {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
  return null;
}
