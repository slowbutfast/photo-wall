import { beforeEach, describe, expect, it } from 'vitest';

import { computeAlbumGrid } from '@/lib/layout/islandLayout';
import type { WallAlbum } from '@/lib/layout/types';
import { useWallStore } from '@/store/useWallStore';

function makeAlbum(id: string): WallAlbum {
  const grid = computeAlbumGrid(2, 2, true);
  return {
    id,
    slug: id,
    title: id,
    description: null,
    status: 'published',
    gridColumns: 2,
    sortOrder: 0,
    position: { x: 0, y: 0 },
    bounds: grid.bounds,
    cameraName: null,
    dateLabel: null,
    locationLabel: null,
    soundtrack: { videoId: 'jfKfPfyJRdk', artist: 'A', title: 'T', durationSec: 120 },
    photos: [
      {
        id: `${id}-p1`,
        storagePath: `/albums/${id}/p1.jpg`,
        width: 1200,
        height: 800,
        aspectRatio: 1.5,
        dominantColor: '#111111',
        thumbHash: null,
        sortOrder: 0,
      },
      {
        id: `${id}-p2`,
        storagePath: `/albums/${id}/p2.jpg`,
        width: 1200,
        height: 800,
        aspectRatio: 1.5,
        dominantColor: '#222222',
        thumbHash: null,
        sortOrder: 1,
      },
    ],
  };
}

describe('useWallStore focusSource & syncFocusFromZoom', () => {
  beforeEach(() => {
    useWallStore.getState().setWall({ cdnBase: '/photos/api/local-uploads', albums: [makeAlbum('a1')] });
  });

  it('marks explicit actions with focusSource=explicit', () => {
    useWallStore.getState().enterAlbum('a1');
    expect(useWallStore.getState().focusSource).toBe('explicit');
    expect(useWallStore.getState().viewMode).toBe('album');

    useWallStore.getState().enterPrint('a1', 'a1-p1');
    expect(useWallStore.getState().focusSource).toBe('explicit');
    expect(useWallStore.getState().viewMode).toBe('print');

    useWallStore.getState().stepPhoto(1);
    expect(useWallStore.getState().focusSource).toBe('explicit');
    expect(useWallStore.getState().focusedPhotoId).toBe('a1-p2');

    useWallStore.getState().returnOneLevel();
    expect(useWallStore.getState().focusSource).toBe('explicit');
    expect(useWallStore.getState().viewMode).toBe('album');

    useWallStore.getState().goOverview();
    expect(useWallStore.getState().focusSource).toBe('explicit');
    expect(useWallStore.getState().viewMode).toBe('overview');
  });

  it('syncFocusFromZoom sets focusSource=zoom, updates soundtrack, and never bumps overviewNonce', () => {
    const startNonce = useWallStore.getState().overviewNonce;

    useWallStore.getState().syncFocusFromZoom({ viewMode: 'album', albumId: 'a1', photoId: null });
    expect(useWallStore.getState().viewMode).toBe('album');
    expect(useWallStore.getState().focusedAlbumId).toBe('a1');
    expect(useWallStore.getState().focusSource).toBe('zoom');
    expect(useWallStore.getState().overviewNonce).toBe(startNonce);

    // Start playing soundtrack while in album focus (`playing` flips on player-state 1)
    useWallStore.getState().dispatchSoundtrack({ type: 'play', albumId: 'a1' });
    useWallStore.getState().dispatchSoundtrack({ type: 'player-state', albumId: 'a1', state: 1 });
    useWallStore.getState().setSoundtrackClock({ albumId: 'a1', positionSec: 12, at: 500 });
    expect(useWallStore.getState().soundtrack.playing).toBe(true);

    // Zoom into print keeps soundtrack playing and clock intact
    useWallStore.getState().syncFocusFromZoom({ viewMode: 'print', albumId: 'a1', photoId: 'a1-p1' });
    expect(useWallStore.getState().viewMode).toBe('print');
    expect(useWallStore.getState().focusedPhotoId).toBe('a1-p1');
    expect(useWallStore.getState().soundtrack.playing).toBe(true);
    expect(useWallStore.getState().soundtrackClock).toEqual({
      albumId: 'a1',
      positionSec: 12,
      at: 500,
    });
    expect(useWallStore.getState().focusSource).toBe('zoom');

    // Repeating same target is idempotent (keeps state reference)
    const before = useWallStore.getState();
    useWallStore.getState().syncFocusFromZoom({ viewMode: 'print', albumId: 'a1', photoId: 'a1-p1' });
    expect(useWallStore.getState()).toBe(before);

    // Zoom out to overview pauses soundtrack, resets clock, and never increments overviewNonce
    useWallStore.getState().syncFocusFromZoom({ viewMode: 'overview', albumId: null, photoId: null });
    expect(useWallStore.getState().viewMode).toBe('overview');
    expect(useWallStore.getState().focusedAlbumId).toBeNull();
    expect(useWallStore.getState().soundtrack.playing).toBe(false);
    expect(useWallStore.getState().soundtrackClock).toEqual({
      albumId: null,
      positionSec: 0,
      at: 0,
    });
    expect(useWallStore.getState().overviewNonce).toBe(startNonce);
    expect(useWallStore.getState().focusSource).toBe('zoom');
  });
});
