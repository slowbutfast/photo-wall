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
import { withBase } from '@/lib/basePath';
import { MAX_PHOTOS_PER_ALBUM } from '@/lib/layout/islandLayout';
import { getBunnyStreamClient, getStorageAdapter, getVideoStorageMode } from '@/lib/storage';
import { BUNNY_STREAM_TUS_ENDPOINT, signTusUpload } from '@/lib/storage/bunnyStream';
import {
  ImageValidationError,
  MAX_UPLOAD_BYTES,
  sanitizeImage,
} from '@/lib/upload/sanitizeImage';

type RouteContext = { params: Promise<{ id: string }> };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const TUS_TTL_SEC = 60 * 60;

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

function buildTusCredentials(videoId: string): {
  endpoint: string;
  libraryId: string;
  videoId: string;
  authorizationSignature: string;
  authorizationExpire: number;
} | null {
  const libraryId = process.env.BUNNY_STREAM_LIBRARY_ID?.trim();
  const apiKey = process.env.BUNNY_STREAM_API_KEY?.trim();
  if (!libraryId || !apiKey) return null;
  const expiresAtSec = Math.floor(Date.now() / 1000) + TUS_TTL_SEC;
  return {
    endpoint: BUNNY_STREAM_TUS_ENDPOINT,
    libraryId,
    videoId,
    authorizationSignature: signTusUpload({
      libraryId,
      apiKey,
      videoId,
      expiresAtSec,
    }),
    authorizationExpire: expiresAtSec,
  };
}

/**
 * Lightweight Vercel-safe (`< 4.5 MB`) video upload initializer.
 *
 * - In `'bunny_stream'` mode: stores the sanitized poster JPEG, creates a
 *   Bunny Stream placeholder video, inserts the `'processing'` row, and
 *   returns short-lived signed TUS headers for direct browser upload.
 * - In `'local'` mode (when `STORAGE_DRIVER=local`): validates the album/cap
 *   and returns `{ mode: 'local', uploadUrl }`.
 * - When `STORAGE_DRIVER=bunny` without `BUNNY_STREAM_*`: returns `400`.
 */
export async function POST(request: Request, context: RouteContext): Promise<Response> {
  const guard = await guardAdminMutation(request);
  if (guard) return guard;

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

  const photoId = form.get('photoId');
  if (typeof photoId !== 'string' || !UUID_PATTERN.test(photoId)) {
    return jsonResponse({ error: 'invalid_photo_id' }, 400);
  }

  const contentHash = optionalText(form.get('contentHash'));
  if (!contentHash) {
    return jsonResponse({ error: 'missing_content_hash' }, 400);
  }

  const existing = await getPhoto(photoId);
  if (existing) {
    if (existing.albumId !== albumId || existing.contentHash !== contentHash) {
      return jsonResponse({ error: 'photo_id_conflict' }, 409);
    }
    if (
      existing.videoProvider === 'bunny_stream' &&
      existing.videoProviderId &&
      existing.videoStatus !== 'ready'
    ) {
      const tus = buildTusCredentials(existing.videoProviderId);
      if (!tus) {
        return jsonResponse(
          {
            error: 'video_storage_unconfigured',
            message: 'Bunny Stream credentials are incomplete.',
          },
          400,
        );
      }
      return jsonResponse({
        mode: 'bunny_stream',
        photo: toAdminPhotoDto(existing),
        tus,
      });
    }
    return jsonResponse({ mode: existing.videoProvider ?? 'local', photo: toAdminPhotoDto(existing) });
  }

  const activeCount = await countActivePhotos(albumId);
  if (activeCount >= MAX_PHOTOS_PER_ALBUM) {
    return jsonResponse(
      { error: 'album_photo_limit', limit: MAX_PHOTOS_PER_ALBUM, uploadedCount: activeCount },
      409,
    );
  }

  const videoMode = getVideoStorageMode();
  if (videoMode === 'local') {
    if ((process.env.STORAGE_DRIVER ?? 'local') === 'bunny') {
      return jsonResponse(
        {
          error: 'video_storage_unconfigured',
          message:
            'Video uploads on Bunny Storage require BUNNY_STREAM_LIBRARY_ID, BUNNY_STREAM_API_KEY, and BUNNY_STREAM_CDN_HOST.',
        },
        400,
      );
    }
    return jsonResponse({
      mode: 'local',
      uploadUrl: withBase(`/api/admin/albums/${encodeURIComponent(albumId)}/videos/local`),
    });
  }

  const poster = form.get('poster');
  if (!(poster instanceof Blob)) {
    return jsonResponse({ error: 'missing_poster' }, 400);
  }

  const posterRaw = new Uint8Array(await poster.arrayBuffer());
  if (posterRaw.byteLength > MAX_UPLOAD_BYTES) {
    return jsonResponse({ error: 'payload_too_large' }, 413);
  }

  let sanitizedPoster;
  try {
    sanitizedPoster = sanitizeImage(posterRaw);
  } catch (error) {
    if (error instanceof ImageValidationError) {
      return jsonResponse({ error: 'invalid_poster', message: error.message }, error.status);
    }
    throw error;
  }

  const bunnyStream = getBunnyStreamClient();
  const libraryId = process.env.BUNNY_STREAM_LIBRARY_ID?.trim();
  const apiKey = process.env.BUNNY_STREAM_API_KEY?.trim();
  if (!bunnyStream || !libraryId || !apiKey) {
    return jsonResponse(
      {
        error: 'video_storage_unconfigured',
        message: 'Bunny Stream credentials are incomplete.',
      },
      400,
    );
  }

  const filename = optionalText(form.get('filename')) ?? `${photoId}.mp4`;
  const storage = getStorageAdapter();
  const posterPath = `/albums/${albumId}/${photoId}-poster.${sanitizedPoster.extension}`;

  try {
    await storage.putObject(posterPath, sanitizedPoster.bytes, sanitizedPoster.contentType);
  } catch {
    return jsonResponse({ error: 'storage_write_failed' }, 502);
  }

  let videoGuid: string;
  try {
    const createdVideo = await bunnyStream.createVideo(filename);
    videoGuid = createdVideo.guid;
  } catch {
    await storage.deleteObject(posterPath).catch(() => undefined);
    return jsonResponse({ error: 'bunny_stream_create_failed' }, 502);
  }

  const currentAlbum = await getAlbum(albumId);
  if (!currentAlbum || currentAlbum.status === 'deleting') {
    await Promise.allSettled([
      storage.deleteObject(posterPath),
      bunnyStream.deleteVideo(videoGuid),
    ]);
    return jsonResponse({ error: 'album_deleting' }, 409);
  }

  const sortOrderValue = form.get('sortOrder');
  const parsedSortOrder =
    typeof sortOrderValue === 'string' && Number.isFinite(Number(sortOrderValue))
      ? Math.max(0, Math.trunc(Number(sortOrderValue)))
      : null;
  const sortOrder = parsedSortOrder ?? (await getNextPhotoSortOrder(albumId));

  const clientWidth = optionalPositiveNumber(form.get('width'));
  const clientHeight = optionalPositiveNumber(form.get('height'));
  const width = clientWidth ? Math.round(clientWidth) : sanitizedPoster.width;
  const height = clientHeight ? Math.round(clientHeight) : sanitizedPoster.height;
  const aspectRatio = Math.round((width / Math.max(1, height)) * 1e6) / 1e6;
  const durationSec = optionalPositiveNumber(form.get('durationSec'));

  let created;
  try {
    created = await insertPhoto({
      id: photoId,
      albumId,
      storagePath: `/${videoGuid}`,
      posterPath,
      contentHash,
      filename,
      width,
      height,
      aspectRatio,
      dominantColor: optionalText(form.get('dominantColor')),
      thumbHash: optionalText(form.get('thumbHash')),
      sortOrder,
      mediaType: 'video',
      videoProvider: 'bunny_stream',
      videoProviderId: videoGuid,
      videoStatus: 'processing',
      videoResolutions: null,
      durationSec,
    });
  } catch {
    const winner = await getPhoto(photoId);
    if (winner && winner.albumId === albumId && winner.contentHash === contentHash) {
      const cleanups: Promise<unknown>[] = [bunnyStream.deleteVideo(videoGuid)];
      if (winner.posterPath !== posterPath) {
        cleanups.push(storage.deleteObject(posterPath));
      }
      await Promise.allSettled(cleanups);
      if (
        winner.videoProvider === 'bunny_stream' &&
        winner.videoProviderId &&
        winner.videoStatus !== 'ready'
      ) {
        const tus = buildTusCredentials(winner.videoProviderId);
        return jsonResponse({
          mode: 'bunny_stream',
          photo: toAdminPhotoDto(winner),
          ...(tus ? { tus } : {}),
        });
      }
      return jsonResponse({
        mode: winner.videoProvider ?? 'local',
        photo: toAdminPhotoDto(winner),
      });
    }
    await Promise.allSettled([
      storage.deleteObject(posterPath),
      bunnyStream.deleteVideo(videoGuid),
    ]);
    return jsonResponse({ error: 'database_write_failed' }, 500);
  }

  const tus = buildTusCredentials(videoGuid)!;

  revalidateTag('wall', { expire: 0 });
  return jsonResponse(
    {
      mode: 'bunny_stream',
      photo: toAdminPhotoDto(created),
      tus,
    },
    201,
  );
}
