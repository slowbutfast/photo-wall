## 1. Test Scaffolding (TDD)

- [x] 1.1 Write failing unit tests in `src/lib/cdn/__tests__/contactSheetLayout.test.ts` covering `SHEET_MAX_COLS = 5`, `TILE_MAX = 256`, `TILE_GUTTER = 4`, `SLOT_STRIDE = 260`, `computeContactSheetLayout` across `1..20` mixed-aspect photos, uncropped tile pixel boxes, and CSS sprite percentage aspect-ratio invariance
- [x] 1.2 Write failing unit tests in `src/lib/cdn/__tests__/contactSheetBuilder.test.ts` covering order-sensitive `computeContactSheetHash`, `sharp` WebP sprite compositing, DB updates, idempotent hash no-op, stale sheet deletion on reorder, empty-album clearing, and `posterPath` preference
- [x] 1.3 Write failing unit tests in `src/components/wall/__tests__/thumbHashCache.test.ts` covering `decodeThumbHashDataUrl`, `decodeThumbHashCanvas`, bounded `512`-entry LRU eviction, and safe `null` fallback on malformed/empty input
- [x] 1.4 Add failing tests in `src/components/wall/__tests__/visibleIslands.test.ts` covering `computeCullMargin` `[0.4, 1.5]` clamping and tighter Row-0 Overview culling
- [x] 1.5 Add failing tests in `src/components/wall/__tests__/MacroIsland.test.tsx` verifying synchronous `ThumbHash`/`dominantColor` cell painting, exactly `1` `Image` request when `contactSheetUrl` is provided, and per-photo fallback when `contactSheetUrl` is `null`
- [x] 1.6 Add failing integration tests in `src/app/api/__tests__/routes.test.ts` covering contact-sheet generation on publish/add/delete/reorder of published albums and `POST /api/admin/contact-sheets/rebuild` (`401`/`403` guard, backfill counts, `{ force: true }`)

## 2. Database Schema, Migration & Shared Packing Geometry

- [x] 2.1 Add nullable `contactSheetPath` (`contact_sheet_path`) and `contactSheetHash` (`contact_sheet_hash`) columns to `albums` in `src/db/schema.ts`, generate/register the additive Drizzle migration in `drizzle/` and `drizzle/meta/_journal.json`, and expose `contactSheetPath` in `src/lib/layout/types.ts`, `src/db/repository.ts`, and `src/lib/manifest.ts`
- [x] 2.2 Implement pure shared sprite packing math in `src/lib/cdn/contactSheetLayout.ts`

## 3. Server Contact-Sheet Builder & Admin Mutation Hooks

- [x] 3.1 Implement `src/lib/cdn/contactSheetBuilder.ts` (`computeContactSheetHash`, `rebuildAlbumContactSheet` with `sharp` WebP compositing, bounded concurrency `5`, idempotent hash short-circuit, and stale-sheet deletion)
- [x] 3.2 Hook best-effort `rebuildAlbumContactSheet` into `src/app/api/admin/albums/[id]/route.ts` (publish), `src/app/api/admin/albums/[id]/photos/route.ts` (add on published), `src/app/api/admin/photos/[id]/route.ts` (delete on published), and `src/app/api/admin/albums/[id]/photo-order/route.ts` (reorder on published) before `revalidateTag('wall', { expire: 0 })`
- [x] 3.3 Create `src/app/api/admin/contact-sheets/rebuild/route.ts` (`guardAdminMutation` backfill endpoint returning `{ rebuilt, skipped, failed }`)

## 4. Initial-Load Leak Fixes, ThumbHash Cache & Single-Request Wall Renderer

- [x] 4.1 Implement `src/components/wall/thumbHashCache.ts` (512-entry LRU over `thumbHashToDataURL` / `thumbHashToRGBA`) and add `computeCullMargin` in `src/components/wall/visibleIslands.ts`
- [x] 4.2 Expose `contactSheetUrl(album)` in `src/components/wall/useWallManifest.ts` and thread it through `src/components/PhotoWallApp.tsx`, `src/components/wall/PlaygroundGallery.tsx`, and `src/components/wall/GalleryCanvas.tsx`
- [x] 4.3 Update `src/components/wall/GalleryCanvas.tsx` to gate `.wings-container` mounts on `viewportMeasured`, snap the initial Row-0 entry camera synchronously on first measure (retaining `flyTo` for `overviewNonce > 0`), and pass `computeCullMargin` into `visibleIslands`
- [x] 4.4 Update `src/components/wall/MacroIsland.tsx`, `src/components/wall/FramedPrint.tsx`, and `src/styles/wall.css` to paint zero-network `ThumbHash`/`dominantColor` backdrops, render Overview/Macro strictly from the single `contactSheetUrl` sprite at `lodWidth <= 256 && !focused` (`max-width: none; max-height: none` on `.photo-sprite-img`, zero new `:hover` rules), and upgrade seamlessly to individual `800px`/`2048px` prints when zoomed/focused

## 5. Curator Studio Backfill Control & Live Draft Preview Bypass

- [x] 5.1 Update `src/components/admin/CuratorStudio.tsx` to pass `contactSheetUrl={manifest.contactSheetUrl}` to `<GalleryCanvas mode="preview">`, clear `contactSheetPath: null` on unsaved `editorDraft` albums in `previewAlbums`, and add the **Rebuild Contact Sheets** action under **Settings**

## 6. Verification & Empirical Audit

- [x] 6.1 Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`, verifying all new tests and architectural audit gates (`publicBoundaryAudit`, `cssBoundaryAudit`, `sheenGlareAudit`, `touchAudit`, `rawUrlAudit`) pass with zero regressions
- [x] 6.2 Populate `verification.md` with the Requirement Adherence Audit Matrix, resolved assumptions (including measured WebP contact-sheet byte size on a real test album), and verbatim execution logs
