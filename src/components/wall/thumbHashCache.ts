/**
 * Bounded client-side ThumbHash decode cache (zero network requests).
 *
 * `GET /api/wall` already ships each photo's base64 `thumbHash`. Rendering its
 * decoded 32px placeholder as a data URL or a tiny canvas is synchronous and
 * pure CPU, so we keep one 512-entry LRU shared by both representations and
 * never let malformed inputs throw into the render path.
 */

import { thumbHashToDataURL, thumbHashToRGBA } from 'thumbhash';

export const MAX_ENTRIES = 512;
export const THUMB_HASH_CACHE_MAX_ENTRIES = MAX_ENTRIES;

interface ThumbHashCacheEntry {
  bytes: Uint8Array;
  dataUrlComputed: boolean;
  dataUrl: string | null;
  canvasComputed: boolean;
  canvas: HTMLCanvasElement | null;
}

let cache = new Map<string, ThumbHashCacheEntry>();

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    table[BASE64_ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

/** Strict base64 decode that returns null for empty or malformed input. */
function decodeBase64(value: string): Uint8Array | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null;
  if (trimmed.length % 4 === 1) return null;

  let padding = 0;
  if (trimmed.endsWith('==')) padding = 2;
  else if (trimmed.endsWith('=')) padding = 1;
  const body = padding > 0 ? trimmed.slice(0, -padding) : trimmed;
  if (body.length === 0) return null;
  if (padding > 0 && trimmed.length % 4 !== 0) return null;
  if (body.length % 4 === 1) return null;

  const byteLength = Math.floor((body.length * 6) / 8);
  const out = new Uint8Array(byteLength);
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (let index = 0; index < body.length; index += 1) {
    const code = body.charCodeAt(index);
    const valueIndex = code < 128 ? BASE64_LOOKUP[code] : -1;
    if (valueIndex < 0) return null;
    buffer = (buffer << 6) | valueIndex;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[offset] = (buffer >> bits) & 0xff;
      offset += 1;
    }
  }
  return out;
}

function getEntry(thumbHash: string | null | undefined): ThumbHashCacheEntry | null {
  if (typeof thumbHash !== 'string') return null;
  const key = thumbHash.trim();
  if (key.length === 0) return null;

  const existing = cache.get(key);
  if (existing) {
    // True LRU: refresh recency on every hit.
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }

  const bytes = decodeBase64(key);
  if (!bytes || bytes.length < 5) return null;

  const entry: ThumbHashCacheEntry = {
    bytes,
    dataUrlComputed: false,
    dataUrl: null,
    canvasComputed: false,
    canvas: null,
  };
  cache.set(key, entry);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return entry;
}

/** Decode a base64 ThumbHash to a PNG data URL, memoized in the LRU. */
export function decodeThumbHashDataUrl(
  thumbHash: string | null | undefined,
): string | null {
  const entry = getEntry(thumbHash);
  if (!entry) return null;
  if (!entry.dataUrlComputed) {
    entry.dataUrlComputed = true;
    try {
      const result = thumbHashToDataURL(entry.bytes);
      entry.dataUrl = typeof result === 'string' ? result : null;
    } catch {
      entry.dataUrl = null;
    }
  }
  return entry.dataUrl;
}

/** Decode a base64 ThumbHash to a small cached `<canvas>` (client only). */
export function decodeThumbHashCanvas(
  thumbHash: string | null | undefined,
): HTMLCanvasElement | null {
  const entry = getEntry(thumbHash);
  if (!entry) return null;
  if (entry.canvasComputed) return entry.canvas;
  entry.canvasComputed = true;
  entry.canvas = null;

  if (typeof document === 'undefined') return null;
  try {
    const decoded = thumbHashToRGBA(entry.bytes);
    const canvas = document.createElement('canvas');
    canvas.width = decoded.w;
    canvas.height = decoded.h;
    entry.canvas = canvas;

    try {
      const context = canvas.getContext('2d');
      if (context) {
        const pixels = new Uint8ClampedArray(decoded.rgba);
        let imageData: ImageData | null = null;
        if (typeof context.createImageData === 'function') {
          imageData = context.createImageData(decoded.w, decoded.h);
          imageData.data.set(pixels);
        } else if (typeof ImageData !== 'undefined') {
          imageData = new ImageData(pixels, decoded.w, decoded.h);
        }
        if (imageData && typeof context.putImageData === 'function') {
          context.putImageData(imageData, 0, 0);
        }
      }
    } catch {
      // A headless canvas without 2D support still keeps its dimensions; the
      // caller may draw the blank canvas without the decode throwing.
    }
  } catch {
    entry.canvas = null;
  }
  return entry.canvas;
}

/** Test seam: drop every cached ThumbHash decode. */
export function __resetThumbHashCache(): void {
  cache = new Map();
}

/** Test seam: current LRU key order, oldest first. */
export function __thumbHashCacheKeys(): string[] {
  return [...cache.keys()];
}

/** Test seam: number of cached entries. */
export function __thumbHashCacheSize(): number {
  return cache.size;
}
