import { createHash } from 'node:crypto';

import { revalidateTag } from 'next/cache';

import {
  countActivePhotos,
  getAlbum,
  getNextPhotoSortOrder,
  getPhoto,
  insertPhoto,
  toAdminPhotoDto,
} from '@/db/repository';
import { guardAdminMutation, jsonResponse } from '@/lib/auth';
import { MAX_PHOTOS_PER_ALBUM } from '@/lib/layout/islandLayout';
import { getStorageAdapter, getVideoStorageMode } from '@/lib/storage';
import { ImageValidationError, MAX_UPLOAD_BYTES, sanitizeImage } from '@/lib/upload/sanitizeImage';
import {
  MAX_LOCAL_VIDEO_BYTES,
  VideoValidationError,
  sanitizeVideo,
} from '@/lib/upload/sanitizeVideo';

type RouteContext = { params: Promise<{ id: string }> };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function optionalText(value: FormDataEntryValue | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function optionalPositiveNumber(value: FormDataEntryValue | null): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Local-mode video upload route (`STORAGE_DRIVER=local` without Bunny Stream).
 * Validates & losslessly sanitizes MP4/MOV/WebM bytes plus the poster JPEG,
 * writes both objects, and inserts an immediately `'ready'` video row.
 */
export async function POST(request: Request, context: RouteContext): Promise<Response> {
  const guard = await guardAdminMutation(request);
  if (guard) return guard;

  if (getVideoStorageMode() !== 'local') {
    return jsonResponse({ error: 'local_video_upload_disabled' }, 409);
  }

  const { id: albumId } = await context.params;
  const album = await getAlbum(albumId);
  if (!album) return jsonResponse({ error: 'not_found' }, 404);
  if (album.status === 'deleting') {
    return jsonResponse({ error: 'album_deleting' }, 409);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: 'invalid_multipart_body' }, 400);
  }

  const file = form.get('file');
  if (!(file instanceof Blob)) {
    return jsonResponse({ error: 'missing_file' }, 400);
  }

  const poster = form.get('poster');
  if (!(poster instanceof Blob)) {
    return jsonResponse({ error: 'missing_poster' }, 400);
  }

  const photoId = form.get('photoId');
  if (typeof photoId !== 'string' || !UUID_PATTERN.test(photoId)) {
    return jsonResponse({ error: 'invalid_photo_id' }, 400);
  }

  const rawVideoBytes = new Uint8Array(await file.arrayBuffer());
  if (rawVideoBytes.byteLength > MAX_LOCAL_VIDEO_BYTES) {
    return jsonResponse({ error: 'payload_too_large' }, 413);
  }
  const contentHash = createHash('sha256').update(rawVideoBytes).digest('hex');

  const existing = await getPhoto(photoId);
  if (existing) {
    if (existing.albumId !== albumId || existing.contentHash !== contentHash) {
      return jsonResponse({ error: 'photo_id_conflict' }, 409);
    }
    return jsonResponse(toAdminPhotoDto(existing));
  }

  const posterRawBytes = new Uint8Array(await poster.arrayBuffer());
  if (posterRawBytes.byteLength > MAX_UPLOAD_BYTES) {
    return jsonResponse({ error: 'payload_too_large' }, 413);
  }

  let sanitizedVideo;
  try {
    sanitizedVideo = sanitizeVideo(rawVideoBytes);
  } catch (error) {
    if (error instanceof VideoValidationError) {
      return jsonResponse({ error: 'invalid_video', message: error.message }, error.status);
    }
    throw error;
  }

  let sanitizedPoster;
  try {
    sanitizedPoster = sanitizeImage(posterRawBytes);
  } catch (error) {
    if (error instanceof ImageValidationError) {
      return jsonResponse({ error: 'invalid_poster', message: error.message }, error.status);
    }
    throw error;
  }

  const activeCount = await countActivePhotos(albumId);
  if (activeCount >= MAX_PHOTOS_PER_ALBUM) {
    return jsonResponse(
      { error: 'album_photo_limit', limit: MAX_PHOTOS_PER_ALBUM, uploadedCount: activeCount },
      409,
    );
  }

  const storage = getStorageAdapter();
  const storagePath = `/albums/${albumId}/${photoId}.${sanitizedVideo.extension}`;
  const posterPath = `/albums/${albumId}/${photoId}-poster.${sanitizedPoster.extension}`;

  try {
    await storage.putObject(storagePath, sanitizedVideo.bytes, sanitizedVideo.contentType);
    await storage.putObject(posterPath, sanitizedPoster.bytes, sanitizedPoster.contentType);
  } catch {
    await Promise.allSettled([
      storage.deleteObject(storagePath),
      storage.deleteObject(posterPath),
    ]);
    return jsonResponse({ error: 'storage_write_failed' }, 502);
  }

  const currentAlbum = await getAlbum(albumId);
  if (!currentAlbum || currentAlbum.status === 'deleting') {
    await Promise.allSettled([
      storage.deleteObject(storagePath),
      storage.deleteObject(posterPath),
    ]);
    return jsonResponse({ error: 'album_deleting' }, 409);
  }

  const width =
    sanitizedVideo.width > 0
      ? sanitizedVideo.width
      : Math.round(optionalPositiveNumber(form.get('width')) ?? sanitizedPoster.width);
  const height =
    sanitizedVideo.height > 0
      ? sanitizedVideo.height
      : Math.round(optionalPositiveNumber(form.get('height')) ?? sanitizedPoster.height);
  const aspectRatio = Math.round((width / Math.max(1, height)) * 1e6) / 1e6;
  const durationSec =
    sanitizedVideo.durationSec ?? optionalPositiveNumber(form.get('durationSec'));

  const sortOrderValue = form.get('sortOrder');
  const parsedSortOrder =
    typeof sortOrderValue === 'string' && Number.isFinite(Number(sortOrderValue))
      ? Math.max(0, Math.trunc(Number(sortOrderValue)))
      : null;
  const sortOrder = parsedSortOrder ?? (await getNextPhotoSortOrder(albumId));

  let created;
  try {
    created = await insertPhoto({
      id: photoId,
      albumId,
      storagePath,
      posterPath,
      contentHash,
      filename: typeof File !== 'undefined' && file instanceof File ? file.name : null,
      width,
      height,
      aspectRatio,
      dominantColor: optionalText(form.get('dominantColor')),
      thumbHash: optionalText(form.get('thumbHash')),
      sortOrder,
      mediaType: 'video',
      videoProvider: 'local',
      videoProviderId: null,
      videoStatus: 'ready',
      videoResolutions: null,
      durationSec,
    });
  } catch {
    const winner = await getPhoto(photoId);
    if (winner && winner.albumId === albumId && winner.contentHash === contentHash) {
      return jsonResponse(toAdminPhotoDto(winner));
    }
    await Promise.allSettled([
      storage.deleteObject(storagePath),
      storage.deleteObject(posterPath),
    ]);
    return jsonResponse({ error: 'database_write_failed' }, 500);
  }

  revalidateTag('wall', { expire: 0 });
  return jsonResponse(toAdminPhotoDto(created), 201);
}
