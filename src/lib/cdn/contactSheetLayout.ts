/**
 * Deterministic shared contact-sheet packing geometry.
 *
 * This module is pure and isomorphic: both the server `sharp` compositor and
 * the client `<canvas>` / CSS sprite renderers use these exact slot boxes so a
 * client tile never drifts from the pixel it addresses in the baked WebP.
 */

/** Maximum album contact-sheet columns (and tiles per row). */
export const SHEET_MAX_COLS = 5;
/** Long edge of every uncropped tile in sheet pixels. */
export const TILE_MAX = 256;
/** Anti-bleed gutter between adjacent tiles, in sheet pixels. */
export const TILE_GUTTER = 4;
/** Slot stride (`TILE_MAX + TILE_GUTTER`). */
export const SLOT_STRIDE = TILE_MAX + TILE_GUTTER;

export interface ContactSheetLayoutPhoto {
  aspectRatio: number;
}

export interface ContactSheetTile {
  /** Zero-based tile index matching the album's ordered photo array. */
  index: number;
  col: number;
  row: number;
  /** Top-left position in sheet pixels. */
  x: number;
  y: number;
  /** Exact uncropped tile dimensions in sheet pixels. */
  width: number;
  height: number;
  /** CSS sprite width percentage for a `.photo-window` of this tile's aspect. */
  cssWidthPct: number;
  /** CSS sprite height percentage. */
  cssHeightPct: number;
  /** CSS `translate3d` X percentage. */
  cssTranslateXPct: number;
  /** CSS `translate3d` Y percentage. */
  cssTranslateYPct: number;
}

export interface ContactSheetLayout {
  cols: number;
  rows: number;
  sheetWidth: number;
  sheetHeight: number;
  tiles: ContactSheetTile[];
}

function finiteAspectRatio(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * Pack `N` album photos (`1..MAX_PHOTOS_PER_ALBUM`) into a deterministic grid
 * of at most 5 columns. Every tile preserves its exact uncropped aspect ratio
 * inside a `256px` longest edge, leaving a `4px` anti-bleed gutter around each
 * slot. An empty album still produces a valid 1×1 layout with no tiles.
 */
export function computeContactSheetLayout(
  photos: readonly ContactSheetLayoutPhoto[],
): ContactSheetLayout {
  const count = photos.length;
  const cols = Math.min(SHEET_MAX_COLS, Math.max(1, count));
  const rows = Math.max(1, Math.ceil(count / SHEET_MAX_COLS));
  const sheetWidth = cols * SLOT_STRIDE - TILE_GUTTER;
  const sheetHeight = rows * SLOT_STRIDE - TILE_GUTTER;

  const tiles: ContactSheetTile[] = photos.map((photo, index) => {
    const ratio = finiteAspectRatio(photo.aspectRatio);
    const width = ratio >= 1 ? TILE_MAX : Math.max(1, Math.round(TILE_MAX * ratio));
    const height = ratio >= 1 ? Math.max(1, Math.round(TILE_MAX / ratio)) : TILE_MAX;
    const col = index % SHEET_MAX_COLS;
    const row = Math.floor(index / SHEET_MAX_COLS);
    const x = col * SLOT_STRIDE;
    const y = row * SLOT_STRIDE;

    return {
      index,
      col,
      row,
      x,
      y,
      width,
      height,
      cssWidthPct: (sheetWidth / width) * 100,
      cssHeightPct: (sheetHeight / height) * 100,
      cssTranslateXPct: -(x / sheetWidth) * 100,
      cssTranslateYPct: -(y / sheetHeight) * 100,
    };
  });

  return { cols, rows, sheetWidth, sheetHeight, tiles };
}
