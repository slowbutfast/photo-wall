import { describe, expect, it, vi } from 'vitest';

import {
  MAX_VIDEO_UPLOAD_BYTES,
  VideoPreparationError,
  prepareVideoFile,
  uploadPreparedVideo,
} from '../videoPreparer';

function makeFakeCanvas() {
  return {
    width: 0,
    height: 0,
    getContext() {
      return {
        drawImage() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 100;
            data[i + 1] = 120;
            data[i + 2] = 140;
            data[i + 3] = 255;
          }
          return { data };
        },
      } as unknown as CanvasRenderingContext2D;
    },
  };
}

describe('prepareVideoFile', () => {
  it('extracts poster JPEG, dimensions, duration, thumbHash, dominantColor, and cleans up', async () => {
    const cleanup = vi.fn();
    const posterBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
    const file = new File([new Uint8Array(1024)], 'living.mp4', { type: 'video/mp4' });

    const prepared = await prepareVideoFile(file, {
      adapters: {
        extractFrame: async () => ({
          width: 3840,
          height: 2160,
          durationSec: 5.2,
          source: {} as CanvasImageSource,
          cleanup,
        }),
        createCanvas: () => makeFakeCanvas(),
        encodeCanvas: async () => posterBlob,
      },
    });

    expect(prepared.width).toBe(3840);
    expect(prepared.height).toBe(2160);
    expect(prepared.durationSec).toBeCloseTo(5.2, 2);
    expect(prepared.posterBlob).toBe(posterBlob);
    expect(prepared.dominantColor).toBe('#64788c');
    expect(prepared.thumbHash).toBeTruthy();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('rejects unsupported extensions and files > 100 MB', async () => {
    const avi = new File([new Uint8Array(16)], 'clip.avi', { type: 'video/x-msvideo' });
    await expect(prepareVideoFile(avi)).rejects.toThrowError(VideoPreparationError);

    const huge = new File([new Uint8Array(16)], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(huge, 'size', { value: MAX_VIDEO_UPLOAD_BYTES + 1 });
    await expect(prepareVideoFile(huge)).rejects.toThrowError(/100 MB/i);
  });

  it('honors AbortSignal before starting extraction', async () => {
    const controller = new AbortController();
    controller.abort();
    const file = new File([new Uint8Array(16)], 'clip.mp4', { type: 'video/mp4' });
    await expect(prepareVideoFile(file, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('uploadPreparedVideo', () => {
  const prepared = {
    posterBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
    posterFilename: 'clip-poster.jpg',
    width: 1280,
    height: 720,
    durationSec: 4,
    thumbHash: 'th',
    dominantColor: '#112233',
  };

  it('dispatches Bunny Stream direct TUS upload when init returns mode=bunny_stream', async () => {
    const tusUpload = vi.fn(async () => undefined);
    const localUpload = vi.fn(async () => ({ id: 'local' }));
    const progress: number[] = [];

    const result = await uploadPreparedVideo({
      albumId: 'a1',
      photoId: 'p1',
      file: new File([new Uint8Array(64)], 'clip.mp4', { type: 'video/mp4' }),
      prepared,
      sortOrder: 2,
      onProgress: (p) => progress.push(p),
      signal: new AbortController().signal,
      adapters: {
        initRequest: async () => ({
          mode: 'bunny_stream',
          photo: {
            id: 'p1',
            albumId: 'a1',
            status: 'active',
            storagePath: '/guid-1',
            posterPath: '/albums/a1/p1-poster.jpg',
            mediaType: 'video',
            videoProvider: 'bunny_stream',
            videoStatus: 'processing',
            videoResolutions: [],
            durationSec: 4,
            width: 1280,
            height: 720,
            aspectRatio: 16 / 9,
            dominantColor: '#112233',
            thumbHash: 'th',
            sortOrder: 2,
            title: null,
            caption: null,
            createdAt: new Date().toISOString(),
          },
          tus: {
            endpoint: 'https://video.bunnycdn.com/tusupload',
            libraryId: '123',
            videoId: 'guid-1',
            authorizationSignature: 'sig',
            authorizationExpire: 9999999999,
          },
        }),
        tusUpload,
        localUpload: localUpload as unknown as NonNullable<Parameters<typeof uploadPreparedVideo>[0]['adapters']>['localUpload'],
      },
    });

    expect(result.needsEncodingPoll).toBe(true);
    expect(tusUpload).toHaveBeenCalledTimes(1);
    expect(localUpload).not.toHaveBeenCalled();
    expect(progress[progress.length - 1]).toBe(1);
  });

  it('dispatches local XHR upload when init returns mode=local', async () => {
    const tusUpload = vi.fn(async () => undefined);
    const localDto = {
      id: 'p2',
      albumId: 'a1',
      status: 'active' as const,
      storagePath: '/albums/a1/p2.mp4',
      posterPath: '/albums/a1/p2-poster.jpg',
      mediaType: 'video' as const,
      videoProvider: 'local' as const,
      videoStatus: 'ready' as const,
      videoResolutions: [],
      durationSec: 4,
      width: 1280,
      height: 720,
      aspectRatio: 16 / 9,
      dominantColor: '#112233',
      thumbHash: 'th',
      sortOrder: 0,
      title: null,
      caption: null,
      createdAt: new Date().toISOString(),
    };
    const localUpload = vi.fn(async () => localDto);

    const result = await uploadPreparedVideo({
      albumId: 'a1',
      photoId: 'p2',
      file: new File([new Uint8Array(64)], 'clip.mp4', { type: 'video/mp4' }),
      prepared,
      sortOrder: 0,
      onProgress: () => {},
      signal: new AbortController().signal,
      adapters: {
        initRequest: async () => ({
          mode: 'local',
          uploadUrl: '/photos/api/admin/albums/a1/videos/local',
        }),
        tusUpload,
        localUpload,
      },
    });

    expect(result.needsEncodingPoll).toBe(false);
    expect(result.photo).toBe(localDto);
    expect(localUpload).toHaveBeenCalledTimes(1);
    expect(tusUpload).not.toHaveBeenCalled();
  });

  it('skips tusUpload when init returns mode=bunny_stream without tus (already uploaded)', async () => {
    const tusUpload = vi.fn(async () => undefined);
    const localUpload = vi.fn();
    const readyDto = {
      id: 'p3',
      albumId: 'a1',
      status: 'active' as const,
      storagePath: '/guid-3',
      posterPath: '/albums/a1/p3-poster.jpg',
      mediaType: 'video' as const,
      videoProvider: 'bunny_stream' as const,
      videoStatus: 'ready' as const,
      videoResolutions: [720],
      durationSec: 4,
      width: 1280,
      height: 720,
      aspectRatio: 16 / 9,
      dominantColor: '#112233',
      thumbHash: 'th',
      sortOrder: 0,
      title: null,
      caption: null,
      createdAt: new Date().toISOString(),
    };

    const result = await uploadPreparedVideo({
      albumId: 'a1',
      photoId: 'p3',
      file: new File([new Uint8Array(64)], 'clip.mp4', { type: 'video/mp4' }),
      prepared,
      onProgress: () => {},
      signal: new AbortController().signal,
      adapters: {
        initRequest: async () => ({
          mode: 'bunny_stream',
          photo: readyDto,
        }),
        tusUpload,
        localUpload: localUpload as unknown as NonNullable<Parameters<typeof uploadPreparedVideo>[0]['adapters']>['localUpload'],
      },
    });

    expect(tusUpload).not.toHaveBeenCalled();
    expect(localUpload).not.toHaveBeenCalled();
    expect(result.photo).toBe(readyDto);
    expect(result.needsEncodingPoll).toBe(false);
  });
});
