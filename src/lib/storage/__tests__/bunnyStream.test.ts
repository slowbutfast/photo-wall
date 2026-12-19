import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  BunnyStreamClient,
  isBunnyStreamConfigured,
  parseAvailableResolutions,
  signTusUpload,
} from '@/lib/storage/bunnyStream';

describe('isBunnyStreamConfigured', () => {
  it('returns true only when all three required env vars are non-empty', () => {
    expect(
      isBunnyStreamConfigured({
        BUNNY_STREAM_LIBRARY_ID: '12345',
        BUNNY_STREAM_API_KEY: 'stream-secret',
        BUNNY_STREAM_CDN_HOST: 'https://vz-abc.b-cdn.net',
      }),
    ).toBe(true);

    expect(
      isBunnyStreamConfigured({
        BUNNY_STREAM_LIBRARY_ID: '12345',
        BUNNY_STREAM_API_KEY: '',
        BUNNY_STREAM_CDN_HOST: 'https://vz-abc.b-cdn.net',
      }),
    ).toBe(false);

    expect(
      isBunnyStreamConfigured({
        BUNNY_STREAM_LIBRARY_ID: '12345',
        BUNNY_STREAM_API_KEY: 'stream-secret',
      }),
    ).toBe(false);
  });
});

describe('signTusUpload', () => {
  it('matches Bunny Stream lowercase hex SHA-256 contract', () => {
    const signature = signTusUpload({
      libraryId: '123',
      apiKey: 'secret',
      videoId: 'guid-1',
      expiresAtSec: 1700000000,
    });
    const expected = createHash('sha256')
      .update('123secret1700000000guid-1')
      .digest('hex');
    expect(signature).toBe(expected);
  });
});

describe('parseAvailableResolutions', () => {
  it('normalizes comma-separated strings and arrays into ascending unique integers', () => {
    expect(parseAvailableResolutions('1080p,360p,720p,480p,360p')).toEqual([360, 480, 720, 1080]);
    expect(parseAvailableResolutions(['720p', '240p', 'invalid', '480'])).toEqual([240, 480, 720]);
    expect(parseAvailableResolutions('')).toEqual([]);
    expect(parseAvailableResolutions(null)).toEqual([]);
    expect(parseAvailableResolutions(undefined)).toEqual([]);
  });
});

describe('BunnyStreamClient', () => {
  it('creates a video placeholder with AccessKey header and returns its guid', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ guid: 'video-guid-42' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const client = new BunnyStreamClient({
      libraryId: '9876',
      apiKey: 'api-key-secret',
      fetchImpl,
    });

    const created = await client.createVideo('sunset.mp4');
    expect(created).toEqual({ guid: 'video-guid-42' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('https://video.bunnycdn.com/library/9876/videos');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('AccessKey')).toBe('api-key-secret');
    expect(JSON.parse(String(init?.body))).toEqual({ title: 'sunset.mp4' });
  });

  it('fetches video status and parses dimensions, duration, encodeProgress, and resolutions', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          guid: 'video-guid-42',
          status: 4,
          width: 1920,
          height: 1080,
          length: 6.4,
          encodeProgress: 100,
          availableResolutions: '360p,480p,720p,1080p',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const client = new BunnyStreamClient({
      libraryId: '9876',
      apiKey: 'api-key-secret',
      fetchImpl,
    });

    const info = await client.getVideo('video-guid-42');
    expect(info).toEqual({
      guid: 'video-guid-42',
      status: 4,
      width: 1920,
      height: 1080,
      length: 6.4,
      encodeProgress: 100,
      availableResolutions: [360, 480, 720, 1080],
    });
  });

  it('treats 404 on deleteVideo as idempotent success and throws on 500', async () => {
    const fetch404 = vi.fn(async () => new Response(null, { status: 404 }));
    const okClient = new BunnyStreamClient({ libraryId: '1', apiKey: 'k', fetchImpl: fetch404 });
    await expect(okClient.deleteVideo('gone-guid')).resolves.toBeUndefined();

    const fetch500 = vi.fn(async () => new Response('err', { status: 500 }));
    const badClient = new BunnyStreamClient({ libraryId: '1', apiKey: 'k', fetchImpl: fetch500 });
    await expect(badClient.deleteVideo('bad-guid')).rejects.toThrow(/500/);
  });
});
