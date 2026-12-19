import { revalidateTag } from 'next/cache';

import { getPhoto, toAdminPhotoDto, updatePhoto } from '@/db/repository';
import { jsonResponse, requireAdmin } from '@/lib/auth';
import { getBunnyStreamClient } from '@/lib/storage';

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Sync encoding status for a Bunny Stream video row. Promotes `status === 4`
 * (finished) to `'ready'` with authoritative dimensions, duration, and
 * `availableResolutions`, or `status === 5 | 6` to `'failed'`, revalidating
 * the cached `'wall'` manifest on any state transition.
 */
export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const guard = await requireAdmin(request);
  if (guard) return guard;

  const { id } = await context.params;
  const photo = await getPhoto(id);
  if (!photo || photo.mediaType !== 'video') {
    return jsonResponse({ error: 'not_found' }, 404);
  }

  if (
    photo.videoProvider !== 'bunny_stream' ||
    !photo.videoProviderId ||
    photo.videoStatus === 'ready'
  ) {
    return jsonResponse({
      photo: toAdminPhotoDto(photo),
      encodeProgress: photo.videoStatus === 'ready' ? 100 : 0,
    });
  }

  const bunnyStream = getBunnyStreamClient();
  if (!bunnyStream) {
    return jsonResponse({ error: 'video_storage_unconfigured' }, 503);
  }

  let info;
  try {
    info = await bunnyStream.getVideo(photo.videoProviderId);
  } catch {
    return jsonResponse({ error: 'bunny_stream_status_failed' }, 502);
  }

  if (info.status === 4) {
    const width = info.width > 0 ? info.width : photo.width;
    const height = info.height > 0 ? info.height : photo.height;
    const aspectRatio = Math.round((width / Math.max(1, height)) * 1e6) / 1e6;
    const updated = await updatePhoto(photo.id, {
      videoStatus: 'ready',
      videoResolutions:
        info.availableResolutions.length > 0 ? info.availableResolutions.join(',') : null,
      width,
      height,
      aspectRatio,
      durationSec: info.length > 0 ? info.length : photo.durationSec,
    });
    revalidateTag('wall', { expire: 0 });
    return jsonResponse({
      photo: toAdminPhotoDto(updated ?? photo),
      encodeProgress: 100,
    });
  }

  if (info.status === 5 || info.status === 6) {
    const updated = await updatePhoto(photo.id, { videoStatus: 'failed' });
    revalidateTag('wall', { expire: 0 });
    return jsonResponse({
      photo: toAdminPhotoDto(updated ?? photo),
      encodeProgress: info.encodeProgress,
    });
  }

  return jsonResponse({
    photo: toAdminPhotoDto(photo),
    encodeProgress: Math.min(99, Math.max(0, info.encodeProgress)),
  });
}
