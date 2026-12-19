import { describe, expect, it } from 'vitest';

import {
  ALBUM_ENTER_Z_RATIO,
  ALBUM_EXIT_Z_RATIO,
  PRINT_ENTER_Z_RATIO,
  PRINT_EXIT_Z_RATIO,
  computeAlbumFitZ,
  computePrintFitZ,
  computeWheelZoomFactor,
  hitTestAlbum,
  hitTestPhoto,
  resolveZoomFocusTransition,
} from '../zoomFocus';
import { computeAlbumGrid } from '../../layout/islandLayout';
import type { WallAlbum } from '../../layout/types';
import { fitFrameInCell } from '../../../components/wall/macroMosaic';

function makeAlbum(id = 'a1', x = 0, y = 0, photoCount = 6, gridColumns = 3): WallAlbum {
  const grid = computeAlbumGrid(photoCount, gridColumns, false);
  return {
    id,
    slug: id,
    title: `Album ${id}`,
    description: null,
    status: 'published',
    gridColumns,
    sortOrder: 0,
    position: { x, y },
    bounds: grid.bounds,
    cameraName: null,
    dateLabel: null,
    locationLabel: null,
    soundtrack: null,
    photos: Array.from({ length: photoCount }, (_, index) => ({
      id: `${id}-p${index}`,
      storagePath: `/albums/${id}/p${index}.jpg`,
      width: 1200,
      height: 800,
      aspectRatio: 1.5,
      dominantColor: '#333333',
      thumbHash: null,
      sortOrder: index,
    })),
  };
}

function photoCenterWorld(album: WallAlbum, index: number) {
  const grid = computeAlbumGrid(album.photos.length, album.gridColumns, album.soundtrack !== null);
  const cell = grid.photos[index];
  return { x: album.position.x + cell.x, y: album.position.y + cell.y };
}

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

describe('computeWheelZoomFactor', () => {
  it('applies responsive ctrlKey pinch gain (0.008) vs standard wheel gain (0.0014)', () => {
    const pinch = computeWheelZoomFactor({ deltaY: -10, deltaMode: 0, ctrlKey: true });
    const scroll = computeWheelZoomFactor({ deltaY: -10, deltaMode: 0, ctrlKey: false });
    expect(pinch).toBeCloseTo(Math.exp(10 * 0.008), 6);
    expect(scroll).toBeCloseTo(Math.exp(10 * 0.0014), 6);
    expect(pinch).toBeGreaterThan(scroll);
  });

  it('normalizes deltaMode line (16px) and page (800px) units and clamps factor to [0.5, 2.0]', () => {
    const line = computeWheelZoomFactor({ deltaY: -1, deltaMode: 1, ctrlKey: false });
    expect(line).toBeCloseTo(Math.exp(16 * 0.0014), 6);
    expect(computeWheelZoomFactor({ deltaY: -5000, deltaMode: 0, ctrlKey: true })).toBe(2);
    expect(computeWheelZoomFactor({ deltaY: 5000, deltaMode: 0, ctrlKey: true })).toBe(0.5);
    expect(computeWheelZoomFactor({ deltaY: -1, deltaMode: 2, ctrlKey: false })).toBe(2);
    expect(computeWheelZoomFactor({ deltaY: Number.NaN, deltaMode: 0, ctrlKey: false })).toBe(1);
  });
});

describe('hitTestAlbum / hitTestPhoto', () => {
  it('hits the album and specific print frame under a world point', () => {
    const album = makeAlbum('a1', 0, 0, 6, 3);
    const p2 = photoCenterWorld(album, 2);
    expect(hitTestAlbum([album], p2)?.id).toBe('a1');
    expect(hitTestPhoto(album, p2)?.photo.id).toBe('a1-p2');
    expect(hitTestAlbum([album], { x: 999, y: 999 })).toBeNull();
    expect(hitTestPhoto(album, { x: 999, y: 999 })).toBeNull();
  });
});

describe('resolveZoomFocusTransition', () => {
  it('exports the expected relative hysteresis constants', () => {
    expect(ALBUM_ENTER_Z_RATIO).toBe(1.22);
    expect(ALBUM_EXIT_Z_RATIO).toBe(1.48);
    expect(PRINT_ENTER_Z_RATIO).toBe(1.30);
    expect(PRINT_EXIT_Z_RATIO).toBe(1.60);
  });

  it('promotes overview -> album -> print on zoom-in and reverts print -> album -> overview on zoom-out', () => {
    const album = makeAlbum('a1', 0, 0, 6, 3);
    const p1World = photoCenterWorld(album, 1);
    const albumFitZ = computeAlbumFitZ(album, DESKTOP);
    const printFitZ = computePrintFitZ(album, 'a1-p1', DESKTOP);

    // 1. Zoom in from overview into album depth
    const toAlbum = resolveZoomFocusTransition({
      direction: 'in',
      camera: { x: p1World.x, y: p1World.y, z: albumFitZ * 1.15 },
      anchorWorld: p1World,
      viewport: DESKTOP,
      albums: [album],
      current: { viewMode: 'overview', albumId: null, photoId: null },
    });
    expect(toAlbum).toEqual({ viewMode: 'album', albumId: 'a1', photoId: null });

    // 2. Continue zooming in into print depth
    const toPrint = resolveZoomFocusTransition({
      direction: 'in',
      camera: { x: p1World.x, y: p1World.y, z: printFitZ * 1.2 },
      anchorWorld: p1World,
      viewport: DESKTOP,
      albums: [album],
      current: { viewMode: 'album', albumId: 'a1', photoId: null },
    });
    expect(toPrint).toEqual({ viewMode: 'print', albumId: 'a1', photoId: 'a1-p1' });

    // 3. Zoom out past PRINT_EXIT_Z_RATIO reverts one level to album
    const backToAlbum = resolveZoomFocusTransition({
      direction: 'out',
      camera: { x: p1World.x, y: p1World.y, z: printFitZ * 1.65 },
      anchorWorld: p1World,
      viewport: DESKTOP,
      albums: [album],
      current: { viewMode: 'print', albumId: 'a1', photoId: 'a1-p1' },
    });
    expect(backToAlbum).toEqual({ viewMode: 'album', albumId: 'a1', photoId: null });

    // 4. Zoom out past ALBUM_EXIT_Z_RATIO reverts one level to overview
    const backToOverview = resolveZoomFocusTransition({
      direction: 'out',
      camera: { x: p1World.x, y: p1World.y, z: albumFitZ * 1.55 },
      anchorWorld: p1World,
      viewport: DESKTOP,
      albums: [album],
      current: { viewMode: 'album', albumId: 'a1', photoId: null },
    });
    expect(backToOverview).toEqual({ viewMode: 'overview', albumId: null, photoId: null });
  });

  it('fast zoom-in jumps directly overview -> print and fast zoom-out jumps print -> overview', () => {
    const album = makeAlbum('a1', 0, 0, 6, 3);
    const p0World = photoCenterWorld(album, 0);
    const albumFitZ = computeAlbumFitZ(album, DESKTOP);
    const printFitZ = computePrintFitZ(album, 'a1-p0', DESKTOP);

    expect(
      resolveZoomFocusTransition({
        direction: 'in',
        camera: { x: p0World.x, y: p0World.y, z: printFitZ * 1.05 },
        anchorWorld: p0World,
        viewport: DESKTOP,
        albums: [album],
        current: { viewMode: 'overview', albumId: null, photoId: null },
      }),
    ).toEqual({ viewMode: 'print', albumId: 'a1', photoId: 'a1-p0' });

    expect(
      resolveZoomFocusTransition({
        direction: 'out',
        camera: { x: p0World.x, y: p0World.y, z: albumFitZ * 1.6 },
        anchorWorld: p0World,
        viewport: DESKTOP,
        albums: [album],
        current: { viewMode: 'print', albumId: 'a1', photoId: 'a1-p0' },
      }),
    ).toEqual({ viewMode: 'overview', albumId: null, photoId: null });
  });

  it('maintains hysteresis deadband stability against small rebounds', () => {
    const album = makeAlbum('a1', 0, 0, 6, 3);
    const p0World = photoCenterWorld(album, 0);
    const albumFitZ = computeAlbumFitZ(album, DESKTOP);
    const printFitZ = computePrintFitZ(album, 'a1-p0', DESKTOP);

    // Inside album deadband (between 1.22 and 1.48) stays in album on slight zoom-out
    expect(
      resolveZoomFocusTransition({
        direction: 'out',
        camera: { x: p0World.x, y: p0World.y, z: albumFitZ * 1.34 },
        anchorWorld: p0World,
        viewport: DESKTOP,
        albums: [album],
        current: { viewMode: 'album', albumId: 'a1', photoId: null },
      }),
    ).toEqual({ viewMode: 'album', albumId: 'a1', photoId: null });

    // Inside print deadband (between 1.30 and 1.60) stays in print on slight zoom-out
    expect(
      resolveZoomFocusTransition({
        direction: 'out',
        camera: { x: p0World.x, y: p0World.y, z: printFitZ * 1.45 },
        anchorWorld: p0World,
        viewport: DESKTOP,
        albums: [album],
        current: { viewMode: 'print', albumId: 'a1', photoId: 'a1-p0' },
      }),
    ).toEqual({ viewMode: 'print', albumId: 'a1', photoId: 'a1-p0' });
  });

  it('keeps portrait mobile overview at overview until actively zooming in and handles bottomInsetPx invariance', () => {
    const album = makeAlbum('a1', 0, 0, 6, 3);
    const p0World = photoCenterWorld(album, 0);
    const mobileAlbumFitZ = computeAlbumFitZ(album, MOBILE);

    // Pan/settle on mobile overview must NOT auto-enter album
    expect(
      resolveZoomFocusTransition({
        direction: 'pan',
        camera: { x: album.position.x, y: album.position.y, z: mobileAlbumFitZ },
        anchorWorld: album.position,
        viewport: MOBILE,
        albums: [album],
        current: { viewMode: 'overview', albumId: null, photoId: null },
      }),
    ).toEqual({ viewMode: 'overview', albumId: null, photoId: null });

    // Active zoom-out from mobile album reverts cleanly to overview
    expect(
      resolveZoomFocusTransition({
        direction: 'out',
        camera: { x: p0World.x, y: p0World.y, z: mobileAlbumFitZ * 1.55 },
        anchorWorld: p0World,
        viewport: MOBILE,
        albums: [album],
        current: { viewMode: 'album', albumId: 'a1', photoId: null },
      }),
    ).toEqual({ viewMode: 'overview', albumId: null, photoId: null });

    // Print fitZ helper uses zero bottomInsetPx regardless of PhotoFocusBar height
    const frame = fitFrameInCell(album.photos[0].aspectRatio);
    expect(frame.width).toBeGreaterThan(0);
    const printFitZ = computePrintFitZ(album, 'a1-p0', MOBILE);
    expect(
      resolveZoomFocusTransition({
        direction: 'out',
        camera: { x: p0World.x, y: p0World.y, z: printFitZ * 1.35 },
        anchorWorld: p0World,
        viewport: MOBILE,
        albums: [album],
        current: { viewMode: 'print', albumId: 'a1', photoId: 'a1-p0' },
      }),
    ).toEqual({ viewMode: 'print', albumId: 'a1', photoId: 'a1-p0' });
  });

  it('switches focused album when panning across albums and unfocuses print when panned off-screen', () => {
    const albumA = makeAlbum('a1', -10, 0, 6, 3);
    const albumB = makeAlbum('a2', 10, 0, 6, 3);
    const albumFitZ = computeAlbumFitZ(albumA, DESKTOP);
    const printFitZ = computePrintFitZ(albumA, 'a1-p0', DESKTOP);

    expect(
      resolveZoomFocusTransition({
        direction: 'pan',
        camera: { x: albumB.position.x, y: albumB.position.y, z: albumFitZ },
        anchorWorld: albumB.position,
        viewport: DESKTOP,
        albums: [albumA, albumB],
        current: { viewMode: 'album', albumId: 'a1', photoId: null },
      }),
    ).toEqual({ viewMode: 'album', albumId: 'a2', photoId: null });

    expect(
      resolveZoomFocusTransition({
        direction: 'pan',
        camera: { x: albumA.position.x + 25, y: albumA.position.y, z: printFitZ },
        anchorWorld: { x: albumA.position.x + 25, y: albumA.position.y },
        viewport: DESKTOP,
        albums: [albumA, albumB],
        current: { viewMode: 'print', albumId: 'a1', photoId: 'a1-p0' },
      }),
    ).toEqual({ viewMode: 'album', albumId: 'a1', photoId: null });
  });

  it('switches focused album when zooming in over a neighboring album before print depth', () => {
    const albumA = makeAlbum('a1', -10, 0, 6, 3);
    const albumB = makeAlbum('a2', 10, 0, 6, 3);
    const albumBFitZ = computeAlbumFitZ(albumB, DESKTOP);

    expect(
      resolveZoomFocusTransition({
        direction: 'in',
        camera: { x: albumB.position.x, y: albumB.position.y, z: albumBFitZ * 1.1 },
        anchorWorld: albumB.position,
        viewport: DESKTOP,
        albums: [albumA, albumB],
        current: { viewMode: 'album', albumId: 'a1', photoId: null },
      }),
    ).toEqual({ viewMode: 'album', albumId: 'a2', photoId: null });
  });
});
