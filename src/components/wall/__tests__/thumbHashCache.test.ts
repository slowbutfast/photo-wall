// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rgbaToThumbHash, thumbHashToDataURL } from 'thumbhash';

import {
  MAX_ENTRIES,
  __resetThumbHashCache,
  __thumbHashCacheKeys,
  __thumbHashCacheSize,
  decodeThumbHashCanvas,
  decodeThumbHashDataUrl,
} from '../thumbHashCache';

function makeThumbHash(seed: number): string {
  const width = 4;
  const height = 4;
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    rgba[index * 4] = (seed * 37 + index * 13) & 0xff;
    rgba[index * 4 + 1] = (seed * 53 + index * 29) & 0xff;
    rgba[index * 4 + 2] = (seed * 71 + index * 41) & 0xff;
    rgba[index * 4 + 3] = 255;
  }
  return Buffer.from(rgbaToThumbHash(width, height, rgba)).toString('base64');
}

function makeDistinctThumbHash(seed: number): string {
  const bytes = new Uint8Array(25);
  bytes[0] = seed & 0xff;
  bytes[1] = (seed >> 8) & 0xff;
  bytes[2] = (seed * 7 + 1) & 0xff;
  for (let index = 3; index < bytes.length; index += 1) {
    bytes[index] = (seed * 13 + index * 29) & 0xff;
  }
  return Buffer.from(bytes).toString('base64');
}

beforeEach(() => {
  __resetThumbHashCache();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    function (this: HTMLCanvasElement) {
      return {
        createImageData: (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height,
        }),
        putImageData: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    } as never,
  );
});

afterEach(() => {
  __resetThumbHashCache();
  vi.restoreAllMocks();
});

describe('decodeThumbHashDataUrl', () => {
  it('decodes a base64 thumbhash to the thumbhash PNG data URL', () => {
    const hash = makeThumbHash(1);
    const expected = thumbHashToDataURL(new Uint8Array(Buffer.from(hash, 'base64')));
    const decoded = decodeThumbHashDataUrl(hash);

    expect(decoded).toBe(expected);
    expect(decoded?.startsWith('data:image/png;base64,')).toBe(true);
    // Cached hit returns the exact same string and keeps one entry.
    expect(decodeThumbHashDataUrl(hash)).toBe(decoded);
    expect(__thumbHashCacheSize()).toBe(1);
  });

  it('returns null without throwing for empty, null, undefined and malformed input', () => {
    for (const bad of [
      '',
      '   ',
      null,
      undefined,
      'not base64!!!',
      'AAAA',
      '%%%',
      '@@@@',
    ]) {
      expect(() => decodeThumbHashDataUrl(bad)).not.toThrow();
      expect(decodeThumbHashDataUrl(bad)).toBeNull();
    }
    expect(__thumbHashCacheSize()).toBe(0);
  });
});

describe('decodeThumbHashCanvas', () => {
  it('returns a cached canvas sized to the decoded thumbhash', () => {
    const hash = makeThumbHash(2);
    const first = decodeThumbHashCanvas(hash);
    expect(first).toBeInstanceOf(HTMLCanvasElement);
    expect(first?.width).toBeGreaterThanOrEqual(3);
    expect(first?.height).toBeGreaterThanOrEqual(3);
    expect(decodeThumbHashCanvas(hash)).toBe(first);
  });

  it('returns null without throwing for malformed input', () => {
    for (const bad of ['', null, undefined, '!!!not-base64!!!', 'AAAA']) {
      expect(() => decodeThumbHashCanvas(bad)).not.toThrow();
      expect(decodeThumbHashCanvas(bad)).toBeNull();
    }
  });
});

describe('bounded 512-entry LRU', () => {
  it('evicts the least-recently-used entry after 512 distinct hashes', () => {
    expect(MAX_ENTRIES).toBe(512);
    const hashes = Array.from({ length: 513 }, (_, index) => makeDistinctThumbHash(index + 10));

    for (let index = 0; index < 512; index += 1) {
      expect(decodeThumbHashDataUrl(hashes[index])).not.toBeNull();
    }
    expect(__thumbHashCacheSize()).toBe(512);

    // Touch entry 0 so entry 1 becomes the oldest.
    expect(decodeThumbHashDataUrl(hashes[0])).not.toBeNull();
    expect(__thumbHashCacheKeys()[511]).toBe(hashes[0]);

    expect(decodeThumbHashDataUrl(hashes[512])).not.toBeNull();
    expect(__thumbHashCacheSize()).toBe(512);
    expect(__thumbHashCacheKeys()).not.toContain(hashes[1]);
    expect(__thumbHashCacheKeys()).toContain(hashes[0]);
    expect(__thumbHashCacheKeys()).toContain(hashes[512]);
  });
});
