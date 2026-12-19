import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDatabase, resetDbForTesting, setDbForTesting, type Database } from '@/db';
import { getAlbum, insertPhoto, markPhotoDeleting, updatePhoto } from '@/db/repository';
import {
  computeContactSheetHash,
  rebuildAlbumContactSheet,
} from '@/lib/cdn/contactSheetBuilder';
import { computeContactSheetLayout } from '@/lib/cdn/contactSheetLayout';
import { buildLodUrl } from '@/lib/cdn/lodUrl';
import {
  LocalStorageAdapter,
  resetStorageAdapterForTesting,
  setStorageAdapterForTesting,
} from '@/lib/storage';

interface SeededPhoto {
  id: string;
  contentHash: string;
  aspectRatio: number;
  storagePath: string;
}

let root: string;
let db: Database;
let uploadDir: string;
let adapter: LocalStorageAdapter;

const savedEnv = {
  STORAGE_DRIVER: process.env.STORAGE_DRIVER,
  LOCAL_UPLOAD_DIR: process.env.LOCAL_UPLOAD_DIR,
  CDN_BASE_URL: process.env.CDN_BASE_URL,
  BUNNY_PULL_ZONE_URL: process.env.BUNNY_PULL_ZONE_URL,
};

const ASPECTS = [1.5, 0.75, 1, 1.5, 0.6667, 1.5];

function localPath(storagePath: string): string {
  return path.join(uploadDir, storagePath.replace(/^\/+/, ''));
}

async function makeNoiseJpeg(width: number, height: number, seed: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  let state = (seed * 2654435761) >>> 0;
  for (let index = 0; index < pixels.length; index += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    pixels[index] = (state >>> 24) & 0xff;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 78 })
    .toBuffer();
}

async function seedAlbum(
  specs: Array<{ aspectRatio: number; bytes?: Buffer; contentHash?: string }>,
): Promise<{ albumId: string; photos: SeededPhoto[] }> {
  const { createAlbum } = await import('@/db/repository');
  const album = await createAlbum({ title: 'Sheet Test', expectedCount: specs.length });
  const photos: SeededPhoto[] = [];

  for (let index = 0; index < specs.length; index += 1) {
    const spec = specs[index];
    const id = randomUUID();
    const storagePath = `/albums/${album.id}/${id}.jpg`;
    const width = spec.aspectRatio >= 1 ? 320 : Math.round(320 * spec.aspectRatio);
    const height = spec.aspectRatio >= 1 ? Math.round(320 / spec.aspectRatio) : 320;
    const bytes = spec.bytes ?? (await makeNoiseJpeg(width, height, index + 7));
    const contentHash = spec.contentHash ?? `hash-${index}`;
    await mkdir(path.dirname(localPath(storagePath)), { recursive: true });
    await writeFile(localPath(storagePath), bytes);
    await insertPhoto({
      id,
      albumId: album.id,
      storagePath,
      contentHash,
      filename: `${index}.jpg`,
      width,
      height,
      aspectRatio: spec.aspectRatio,
      dominantColor: null,
      thumbHash: null,
      sortOrder: index,
    });
    photos.push({ id, contentHash, aspectRatio: spec.aspectRatio, storagePath });
  }

  return { albumId: album.id, photos };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'contact-sheet-builder-'));
  uploadDir = path.join(root, 'uploads');
  await mkdir(uploadDir, { recursive: true });
  db = await createDatabase({ url: `file:${path.join(root, 'test.db')}` });
  setDbForTesting(db);
  adapter = new LocalStorageAdapter(uploadDir);
  setStorageAdapterForTesting(adapter);
  process.env.STORAGE_DRIVER = 'local';
  process.env.LOCAL_UPLOAD_DIR = uploadDir;
});

afterEach(async () => {
  vi.restoreAllMocks();
  setDbForTesting(null);
  resetDbForTesting();
  resetStorageAdapterForTesting();
  if (savedEnv.STORAGE_DRIVER === undefined) delete process.env.STORAGE_DRIVER;
  else process.env.STORAGE_DRIVER = savedEnv.STORAGE_DRIVER;
  if (savedEnv.LOCAL_UPLOAD_DIR === undefined) delete process.env.LOCAL_UPLOAD_DIR;
  else process.env.LOCAL_UPLOAD_DIR = savedEnv.LOCAL_UPLOAD_DIR;
  if (savedEnv.CDN_BASE_URL === undefined) delete process.env.CDN_BASE_URL;
  else process.env.CDN_BASE_URL = savedEnv.CDN_BASE_URL;
  if (savedEnv.BUNNY_PULL_ZONE_URL === undefined) delete process.env.BUNNY_PULL_ZONE_URL;
  else process.env.BUNNY_PULL_ZONE_URL = savedEnv.BUNNY_PULL_ZONE_URL;
  await rm(root, { recursive: true, force: true });
});

describe('computeContactSheetHash', () => {
  const photos = [
    { id: 'p1', contentHash: 'a1' },
    { id: 'p2', contentHash: 'b2' },
    { id: 'p3', contentHash: 'c3' },
  ];

  it('returns the first 12 lowercase hex chars of SHA-256 over ordered entries', () => {
    const hash = computeContactSheetHash(photos);
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
    expect(hash).toBe(computeContactSheetHash([...photos]));
  });

  it('changes when the order or any photo content hash changes', () => {
    const hash = computeContactSheetHash(photos);
    expect(computeContactSheetHash([photos[1], photos[0], photos[2]])).not.toBe(hash);
    expect(
      computeContactSheetHash([{ ...photos[0], contentHash: 'changed' }, photos[1], photos[2]]),
    ).not.toBe(hash);
  });
});

describe('rebuildAlbumContactSheet', () => {
  it('composites a WebP sprite, persists path/hash, and composes tiles at exact coordinates', async () => {
    const red = await sharp({
      create: { width: 120, height: 120, channels: 3, background: { r: 220, g: 20, b: 20 } },
    })
      .jpeg()
      .toBuffer();
    const blue = await sharp({
      create: { width: 150, height: 100, channels: 3, background: { r: 20, g: 30, b: 220 } },
    })
      .jpeg()
      .toBuffer();
    const { albumId, photos } = await seedAlbum([
      { aspectRatio: 1, bytes: red },
      { aspectRatio: 1.5, bytes: blue },
    ]);

    const expectedHash = computeContactSheetHash(
      photos.map((photo) => ({ id: photo.id, contentHash: photo.contentHash })),
    );
    const result = await rebuildAlbumContactSheet(albumId);

    expect(result).toEqual({
      status: 'rebuilt',
      contactSheetPath: `/albums/${albumId}/sheet-${expectedHash}.webp`,
      contactSheetHash: expectedHash,
    });
    const album = await getAlbum(albumId);
    expect(album?.contactSheetPath).toBe(`/albums/${albumId}/sheet-${expectedHash}.webp`);
    expect(album?.contactSheetHash).toBe(expectedHash);

    const webp = await readFile(localPath(album!.contactSheetPath!));
    const metadata = await sharp(webp).metadata();
    expect(metadata.format).toBe('webp');
    expect(metadata.width).toBe(516);
    expect(metadata.height).toBe(256);

    // Tile 0 (red, 256x256) at (0,0); tile 1 (blue, 256x171) at (260,0).
    const { data, info } = await sharp(webp).raw().toBuffer({ resolveWithObject: true });
    const channels = info.channels;
    const pixelAt = (x: number, y: number) => {
      const offset = (y * info.width + x) * channels;
      return [data[offset], data[offset + 1], data[offset + 2]];
    };
    const tile0 = pixelAt(128, 128);
    expect(tile0[0]).toBeGreaterThan(180);
    expect(tile0[2]).toBeLessThan(80);
    const tile1 = pixelAt(260 + 128, 85);
    expect(tile1[2]).toBeGreaterThan(180);
    expect(tile1[0]).toBeLessThan(80);
    // Gutter pixel stays on the #141412 canvas.
    const gutter = pixelAt(257, 100);
    expect(gutter[0]).toBeLessThan(50);
    expect(gutter[1]).toBeLessThan(50);
    expect(gutter[2]).toBeLessThan(50);
  });

  it('builds a 20-photo mixed-aspect sprite and records the measured WebP byte size', async () => {
    const specs = Array.from({ length: 20 }, (_, index) => ({
      aspectRatio: ASPECTS[index % ASPECTS.length],
    }));
    const { albumId, photos } = await seedAlbum(specs);

    const result = await rebuildAlbumContactSheet(albumId);
    expect(result.status).toBe('rebuilt');
    if (result.status !== 'rebuilt') return;

    const layout = computeContactSheetLayout(photos);
    expect(layout.sheetWidth).toBe(1296);
    // 4 rows * 260 - 4 gutter = 1036.
    expect(layout.sheetHeight).toBe(1036);

    const webp = await readFile(localPath(result.contactSheetPath));
    const metadata = await sharp(webp).metadata();
    expect(metadata.format).toBe('webp');
    expect(metadata.width).toBe(layout.sheetWidth);
    expect(metadata.height).toBe(layout.sheetHeight);
    expect(webp.byteLength).toBeGreaterThan(1000);
    expect(webp.byteLength).toBeLessThan(512 * 1024);
    // Surface the empirical size in the test log for verification.md.
    console.info(`measured contact-sheet WebP bytes: ${webp.byteLength}`);
  });

  it('short-circuits when the stored hash matches and force re-encodes', async () => {
    const { albumId, photos } = await seedAlbum([{ aspectRatio: 1 }, { aspectRatio: 0.75 }]);
    const first = await rebuildAlbumContactSheet(albumId);
    expect(first.status).toBe('rebuilt');
    const expectedHash = computeContactSheetHash(photos);
    const putSpy = vi.spyOn(adapter, 'putObject');

    const skipped = await rebuildAlbumContactSheet(albumId);
    expect(skipped).toEqual({
      status: 'skipped',
      contactSheetPath: `/albums/${albumId}/sheet-${expectedHash}.webp`,
      contactSheetHash: expectedHash,
    });
    expect(putSpy).not.toHaveBeenCalled();

    const forced = await rebuildAlbumContactSheet(albumId, { force: true });
    expect(forced.status).toBe('rebuilt');
    expect(putSpy).toHaveBeenCalledTimes(1);
  });

  it('mints a new content-addressed sheet on reorder and deletes the stale sheet', async () => {
    const { albumId, photos } = await seedAlbum([
      { aspectRatio: 1.5 },
      { aspectRatio: 0.75 },
      { aspectRatio: 1 },
    ]);
    const first = await rebuildAlbumContactSheet(albumId);
    expect(first.status).toBe('rebuilt');
    if (first.status !== 'rebuilt') return;
    const oldPath = first.contactSheetPath;
    await expect(access(localPath(oldPath))).resolves.toBeUndefined();

    // Reorder: photo 0 moves to the end (sortOrder 2); others shift down.
    await updatePhoto(photos[0].id, { sortOrder: 2 });
    await updatePhoto(photos[1].id, { sortOrder: 0 });
    await updatePhoto(photos[2].id, { sortOrder: 1 });

    const second = await rebuildAlbumContactSheet(albumId);
    expect(second.status).toBe('rebuilt');
    if (second.status !== 'rebuilt') return;
    expect(second.contactSheetHash).not.toBe(first.contactSheetHash);
    expect(second.contactSheetPath).not.toBe(oldPath);

    const album = await getAlbum(albumId);
    expect(album?.contactSheetPath).toBe(second.contactSheetPath);
    expect(album?.contactSheetHash).toBe(second.contactSheetHash);
    await expect(access(localPath(second.contactSheetPath))).resolves.toBeUndefined();
    await expect(stat(localPath(oldPath))).rejects.toThrow();
  });

  it('clears an empty album and best-effort deletes its prior sheet', async () => {
    const { albumId, photos } = await seedAlbum([{ aspectRatio: 1 }]);
    const built = await rebuildAlbumContactSheet(albumId);
    expect(built.status).toBe('rebuilt');
    if (built.status !== 'rebuilt') return;
    await expect(access(localPath(built.contactSheetPath))).resolves.toBeUndefined();

    await markPhotoDeleting(photos[0].id);
    const cleared = await rebuildAlbumContactSheet(albumId);
    expect(cleared).toEqual({
      status: 'skipped',
      contactSheetPath: null,
      contactSheetHash: null,
    });
    const album = await getAlbum(albumId);
    expect(album?.contactSheetPath).toBeNull();
    expect(album?.contactSheetHash).toBeNull();
    await expect(stat(localPath(built.contactSheetPath))).rejects.toThrow();
  });

  it('skips missing and deleting albums', async () => {
    await expect(rebuildAlbumContactSheet('missing-album')).resolves.toEqual({
      status: 'skipped',
      contactSheetPath: null,
      contactSheetHash: null,
    });

    const { albumId } = await seedAlbum([{ aspectRatio: 1 }]);
    const { markAlbumDeleting } = await import('@/db/repository');
    await markAlbumDeleting(albumId);
    const result = await rebuildAlbumContactSheet(albumId);
    expect(result.status).toBe('skipped');
  });

  it('reads CDN 256px source tiles in bunny mode with bounded concurrency', async () => {
    process.env.STORAGE_DRIVER = 'bunny';
    process.env.BUNNY_PULL_ZONE_URL = 'https://cdn.example.test';
    delete process.env.CDN_BASE_URL;

    const source = await makeNoiseJpeg(120, 80, 3);
    // Source files are irrelevant: bunny mode must fetch via fetchImpl.
    const { albumId, photos } = await seedAlbum(
      ASPECTS.concat([1.25]).map((aspectRatio) => ({ aspectRatio })),
    );
    const requestedUrls: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      requestedUrls.push(String(input));
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return new Response(new Uint8Array(source), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await rebuildAlbumContactSheet(albumId, { fetchImpl });
    expect(result.status).toBe('rebuilt');
    expect(requestedUrls).toHaveLength(photos.length);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    for (let index = 0; index < photos.length; index += 1) {
      expect(requestedUrls[index]).toBe(
        buildLodUrl('https://cdn.example.test', photos[index].storagePath, 256, photos[index].aspectRatio),
      );
    }
  });

  it('prefers posterPath over storagePath for video print sources', async () => {
    const poster = await sharp({
      create: { width: 120, height: 120, channels: 3, background: { r: 12, g: 200, b: 30 } },
    })
      .jpeg()
      .toBuffer();
    const { albumId, photos } = await seedAlbum([{ aspectRatio: 1 }]);

    // Simulate the living-video-prints repository contract with a module mock.
    vi.resetModules();
    const fakeAlbum = {
      ...(await getAlbum(albumId))!,
      contactSheetPath: null,
      contactSheetHash: null,
    };
    const photoRow = {
      id: photos[0].id,
      albumId,
      status: 'active' as const,
      storagePath: '/albums/missing/storage.jpg',
      posterPath: '/albums/poster/poster.jpg',
      contentHash: photos[0].contentHash,
      filename: 'video.mp4',
      title: null,
      caption: null,
      width: 120,
      height: 120,
      aspectRatio: 1,
      dominantColor: null,
      thumbHash: null,
      sortOrder: 0,
      createdAt: new Date(),
    };
    vi.doMock('@/db/repository', () => ({
      getAlbumWithActivePhotos: vi.fn(async () => ({ album: fakeAlbum, photos: [photoRow] })),
      updateAlbum: vi.fn(async (_id: string, patch: Record<string, unknown>) => ({
        ...fakeAlbum,
        ...patch,
      })),
    }));
    const storageSpy = {
      putObject: vi.fn(async () => undefined),
      deleteObject: vi.fn(async () => undefined),
      deletePrefix: vi.fn(async () => undefined),
      purgeWildcard: vi.fn(async () => undefined),
      publicUrl: () => '',
    };
    vi.doMock('@/lib/storage', () => ({
      getCdnBase: () => 'https://cdn.example.test',
      getLocalUploadDir: () => uploadDir,
      getStorageAdapter: () => storageSpy,
    }));
    await mkdir(path.join(uploadDir, 'albums', 'poster'), { recursive: true });
    await writeFile(path.join(uploadDir, 'albums', 'poster', 'poster.jpg'), poster);

    const { rebuildAlbumContactSheet: rebuildFresh } = await import(
      '@/lib/cdn/contactSheetBuilder'
    );
    const result = await rebuildFresh(albumId);
    expect(result.status).toBe('rebuilt');
    expect(storageSpy.putObject).toHaveBeenCalledTimes(1);

    vi.doUnmock('@/db/repository');
    vi.doUnmock('@/lib/storage');
    vi.resetModules();
  });
});
