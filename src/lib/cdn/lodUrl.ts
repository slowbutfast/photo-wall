/**
 * Single source of truth for longest-edge image URLs (Bunny Optimizer and the
 * local uploads route). Both the server and the client use this module.
 */

export interface LongestEdgeParams {
  width?: number;
  height?: number;
}

export function normalizeCdnBase(cdnBase: string): string {
  return cdnBase.replace(/\/+$/, '');
}

function normalizePath(storagePath: string): string {
  return `/${storagePath.replace(/^\/+|\/+$/g, '')}`;
}

/** Portrait images constrain height; landscape and square images constrain width. */
export function longestEdgeParams(longestEdge: number, aspectRatio: number): LongestEdgeParams {
  const edge = Number.isFinite(longestEdge) ? Math.max(1, Math.floor(longestEdge)) : 1;
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  return ratio < 1 ? { height: edge } : { width: edge };
}

export function buildLodUrl(
  cdnBase: string,
  storagePath: string,
  longestEdge: number,
  aspectRatio: number,
): string {
  const params = longestEdgeParams(longestEdge, aspectRatio);
  const query = new URLSearchParams();
  if (params.width !== undefined) query.set('width', String(params.width));
  if (params.height !== undefined) query.set('height', String(params.height));
  return `${normalizeCdnBase(cdnBase)}${normalizePath(storagePath)}?${query.toString()}`;
}

/** Raw (non-Optimizer) public URL for an object; used for downloads/debugging. */
export function buildRawUrl(cdnBase: string, storagePath: string): string {
  return `${normalizeCdnBase(cdnBase)}${normalizePath(storagePath)}`;
}

/** Poster storage path for videos, falling back to `storagePath` for still photos. */
export function resolvePosterStoragePath(photo: {
  mediaType?: 'image' | 'video';
  storagePath: string;
  posterPath?: string | null;
}): string {
  if (photo.mediaType === 'video' && photo.posterPath) return photo.posterPath;
  return photo.storagePath;
}

/**
 * Select the best Bunny Stream MP4 fallback height for a render tier.
 * - `'album'`: prefers `480`, else `360`, else smallest `>= 360`, else largest available.
 * - `'print'`: picks the largest available `<= 1080`, else largest available.
 */
export function selectVideoResolution(
  available: readonly number[] | undefined,
  tier: 'album' | 'print',
): number | null {
  if (!available || available.length === 0) return null;
  const sorted = [...new Set(available.filter((n) => Number.isFinite(n) && n > 0))].sort(
    (a, b) => a - b,
  );
  if (sorted.length === 0) return null;

  if (tier === 'album') {
    if (sorted.includes(480)) return 480;
    if (sorted.includes(360)) return 360;
    const atLeast360 = sorted.find((n) => n >= 360);
    return atLeast360 ?? sorted[sorted.length - 1];
  }

  const under1080 = sorted.filter((n) => n <= 1080);
  if (under1080.length > 0) return under1080[under1080.length - 1];
  return sorted[sorted.length - 1];
}

/** Build the progressive MP4/WebM playback URL for a ready living video print. */
export function buildVideoUrl(
  cdnBase: string,
  videoCdnBase: string | null | undefined,
  photo: {
    mediaType?: 'image' | 'video';
    storagePath: string;
    videoProvider?: 'local' | 'bunny_stream' | null;
    videoStatus?: 'ready' | 'processing' | 'failed';
    videoResolutions?: readonly number[];
  },
  tier: 'album' | 'print',
): string | null {
  if (photo.mediaType !== 'video') return null;
  if ((photo.videoStatus ?? 'ready') !== 'ready') return null;

  if (photo.videoProvider === 'bunny_stream') {
    if (!videoCdnBase) return null;
    const res = selectVideoResolution(photo.videoResolutions, tier);
    if (res === null) return null;
    return `${normalizeCdnBase(videoCdnBase)}${normalizePath(photo.storagePath)}/play_${res}p.mp4`;
  }

  return buildRawUrl(cdnBase, photo.storagePath);
}
