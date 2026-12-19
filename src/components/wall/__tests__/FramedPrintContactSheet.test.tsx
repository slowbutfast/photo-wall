// @vitest-environment jsdom

/**
 * Progressive print window rendering: instant ThumbHash/dominantColor
 * backdrop, single-request contact-sheet sprite at Overview, and seamless
 * upgrade to individual LOD prints when zoomed or focused.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { rgbaToThumbHash } from 'thumbhash';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { computeContactSheetLayout } from '@/lib/cdn/contactSheetLayout';
import type { WallPhoto } from '@/lib/layout/types';

import FramedPrint from '../FramedPrint';
import { __resetThumbHashCache } from '../thumbHashCache';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SPRITE_URL = '/photos/api/local-uploads/albums/a/sheet-abc123def456.webp';

function makePhoto(overrides: Partial<WallPhoto> = {}): WallPhoto {
  return {
    id: 'p0',
    storagePath: 'albums/a/p0.jpg',
    width: 1600,
    height: 1200,
    aspectRatio: 4 / 3,
    dominantColor: 'rgb(18, 52, 86)',
    thumbHash: null,
    sortOrder: 0,
    ...overrides,
  };
}

function validThumbHash(): string {
  const width = 4;
  const height = 4;
  const rgba = new Uint8Array(width * height * 4).fill(140);
  return Buffer.from(rgbaToThumbHash(width, height, rgba)).toString('base64');
}

let host: HTMLDivElement;
let root: Root;

async function renderFramedPrint(options: {
  photo?: WallPhoto;
  lodWidth?: number;
  focused?: boolean;
  contactSheetUrl?: string | null;
  sheetTile?: ReturnType<typeof computeContactSheetLayout>['tiles'][number] | null;
} = {}) {
  const photo = options.photo ?? makePhoto();
  const layout = computeContactSheetLayout([photo]);
  const sheetTile =
    options.sheetTile === undefined ? layout.tiles[0] : options.sheetTile;
  const contactSheetUrl =
    options.contactSheetUrl === undefined ? SPRITE_URL : options.contactSheetUrl;
  const lodUrl = vi.fn(
    (_photo: WallPhoto, longestEdge: number) => `https://cdn.test/p0-${longestEdge}.jpg`,
  );

  await act(async () => {
    root.render(
      <FramedPrint
        albumId="a"
        albumTitle="Album A"
        photo={photo}
        index={0}
        frameSize={{ width: 140, height: 105 }}
        lodUrl={lodUrl}
        lodWidth={options.lodWidth ?? 256}
        contactSheetUrl={contactSheetUrl}
        sheetTile={sheetTile}
        tier="album"
        scale={1}
        focused={options.focused ?? false}
        albumFocused
        onSelectAlbum={() => {}}
        onSelectPhoto={() => {}}
        wasDragged={() => false}
      />,
    );
  });
  return { lodUrl, photo };
}

beforeEach(() => {
  __resetThumbHashCache();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('FramedPrint contact-sheet sprite', () => {
  it('paints dominantColor and decoded ThumbHash backdrop synchronously', async () => {
    const thumbHash = validThumbHash();
    const photo = makePhoto({ thumbHash });
    await renderFramedPrint({ photo, contactSheetUrl: null });

    const windowEl = host.querySelector<HTMLElement>('.photo-window')!;
    expect(windowEl.style.backgroundColor).toBe('rgb(18, 52, 86)');
    expect(windowEl.style.backgroundImage).toContain('data:image/png;base64,');
  });

  it('renders only the shared sprite at lodWidth 256 and zero per-photo photo-img requests', async () => {
    const { photo } = await renderFramedPrint({ lodWidth: 256 });
    const layout = computeContactSheetLayout([photo]);
    const tile = layout.tiles[0];

    const sprite = host.querySelector<HTMLImageElement>('.photo-window .photo-sprite-img');
    expect(sprite).not.toBeNull();
    expect(sprite!.getAttribute('src')).toBe(SPRITE_URL);
    expect(sprite!.style.width).toBe(`${tile.cssWidthPct}%`);
    expect(Number.parseFloat(sprite!.style.height)).toBeCloseTo(tile.cssHeightPct, 3);
    // jsdom normalizes the `0` length in `translate3d(..., 0)` to `0px`.
    expect(sprite!.style.transform).toMatch(/^translate3d\(0%, 0%, 0(?:px)?\)$/);
    expect(host.querySelector('.photo-window .photo-img')).toBeNull();
  });

  it('upgrades to an individual 800px print over the sprite when zoomed', async () => {
    const photo = makePhoto();
    await renderFramedPrint({ photo, lodWidth: 800 });

    expect(host.querySelector('.photo-sprite-img')).not.toBeNull();
    const print = host.querySelector<HTMLImageElement>('.photo-window .photo-img');
    expect(print).not.toBeNull();
    expect(print!.getAttribute('src')).toBe('https://cdn.test/p0-800.jpg');
  });

  it('uses the focused 2048px print and omits the sprite in Print Focus', async () => {
    const photo = makePhoto();
    await renderFramedPrint({ photo, lodWidth: 256, focused: true });

    expect(host.querySelector('.photo-sprite-img')).toBeNull();
    const print = host.querySelector<HTMLImageElement>('.photo-window .photo-img');
    expect(print).not.toBeNull();
    expect(print!.getAttribute('src')).toBe('https://cdn.test/p0-2048.jpg');
  });

  it('falls back to a per-photo photo-img when contactSheetUrl is null', async () => {
    const photo = makePhoto();
    await renderFramedPrint({ photo, lodWidth: 256, contactSheetUrl: null });

    expect(host.querySelector('.photo-sprite-img')).toBeNull();
    const print = host.querySelector<HTMLImageElement>('.photo-window .photo-img');
    expect(print).not.toBeNull();
    expect(print!.getAttribute('src')).toBe('https://cdn.test/p0-256.jpg');
  });

  it('keeps photo-paper-grain and photo-sheen after the image layers', async () => {
    await renderFramedPrint({ lodWidth: 256 });
    const windowEl = host.querySelector('.photo-window')!;
    const classes = [...windowEl.children].map((child) => child.className);
    expect(classes).toEqual(['photo-sprite-img', 'photo-paper-grain', 'photo-sheen']);
  });
});
