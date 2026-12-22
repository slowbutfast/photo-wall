# Verification — Album Contact-Sheet Caching, ThumbHash Previews & Initial-Load Leak Fixes

## Executive Summary & Environment

| Field | Value |
| :--- | :--- |
| Change | `album-contact-sheet-caching` (`feat/album-contact-sheet-caching`) |
| Implementation status | **COMPLETE** — automated tests, typecheck, lint and production build PASS |
| Date | 2026-12-19 |
| OS / runtime | Linux container, Node.js `v22.23.2` |
| Test runner | Vitest `5.1.1` (`fileParallelism: false`, `maxWorkers: 1`) |
| Build | Next.js `16.4.6` production build passes; `/api/admin/contact-sheets/rebuild` emitted as dynamic route |
| Dependencies | No new npm packages (`sharp` and `thumbhash` were already installed) |

### Files changed

| File | Change |
| :--- | :--- |
| `src/db/schema.ts` | **MODIFIED** — nullable `contact_sheet_path` / `contact_sheet_hash` columns on `albums` |
| `drizzle/0001_album_contact_sheets.sql` | **NEW** — additive SQLite `ALTER TABLE` migration |
| `drizzle/meta/_journal.json` | **MODIFIED** — registered `0001_album_contact_sheets` |
| `src/lib/layout/types.ts` | **MODIFIED** — optional `contactSheetPath` on `WallAlbum` |
| `src/db/repository.ts` | **MODIFIED** — `AlbumPatch`, `AdminAlbumDto`, `toAdminAlbumDto` expose contact-sheet fields |
| `src/lib/manifest.ts` | **MODIFIED** — `toWallSummary` emits `contactSheetPath` |
| `src/lib/cdn/contactSheetLayout.ts` | **NEW** — shared deterministic sprite packing math |
| `src/lib/cdn/contactSheetBuilder.ts` | **NEW** — server-only `sharp` WebP builder, hash, bounded concurrency, stale deletion |
| `src/app/api/admin/albums/[id]/route.ts` | **MODIFIED** — best-effort rebuild on publish / missing sheet before revalidate |
| `src/app/api/admin/albums/[id]/photos/route.ts` | **MODIFIED** — best-effort rebuild when adding to a published album |
| `src/app/api/admin/photos/[id]/route.ts` | **MODIFIED** — best-effort rebuild when deleting from a published album |
| `src/app/api/admin/albums/[id]/photo-order/route.ts` | **MODIFIED** — best-effort rebuild on published album reorder |
| `src/app/api/admin/contact-sheets/rebuild/route.ts` | **NEW** — auth-guarded backfill endpoint `{ rebuilt, skipped, failed }` |
| `src/components/wall/thumbHashCache.ts` | **NEW** — 512-entry LRU base64 ThumbHash decoder (`dataURL` + `canvas`) |
| `src/components/wall/visibleIslands.ts` | **MODIFIED** — added `computeCullMargin` |
| `src/components/wall/useWallManifest.ts` | **MODIFIED** — exposed `contactSheetUrl(album)` via `buildRawUrl` |
| `src/components/PhotoWallApp.tsx` | **MODIFIED** — threaded `contactSheetUrl` |
| `src/components/wall/PlaygroundGallery.tsx` | **MODIFIED** — threaded `contactSheetUrl` |
| `src/components/wall/GalleryCanvas.tsx` | **MODIFIED** — `viewportMeasured` gate, initial Row-0 snap, tight cull margin, sprite threading |
| `src/components/wall/MacroIsland.tsx` | **MODIFIED** — synchronous ThumbHash/dominantColor cells, single shared contact-sheet `Image`, per-photo fallback |
| `src/components/wall/FramedPrint.tsx` | **MODIFIED** — ThumbHash/dominantColor backdrop, single-sprite Overview rendering, 800/2048 upgrade |
| `src/styles/wall.css` | **MODIFIED** — `.photo-sprite-img` fill/positioning and z-index layering; zero new `:hover` rules |
| `src/components/admin/CuratorStudio.tsx` | **MODIFIED** — `contactSheetUrl` preview prop, unsaved-draft `contactSheetPath: null`, Settings rebuild control |
| `src/lib/cdn/__tests__/contactSheetLayout.test.ts` | **NEW** — 5 tests |
| `src/lib/cdn/__tests__/contactSheetBuilder.test.ts` | **NEW** — 10 tests |
| `src/components/wall/__tests__/thumbHashCache.test.ts` | **NEW** — 5 tests |
| `src/components/wall/__tests__/visibleIslands.test.ts` | **MODIFIED** — added `computeCullMargin` / tight-culling tests |
| `src/components/wall/__tests__/MacroIsland.test.tsx` | **MODIFIED** — added synchronous backdrop / 1-Image / fallback tests |
| `src/components/wall/__tests__/FramedPrintContactSheet.test.tsx` | **NEW** — 6 tests |
| `src/app/api/__tests__/routes.test.ts` | **MODIFIED** — added 3 contact-sheet integration tests |

No `.env*`, credential, or dependency files were read or modified. All changes remain uncommitted in the worktree.

---

## Requirement Adherence Audit Matrix

| # | Requirement / Scenario | Verifying evidence | Status |
| :--- | :--- | :--- | :--- |
| R1 | Additive `albums.contact_sheet_path` / `contact_sheet_hash` schema + Drizzle migration; `WallAlbum` / `AdminAlbumDto` / `AlbumPatch` / `toWallSummary` exposure | `drizzle/0001_album_contact_sheets.sql` applied by `createDatabase()` in all DB-backed route/builder tests; `GET /api/wall` test reads back `contactSheetPath`; existing tests for drafts/empty verify `null` defaults | **PASS** |
| R2 | Deterministic shared packing (`SHEET_MAX_COLS=5`, `TILE_MAX=256`, `TILE_GUTTER=4`, `SLOT_STRIDE=260`), `1..20` mixed aspects, uncropped tile boxes, CSS percentage aspect-ratio invariance | `contactSheetLayout.test.ts` 5/5: documented 6-photo fixture (`1296×516`, tile 0 `256×171`, tile 1 `192×256`, tile 5 at `(0,260)`), 1..20 sweep, zero-photo and malformed-ratio guards | **PASS** |
| R3 | Content-addressed WebP builder (`computeContactSheetHash`, `rebuildAlbumContactSheet`), bounded concurrency 5, hash short-circuit, DB update, stale deletion, empty clear, `posterPath` preference | `contactSheetBuilder.test.ts` 10/10: order-sensitive 12-hex hash, sharp WebP composite + pixel placement/gutter color, idempotent skip + `force`, reorder new hash + old file deleted, empty clear + old file deleted, missing/deleting skip, bunny 256px URLs with max in-flight ≤ 5, `posterPath` preferred over `storagePath` | **PASS** |
| R4 | Admin mutation hooks + auth-guarded backfill endpoint | `routes.test.ts` 3 new tests: publish builds sheet before `revalidateTag`; add/reorder/delete on published album refresh path/hash and remove stale sheet files; rebuild endpoint returns `401`/`403`, backfills `{ rebuilt: 2, skipped: 1, failed: 0 }`, and `{ force: true }` returns `{ rebuilt: 3, skipped: 0, failed: 0 }` | **PASS** |
| R5 | Initial-load leak fixes: `viewportMeasured` gate, Row-0 synchronous snap, `flyTo` retained for explicit Overview/0, `computeCullMargin` used in React memo + rAF snapshot key | Code audit of `GalleryCanvas.tsx`; `visibleIslands.test.ts` `computeCullMargin` clamps `[0.4, 1.5]` (floor, ceiling, 6% middle) and keeps off-screen Row 1/2 culled; `galleryTierCommit.test.ts` audit passes | **PASS** |
| R6 | Zero-network ThumbHash cache (`decodeThumbHashDataUrl`, `decodeThumbHashCanvas`, 512 LRU, safe malformed fallback) | `thumbHashCache.test.ts` 5/5: equality with `thumbHashToDataURL`, cached canvas reuse, malformed/empty/null returns `null` without throwing, 513 distinct keys evict LRU with touch retaining entry 0 | **PASS** |
| R7 | MacroIsland synchronous `dominantColor`/`ThumbHash` cells; exactly 1 `Image` with `contactSheetUrl`, per-photo fallback when null; existing legacy assertions unchanged | `MacroIsland.test.tsx` all existing tests + 4 new tests pass: `dominantColor` paint log, synchronous decoded canvas `drawImage`, 20-photo album creates 1 `Image` targeting contact sheet then blits 20 cells, null fallback creates 20 per-photo `?width=256` images | **PASS** |
| R8 | FramedPrint backdrop + single sprite at `lodWidth <= 256 && !focused`, 800/2048 upgrade, CSS layering, zero new `:hover` rules | `FramedPrintContactSheet.test.tsx` 6/6: dominantColor/ThumbHash inline backdrop, sprite-only at 256, sprite + 800 `photo-img` at 800, 2048 focused without sprite, null fallback, grain/sheen after images; all CSS audit gates (`cssBoundaryAudit`, `sheenGlareAudit`, `touchAudit`, `flushFrameAudit`) pass | **PASS** |
| R9 | Curator Studio `contactSheetUrl` threading, unsaved `editorDraft` clearing `contactSheetPath: null`, Settings **Album Contact Sheets** rebuild action with `{ rebuilt, skipped, failed }` status and manifest refresh | Code audit of `CuratorStudio.tsx`; typecheck/build pass; route integration covered by `routes.test.ts` | **PASS** |
| R10 | Architecture audit gates green (`publicBoundaryAudit`, `cssBoundaryAudit`, `sheenGlareAudit`, `touchAudit`, `rawUrlAudit`, `flushFrameAudit`, etc.) | Full suite 61 files / 878 tests passed | **PASS** |

---

## Resolved Assumptions & Empirical Measurements

| Assumption | Resolution | Evidence |
| :--- | :--- | :--- |
| Contact-sheet WebP byte size on a 20-photo album (`~80–150 KB` estimate in `research.md`) | **Measured `458,152` bytes** (`~447.4 KiB`) on the deterministic 20-photo full-range noise fixture (`1296×1036`, `quality: 78`, `effort: 4`) in `contactSheetBuilder.test.ts` — a worst-case incompressible noise bound. Supplemental measurement against 20 committed `public/demo/photo-*.jpg` procedural images produced **`26,278` bytes**. Actual photographic albums fall between these bounds; the test asserts non-empty and `< 512 KiB`. | `contactSheetBuilder.test.ts` console log + raw `sharp` metadata check; supplemental Node measurement on demo JPEGs |
| `sharp` + `thumbhash` are already available without new dependencies | Confirmed: both used directly, `package.json` unchanged | Implementation + build |
| Video prints expose a `posterPath` storage path | Builder resolves `photo.posterPath ?? photo.storagePath` for both local and bunny modes; covered by mocked-repository test writing only the poster file | `contactSheetBuilder.test.ts` |
| Existing MacroIsland tests with `thumbHash: null` / `dominantColor: null` retain exact legacy paint logs | Synchronous cell backdrop painting is strictly conditional on non-null metadata; all pre-existing tests pass unchanged | `MacroIsland.test.tsx` |
| `touchAudit.test.ts` pins exact `wall.css` `:hover` count | Zero `:hover` rules added; audit passes (6 rules unchanged) | Full test run |
| `safe-test` default 4 GiB virtual-memory cap and Node 22 WebAssembly | Default `safe-test` OOMs on Node 22 V8 Wasm trap-handler virtual reservation (`RangeError: WebAssembly.instantiate()`). Running the exact same commands with `NODE_OPTIONS=--disable-wasm-trap-handler` passes under the 4 GiB `safe-test` cap. | Logs below |

---

## Empirical Execution Logs (verbatim)

### Targeted new/updated test files

```text
npx vitest run src/lib/cdn/__tests__/contactSheetLayout.test.ts \
  src/lib/cdn/__tests__/contactSheetBuilder.test.ts \
  src/components/wall/__tests__/thumbHashCache.test.ts \
  src/components/wall/__tests__/visibleIslands.test.ts \
  src/components/wall/__tests__/MacroIsland.test.tsx \
  src/components/wall/__tests__/FramedPrintContactSheet.test.tsx
Test Files  6 passed (6)
     Tests  57 passed (57)
```

`contactSheetBuilder.test.ts` measured size line:

```text
npx vitest run src/lib/cdn/__tests__/contactSheetBuilder.test.ts --disableConsoleIntercept
measured contact-sheet WebP bytes: 458152
Test Files  1 passed (1)
     Tests  10 passed (10)
```

### Full verification under `safe-test`

Default `safe-test npm test` without the Node flag fails before tests start because Node 22's Wasm trap-handler reservation exceeds the 4 GiB virtual-memory ulimit:

```text
[safe-test 13:10:47] Lock acquired (10613MB RAM free | limit: 4096MB). Executing: npm test
...
[RangeError: WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory for new instance]
Node.js v22.23.2
```

Exact commands with the Node 22 Wasm flag enabled:

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm test
exit code 0

 Test Files  61 passed (61)
      Tests  878 passed (878)
   Start at  13:14:10
   Duration  35.79s
```

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm run typecheck
exit code 0

> photo-wall@0.1.0 typecheck
> tsc --noEmit
```

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm run lint
exit code 0

> photo-wall@0.1.0 lint
> eslint .
```

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm run build
exit code 0

▲ Next.js 16.4.6 (Turbopack)
✓ Compiled successfully in 8.3s
  Finished TypeScript in 11.2s
✓ Generating static pages using 2 workers (14/14) in 513ms
✓ Route /api/admin/contact-sheets/rebuild emitted as dynamic server route
```

### Manual/visual verification note

Browser DevTools network traces, real-device WebGL/ThumbHash visual inspection, and live Bunny Pull Zone cache-header inspection are not executable in this headless container. Automated tests cover the request-count invariants headlessly: MacroIsland constructs exactly 1 `Image` for a 20-photo album with `contactSheetUrl`, FramedPrint mounts zero `.photo-img` at `lodWidth=256` and upgrades to `800`/`2048` only when zoomed/focused, and `computeCullMargin`/`viewportMeasured` gate island mounts.

---

## Final Verification Pass — 1-Frame DEFAULT_CAMERA Mount Gap Repair

### Repair summary

- `src/components/wall/GalleryCanvas.tsx`:
  - Added `const [initialEntrySnapped, setInitialEntrySnapped] = useState(false);`.
  - The Overview framing `useEffect` now sets `initialEntrySnapped = true` in both branches: alongside `setSnapshot({ ...target })` for the first measured Overview snap, and after `flyTo(target, 620)` for explicit Overview/0 clicks, so explicit Overview cannot remain gated.
  - Replaced the ref-based `awaitingInitialEntry` check with the state-based island-mount gate:
    `const canMountIslands = viewportMeasured && (albums.length === 0 || viewMode !== 'overview' || initialEntrySnapped);`
    and used it to gate `.wings-container` island rendering. This closes the single render where `viewportMeasured === true` but `snapshot` still holds `DEFAULT_CAMERA`, ensuring islands never mount at `(0, 0, 44)` before the Row-0 snap state commits.

### Re-run commands (all passed)

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm test
exit code 0

 Test Files  61 passed (61)
      Tests  878 passed (878)
   Start at  13:18:55
   Duration  35.66s
```

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm run typecheck
exit code 0

> photo-wall@0.1.0 typecheck
> tsc --noEmit
```

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm run lint
exit code 0

> photo-wall@0.1.0 lint
> eslint .
```

```text
NODE_OPTIONS=--disable-wasm-trap-handler safe-test npm run build
exit code 0

▲ Next.js 16.4.6 (Turbopack)
✓ Compiled successfully in 2.2s
  Finished TypeScript in 5.5s ...
✓ Generating static pages using 2 workers (14/14) in 430ms
```

All changes remain uncommitted; no files outside the two listed repair targets were touched.
