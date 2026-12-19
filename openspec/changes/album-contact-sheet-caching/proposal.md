## Why

A single cold visit to `/photos` on a typical 4–9 album wall currently triggers **90–180 individual HTTP requests to Bunny.net** (and up to `2×` on zoom-in) because `GalleryCanvas` mounts a phantom `{1,1}` Macro tier before viewport measurement, sweeps from `DEFAULT_CAMERA (0, 0, 44)` via `flyTo`, culls with a generous fixed `margin = 3`, ignores the `thumbHash`/`dominantColor` metadata already shipped in `GET /api/wall`, and fetches up to `20` individual `?width=256` images per album instead of caching each album's grid layout into a single sprite. Eliminating these leaks and baking one content-addressed WebP contact sheet per album cuts cold-load Bunny.net requests by **~95%** (down to 1 WebP per visible album) while keeping the exact 3-album Row-0 Overview framing unchanged.

## What Changes

- **Eliminate initial-load phantom fetches & tighten culling (`GalleryCanvas.tsx`, `visibleIslands.ts`)**:
  - Gate island mounting on `viewportMeasured` (skipping the `{ width: 1, height: 1 }` phantom Macro burst).
  - Snap the initial Row-0 entry camera synchronously on first measurement instead of sweeping from `DEFAULT_CAMERA (0, 0, 44)` (retaining smooth `620ms` `flyTo` for explicit `Overview` / `0` presses).
  - Replace hardcoded `margin = 3` (`300px` world padding) with zoom-aware `computeCullMargin(camera, viewport)` (`clamp(visibleHeight * 0.06, 0.4, 1.5)`).
- **Zero-network `ThumbHash` & `dominantColor` previews (`thumbHashCache.ts`, `MacroIsland.tsx`, `FramedPrint.tsx`)**:
  - Decode each photo's already-persisted `thumbHash` via the already-installed `thumbhash` package (bounded 512-entry LRU cache) to paint rich instant placeholders synchronously in `MacroIsland` and behind `FramedPrint` with `0` network requests.
- **Pre-baked, content-addressed Album Contact-Sheet WebP (`contactSheetLayout.ts`, `contactSheetBuilder.ts`, DB migration)**:
  - Add nullable `contact_sheet_path` and `contact_sheet_hash` columns to `albums` and expose `contactSheetPath` on `WallAlbum` and `AdminAlbumDto`.
  - Pack up to `MAX_PHOTOS_PER_ALBUM` (`20`) tiles in a deterministic `5 × 4` slot grid (`TILE_MAX = 256`, `TILE_GUTTER = 4`, `SLOT_STRIDE = 260`), preserving each photo's exact uncropped aspect ratio with zero neighbor bleed, composited via `sharp` into `/albums/{albumId}/sheet-{hash}.webp` (`quality: 78`).
  - Automatically build/refresh the contact sheet on album publish, photo add/delete on a published album, and photo reorder on a published album (best-effort non-fatal, deleting the previous sheet file); expose an authenticated backfill endpoint `POST /api/admin/contact-sheets/rebuild` and a quiet **Rebuild Album Contact Sheets** button in Curator Studio **Settings**.
  - Render `MacroIsland` and `FramedPrint` (`lodWidth <= 256 && !focused`) strictly from the album's single contact-sheet WebP (`1` request per album instead of `20`), seamlessly upgrading only zoomed-in (`lodWidth >= 800`) or focused (`2048px`) prints to individual Bunny.net URLs, with automatic graceful fallback when `contactSheetPath` is `null` (drafts, demo fixtures, pre-backfill albums).

## Capabilities

### New Capabilities
*(None — extends existing storage, manifest, admin API, renderer, and studio capabilities.)*

### Modified Capabilities
- `wall-manifest-and-db`: Add nullable `contact_sheet_path` and `contact_sheet_hash` columns on `albums` and expose `contactSheetPath` on `WallAlbum`.
- `storage-and-cdn-pipeline`: Add deterministic shared contact-sheet packing (`contactSheetLayout.ts`) and server-side `sharp` WebP sprite builder (`contactSheetBuilder.ts`) writing immutable `/albums/{albumId}/sheet-{hash}.webp` objects with stale-sheet cleanup.
- `admin-auth-and-crud-api`: Trigger contact-sheet rebuilds on publish and published-album photo mutations/reorders, and add authenticated `POST /api/admin/contact-sheets/rebuild` backfill endpoint.
- `instanced-photo-renderer`: Gate initial island mounting on viewport measurement, snap initial Row-0 entry camera, use zoom-aware `computeCullMargin`, decode `ThumbHash` placeholders locally, and render `MacroIsland` + `FramedPrint` (`lodWidth <= 256`) from each album's single contact-sheet WebP before upgrading zoomed/focused prints to `800px`/`2048px`.
- `gallery-hud-and-curator-ui`: Add **Rebuild Album Contact Sheets** action under Curator Studio **Settings** and bypass stale contact sheets on unsaved reordered `AlbumEditor` drafts in Studio live preview.

## Impact

- **Database**: Additive migration (`albums.contact_sheet_path`, `albums.contact_sheet_hash` nullable; zero breaking changes).
- **Dependencies**: Zero new npm dependencies (`sharp` and `thumbhash` are already installed in `package.json`).
- **Storage**: 1 additional `~80–150 KB` WebP per published album under `/albums/{albumId}/sheet-{hash}.webp` (automatically removed on album deletion by existing `deletePrefix`).
- **Codebase**: Touches `src/db/*`, `src/lib/{layout,cdn,manifest}*`, `src/app/api/admin/*`, `src/components/{wall,admin}/*`, `src/components/PhotoWallApp.tsx`, and `src/styles/wall.css`. All existing audit gates (`publicBoundaryAudit`, `cssBoundaryAudit`, `sheenGlareAudit`, `touchAudit`, `rawUrlAudit`) remain intact.
