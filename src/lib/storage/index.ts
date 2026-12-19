import { withBase } from '@/lib/basePath';
import { normalizeCdnBase } from '@/lib/cdn/lodUrl';

import { BunnyStorageAdapter } from './bunny';
import {
  BunnyStreamClient,
  isBunnyStreamConfigured,
  type BunnyStreamApi,
} from './bunnyStream';
import { LocalStorageAdapter } from './local';
import type { StorageAdapter } from './types';

export const LOCAL_CDN_BASE = withBase('/api/local-uploads');

let adapter: StorageAdapter | null = null;
let adapterForTesting: StorageAdapter | null = null;
let bunnyStreamForTesting: BunnyStreamApi | null = null;

export function getLocalUploadDir(): string {
  return process.env.LOCAL_UPLOAD_DIR ?? './data/uploads';
}

function createStorageAdapter(): StorageAdapter {
  const driver = process.env.STORAGE_DRIVER ?? 'local';

  if (driver === 'bunny') {
    const storageZone = process.env.BUNNY_STORAGE_ZONE;
    const storageApiKey = process.env.BUNNY_STORAGE_API_KEY;
    const pullZoneUrl = process.env.BUNNY_PULL_ZONE_URL;
    const pullZoneApiKey = process.env.BUNNY_PULL_ZONE_API_KEY;

    if (!storageZone || !storageApiKey || !pullZoneUrl || !pullZoneApiKey) {
      throw new Error(
        'STORAGE_DRIVER=bunny requires BUNNY_STORAGE_ZONE, BUNNY_STORAGE_API_KEY, BUNNY_PULL_ZONE_URL and BUNNY_PULL_ZONE_API_KEY',
      );
    }

    return new BunnyStorageAdapter({
      storageZone,
      storageHost: process.env.BUNNY_STORAGE_HOST ?? 'storage.bunnycdn.com',
      storageApiKey,
      pullZoneUrl,
      pullZoneApiKey,
    });
  }

  return new LocalStorageAdapter(getLocalUploadDir());
}

export function getStorageAdapter(): StorageAdapter {
  if (adapterForTesting) return adapterForTesting;
  if (!adapter) adapter = createStorageAdapter();
  return adapter;
}

/**
 * Public CDN base used by the wall manifest and the CSP. For Bunny, a custom
 * hostname (`CDN_BASE_URL`) wins over the Pull Zone host; empty strings count
 * as unset. Purges deliberately keep targeting `BUNNY_PULL_ZONE_URL`.
 */
export function getCdnBase(): string {
  if ((process.env.STORAGE_DRIVER ?? 'local') === 'bunny') {
    const base = process.env.CDN_BASE_URL || process.env.BUNNY_PULL_ZONE_URL;
    if (!base) {
      throw new Error('STORAGE_DRIVER=bunny requires BUNNY_PULL_ZONE_URL or CDN_BASE_URL');
    }
    return normalizeCdnBase(base);
  }
  return LOCAL_CDN_BASE;
}

export type VideoStorageMode = 'bunny_stream' | 'local';

/**
 * Active video pipeline mode: Bunny Stream when all three `BUNNY_STREAM_*`
 * variables are configured, else local disk (dev/self-hosted).
 */
export function getVideoStorageMode(): VideoStorageMode {
  return isBunnyStreamConfigured(process.env) ? 'bunny_stream' : 'local';
}

/** Normalized Bunny Stream Pull Zone origin/base, or `null` when unconfigured. */
export function getVideoCdnBase(): string | null {
  const host = process.env.BUNNY_STREAM_CDN_HOST?.trim();
  if (!host || !isBunnyStreamConfigured(process.env)) return null;
  return normalizeCdnBase(host);
}

/** Server-only Bunny Stream API client, or `null` when unconfigured. */
export function getBunnyStreamClient(): BunnyStreamApi | null {
  if (bunnyStreamForTesting) return bunnyStreamForTesting;
  if (!isBunnyStreamConfigured(process.env)) return null;
  return new BunnyStreamClient({
    libraryId: process.env.BUNNY_STREAM_LIBRARY_ID!.trim(),
    apiKey: process.env.BUNNY_STREAM_API_KEY!.trim(),
  });
}

export function setBunnyStreamClientForTesting(next: BunnyStreamApi | null): void {
  bunnyStreamForTesting = next;
}

export function resetBunnyStreamClientForTesting(): void {
  bunnyStreamForTesting = null;
}

export function setStorageAdapterForTesting(next: StorageAdapter | null): void {
  adapterForTesting = next;
}

export function resetStorageAdapterForTesting(): void {
  adapterForTesting = null;
  adapter = null;
}

export type { StorageAdapter } from './types';
export { BunnyStorageAdapter } from './bunny';
export { LocalStorageAdapter } from './local';
