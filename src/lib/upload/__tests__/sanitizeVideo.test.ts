import { describe, expect, it } from 'vitest';

import {
  MAX_LOCAL_VIDEO_BYTES,
  VideoValidationError,
  sanitizeVideo,
} from '@/lib/upload/sanitizeVideo';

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
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function box(type: string, payload: Uint8Array): Uint8Array {
  return concat([u32be(8 + payload.length), ascii(type), payload]);
}

function buildMvhd(durationSec: number, timescale = 1000): Uint8Array {
  // version 0: 100 bytes payload
  const payload = new Uint8Array(100);
  const view = new DataView(payload.buffer);
  view.setUint8(0, 0); // version
  view.setUint32(4, 3_842_000_000, false); // creation_time
  view.setUint32(8, 3_842_000_000, false); // modification_time
  view.setUint32(12, timescale, false);
  view.setUint32(16, Math.round(durationSec * timescale), false);
  return box('mvhd', payload);
}

function buildTkhd(width: number, height: number, rotate90 = false): Uint8Array {
  // version 0: 84 bytes payload (total 92)
  const payload = new Uint8Array(84);
  const view = new DataView(payload.buffer);
  view.setUint8(0, 0); // version
  // 3x3 matrix starts at payload byte 40 (fixed 16.16)
  if (rotate90) {
    // 90 deg rotation: a=0, b=1.0, u=0, c=-1.0, d=0, v=0, x=0, y=0, w=1.0
    view.setInt32(40, 0, false);
    view.setInt32(44, 0x00010000, false);
    view.setInt32(52, -0x00010000, false);
    view.setInt32(56, 0, false);
    view.setInt32(72, 0x40000000, false);
  } else {
    // Identity: a=1, d=1, w=1
    view.setInt32(40, 0x00010000, false);
    view.setInt32(56, 0x00010000, false);
    view.setInt32(72, 0x40000000, false);
  }
  view.setUint32(76, width << 16, false);
  view.setUint32(80, height << 16, false);
  return box('tkhd', payload);
}

function buildMp4Fixture(options: {
  brand?: string;
  width?: number;
  height?: number;
  rotate90?: boolean;
  durationSec?: number;
  gpsString?: string;
}): Uint8Array {
  const brand = options.brand ?? 'mp42';
  const ftyp = box('ftyp', concat([ascii(brand), u32be(0), ascii('isom'), ascii('mp42')]));
  const mvhd = buildMvhd(options.durationSec ?? 6.5);
  const tkhd = buildTkhd(options.width ?? 1920, options.height ?? 1080, options.rotate90 ?? false);
  const trak = box('trak', tkhd);
  const moovChildren = [mvhd, trak];
  if (options.gpsString) {
    const gpsPayload = ascii(options.gpsString);
    moovChildren.push(box('udta', box('meta', gpsPayload)));
  }
  const moov = box('moov', concat(moovChildren));
  const mdat = box('mdat', new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]));
  return concat([ftyp, moov, mdat]);
}

function buildWebmFixture(): Uint8Array {
  // Minimal EBML header with DocType 'webm' + Segment marker
  const docType = concat([new Uint8Array([0x42, 0x82, 0x84]), ascii('webm')]);
  const ebmlHeader = concat([
    new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80 + docType.length]),
    docType,
  ]);
  // Minimal Video Track info: PixelWidth (0xB0) = 640 (0x0280), PixelHeight (0xBA) = 360 (0x0168)
  const video = new Uint8Array([
    0xb0, 0x82, 0x02, 0x80,
    0xba, 0x82, 0x01, 0x68,
  ]);
  return concat([ebmlHeader, video]);
}

describe('sanitizeVideo', () => {
  it('sanitizes MP4 udta/meta GPS metadata to free+zeroes losslessly and swaps rotated tkhd dimensions', () => {
    const gps = '+40.7128-074.0060/';
    const raw = buildMp4Fixture({
      width: 1920,
      height: 1080,
      rotate90: true,
      durationSec: 6.5,
      gpsString: gps,
    });

    const sanitized = sanitizeVideo(raw);
    expect(sanitized.contentType).toBe('video/mp4');
    expect(sanitized.extension).toBe('mp4');
    expect(sanitized.bytes.byteLength).toBe(raw.byteLength);
    expect(sanitized.width).toBe(1080);
    expect(sanitized.height).toBe(1920);
    expect(sanitized.aspectRatio).toBeCloseTo(1080 / 1920, 6);
    expect(sanitized.durationSec).toBeCloseTo(6.5, 2);

    const text = Buffer.from(sanitized.bytes).toString('latin1');
    expect(text).not.toContain(gps);
    expect(text).not.toContain('udta');
    expect(text).not.toContain('meta');
    expect(text).toContain('free');
    // mdat tail preserved at exact byte offset
    const mdatIndex = Buffer.from(raw).indexOf('mdat');
    expect(Buffer.from(sanitized.bytes).indexOf('mdat')).toBe(mdatIndex);
  });

  it('accepts QuickTime MOV and WebM containers', () => {
    const mov = sanitizeVideo(buildMp4Fixture({ brand: 'qt  ', width: 1280, height: 720, durationSec: 3.2 }));
    expect(mov.contentType).toBe('video/quicktime');
    expect(mov.extension).toBe('mov');
    expect(mov.width).toBe(1280);
    expect(mov.height).toBe(720);

    const webm = sanitizeVideo(buildWebmFixture());
    expect(webm.contentType).toBe('video/webm');
    expect(webm.extension).toBe('webm');
    expect(webm.width).toBe(640);
    expect(webm.height).toBe(360);
  });

  it('rejects AVIF, JPEG, non-video bytes with 415 and oversized files with 413', () => {
    const avif = box('ftyp', concat([ascii('avif'), u32be(0), ascii('mif1')]));
    expect(() => sanitizeVideo(avif)).toThrowError(VideoValidationError);
    try {
      sanitizeVideo(avif);
    } catch (error) {
      expect((error as VideoValidationError).status).toBe(415);
    }

    // AVIF/HEIC listing isom/iso2 as compatible brands must still be rejected.
    const avifWithIsom = box('ftyp', concat([ascii('avif'), u32be(0), ascii('mif1'), ascii('isom')]));
    try {
      sanitizeVideo(avifWithIsom);
      expect.unreachable('should reject AVIF with compatible isom brand');
    } catch (error) {
      expect((error as VideoValidationError).status).toBe(415);
    }

    const heicWithIso2 = box('ftyp', concat([ascii('heic'), u32be(0), ascii('mif1'), ascii('iso2')]));
    try {
      sanitizeVideo(heicWithIso2);
      expect.unreachable('should reject HEIC with compatible iso2 brand');
    } catch (error) {
      expect((error as VideoValidationError).status).toBe(415);
    }

    try {
      sanitizeVideo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
      expect.unreachable('should reject JPEG');
    } catch (error) {
      expect((error as VideoValidationError).status).toBe(415);
    }

    try {
      sanitizeVideo(ascii('hello world not a video'));
      expect.unreachable('should reject text');
    } catch (error) {
      expect((error as VideoValidationError).status).toBe(415);
    }

    const huge = new Uint8Array(MAX_LOCAL_VIDEO_BYTES + 1);
    try {
      sanitizeVideo(huge);
      expect.unreachable('should reject > 100MB');
    } catch (error) {
      expect((error as VideoValidationError).status).toBe(413);
    }
  });
});
