> [!NOTE]
> This document specifies **technical system architecture only** (data flow, storage, caching, concurrency, geometry invariants, and invalidation).
> All visual, aesthetic, and UI design decisions are defined in `design.md`.

## Context

On a cold page load of `/photos` on desktop (`1440×900`, `dpr = 2`), Chiaroscuro Gallery frames 3 albums horizontally on Row 0 (`entryFirstRowCount`). Currently, a single visitor triggers `90–180` individual HTTP requests to Bunny.net immediately on load due to: (1) an unmeasured `{1, 1}` SSR render entering `macro` tier and launching imperative `MacroIsland` `new Image()` requests for 6 albums; (2) starting at `DEFAULT_CAMERA (0, 0, 44)` and sweeping via `620ms` `flyTo`; (3) fixed `margin = 3` (`300px` world) pulling Rows 0–2 into initial DOM mounts; (4) ignoring the `thumbHash` and `dominantColor` values already shipped in `GET /api/wall`; and (5) fetching up to 20 individual `?width=256` images per album instead of 1 bundled sprite.

## System Architecture Diagram

```mermaid
flowchart LR
  subgraph WritePath["Write / Mutation Path (Admin API)"]
    Mut["Publish / Add / Delete / Reorder\nOR POST /api/admin/contact-sheets/rebuild"] --> Builder["contactSheetBuilder.ts\n(sharp, concurrency=5)"]
    Builder -->|"Read 256px tiles\n(local disk or CDN)"| Src["Source Images / Posters"]
    Builder -->|"PUT immutable WebP\n/albums/{id}/sheet-{hash}.webp"| Store["StorageAdapter\n(Bunny Storage / Local)"]
    Builder -->|"UPDATE contact_sheet_path/hash\n+ DELETE stale sheet"| DB[("LibSQL / SQLite\nalbums table")]
    Builder --> Reval["revalidateTag('wall', { expire: 0 })"]
  end

  subgraph ReadPath["Read / Render Path (/photos)"]
    DB --> Manifest["GET /api/wall\n(albums[].contactSheetPath + photos[].thumbHash)"]
    Manifest --> Gate["GalleryCanvas\nWait viewportMeasured + snap Row 0\n+ computeCullMargin (0.4..1.5u)"]
    Gate --> Macro["MacroIsland (< 0.25)\n0-req ThumbHash -> 1-req sheet WebP"]
    Gate --> Print["FramedPrint (Album Tier)\n0-req ThumbHash bg -> 1-req sheet WebP (<=256)\n-> individual ?width=800/2048 when zoomed/focused"]
  end
```

## Goals / Non-Goals

**Goals:**
- Reduce cold-load Bunny.net HTTP requests on a 3–6 visible-album wall from `~120–180` down to `3–6` single-file WebP requests (~95% reduction) without changing the 3-album Row-0 Overview composition.
- Eliminate the `{1, 1}` unmeasured phantom Macro burst and initial `(0, 0, 44)` camera sweep.
- Put the already-persisted `thumbHash` and `dominantColor` fields to work for instant `0`-network placeholders across `MacroIsland` and `FramedPrint`.
- Keep sprite geometry 100% deterministic and uncropped across all portrait, square, and landscape aspect ratios, with zero new npm dependencies (`sharp` and `thumbhash` are already installed).
- Maintain 100% graceful fallback for draft albums, demo fixtures (`?demo=4`, `?demo=1000`), and pre-backfill published albums (`contactSheetPath: null`).

**Non-Goals:**
- Changing `entryFirstRowCount` or default Overview zoom level.
- Adding a client Service Worker / Cache API interception layer.
- Changing Print Focus (`2048px`) or `PrintSharpOverlay` sharpness behavior.

## Technical Decisions

1. **Deterministic Shared Packing Module (`src/lib/cdn/contactSheetLayout.ts`)**
   - *Decision:* Pack up to `20` photos into a `5 × 4` slot grid (`TILE_MAX = 256`, `TILE_GUTTER = 4`, `SLOT_STRIDE = 260`), placing each photo uncropped at `(col * 260, row * 260)` sized to its exact `aspectRatio` within `256×256`.
   - *Rationale:* A `4px` gutter prevents GPU bilinear texture bleeding from neighbor prints at fractional scales; exact uncropped dimensions allow `.photo-window { overflow: hidden }` + `<img className="photo-sprite-img">` (`width: (sheetW/tileW)*100%`, `height: (sheetH/tileH)*100%`, `translate3d(-(x/sheetW)*100%, -(y/sheetH)*100%, 0)`) to render every aspect ratio distortion-free with zero extra per-photo coordinate payload in `GET /api/wall`.
   - *Alternative rejected:* Square `fit: 'cover'` tiles — would visibly crop portrait (`2:3`) and wide landscape (`3:2`) prints inside aspect-preserving `.photo-window` frames.

2. **Content-Addressed Immutable Filenames (`/albums/{albumId}/sheet-{hash}.webp`)**
   - *Decision:* Derive `hash` as the first 12 hex chars of `SHA-256` over ordered `photoId:contentHash` entries; store under the album's existing `/albums/{albumId}/` prefix; best-effort delete the old sheet after DB update.
   - *Rationale:* Guarantees Bunny Pull Zone never serves stale cached sheets after a reorder/add/delete without relying on purge latency, and ensures existing `purgeAlbumTombstone` (`deletePrefix('/albums/{albumId}/')`) cleans up sheets automatically on album deletion.

3. **Best-Effort Non-Fatal Server Rebuilds + Explicit Backfill Endpoint**
   - *Decision:* Invoke `rebuildAlbumContactSheet` on publish and published-album photo mutations/reorders inside a non-fatal `try/catch`, plus expose `POST /api/admin/contact-sheets/rebuild` for backfilling existing published albums.
   - *Rationale:* A transient CDN fetch hiccup while building a sprite must never block a curator from publishing or reordering an album; the wall seamlessly falls back to per-photo `lodUrl` until rebuilt.

4. **Viewport Measurement Gate + Initial Entry Camera Snap (`GalleryCanvas.tsx`)**
   - *Decision:* Keep `.wings-container` empty until the first real `ResizeObserver` measure (`viewportMeasured === true`), snap initial Row-0 framing directly into `cameraRef`/`targetRef`/`snapshot`, and use `computeCullMargin` (`clamp(visibleHeight * 0.06, 0.4, 1.5)`).
   - *Rationale:* Eliminates both the `{1, 1}` phantom Macro burst and the `620ms` sweep across Row 1 on page load while preserving smooth `620ms` `flyTo` on explicit `Overview` / `0` navigation.

5. **Single-Bucket Sprite Gate (`lodWidth <= 256 && !focused`)**
   - *Decision:* Serve Overview/unfocused prints (`lodWidth <= 256`) strictly from the shared album contact sheet (`0` per-photo `?width=256` requests), upgrading seamlessly to individual `?width=800` / `?width=2048` images only when zoomed closely (`lodWidth >= 800`) or in Print Focus.
   - *Rationale:* Eliminates the `256 → 800` double-fetch penalty while preserving full `800px` / `2048px` crispness on close inspection.

## Risks / Trade-offs

- **[Risk] Server rebuild latency on Vercel during `PATCH publish` of a 20-photo album** → *Mitigation:* Fetch `?width=256` tiles (`~15 KB` each = `~300 KB` total) with concurrency `5` and compose in `sharp` (~200–500 ms total, well within serverless timeouts); best-effort catch ensures publish never fails.
- **[Risk] Unsaved `AlbumEditor` drag reorder showing stale contact-sheet positions in Studio preview** → *Mitigation:* `CuratorStudio.tsx` strips `contactSheetPath: null` on the optimistic edited album whenever `editorDraft` has unsaved photo changes.
- **[Risk] `living-video-prints` interoperability** → *Mitigation:* `contactSheetBuilder.ts` reads `photo.posterPath ?? photo.storagePath`, so video prints composite their sanitized JPEG poster into the album contact sheet cleanly.

## Migration & Rollback Plan

1. **Migration:** Additive Drizzle SQLite migration adding nullable `albums.contact_sheet_path` and `albums.contact_sheet_hash` (shipped via `outputFileTracingIncludes` and auto-applied by `getDb()`).
2. **Backfill:** Sign into `/photos/admin` → **Settings** → click **Rebuild Contact Sheets** once after deploy to populate sheets for previously published albums.
3. **Rollback:** If reverted, `contactSheetPath` is ignored and existing per-photo `lodUrl` rendering works identically; any `sheet-*.webp` files in storage are harmless and cleaned up on album delete.
