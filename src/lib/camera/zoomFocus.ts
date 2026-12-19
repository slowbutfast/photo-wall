/**
 * Pure zoom- and pan-driven focus tier transitions for desktop trackpads,
 * mouse wheels, and mobile two-finger pinch gestures.
 *
 * Keeps hit-testing, viewport-relative hysteresis thresholds (always computed
 * with `bottomInsetPx: 0` so mounting `PhotoFocusBar` never creates a feedback
 * loop), and trackpad wheel gain normalization completely pure and testable in
 * Node/Vitest.
 */

import {
  CELL_SIZE,
  PLACARD_GAP,
  PLACARD_WIDTH,
  computeAlbumGrid,
} from '../layout/islandLayout';
import type { WallAlbum, WallPhoto } from '../layout/types';
import { fitFrameInCell } from '../../components/wall/macroMosaic';
import { MACRO_SCALE_THRESHOLD } from '../../components/wall/zoomTier';
import {
  CAMERA_FOV_DEG,
  cameraToCssScale,
  fitBoundsToViewport,
  worldPerPixel,
  type Bounds,
  type CameraState,
  type Viewport,
  type WorldPoint,
} from './cameraMath';

/** Relative hysteresis thresholds (`enter < exit` creates a ~21–23% deadband). */
export const ALBUM_ENTER_Z_RATIO = 1.22;
export const ALBUM_EXIT_Z_RATIO = 1.48;
export const PRINT_ENTER_Z_RATIO = 1.30;
export const PRINT_EXIT_Z_RATIO = 1.60;

/** Padding constants matching `GalleryCanvas` framing. */
const ALBUM_PADDING = 0.10;
const MOBILE_ALBUM_PADDING = 0.06;
const PRINT_PADDING = 0.14;
const PRINT_PLANE_Z = 0.22;

/** Small world-unit forgiveness around album/print bounding boxes for hit tests. */
const ALBUM_HIT_MARGIN = 0.25;
const PRINT_HIT_MARGIN = 0.12;

/** Trackpad pinch (`ctrlKey: true`) vs standard scroll wheel gains. */
export const WHEEL_PINCH_GAIN = 0.008;
export const WHEEL_SCROLL_GAIN = 0.0014;
const DELTA_LINE_PX = 16;
const DELTA_PAGE_PX = 800;
const MIN_WHEEL_FACTOR = 0.5;
const MAX_WHEEL_FACTOR = 2.0;

export type ZoomFocusDirection = 'in' | 'out' | 'pan';

export interface FocusTarget {
  viewMode: 'overview' | 'album' | 'print';
  albumId: string | null;
  photoId: string | null;
}

export interface WheelZoomInput {
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
}

export interface PhotoHit {
  album: WallAlbum;
  photo: WallPhoto;
  index: number;
  bounds: Bounds;
}

/**
 * Normalize a `WheelEvent` into a zoom factor (`> 1` zooms in).
 * Chrome/Firefox/Edge synthesize laptop trackpad pinch as `ctrlKey: true` with
 * small fractional `deltaY` values that need higher sensitivity than discrete
 * wheel ticks.
 */
export function computeWheelZoomFactor(event: WheelZoomInput): number {
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return 1;
  const mode = event.deltaMode ?? 0;
  const multiplier = mode === 1 ? DELTA_LINE_PX : mode === 2 ? DELTA_PAGE_PX : 1;
  const normalizedDelta = event.deltaY * multiplier;
  const gain = event.ctrlKey ? WHEEL_PINCH_GAIN : WHEEL_SCROLL_GAIN;
  const factor = Math.exp(-normalizedDelta * gain);
  if (!Number.isFinite(factor)) return 1;
  return Math.min(MAX_WHEEL_FACTOR, Math.max(MIN_WHEEL_FACTOR, factor));
}

function pointInBounds(point: WorldPoint, bounds: Bounds, margin = 0): boolean {
  return (
    Math.abs(point.x - bounds.x) <= bounds.width / 2 + margin &&
    Math.abs(point.y - bounds.y) <= bounds.height / 2 + margin
  );
}

export function albumBoundsWorld(album: WallAlbum): Bounds {
  return {
    x: album.position.x,
    y: album.position.y,
    width: album.bounds.width,
    height: album.bounds.height,
  };
}

function albumFrameBounds(album: WallAlbum, viewport: Viewport): { bounds: Bounds; padding: number } {
  const aspect = Math.max(1e-6, viewport.width) / Math.max(1, viewport.height);
  if (aspect < 0.9) {
    const grid = computeAlbumGrid(album.photos.length, album.gridColumns, album.soundtrack !== null);
    const gridLeft = grid.placard.x + PLACARD_WIDTH / 2 + PLACARD_GAP;
    const gridTop = grid.photos[0] ? grid.photos[0].y + CELL_SIZE / 2 : grid.bounds.height / 2;
    return {
      bounds: {
        x: album.position.x + gridLeft + grid.grid.width / 2,
        y: album.position.y + gridTop - grid.grid.height / 2,
        width: grid.grid.width,
        height: grid.grid.height,
      },
      padding: MOBILE_ALBUM_PADDING,
    };
  }
  return { bounds: albumBoundsWorld(album), padding: ALBUM_PADDING };
}

export function photoBoundsWorld(album: WallAlbum, photoId: string): Bounds | null {
  const index = album.photos.findIndex((photo) => photo.id === photoId);
  if (index < 0) return null;
  const grid = computeAlbumGrid(album.photos.length, album.gridColumns, album.soundtrack !== null);
  const cell = grid.photos[index];
  if (!cell) return null;
  const frame = fitFrameInCell(album.photos[index].aspectRatio);
  return {
    x: album.position.x + cell.x,
    y: album.position.y + cell.y,
    width: frame.width,
    height: frame.height,
  };
}

/** Reference distance where `album` fits the viewport (`bottomInsetPx = 0`). */
export function computeAlbumFitZ(album: WallAlbum, viewport: Viewport): number {
  const { bounds, padding } = albumFrameBounds(album, viewport);
  const aspect = Math.max(1e-6, viewport.width) / Math.max(1, viewport.height);
  return fitBoundsToViewport(bounds, {
    fovDeg: CAMERA_FOV_DEG,
    aspect,
    padding,
    planeZ: 0,
    bottomInsetPx: 0,
    viewportHeightPx: viewport.height,
  }).z;
}

/** Reference distance where `photoId` fits the viewport (`bottomInsetPx = 0`). */
export function computePrintFitZ(album: WallAlbum, photoId: string, viewport: Viewport): number {
  const bounds = photoBoundsWorld(album, photoId);
  if (!bounds) return computeAlbumFitZ(album, viewport);
  const aspect = Math.max(1e-6, viewport.width) / Math.max(1, viewport.height);
  return fitBoundsToViewport(bounds, {
    fovDeg: CAMERA_FOV_DEG,
    aspect,
    padding: PRINT_PADDING,
    planeZ: PRINT_PLANE_Z,
    bottomInsetPx: 0,
    viewportHeightPx: viewport.height,
  }).z;
}

export function hitTestAlbum(albums: readonly WallAlbum[], point: WorldPoint): WallAlbum | null {
  for (const album of albums) {
    if (pointInBounds(point, albumBoundsWorld(album), ALBUM_HIT_MARGIN)) {
      return album;
    }
  }
  return null;
}

export function hitTestPhoto(album: WallAlbum, point: WorldPoint): PhotoHit | null {
  const grid = computeAlbumGrid(album.photos.length, album.gridColumns, album.soundtrack !== null);
  for (let index = 0; index < album.photos.length; index += 1) {
    const cell = grid.photos[index];
    if (!cell) continue;
    const photo = album.photos[index];
    const frame = fitFrameInCell(photo.aspectRatio);
    const bounds: Bounds = {
      x: album.position.x + cell.x,
      y: album.position.y + cell.y,
      width: frame.width,
      height: frame.height,
    };
    if (pointInBounds(point, bounds, PRINT_HIT_MARGIN)) {
      return { album, photo, index, bounds };
    }
  }
  return null;
}

function isPointInsideViewport(point: WorldPoint, camera: CameraState, viewport: Viewport): boolean {
  const unitsPerPixel = worldPerPixel(camera.z, Math.max(1, viewport.height), CAMERA_FOV_DEG);
  const halfW = (viewport.width / 2) * unitsPerPixel;
  const halfH = (viewport.height / 2) * unitsPerPixel;
  return Math.abs(point.x - camera.x) <= halfW && Math.abs(point.y - camera.y) <= halfH;
}

export interface ResolveZoomFocusInput {
  direction: ZoomFocusDirection;
  camera: CameraState;
  anchorWorld: WorldPoint;
  viewport: Viewport;
  albums: readonly WallAlbum[];
  current: FocusTarget;
}

/**
 * Pure hysteresis-backed state transition evaluator for continuous zoom and pan.
 * Always evaluates fit distances with `bottomInsetPx = 0` so mounting
 * `PhotoFocusBar` cannot shift thresholds and cause flicker.
 */
export function resolveZoomFocusTransition({
  direction,
  camera,
  anchorWorld,
  viewport,
  albums,
  current,
}: ResolveZoomFocusInput): FocusTarget {
  if (albums.length === 0) return { viewMode: 'overview', albumId: null, photoId: null };

  const scale = cameraToCssScale(camera.z, Math.max(1, viewport.height), CAMERA_FOV_DEG);
  const currentAlbum = current.albumId
    ? albums.find((candidate) => candidate.id === current.albumId) ?? null
    : null;

  // Macro zoom always reverts to overview when zooming out.
  if (direction === 'out' && scale < MACRO_SCALE_THRESHOLD) {
    return { viewMode: 'overview', albumId: null, photoId: null };
  }

  if (direction === 'in') {
    const candidateAlbum = hitTestAlbum(albums, anchorWorld) ?? currentAlbum;
    if (!candidateAlbum) return current;

    const photoHit = hitTestPhoto(candidateAlbum, anchorWorld);
    if (photoHit) {
      const printFitZ = computePrintFitZ(candidateAlbum, photoHit.photo.id, viewport);
      if (camera.z <= printFitZ * PRINT_ENTER_Z_RATIO) {
        return { viewMode: 'print', albumId: candidateAlbum.id, photoId: photoHit.photo.id };
      }
    }

    if (
      current.viewMode === 'overview' ||
      (current.viewMode === 'album' && candidateAlbum.id !== current.albumId)
    ) {
      const albumFitZ = computeAlbumFitZ(candidateAlbum, viewport);
      if (camera.z <= albumFitZ * ALBUM_ENTER_Z_RATIO) {
        return { viewMode: 'album', albumId: candidateAlbum.id, photoId: null };
      }
    }

    return current;
  }

  if (direction === 'out') {
    if (current.viewMode === 'overview') return current;

    if (current.viewMode === 'print' && currentAlbum && current.photoId) {
      const printFitZ = computePrintFitZ(currentAlbum, current.photoId, viewport);
      const albumFitZ = computeAlbumFitZ(currentAlbum, viewport);

      if (camera.z >= albumFitZ * ALBUM_EXIT_Z_RATIO) {
        return { viewMode: 'overview', albumId: null, photoId: null };
      }
      if (camera.z >= printFitZ * PRINT_EXIT_Z_RATIO) {
        return { viewMode: 'album', albumId: currentAlbum.id, photoId: null };
      }
      return current;
    }

    if (current.viewMode === 'album' && currentAlbum) {
      const albumFitZ = computeAlbumFitZ(currentAlbum, viewport);
      if (camera.z >= albumFitZ * ALBUM_EXIT_Z_RATIO) {
        return { viewMode: 'overview', albumId: null, photoId: null };
      }
      return current;
    }

    return { viewMode: 'overview', albumId: null, photoId: null };
  }

  // direction === 'pan'
  if (current.viewMode === 'overview') {
    // Narrow mobile Overview already frames 1 album; never auto-enter without zooming in.
    return current;
  }

  if (current.viewMode === 'album') {
    const hovered = hitTestAlbum(albums, anchorWorld);
    if (hovered && hovered.id !== current.albumId) {
      return { viewMode: 'album', albumId: hovered.id, photoId: null };
    }
    return current;
  }

  // current.viewMode === 'print'
  if (currentAlbum && current.photoId) {
    const focusedBounds = photoBoundsWorld(currentAlbum, current.photoId);
    if (focusedBounds && !isPointInsideViewport({ x: focusedBounds.x, y: focusedBounds.y }, camera, viewport)) {
      const nextAlbum = hitTestAlbum(albums, anchorWorld) ?? currentAlbum;
      const nextPhoto = hitTestPhoto(nextAlbum, anchorWorld);
      if (nextPhoto) {
        const nextFitZ = computePrintFitZ(nextAlbum, nextPhoto.photo.id, viewport);
        if (camera.z <= nextFitZ * PRINT_ENTER_Z_RATIO) {
          return { viewMode: 'print', albumId: nextAlbum.id, photoId: nextPhoto.photo.id };
        }
      }
      return { viewMode: 'album', albumId: nextAlbum.id, photoId: null };
    }
  }

  return current;
}
