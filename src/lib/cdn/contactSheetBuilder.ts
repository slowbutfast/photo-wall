import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import sharp from 'sharp';

import { getAlbumWithActivePhotos, updateAlbum } from '@/db/repository';
import { getCdnBase, getLocalUploadDir, getStorageAdapter } from '@/lib/storage';
import { resolveLocalUploadPath } from '@/lib/storage/local';

import { computeContactSheetLayout, type ContactSheetTile } from './contactSheetLayout';
import { buildLodUrl } from './lodUrl';

/** Maximum concurrent tile source reads/fetches while rebuilding one sheet. */
const SOURCE_CONCURRENCY = 5;
const SHEET_BACKGROUND = { r: 0x14, g: 0x14, b: 0x12 };
const WEBP_QUALITY = 78;
const WEBP_EFFORT = 4;

export interface ContactSheetHashPhoto {
  id: string;
  contentHash: string;
}

export interface RebuildContactSheetOptions {
  /** Re-encode even when the stored hash already matches the ordered photos. */
  force?: boolean;
  /** Injectable fetch for CDN source tiles (tests). */
  fetchImpl?: typeof fetch;
}

export type RebuildContactSheetResult =
  | { status: 'rebuilt'; contactSheetPath: string; contactSheetHash: string }
  | { status: 'skipped'; contactSheetPath: string | null; contactSheetHash: string | null };

/**
 * Content-addressed sheet hash: first 12 lowercase hex chars of SHA-256 over
 * the ordered `photoId:contentHash` sequence (`|`-delimited), so any add,
 * delete or reorder mints a fresh immutable filename.
 */
export function computeContactSheetHash(photos: readonly ContactSheetHashPhoto[]): string {
  const payload = photos.map((photo) => `${photo.id}:${photo.contentHash}`).join('|');
  return createHash('sha256').update(payload).digest('hex').slice(0, 12);
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let firstError: unknown;
  let failed = false;

  const worker = async () => {
    for (;;) {
      if (failed) return;
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index], index);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
    }
  };

  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (failed) throw firstError;
  return results;
}

interface SheetSourcePhoto {
  id: string;
  contentHash: string;
  storagePath: string;
  aspectRatio: number;
  posterPath?: string | null;
}

function preferredPhotoPath(photo: SheetSourcePhoto): string {
  return photo.posterPath ?? photo.storagePath;
}

async function loadTileSource(photo: SheetSourcePhoto, fetchImpl: typeof fetch): Promise<Buffer> {
  const photoPath = preferredPhotoPath(photo);
  const driver = process.env.STORAGE_DRIVER ?? 'local';

  if (driver === 'bunny') {
    const sourceUrl = buildLodUrl(getCdnBase(), photoPath, 256, photo.aspectRatio);
    const response = await fetchImpl(sourceUrl);
    if (!response.ok) {
      throw new Error(`Contact sheet source fetch failed with status ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  const segments = photoPath.split('/').filter((segment) => segment.length > 0);
  const resolved = resolveLocalUploadPath(getLocalUploadDir(), segments);
  if (!resolved) throw new Error(`Invalid local contact sheet source path: ${photoPath}`);
  return readFile(resolved);
}

async function renderTile(tile: ContactSheetTile, source: Buffer): Promise<Buffer> {
  return sharp(source)
    .rotate()
    .resize(tile.width, tile.height, { fit: 'cover' })
    .toBuffer();
}

/**
 * Build and persist one immutable WebP contact sheet for an album.
 *
 * Returns `{ status: 'skipped', ... }` for missing/deleting albums, empty
 * albums (clearing any prior sheet), and (unless `force`) albums whose stored
 * content-addressed hash already matches the current ordered photo sequence.
 */
export async function rebuildAlbumContactSheet(
  albumId: string,
  options: RebuildContactSheetOptions = {},
): Promise<RebuildContactSheetResult> {
  const record = await getAlbumWithActivePhotos(albumId);
  if (!record || record.album.status === 'deleting') {
    return {
      status: 'skipped',
      contactSheetPath: record?.album.contactSheetPath ?? null,
      contactSheetHash: record?.album.contactSheetHash ?? null,
    };
  }

  const { album, photos } = record;
  const storage = getStorageAdapter();

  if (photos.length === 0) {
    const priorPath = album.contactSheetPath;
    if (album.contactSheetPath !== null || album.contactSheetHash !== null) {
      await updateAlbum(albumId, { contactSheetPath: null, contactSheetHash: null });
    }
    if (priorPath) {
      try {
        await storage.deleteObject(priorPath);
      } catch {
        // Best-effort cleanup of the now-unreferenced stale sheet.
      }
    }
    return { status: 'skipped', contactSheetPath: null, contactSheetHash: null };
  }

  const nextHash = computeContactSheetHash(photos);
  if (!options.force && album.contactSheetHash === nextHash && album.contactSheetPath) {
    return {
      status: 'skipped',
      contactSheetPath: album.contactSheetPath,
      contactSheetHash: nextHash,
    };
  }

  const layout = computeContactSheetLayout(photos);
  const fetchImpl = options.fetchImpl ?? fetch;
  const tileBuffers = await mapWithConcurrency(photos, SOURCE_CONCURRENCY, async (photo, index) => {
    const tile = layout.tiles[index];
    const source = await loadTileSource(photo as unknown as SheetSourcePhoto, fetchImpl);
    return renderTile(tile, source);
  });

  const webp = await sharp({
    create: {
      width: layout.sheetWidth,
      height: layout.sheetHeight,
      channels: 3,
      background: SHEET_BACKGROUND,
    },
  })
    .composite(
      tileBuffers.map((input, index) => ({
        input,
        left: layout.tiles[index].x,
        top: layout.tiles[index].y,
      })),
    )
    .webp({ quality: WEBP_QUALITY, effort: WEBP_EFFORT })
    .toBuffer();

  const storagePath = `/albums/${albumId}/sheet-${nextHash}.webp`;
  await storage.putObject(storagePath, webp, 'image/webp');

  const updated = await updateAlbum(albumId, {
    contactSheetPath: storagePath,
    contactSheetHash: nextHash,
  });
  if (!updated) {
    try {
      await storage.deleteObject(storagePath);
    } catch {
      // Best-effort rollback of an orphaned build if the album vanished.
    }
    return {
      status: 'skipped',
      contactSheetPath: album.contactSheetPath,
      contactSheetHash: album.contactSheetHash,
    };
  }

  const previousPath = album.contactSheetPath;
  if (previousPath && previousPath !== storagePath) {
    try {
      await storage.deleteObject(previousPath);
    } catch {
      // Stale sheet deletion is best-effort; the DB already points at the new one.
    }
  }

  return { status: 'rebuilt', contactSheetPath: storagePath, contactSheetHash: nextHash };
}
