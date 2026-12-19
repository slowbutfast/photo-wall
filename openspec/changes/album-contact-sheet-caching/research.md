## Source material

> **User request (2026-12-19):**
> "/plan i'm reviewing the implementation on another agent. can you investigate if when a single person loads the websites, we make a full request of all of the photos on the website? like what other ways can we cache the existing layout of photos so we don't do a request to bunny.net of all of the photos? or maybe we zoom in the default layout on the website so we don't need to load all of the photos at once"

> **User design decisions (2026-12-19, clarifying Q&A):**
> - **Default landing zoom:** "Keep current 3-album Row-0 Overview framing — rely purely on leak fixes, ThumbHash, tight culling, and/or album sprites"
> - **Caching & layout-bundling strategy:** "(Recommended) Fix initial-load leaks + zero-network ThumbHash in Macro/placeholders + pre-baked Album Contact-Sheet WebP (1 Bunny request per album at Overview/Macro instead of 20 individual photos)"

> **User command (2026-12-19):**
> "/openspec-ff-change"

### Raised but not acted on

- **Zooming the default entry view into 1 or 2 albums:** Explicitly declined by the user to preserve Chiaroscuro Gallery's 3-album Row-0 Overview composition (`entryFirstRowCount`).
- **Client Service Worker / Cache API interception layer:** Deferred in favor of standard immutable CDN HTTP caching (`Cache-Control: public, max-age=31536000, immutable` on Bunny Pull Zone) plus content-addressed `sheet-{hash}.webp` URLs, avoiding Service Worker lifecycle complexity under `/photos` subpath deployments.

## Glossary

| Term | Means | Does NOT mean |
| :--- | :--- | :--- |
| Album Contact Sheet (`contactSheetPath`) | A single pre-baked, content-addressed WebP sprite (`/albums/{albumId}/sheet-{hash}.webp`) packing up to `MAX_PHOTOS_PER_ALBUM` (`20`) tiles in a deterministic `5 × 4` slot grid (`TILE_MAX = 256`, `TILE_GUTTER = 4`, `SLOT_STRIDE = 260`), preserving each print's exact uncropped aspect ratio so `MacroIsland` and `FramedPrint` (`lodWidth <= 256`) render all 20 prints from 1 CDN HTTP request. | A full-resolution print image (individual `?width=800` and `?width=2048` URLs still load when zoomed in or focused) or a square-cropped grid that clips portrait/landscape edges. |
| Contact-sheet hash (`contactSheetHash`) | First 12 lowercase hex characters of `SHA-256` over the album's ordered active `photoId:contentHash` sequence (`|`-delimited), ensuring any add/delete/reorder mints a fresh immutable filename and safely replaces the previous sheet. | A hash of album title/placard metadata (editing placard text does not invalidate the contact sheet). |
| Phantom Macro burst | The initial unmeasured render in `GalleryCanvas` where `viewport` starts at `{ width: 1, height: 1, dpr: 1 }` and `DEFAULT_CAMERA = { 0, 0, 44 }`, forcing `scale = 0.00033 < 0.25` (`tier = 'macro'`) and mounting `<MacroIsland>` (which fires imperative `new Image()` requests) before `ResizeObserver` measures the actual viewport. | Deliberately zooming out to `scale < 0.25` after measurement. |
| Zero-network `ThumbHash` preview | Client-side decoding of each photo's already-stored ~25-byte base64 `thumbHash` via the already-bundled `thumbhash` library (`thumbHashToRGBA` / `thumbHashToDataURL`) so `MacroIsland` and `FramedPrint` paint rich color placeholders with `0` network requests. | Fetching thumbnail images over HTTP. |

## External research

| Source | What it establishes | Licence | Accessed |
| :--- | :--- | :--- | :--- |
| `thumbhash@0.1.1` (already installed in `package.json`) | Exports `rgbaToThumbHash`, `thumbHashToRGBA(hash)`, and `thumbHashToDataURL(hash)` in ~1.5 KB pure JS with zero dependencies, decoding 32px smooth color placeholders synchronously in `< 0.1 ms`. | MIT | 2026-12-19 |
| `sharp@^0.35.5` (already installed in `package.json`) | Supports `sharp({ create: ... }).composite(inputs).webp({ quality: 78, effort: 4 }).toBuffer()` for fast server-side sprite compositing in Node.js without external binaries. | Apache-2.0 | 2026-12-19 |

## Candidate tech

| Option | Decision | Reason | Date |
| :--- | :--- | :--- | :--- |
| **Server-side `sharp` WebP Contact Sheet (`/albums/{id}/sheet-{hash}.webp`)** | **Adopted** | `sharp` is already installed; packs 20 `256px` tiles into one `~80–150 KB` immutable WebP, cutting cold-load requests per album from `20` to `1` (~95% reduction) with zero new dependencies. | 2026-12-19 |
| **Client `thumbhash` (`thumbHashToDataURL` / `thumbHashToRGBA`)** | **Adopted** | `thumbhash@0.1.1` is already installed and `thumbHash` is already persisted in `photos` and shipped in `GET /api/wall`; provides instant 0-request previews. | 2026-12-19 |
| **CSS `<img>` percentage width/height + `translate3d` sprite window** | **Adopted** | Inside `.photo-window { overflow: hidden }`, scaling `<img>` to `(sheetWidth / tileWidth) * 100%` and translating by `-(x / sheetWidth) * 100%` keeps exact uncropped aspect ratio for every portrait/landscape/square print without `background-position` division-by-zero edge cases. | 2026-12-19 |
| **Client Service Worker / Cache API** | **Rejected (deferred)** | Adds subpath `/photos` SW scope/update complexity; immutable content-addressed URLs on Bunny Pull Zone already achieve browser disk caching on repeat visits. | 2026-12-19 |
| **Zooming default entry framing to 1–2 albums** | **Rejected** | User explicitly wants to keep the existing 3-album Row-0 Overview composition. | 2026-12-19 |

## Patterns adopted

- **Content-addressed immutable sprite filenames (`sheet-{hash}.webp`) with best-effort stale deletion:** Eliminates CDN cache-invalidation races on Bunny Pull Zone while keeping storage tidy and allowing existing `deletePrefix('/albums/{albumId}/')` album deletion to clean up sheets automatically.
- **Deterministic shared sprite layout module (`contactSheetLayout.ts`):** Mirrors `islandLayout.ts` and `lodUrl.ts` — one pure geometry function drives both server `sharp` compositing and client CSS/`<canvas>` rendering so tile coordinates can never drift.
- **Graceful progressive fallback:** If `album.contactSheetPath` is `null` (drafts, demo fixtures `?demo=4`/`?demo=1000`, or pre-backfill albums), `MacroIsland` and `FramedPrint` seamlessly use `ThumbHash` + per-photo `lodUrl` with zero broken renders.

## Verified facts

| Claim | Value | How verified | Date | Volatility |
| :--- | :--- | :--- | :--- | :--- |
| Unmeasured initial render triggers phantom `macro` tier | `viewport` starts `{ width: 1, height: 1, dpr: 1 }`, `snapshot` starts `{ 0, 0, 44 }`, giving `scale = 0.00033 < 0.25` (`tier = 'macro'`) and mounting `<MacroIsland>` before `measure()` runs | Read `src/components/wall/GalleryCanvas.tsx:L81,L223-L224,L281-L289,L907-L915` | 2026-12-19 | stable |
| Initial load runs `620ms` `flyTo` from `DEFAULT_CAMERA` | `entryNonceRef` starts `null` and `useEffect` calls `flyTo({ ...framed, y: framed.y - bounds.height * 0.14 }, 620)` on initial load | Read `src/components/wall/GalleryCanvas.tsx:L539-L550` | 2026-12-19 | stable |
| Fixed `margin = 3` (`300px` world) pulls 6–9 albums on desktop Row-0 load | `visibleIslands(snapshot, viewport, placements, 3)` at `z ≈ 37` (`~25.5u` visible height + `6u` margin = `31.5u` span vs. `~7.5u` Row-0 height) intersects Rows 0, 1, and top of Row 2 | Read `src/components/wall/GalleryCanvas.tsx:L287,L367` and `src/components/wall/visibleIslands.ts:L38-L59` | 2026-12-19 | stable |
| `thumbHash` and `dominantColor` are completely unused in `src/components/wall/*` | `grep` across `src/` shows both fields are computed, persisted in `photos`, and emitted in `GET /api/wall`, with zero reads in `src/components/wall/*` | Ran `grep -rn "thumbHash\|dominantColor" src/` | 2026-12-19 | stable |
| `MacroIsland` fires `N` imperative `new Image()` requests per visible album | Loop at `L122-L129` constructs `new Image()` with `lodUrl(photo, 256)` for every cell | Read `src/components/wall/MacroIsland.tsx:L122-L129` | 2026-12-19 | stable |
| `sharp` and `thumbhash` are already installed runtime dependencies | `"sharp": "^0.35.5"`, `"thumbhash": "0.1.1"` | Read `package.json:L27,L30` | 2026-12-19 | stable |
| Album deletion already purges `/albums/{albumId}/` prefix | `purgeAlbumTombstone` invokes `storage.deletePrefix('/albums/{albumId}/')` and `purgeWildcard('/albums/{albumId}/*')` | Read `src/lib/storage/deletions.ts:L17-L22` | 2026-12-19 | stable |
| `touchAudit.test.ts` pins exact `:hover` count in `wall.css` (`4`) | Any new `:hover` rule in `wall.css` breaks `touchAudit.test.ts` | Read `src/lib/__tests__/touchAudit.test.ts:L132-L151` | 2026-12-19 | stable |

## Unverified assumptions

- **Bunny Pull Zone browser `Cache-Control` configuration:** We have not inspected live Bunny Pull Zone dashboard settings; for repeat visits to hit browser disk cache (`0` CDN requests), Bunny Pull Zone must send long-lived/immutable `Cache-Control` headers. Checking costs ~1 minute in DevTools Network tab against production.
- **Exact contact-sheet WebP byte size on real 20-photo albums:** Estimated `~80–150 KB` at `256px` max edge / `quality: 78` based on typical JPEG/WebP compression ratios; exact size should be recorded in `verification.md` against real test photos.

## Superseded claims

*(None yet — first revision of research.)*

## Links out

- [openspec/specs/instanced-photo-renderer/spec.md](../../specs/instanced-photo-renderer/spec.md) — `GalleryCanvas`, `MacroIsland`, `FramedPrint`, `visibleIslands`, and LOD contracts.
- [openspec/specs/storage-and-cdn-pipeline/spec.md](../../specs/storage-and-cdn-pipeline/spec.md) — `StorageAdapter`, `lodUrl.ts`, and album deletion purge contracts.
- [openspec/specs/wall-manifest-and-db/spec.md](../../specs/wall-manifest-and-db/spec.md) — `albums` schema, Drizzle migrations, and cached compact wall manifest.
- [openspec/specs/admin-auth-and-crud-api/spec.md](../../specs/admin-auth-and-crud-api/spec.md) — Admin album publish, photo CRUD, and photo reorder endpoints.
