## ADDED Requirements

### Requirement: Deterministic shared album contact-sheet packing geometry
A pure shared module `src/lib/cdn/contactSheetLayout.ts` SHALL define deterministic sprite packing geometry used identically by server compositing and client rendering:
- Constants: `SHEET_MAX_COLS = 5`, `TILE_MAX = 256`, `TILE_GUTTER = 4`, `SLOT_STRIDE = 260`.
- `computeContactSheetLayout(photos)` SHALL pack `N` photos (`1..MAX_PHOTOS_PER_ALBUM`) into `cols = Math.min(5, Math.max(1, N))` columns and `rows = Math.max(1, Math.ceil(N / 5))` rows, producing `sheetWidth = cols * 260 - 4` and `sheetHeight = rows * 260 - 4`.
- Each tile `i` SHALL preserve the photo's exact uncropped aspect ratio (`ratio >= 1` → `width = 256`, `height = Math.max(1, Math.round(256 / ratio))`; `ratio < 1` → `height = 256`, `width = Math.max(1, Math.round(256 * ratio))`), positioned at `(col * 260, row * 260)` with `4px` inter-tile gutters preventing bilinear edge bleed.
- Each tile SHALL export exact CSS sprite transform percentages (`cssWidthPct = (sheetWidth / width) * 100`, `cssHeightPct = (sheetHeight / height) * 100`, `cssTranslateXPct = -(x / sheetWidth) * 100`, `cssTranslateYPct = -(y / sheetHeight) * 100`) so scaling a single shared `<img>` inside `.photo-window { overflow: hidden }` displays the exact uncropped print pixels with zero distortion.

#### Scenario: Mixed landscape, portrait, and square photos pack with exact aspect ratios and 4px anti-bleed gutters
- **WHEN** `computeContactSheetLayout` runs for `[1.5, 0.75, 1.0, 1.5, 0.6667, 1.5]` (6 photos)
- **THEN** it SHALL compute `cols = 5`, `rows = 2`, `sheetWidth = 1296`, `sheetHeight = 516`, tile 0 at `(0, 0)` sized `256×171`, tile 1 at `(260, 0)` sized `192×256`, tile 5 at `(0, 260)` sized `256×171`, and `(cssWidthPct / cssHeightPct) * (width / height)` SHALL equal `sheetWidth / sheetHeight` within floating-point epsilon for every tile

### Requirement: Server-side content-addressed WebP contact-sheet builder with stale-file cleanup
A server-only module `src/lib/cdn/contactSheetBuilder.ts` SHALL build and persist one immutable WebP contact sheet per album using `sharp`:
- `computeContactSheetHash(photos)` SHALL return the first 12 lowercase hex chars of `SHA-256` over the album's ordered active `photoId:contentHash` sequence (`|`-delimited), so any add, delete, or reorder produces a distinct filename.
- `rebuildAlbumContactSheet(albumId)` SHALL:
  1. Skip deleting albums (`status === 'deleting'`) and clear `contactSheetPath`/`contactSheetHash` (deleting any stale sheet) if the album has `0` active photos.
  2. Return early as an idempotent no-op when `album.contactSheetHash === nextHash && album.contactSheetPath` (unless `force: true`).
  3. Load each photo's `256px` source image (using `posterPath ?? storagePath` when `posterPath` is present) from local disk (`STORAGE_DRIVER=local`) or `buildLodUrl(getCdnBase(), ..., 256, aspectRatio)` (`STORAGE_DRIVER=bunny`) with bounded concurrency (`5`).
  4. Composite all tiles at their exact `computeContactSheetLayout` coordinates onto a `#141412` canvas, encode `.webp({ quality: 78, effort: 4 })`, write to `/albums/{albumId}/sheet-{nextHash}.webp` via `getStorageAdapter().putObject`, update `albums.contactSheetPath` & `albums.contactSheetHash`, and best-effort delete any prior `sheet-{oldHash}.webp`.

#### Scenario: Reordering photos produces a new content-addressed sheet and deletes the stale sheet
- **WHEN** a published album with `contactSheetPath = '/albums/a1/sheet-aaaaaaaaaaaa.webp'` has its photos reordered and `rebuildAlbumContactSheet('a1')` runs
- **THEN** a new WebP SHALL be written to `/albums/a1/sheet-{newHash}.webp` (`newHash !== 'aaaaaaaaaaaa'`), the DB row SHALL be updated to the new path and hash, and `/albums/a1/sheet-aaaaaaaaaaaa.webp` SHALL be deleted from storage

#### Scenario: Matching hash short-circuits without touching storage
- **WHEN** `rebuildAlbumContactSheet('a1')` runs while the album's ordered photo hashes already match `album.contactSheetHash`
- **THEN** it SHALL return immediately without re-encoding or calling `storage.putObject`
