import { randomUUID } from 'node:crypto';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { v7 as uuidv7 } from 'uuid';

vi.mock('next/cache', () => ({
  cacheTag: vi.fn(),
  revalidateTag: vi.fn(),
}));

import { POST as createAlbumRoute } from '@/app/api/admin/albums/route';
import { DELETE as deleteAlbum } from '@/app/api/admin/albums/[id]/route';
import { POST as initVideoRoute } from '@/app/api/admin/albums/[id]/videos/init/route';
import { POST as uploadLocalVideoRoute } from '@/app/api/admin/albums/[id]/videos/local/route';
import { POST as login } from '@/app/api/admin/auth/route';
import { DELETE as deletePhoto } from '@/app/api/admin/photos/[id]/route';
import { GET as videoStatusRoute } from '@/app/api/admin/videos/[id]/status/route';
import { GET as getWall } from '@/app/api/wall/route';
import { createDatabase, resetDbForTesting, setDbForTesting, type Database } from '@/db';
import { getPhoto } from '@/db/repository';
import { albums, photos } from '@/db/schema';
import { resetLoginRateLimits } from '@/lib/auth';
import {
  resetBunnyStreamClientForTesting,
  resetStorageAdapterForTesting,
  setBunnyStreamClientForTesting,
  setStorageAdapterForTesting,
} from '@/lib/storage';
import { LocalStorageAdapter } from '@/lib/storage/local';
import type { BunnyStreamVideoInfo } from '@/lib/storage/bunnyStream';

const ADMIN_PASSWORD = 'test-password-1234';
const ORIGIN = 'http://localhost:3000';

function url(pathname: string): string {
  return `${ORIGIN}${pathname}`;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u32be(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function be16(value: number): Uint8Array {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

function ascii(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function toBlobPart(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function buildPosterJpeg(): Uint8Array {
  const seg = (marker: number, payload: Uint8Array) =>
    concat([new Uint8Array([0xff, marker]), be16(payload.length + 2), payload]);
  const jfif = seg(0xe0, concat([ascii('JFIF\u0000'), new Uint8Array([1, 1, 0, 0, 1, 0, 1, 0, 0])]));
  const sof0 = seg(0xc0, concat([new Uint8Array([8]), be16(180), be16(320), new Uint8Array([1, 1, 0x11, 0])]));
  const sos = seg(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0]));
  return concat([new Uint8Array([0xff, 0xd8]), jfif, sof0, sos, new Uint8Array([0x12, 0x34, 0xff, 0xd9])]);
}

function buildMp4(): Uint8Array {
  const box = (type: string, payload: Uint8Array) => concat([u32be(8 + payload.length), ascii(type), payload]);
  const ftyp = box('ftyp', concat([ascii('mp42'), u32be(0), ascii('isom'), ascii('mp42')]));
  const mvhd = new Uint8Array(100);
  const mv = new DataView(mvhd.buffer);
  mv.setUint32(12, 1000, false);
  mv.setUint32(16, 4500, false);
  const tkhd = new Uint8Array(84);
  const tv = new DataView(tkhd.buffer);
  tv.setInt32(40, 0x00010000, false);
  tv.setInt32(56, 0x00010000, false);
  tv.setInt32(72, 0x40000000, false);
  tv.setUint32(76, 1280 << 16, false);
  tv.setUint32(80, 720 << 16, false);
  const moov = box('moov', concat([box('mvhd', mvhd), box('trak', box('tkhd', tkhd))]));
  const mdat = box('mdat', new Uint8Array([1, 2, 3, 4]));
  return concat([ftyp, moov, mdat]);
}

const scratchRoot = path.resolve('data', `test-video-routes-${randomUUID()}`);
const uploadRoot = path.join(scratchRoot, 'uploads');
let db: Database;
let storage: LocalStorageAdapter;

async function loginCookie(): Promise<string> {
  resetLoginRateLimits();
  const res = await login(
    new Request(url('/api/admin/auth'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: ADMIN_PASSWORD }),
    }),
  );
  return res.headers.get('set-cookie')!.split(';')[0];
}

async function createAlbum(cookie: string, title = 'Living Wall'): Promise<string> {
  const res = await createAlbumRoute(
    new Request(url('/api/admin/albums'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ title, expectedCount: 1, gridColumns: 3 }),
    }),
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

beforeAll(async () => {
  await mkdir(scratchRoot, { recursive: true });
  db = await createDatabase({ url: `file:${path.join(scratchRoot, 'test.db')}` });
  setDbForTesting(db);
  storage = new LocalStorageAdapter(uploadRoot);
  setStorageAdapterForTesting(storage);
});

afterAll(async () => {
  resetDbForTesting();
  resetStorageAdapterForTesting();
  resetBunnyStreamClientForTesting();
  await rm(scratchRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  resetLoginRateLimits();
  vi.clearAllMocks();
  resetBunnyStreamClientForTesting();
  vi.unstubAllEnvs();
  await db.delete(photos);
  await db.delete(albums);
});

describe('local video upload route', () => {
  it('init returns local descriptor and local upload sanitizes video + poster into ready row', async () => {
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const photoId = uuidv7();

    const initForm = new FormData();
    initForm.set('photoId', photoId);
    initForm.set('filename', 'clip.mp4');
    initForm.set('contentHash', 'abc123');
    initForm.set('width', '1280');
    initForm.set('height', '720');
    initForm.set('durationSec', '4.5');
    initForm.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));

    const initRes = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: initForm,
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { mode: string; uploadUrl: string };
    expect(initJson.mode).toBe('local');
    expect(initJson.uploadUrl).toContain(`/api/admin/albums/${albumId}/videos/local`);

    const localForm = new FormData();
    localForm.set('photoId', photoId);
    localForm.set('file', new File([toBlobPart(buildMp4())], 'clip.mp4', { type: 'video/mp4' }));
    localForm.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));
    localForm.set('dominantColor', '#223344');

    const localRes = await uploadLocalVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/local`), {
        method: 'POST',
        headers: { cookie },
        body: localForm,
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(localRes.status).toBe(201);
    const dto = (await localRes.json()) as Record<string, unknown>;
    expect(dto.mediaType).toBe('video');
    expect(dto.videoProvider).toBe('local');
    expect(dto.videoStatus).toBe('ready');
    expect(dto.posterPath).toBe(`/albums/${albumId}/${photoId}-poster.jpg`);
    expect(dto.storagePath).toBe(`/albums/${albumId}/${photoId}.mp4`);
    expect(dto.width).toBe(1280);
    expect(dto.height).toBe(720);
    expect((await stat(path.join(uploadRoot, 'albums', albumId, `${photoId}.mp4`))).isFile()).toBe(true);
    expect((await stat(path.join(uploadRoot, 'albums', albumId, `${photoId}-poster.jpg`))).isFile()).toBe(true);

    // Wall manifest includes video metadata
    const wall = (await (await getWall()).json()) as {
      cdnBase: string;
      videoCdnBase: string | null;
      albums: unknown[];
    };
    expect(wall).toHaveProperty('videoCdnBase', null);
  });
});

describe('Bunny Stream init, status sync, rollback, and tombstone deletion', () => {
  const mockBunny = () => {
    const createVideo = vi.fn(async () => ({ guid: 'bunny-guid-1' }));
    const getVideo = vi.fn(async (): Promise<BunnyStreamVideoInfo> => ({
      guid: 'bunny-guid-1',
      status: 4,
      width: 1920,
      height: 1080,
      length: 6.4,
      encodeProgress: 100,
      availableResolutions: [360, 480, 720, 1080],
    }));
    const deleteVideo = vi.fn(async () => undefined);
    setBunnyStreamClientForTesting({ createVideo, getVideo, deleteVideo });
    vi.stubEnv('BUNNY_STREAM_LIBRARY_ID', '12345');
    vi.stubEnv('BUNNY_STREAM_API_KEY', 'super-secret-stream-key');
    vi.stubEnv('BUNNY_STREAM_CDN_HOST', 'https://vz-test.b-cdn.net');
    return { createVideo, getVideo, deleteVideo };
  };

  it('stores poster, returns signed TUS credentials without leaking API key, and promotes status=4 to ready', async () => {
    const bunny = mockBunny();
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const photoId = uuidv7();

    const form = new FormData();
    form.set('photoId', photoId);
    form.set('filename', 'clip.mov');
    form.set('contentHash', 'hash-xyz');
    form.set('width', '1280');
    form.set('height', '720');
    form.set('durationSec', '6.4');
    form.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));

    const initRes = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: form,
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(initRes.status).toBe(201);
    const rawText = await initRes.text();
    expect(rawText).not.toContain('super-secret-stream-key');
    const body = JSON.parse(rawText) as {
      mode: string;
      photo: { id: string; videoStatus: string; storagePath: string };
      tus: { endpoint: string; libraryId: string; videoId: string; authorizationSignature: string; authorizationExpire: number };
    };
    expect(body.mode).toBe('bunny_stream');
    expect(body.photo.videoStatus).toBe('processing');
    expect(body.photo.storagePath).toBe('/bunny-guid-1');
    expect(body.tus.endpoint).toBe('https://video.bunnycdn.com/tusupload');
    expect(body.tus.libraryId).toBe('12345');
    expect(body.tus.videoId).toBe('bunny-guid-1');
    expect(body.tus.authorizationSignature).toMatch(/^[0-9a-f]{64}$/);
    expect(bunny.createVideo).toHaveBeenCalledTimes(1);

    const statusRes = await videoStatusRoute(
      new Request(url(`/api/admin/videos/${photoId}/status`), { headers: { cookie } }),
      { params: Promise.resolve({ id: photoId }) },
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      photo: { videoStatus: string; videoResolutions: number[]; width: number; height: number; durationSec: number };
      encodeProgress: number;
    };
    expect(statusBody.photo.videoStatus).toBe('ready');
    expect(statusBody.photo.videoResolutions).toEqual([360, 480, 720, 1080]);
    expect(statusBody.photo.width).toBe(1920);
    expect(statusBody.photo.height).toBe(1080);
    expect(statusBody.photo.durationSec).toBeCloseTo(6.4, 2);
    expect(statusBody.encodeProgress).toBe(100);

    // Deleting the single video cleans up both poster and Bunny Stream video
    const delRes = await deletePhoto(
      new Request(url(`/api/admin/photos/${photoId}`), { method: 'DELETE', headers: { cookie } }),
      { params: Promise.resolve({ id: photoId }) },
    );
    expect(delRes.status).toBe(200);
    expect(bunny.deleteVideo).toHaveBeenCalledWith('bunny-guid-1');
    expect(await getPhoto(photoId)).toBeNull();
  });

  it('album deletion removes all Bunny Stream videos before prefix/DB delete', async () => {
    const bunny = mockBunny();
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const photoId = uuidv7();

    const form = new FormData();
    form.set('photoId', photoId);
    form.set('filename', 'clip.mp4');
    form.set('contentHash', 'hash-del');
    form.set('width', '1280');
    form.set('height', '720');
    form.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));

    const initRes = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: form,
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(initRes.status).toBe(201);

    const delAlbumRes = await deleteAlbum(
      new Request(url(`/api/admin/albums/${albumId}`), { method: 'DELETE', headers: { cookie } }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(delAlbumRes.status).toBe(200);
    expect(bunny.deleteVideo).toHaveBeenCalledWith('bunny-guid-1');
  });

  it('rolls back poster and Bunny Stream video when DB insert fails', async () => {
    const bunny = mockBunny();
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const photoId = uuidv7();

    const repository = await import('@/db/repository');
    vi.spyOn(repository, 'insertPhoto').mockRejectedValueOnce(new Error('db fail'));
    const deleteObjectSpy = vi.spyOn(storage, 'deleteObject');

    const form = new FormData();
    form.set('photoId', photoId);
    form.set('filename', 'clip.mp4');
    form.set('contentHash', 'hash-rb');
    form.set('width', '1280');
    form.set('height', '720');
    form.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));

    const res = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: form,
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(res.status).toBe(500);
    expect(bunny.deleteVideo).toHaveBeenCalledWith('bunny-guid-1');
    expect(deleteObjectSpy).toHaveBeenCalledWith(`/albums/${albumId}/${photoId}-poster.jpg`);
  });

  it('returns fresh TUS credentials on idempotent retry of a non-ready Bunny Stream upload', async () => {
    const bunny = mockBunny();
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const photoId = uuidv7();

    const makeForm = () => {
      const form = new FormData();
      form.set('photoId', photoId);
      form.set('filename', 'clip.mp4');
      form.set('contentHash', 'hash-retry');
      form.set('width', '1280');
      form.set('height', '720');
      form.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));
      return form;
    };

    const firstRes = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: makeForm(),
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(firstRes.status).toBe(201);
    expect(bunny.createVideo).toHaveBeenCalledTimes(1);

    const retryRes = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: makeForm(),
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(retryRes.status).toBe(200);
    expect(bunny.createVideo).toHaveBeenCalledTimes(1);
    const retryBody = (await retryRes.json()) as {
      mode: string;
      photo: { id: string; videoStatus: string };
      tus?: { endpoint: string; libraryId: string; videoId: string; authorizationSignature: string };
    };
    expect(retryBody.mode).toBe('bunny_stream');
    expect(retryBody.photo.id).toBe(photoId);
    expect(retryBody.tus).toBeDefined();
    expect(retryBody.tus?.videoId).toBe('bunny-guid-1');
    expect(retryBody.tus?.authorizationSignature).toMatch(/^[0-9a-f]{64}$/);
  });

  it('preserves winner poster and returns winner TUS credentials on concurrent duplicate race', async () => {
    const bunny = mockBunny();
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const photoId = uuidv7();
    const posterPath = `/albums/${albumId}/${photoId}-poster.jpg`;

    const makeForm = () => {
      const form = new FormData();
      form.set('photoId', photoId);
      form.set('filename', 'clip.mp4');
      form.set('contentHash', 'hash-race');
      form.set('width', '1280');
      form.set('height', '720');
      form.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));
      return form;
    };

    // First request succeeds and inserts the winner row with bunny-guid-1.
    const firstRes = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: makeForm(),
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(firstRes.status).toBe(201);

    // Simulate concurrent second request: misses initial getPhoto, creates loser video bunny-guid-2,
    // fails insertPhoto, then reads the winner row.
    const repository = await import('@/db/repository');
    const realGetPhoto = repository.getPhoto;
    let getPhotoCalls = 0;
    const getPhotoSpy = vi.spyOn(repository, 'getPhoto').mockImplementation(async (id) => {
      getPhotoCalls += 1;
      if (getPhotoCalls === 1) return null;
      return realGetPhoto(id);
    });
    const insertPhotoSpy = vi.spyOn(repository, 'insertPhoto').mockRejectedValueOnce(new Error('UNIQUE constraint'));
    bunny.createVideo.mockResolvedValueOnce({ guid: 'bunny-guid-loser' });
    const deleteObjectSpy = vi.spyOn(storage, 'deleteObject');

    try {
      const raceRes = await initVideoRoute(
        new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
          method: 'POST',
          headers: { cookie },
          body: makeForm(),
        }),
        { params: Promise.resolve({ id: albumId }) },
      );
      expect(raceRes.status).toBe(200);
      expect(bunny.deleteVideo).toHaveBeenCalledWith('bunny-guid-loser');
      expect(bunny.deleteVideo).not.toHaveBeenCalledWith('bunny-guid-1');
      expect(deleteObjectSpy).not.toHaveBeenCalledWith(posterPath);
      const raceBody = (await raceRes.json()) as {
        mode: string;
        tus?: { videoId: string; authorizationSignature: string };
      };
      expect(raceBody.mode).toBe('bunny_stream');
      expect(raceBody.tus?.videoId).toBe('bunny-guid-1');
      expect(raceBody.tus?.authorizationSignature).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      getPhotoSpy.mockRestore();
      insertPhotoSpy.mockRestore();
      deleteObjectSpy.mockRestore();
    }
  });

  it('album tombstone purge throws instead of orphaning Bunny Stream videos when client is null', async () => {
    mockBunny();
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const photoId = uuidv7();

    const form = new FormData();
    form.set('photoId', photoId);
    form.set('filename', 'clip.mp4');
    form.set('contentHash', 'hash-orphan');
    form.set('width', '1280');
    form.set('height', '720');
    form.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));

    const initRes = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: form,
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(initRes.status).toBe(201);

    // Temporarily clear Bunny Stream credentials and attempt purge.
    resetBunnyStreamClientForTesting();
    vi.stubEnv('BUNNY_STREAM_LIBRARY_ID', '');
    vi.stubEnv('BUNNY_STREAM_API_KEY', '');
    vi.stubEnv('BUNNY_STREAM_CDN_HOST', '');

    const { purgeAlbumTombstone } = await import('@/lib/storage/deletions');
    await expect(purgeAlbumTombstone(albumId)).rejects.toThrow(/Bunny Stream client/i);
    expect(await getPhoto(photoId)).not.toBeNull();
  });

  it('rejects unconfigured video storage when STORAGE_DRIVER=bunny without BUNNY_STREAM_*', async () => {
    vi.stubEnv('STORAGE_DRIVER', 'bunny');
    const cookie = await loginCookie();
    const albumId = await createAlbum(cookie);
    const form = new FormData();
    form.set('photoId', uuidv7());
    form.set('filename', 'clip.mp4');
    form.set('contentHash', 'h1');
    form.set('width', '640');
    form.set('height', '360');
    form.set('poster', new File([toBlobPart(buildPosterJpeg())], 'poster.jpg', { type: 'image/jpeg' }));

    const res = await initVideoRoute(
      new Request(url(`/api/admin/albums/${albumId}/videos/init`), {
        method: 'POST',
        headers: { cookie },
        body: form,
      }),
      { params: Promise.resolve({ id: albumId }) },
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: 'video_storage_unconfigured' });
  });
});
