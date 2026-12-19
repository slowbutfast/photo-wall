import { describe, expect, it } from 'vitest';

import {
  buildLodUrl,
  buildVideoUrl,
  longestEdgeParams,
  normalizeCdnBase,
  resolvePosterStoragePath,
  selectVideoResolution,
} from '@/lib/cdn/lodUrl';
import type { WallPhoto } from '@/lib/layout/types';

describe('longestEdgeParams', () => {
  it('uses a width constraint for landscape photos', () => {
    expect(longestEdgeParams(800, 1.5)).toEqual({ width: 800 });
  });

  it('uses a height constraint for portrait photos', () => {
    expect(longestEdgeParams(800, 0.75)).toEqual({ height: 800 });
  });

  it('uses a width constraint for square photos', () => {
    expect(longestEdgeParams(640, 1)).toEqual({ width: 640 });
  });

  it('clamps invalid target sizes to positive integers', () => {
    expect(longestEdgeParams(0, 1)).toEqual({ width: 1 });
    expect(longestEdgeParams(320.4, 1.5)).toEqual({ width: 320 });
  });
});

describe('buildLodUrl', () => {
  it('builds a Bunny Optimizer width URL for landscape images', () => {
    expect(buildLodUrl('https://cdn.example.com', '/albums/a1/p1.jpg', 800, 1.6)).toBe(
      'https://cdn.example.com/albums/a1/p1.jpg?width=800',
    );
  });

  it('builds a Bunny Optimizer height URL for portrait images', () => {
    expect(buildLodUrl('https://cdn.example.com/', '/albums/a1/p1.jpg', 512, 0.5)).toBe(
      'https://cdn.example.com/albums/a1/p1.jpg?height=512',
    );
  });

  it('works against the local uploads base', () => {
    expect(buildLodUrl('/api/local-uploads', 'albums/a1/p1.webp', 1200, 1.2)).toBe(
      '/api/local-uploads/albums/a1/p1.webp?width=1200',
    );
  });

  it('normalizes duplicated slashes at the join point', () => {
    expect(buildLodUrl('https://cdn.example.com//', '//albums/a1/p1.jpg', 100, 1)).toBe(
      'https://cdn.example.com/albums/a1/p1.jpg?width=100',
    );
  });
});

describe('normalizeCdnBase', () => {
  it('strips trailing slashes', () => {
    expect(normalizeCdnBase('https://cdn.example.com///')).toBe('https://cdn.example.com');
    expect(normalizeCdnBase('/api/local-uploads/')).toBe('/api/local-uploads');
  });
});

describe('video URL & poster helpers', () => {
  const baseVideo: WallPhoto = {
    id: 'v1',
    storagePath: '/guid-123',
    posterPath: '/albums/a1/v1-poster.jpg',
    mediaType: 'video',
    videoProvider: 'bunny_stream',
    videoStatus: 'ready',
    videoResolutions: [240, 360, 480, 720],
    width: 1280,
    height: 720,
    aspectRatio: 16 / 9,
    dominantColor: '#112233',
    thumbHash: null,
    sortOrder: 0,
  };

  it('resolvePosterStoragePath returns posterPath for videos and storagePath for images', () => {
    expect(resolvePosterStoragePath(baseVideo)).toBe('/albums/a1/v1-poster.jpg');
    expect(
      resolvePosterStoragePath({ mediaType: 'image', storagePath: '/albums/a1/p1.jpg', posterPath: null }),
    ).toBe('/albums/a1/p1.jpg');
  });

  it('selectVideoResolution picks 480/360 for album tier and largest <= 1080 for print tier', () => {
    expect(selectVideoResolution([240, 360, 480, 720], 'album')).toBe(480);
    expect(selectVideoResolution([240, 360, 720], 'album')).toBe(360);
    expect(selectVideoResolution([720, 1080], 'album')).toBe(720);
    expect(selectVideoResolution([240], 'album')).toBe(240);
    expect(selectVideoResolution([240, 360, 480, 720], 'print')).toBe(720);
    expect(selectVideoResolution([360, 720, 1080, 2160], 'print')).toBe(1080);
    expect(selectVideoResolution([], 'album')).toBeNull();
    expect(selectVideoResolution(undefined, 'print')).toBeNull();
  });

  it('buildVideoUrl builds Bunny Stream MP4 fallback URLs, local raw URLs, and nulls when unready', () => {
    expect(buildVideoUrl('/photos/api/local-uploads', 'https://vz-1.b-cdn.net/', baseVideo, 'album')).toBe(
      'https://vz-1.b-cdn.net/guid-123/play_480p.mp4',
    );
    expect(buildVideoUrl('/photos/api/local-uploads', 'https://vz-1.b-cdn.net', baseVideo, 'print')).toBe(
      'https://vz-1.b-cdn.net/guid-123/play_720p.mp4',
    );
    expect(
      buildVideoUrl('/photos/api/local-uploads', null, {
        ...baseVideo,
        videoProvider: 'local',
        storagePath: '/albums/a1/v1.mp4',
        videoResolutions: undefined,
      }, 'print'),
    ).toBe('/photos/api/local-uploads/albums/a1/v1.mp4');
    expect(
      buildVideoUrl('/photos/api/local-uploads', 'https://vz-1.b-cdn.net', {
        ...baseVideo,
        videoStatus: 'processing',
      }, 'album'),
    ).toBeNull();
    expect(
      buildVideoUrl('/photos/api/local-uploads', 'https://vz-1.b-cdn.net', {
        ...baseVideo,
        mediaType: 'image',
      }, 'album'),
    ).toBeNull();
    expect(buildVideoUrl('/photos/api/local-uploads', null, baseVideo, 'album')).toBeNull();
  });
});
