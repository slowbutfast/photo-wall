import { describe, expect, it } from 'vitest';

import {
  SHEET_MAX_COLS,
  SLOT_STRIDE,
  TILE_GUTTER,
  TILE_MAX,
  computeContactSheetLayout,
} from '../contactSheetLayout';

describe('contact sheet geometry constants', () => {
  it('pins the shared slot grid constants', () => {
    expect(SHEET_MAX_COLS).toBe(5);
    expect(TILE_MAX).toBe(256);
    expect(TILE_GUTTER).toBe(4);
    expect(SLOT_STRIDE).toBe(260);
  });
});

describe('computeContactSheetLayout', () => {
  it('packs the documented mixed-aspect fixture into a 5 × 2 sheet', () => {
    const layout = computeContactSheetLayout(
      [1.5, 0.75, 1.0, 1.5, 0.6667, 1.5].map((aspectRatio) => ({ aspectRatio })),
    );

    expect(layout.cols).toBe(5);
    expect(layout.rows).toBe(2);
    expect(layout.sheetWidth).toBe(1296);
    expect(layout.sheetHeight).toBe(516);
    expect(layout.tiles).toHaveLength(6);

    expect(layout.tiles[0]).toMatchObject({ x: 0, y: 0, width: 256, height: 171 });
    expect(layout.tiles[1]).toMatchObject({ x: 260, y: 0, width: 192, height: 256 });
    expect(layout.tiles[2]).toMatchObject({ x: 520, y: 0, width: 256, height: 256 });
    expect(layout.tiles[5]).toMatchObject({ x: 0, y: 260, width: 256, height: 171 });
  });

  it('keeps exact uncropped tile boxes and percentage transforms for 1..20 mixed photos', () => {
    const ratios = [2, 1.5, 4 / 3, 1, 0.8, 2 / 3, 0.5];
    for (let count = 1; count <= 20; count += 1) {
      const photos = Array.from({ length: count }, (_, index) => ({
        aspectRatio: ratios[index % ratios.length],
      }));
      const layout = computeContactSheetLayout(photos);
      const expectedCols = Math.min(5, Math.max(1, count));
      const expectedRows = Math.max(1, Math.ceil(count / 5));

      expect(layout.cols, `count ${count}`).toBe(expectedCols);
      expect(layout.rows, `count ${count}`).toBe(expectedRows);
      expect(layout.sheetWidth, `count ${count}`).toBe(expectedCols * 260 - 4);
      expect(layout.sheetHeight, `count ${count}`).toBe(expectedRows * 260 - 4);
      expect(layout.tiles).toHaveLength(count);

      layout.tiles.forEach((tile, index) => {
        const ratio = ratios[index % ratios.length];
        const expectedWidth = ratio >= 1 ? 256 : Math.max(1, Math.round(256 * ratio));
        const expectedHeight = ratio >= 1 ? Math.max(1, Math.round(256 / ratio)) : 256;

        expect(tile.index).toBe(index);
        expect(tile.col).toBe(index % 5);
        expect(tile.row).toBe(Math.floor(index / 5));
        expect(tile.x).toBe((index % 5) * 260);
        expect(tile.y).toBe(Math.floor(index / 5) * 260);
        expect(tile.width).toBe(expectedWidth);
        expect(tile.height).toBe(expectedHeight);
        expect(tile.cssWidthPct).toBeCloseTo((layout.sheetWidth / tile.width) * 100, 9);
        expect(tile.cssHeightPct).toBeCloseTo((layout.sheetHeight / tile.height) * 100, 9);
        expect(tile.cssTranslateXPct).toBeCloseTo(-(tile.x / layout.sheetWidth) * 100, 9);
        expect(tile.cssTranslateYPct).toBeCloseTo(-(tile.y / layout.sheetHeight) * 100, 9);

        // CSS sprite sizing/translation preserves the sheet's aspect ratio for
        // every tile regardless of the print's own aspect ratio.
        expect(
          (tile.cssWidthPct / tile.cssHeightPct) * (tile.width / tile.height),
        ).toBeCloseTo(layout.sheetWidth / layout.sheetHeight, 9);
      });
    }
  });

  it('returns a valid empty 1 × 1 layout with no tiles for zero photos', () => {
    expect(computeContactSheetLayout([])).toEqual({
      cols: 1,
      rows: 1,
      sheetWidth: 256,
      sheetHeight: 256,
      tiles: [],
    });
  });

  it('falls back to square geometry for non-finite or non-positive aspect ratios', () => {
    const layout = computeContactSheetLayout([
      { aspectRatio: Number.NaN },
      { aspectRatio: 0 },
      { aspectRatio: -2 },
      { aspectRatio: Number.POSITIVE_INFINITY },
    ]);
    for (const tile of layout.tiles) {
      expect(tile.width).toBe(256);
      expect(tile.height).toBe(256);
    }
  });
});
