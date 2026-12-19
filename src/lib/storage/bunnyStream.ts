import { createHash } from 'node:crypto';

export interface BunnyStreamConfig {
  libraryId: string;
  apiKey: string;
  cdnHost: string;
}

export interface BunnyStreamVideoInfo {
  guid: string;
  status: number;
  width: number;
  height: number;
  length: number;
  encodeProgress: number;
  availableResolutions: number[];
}

export interface BunnyStreamApi {
  createVideo(title: string): Promise<{ guid: string }>;
  getVideo(guid: string): Promise<BunnyStreamVideoInfo>;
  deleteVideo(guid: string): Promise<void>;
}

export interface TusSignatureInput {
  libraryId: string;
  apiKey: string;
  videoId: string;
  expiresAtSec: number;
}

export const BUNNY_STREAM_TUS_ENDPOINT = 'https://video.bunnycdn.com/tusupload';

export function isBunnyStreamConfigured(
  env: Partial<Record<string, string | undefined>> = process.env,
): boolean {
  return Boolean(
    env.BUNNY_STREAM_LIBRARY_ID?.trim() &&
      env.BUNNY_STREAM_API_KEY?.trim() &&
      env.BUNNY_STREAM_CDN_HOST?.trim(),
  );
}

/**
 * Bunny Stream TUS direct-upload SHA-256 signature:
 * `SHA256(libraryId + apiKey + expiresAtSec + videoId)` (lowercase hex).
 */
export function signTusUpload({
  libraryId,
  apiKey,
  videoId,
  expiresAtSec,
}: TusSignatureInput): string {
  return createHash('sha256')
    .update(`${libraryId}${apiKey}${expiresAtSec}${videoId}`)
    .digest('hex');
}

/** Normalize `"240p,360p,720p"` or string arrays to sorted unique integer heights. */
export function parseAvailableResolutions(
  raw: string | readonly string[] | null | undefined,
): number[] {
  if (!raw) return [];
  const parts = typeof raw === 'string' ? raw.split(',') : raw;
  const unique = new Set<number>();
  for (const part of parts) {
    const match = /^\s*(\d+)\s*p?\s*$/i.exec(part);
    if (!match) continue;
    const height = Number.parseInt(match[1], 10);
    if (Number.isFinite(height) && height > 0) unique.add(height);
  }
  return [...unique].sort((a, b) => a - b);
}

export interface BunnyStreamClientOptions {
  libraryId: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export class BunnyStreamClient implements BunnyStreamApi {
  private readonly libraryId: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BunnyStreamClientOptions) {
    this.libraryId = options.libraryId;
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private endpoint(suffix = ''): string {
    return `https://video.bunnycdn.com/library/${encodeURIComponent(this.libraryId)}/videos${suffix}`;
  }

  async createVideo(title: string): Promise<{ guid: string }> {
    const response = await this.fetchImpl(this.endpoint(), {
      method: 'POST',
      headers: {
        AccessKey: this.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) {
      throw new Error(`Bunny Stream createVideo failed with status ${response.status}`);
    }
    const payload = (await response.json()) as { guid?: unknown };
    if (typeof payload.guid !== 'string' || payload.guid.length === 0) {
      throw new Error('Bunny Stream createVideo response missing guid');
    }
    return { guid: payload.guid };
  }

  async getVideo(guid: string): Promise<BunnyStreamVideoInfo> {
    const response = await this.fetchImpl(this.endpoint(`/${encodeURIComponent(guid)}`), {
      method: 'GET',
      headers: {
        AccessKey: this.apiKey,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(`Bunny Stream getVideo failed with status ${response.status}`);
    }
    const payload = (await response.json()) as {
      guid?: unknown;
      status?: unknown;
      width?: unknown;
      height?: unknown;
      length?: unknown;
      encodeProgress?: unknown;
      availableResolutions?: string | string[] | null;
    };
    return {
      guid: typeof payload.guid === 'string' ? payload.guid : guid,
      status: typeof payload.status === 'number' ? payload.status : 0,
      width: typeof payload.width === 'number' && Number.isFinite(payload.width) ? payload.width : 0,
      height:
        typeof payload.height === 'number' && Number.isFinite(payload.height) ? payload.height : 0,
      length:
        typeof payload.length === 'number' && Number.isFinite(payload.length) ? payload.length : 0,
      encodeProgress:
        typeof payload.encodeProgress === 'number' && Number.isFinite(payload.encodeProgress)
          ? payload.encodeProgress
          : 0,
      availableResolutions: parseAvailableResolutions(payload.availableResolutions),
    };
  }

  async deleteVideo(guid: string): Promise<void> {
    const response = await this.fetchImpl(this.endpoint(`/${encodeURIComponent(guid)}`), {
      method: 'DELETE',
      headers: {
        AccessKey: this.apiKey,
        Accept: 'application/json',
      },
    });
    // 404 means the video is already gone; deletion is idempotent.
    if (!response.ok && response.status !== 404) {
      throw new Error(`Bunny Stream deleteVideo failed with status ${response.status}`);
    }
  }
}
