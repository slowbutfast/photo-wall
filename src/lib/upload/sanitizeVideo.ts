/**
 * Pure TypeScript video validation & lossless privacy metadata sanitization
 * for local-mode uploads (`STORAGE_DRIVER=local`).
 *
 * - Accepts MP4 / M4V / MOV (ISO BMFF) and WebM (EBML/Matroska).
 * - Rejects AVIF/HEIC and non-video containers with `415`, oversize with `413`.
 * - Losslessly wipes ISO BMFF `udta` and `meta` boxes by overwriting their
 *   4-byte box type with `'free'` and zeroing their payload bytes in-place so
 *   `stco`/`co64` chunk offsets remain untouched (no ffmpeg binary required).
 * - Extracts authoritative dimensions (applying `tkhd` 90°/270° rotation swap)
 *   and duration from `moov -> mvhd` / `trak -> tkhd` (or WebM PixelWidth/Height).
 */

export const MAX_LOCAL_VIDEO_BYTES = 100 * 1024 * 1024;
export const MAX_VIDEO_DIMENSION = 16_384;

export type SupportedVideoContentType = 'video/mp4' | 'video/quicktime' | 'video/webm';
export type SupportedVideoExtension = 'mp4' | 'mov' | 'webm' | 'm4v';

export type VideoValidationStatus = 413 | 415 | 422;

export class VideoValidationError extends Error {
  readonly status: VideoValidationStatus;

  constructor(status: VideoValidationStatus, message: string) {
    super(message);
    this.name = 'VideoValidationError';
    this.status = status;
  }
}

export interface SanitizedVideo {
  bytes: Uint8Array;
  contentType: SupportedVideoContentType;
  extension: SupportedVideoExtension;
  width: number;
  height: number;
  aspectRatio: number;
  durationSec: number | null;
}

const MP4_VIDEO_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'hvc1',
  'hev1',
  'mp71',
  'M4V ',
  'M4VH',
  'M4VP',
  'qt  ',
]);

const REJECTED_IMAGE_BRANDS = new Set(['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);

const METADATA_BOX_TYPES = new Set(['udta', 'meta']);
const CONTAINER_BOX_TYPES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > bytes.length) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function readI32BE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  );
}

function readU64BE(bytes: Uint8Array, offset: number): number {
  const high = readU32BE(bytes, offset);
  const low = readU32BE(bytes, offset + 4);
  return high * 0x100000000 + low;
}

interface IsoBoxHeader {
  type: string;
  start: number;
  payloadStart: number;
  end: number;
}

function readBoxHeader(bytes: Uint8Array, offset: number, limit: number): IsoBoxHeader | null {
  if (offset + 8 > limit) return null;
  const size32 = readU32BE(bytes, offset);
  const type = asciiAt(bytes, offset + 4, 4);
  if (size32 === 1) {
    if (offset + 16 > limit) return null;
    const size64 = readU64BE(bytes, offset + 8);
    if (!Number.isSafeInteger(size64) || size64 < 16 || offset + size64 > limit) return null;
    return { type, start: offset, payloadStart: offset + 16, end: offset + size64 };
  }
  if (size32 === 0) {
    return { type, start: offset, payloadStart: offset + 8, end: limit };
  }
  if (size32 < 8 || offset + size32 > limit) return null;
  return { type, start: offset, payloadStart: offset + 8, end: offset + size32 };
}

function assertSupportedVideo(): never {
  throw new VideoValidationError(
    415,
    'Unsupported media type: only MP4, MOV, M4V, and WebM videos are accepted',
  );
}

function aspectRatioOf(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 1;
  return Math.round((width / height) * 1e6) / 1e6;
}

function detectIsoBrand(bytes: Uint8Array): { contentType: SupportedVideoContentType; extension: SupportedVideoExtension } | null {
  const ftyp = readBoxHeader(bytes, 0, bytes.length);
  if (!ftyp || ftyp.type !== 'ftyp' || ftyp.end - ftyp.payloadStart < 8) return null;

  const majorBrand = asciiAt(bytes, ftyp.payloadStart, 4);
  const compatible: string[] = [];
  for (let offset = ftyp.payloadStart + 8; offset + 4 <= ftyp.end; offset += 4) {
    compatible.push(asciiAt(bytes, offset, 4));
  }
  const allBrands = [majorBrand, ...compatible];

  // Reject pure AVIF/HEIC image containers immediately.
  if (REJECTED_IMAGE_BRANDS.has(majorBrand) && !compatible.some((b) => MP4_VIDEO_BRANDS.has(b))) {
    return null;
  }
  if (!allBrands.some((brand) => MP4_VIDEO_BRANDS.has(brand))) {
    return null;
  }

  if (majorBrand === 'qt  ') {
    return { contentType: 'video/quicktime', extension: 'mov' };
  }
  if (majorBrand.startsWith('M4V')) {
    return { contentType: 'video/mp4', extension: 'm4v' };
  }
  return { contentType: 'video/mp4', extension: 'mp4' };
}

function isRotated90Or270(a: number, b: number, c: number, d: number): boolean {
  // In a 2D rotation matrix (fixed 16.16): identity/180 has |a|,|d| > 0 and b=c=0;
  // 90°/270° has a=d=0 and |b|,|c| > 0.
  return Math.abs(a) < 0x1000 && Math.abs(d) < 0x1000 && Math.abs(b) > 0x1000 && Math.abs(c) > 0x1000;
}

function parseMvhdDuration(bytes: Uint8Array, start: number, end: number): number | null {
  if (start + 4 > end) return null;
  const version = bytes[start];
  if (version === 1) {
    if (start + 32 > end) return null;
    const timescale = readU32BE(bytes, start + 20);
    const duration = readU64BE(bytes, start + 24);
    if (timescale === 0 || !Number.isFinite(duration) || duration <= 0) return null;
    return Math.round((duration / timescale) * 1000) / 1000;
  }
  if (start + 20 > end) return null;
  const timescale = readU32BE(bytes, start + 12);
  const duration = readU32BE(bytes, start + 16);
  if (timescale === 0 || duration <= 0) return null;
  return Math.round((duration / timescale) * 1000) / 1000;
}

function parseTkhdDimensions(bytes: Uint8Array, start: number, end: number): [number, number] | null {
  if (start + 4 > end) return null;
  const version = bytes[start];
  const matrixOffset = version === 1 ? start + 52 : start + 40;
  const widthOffset = version === 1 ? start + 88 : start + 76;
  if (widthOffset + 8 > end) return null;

  const a = readI32BE(bytes, matrixOffset);
  const b = readI32BE(bytes, matrixOffset + 4);
  const c = readI32BE(bytes, matrixOffset + 12);
  const d = readI32BE(bytes, matrixOffset + 16);

  const rawWidth = Math.round(readU32BE(bytes, widthOffset) / 65536);
  const rawHeight = Math.round(readU32BE(bytes, widthOffset + 4) / 65536);
  if (rawWidth <= 0 || rawHeight <= 0) return null;

  return isRotated90Or270(a, b, c, d) ? [rawHeight, rawWidth] : [rawWidth, rawHeight];
}

function sanitizeIsoBmff(input: Uint8Array): SanitizedVideo {
  const detected = detectIsoBrand(input);
  if (!detected) assertSupportedVideo();

  // Work on a copy so caller buffers are never mutated.
  const out = new Uint8Array(input);
  let width = 0;
  let height = 0;
  let durationSec: number | null = null;

  const walk = (start: number, end: number) => {
    let offset = start;
    while (offset + 8 <= end) {
      const box = readBoxHeader(out, offset, end);
      if (!box) break;

      if (METADATA_BOX_TYPES.has(box.type)) {
        // Overwrite box type with 'free' and zero payload in-place so chunk offsets stay valid.
        out[box.start + 4] = 0x66; // f
        out[box.start + 5] = 0x72; // r
        out[box.start + 6] = 0x65; // e
        out[box.start + 7] = 0x65; // e
        out.fill(0, box.payloadStart, box.end);
      } else if (box.type === 'mvhd') {
        const parsed = parseMvhdDuration(out, box.payloadStart, box.end);
        if (parsed !== null) durationSec = parsed;
      } else if (box.type === 'tkhd') {
        const dims = parseTkhdDimensions(out, box.payloadStart, box.end);
        if (dims && dims[0] * dims[1] > width * height) {
          [width, height] = dims;
        }
      } else if (CONTAINER_BOX_TYPES.has(box.type)) {
        walk(box.payloadStart, box.end);
      }

      offset = box.end;
    }
  };

  walk(0, out.length);

  if (width > MAX_VIDEO_DIMENSION || height > MAX_VIDEO_DIMENSION) {
    throw new VideoValidationError(
      422,
      `Video dimensions ${width}x${height} exceed the supported pixel limits`,
    );
  }

  return {
    bytes: out,
    contentType: detected.contentType,
    extension: detected.extension,
    width,
    height,
    aspectRatio: aspectRatioOf(width, height),
    durationSec,
  };
}

function hasEbmlSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

function readEbmlVint(bytes: Uint8Array, offset: number): { value: number; length: number } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > bytes.length) return null;
  let value = first & (mask - 1);
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[offset + i];
  }
  return { value, length };
}

function findWebmDocType(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 256);
  for (let i = 4; i + 6 < limit; i += 1) {
    if (bytes[i] === 0x42 && bytes[i + 1] === 0x82) {
      const size = readEbmlVint(bytes, i + 2);
      if (!size) continue;
      const start = i + 2 + size.length;
      if (start + size.value <= bytes.length) {
        return asciiAt(bytes, start, size.value).toLowerCase() === 'webm';
      }
    }
  }
  return false;
}

function findWebmUintElement(bytes: Uint8Array, idByte: number): number {
  const limit = Math.min(bytes.length, 64 * 1024);
  for (let i = 4; i + 3 < limit; i += 1) {
    if (bytes[i] !== idByte) continue;
    const size = readEbmlVint(bytes, i + 1);
    if (!size || size.value < 1 || size.value > 4) continue;
    const start = i + 1 + size.length;
    if (start + size.value > bytes.length) continue;
    let value = 0;
    for (let j = 0; j < size.value; j += 1) {
      value = value * 256 + bytes[start + j];
    }
    if (value > 0 && value <= MAX_VIDEO_DIMENSION) return value;
  }
  return 0;
}

function sanitizeWebm(input: Uint8Array): SanitizedVideo {
  if (!findWebmDocType(input)) assertSupportedVideo();
  const width = findWebmUintElement(input, 0xb0);
  const height = findWebmUintElement(input, 0xba);
  return {
    bytes: new Uint8Array(input),
    contentType: 'video/webm',
    extension: 'webm',
    width,
    height,
    aspectRatio: aspectRatioOf(width, height),
    durationSec: null,
  };
}

export function sanitizeVideo(input: Uint8Array): SanitizedVideo {
  const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length > MAX_LOCAL_VIDEO_BYTES) {
    throw new VideoValidationError(
      413,
      `Video exceeds the ${Math.floor(MAX_LOCAL_VIDEO_BYTES / (1024 * 1024))} MB upload limit`,
    );
  }
  if (bytes.length < 12) assertSupportedVideo();

  if (asciiAt(bytes, 4, 4) === 'ftyp') return sanitizeIsoBmff(bytes);
  if (hasEbmlSignature(bytes)) return sanitizeWebm(bytes);

  return assertSupportedVideo();
}
