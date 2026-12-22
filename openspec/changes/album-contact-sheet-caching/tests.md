## Automated Tests

- `npm test -- src/lib/cdn/__tests__/contactSheetLayout.test.ts`: Verifies `computeContactSheetLayout` across `1..20` photos and mixed landscape/portrait/square aspect ratios: exact `5 × 4` slot packing, `4px` anti-bleed gutters (`SLOT_STRIDE = 260`), uncropped pixel dimensions, and CSS sprite percentage aspect-ratio invariance.
- `npm test -- src/lib/cdn/__tests__/contactSheetBuilder.test.ts`: Verifies order-sensitive `computeContactSheetHash`, `sharp` WebP sprite compositing on mixed aspect ratios, DB `contactSheetPath`/`contactSheetHash` updates, idempotent hash short-circuit, stale sheet deletion on reorder, empty-album clearing, and `posterPath` preference for video rows.
- `npm test -- src/components/wall/__tests__/thumbHashCache.test.ts`: Verifies base64 `thumbHash` decoding via `thumbHashToDataURL`/`thumbHashToRGBA`, bounded `512`-entry LRU eviction, and safe `null` return on malformed/empty inputs.
- `npm test -- src/components/wall/__tests__/visibleIslands.test.ts`: Verifies `computeCullMargin` clamps cleanly within `[0.4, 1.5]` and keeps off-screen Row 1/Row 2 albums culled at Row-0 Overview.
- `npm test -- src/components/wall/__tests__/MacroIsland.test.tsx`: Verifies synchronous `ThumbHash`/`dominantColor` painting and **exactly 1 `Image` request** (never `N`) when `contactSheetUrl` is provided, plus clean per-photo fallback when `contactSheetUrl` is `null`.
- `npm test -- src/app/api/__tests__/routes.test.ts`: Verifies publish/add/delete/reorder refreshes `contactSheetPath` on published albums, and `POST /api/admin/contact-sheets/rebuild` enforces admin auth (`401`/`403`), rebuilds missing published sheets, skips up-to-date albums, and supports `{ force: true }`.
- `npm test`: Runs the complete Vitest suite including all architectural audit gates (`publicBoundaryAudit.test.ts`, `cssBoundaryAudit.test.ts`, `sheenGlareAudit.test.ts`, `touchAudit.test.ts`, `rawUrlAudit.test.ts`, `connection.test.ts`).
- `npm run typecheck && npm run lint && npm run build`: Verifies strict TypeScript compilation, ESLint compliance, Next.js 16 build, and Drizzle migration tracing.

## Manual Verification

- **Cold Initial Load Network Audit (`/photos`, `1440×900` desktop, DevTools Cache Disabled)**:
  - **WHEN** a visitor loads `/photos` with 6+ published albums that have built contact sheets
  - **THEN** DevTools Network tab SHALL show **zero** individual `?width=256` photo requests on initial load—only **1 `sheet-{hash}.webp` request per visible album** (`3–6` requests total instead of `120–180`), with instant `ThumbHash` colors painted before the WebPs arrive, and the landing camera snapped cleanly to 3-album Row-0 Overview with zero phantom Macro flash.
- **Zoom-In High-Res Upgrade & Print Focus**:
  - **WHEN** a visitor zooms into Album 1 (`lodWidth >= 800`) and then clicks a print into Print Focus (`2048px`)
  - **THEN** ONLY Album 1's visible prints SHALL fetch `?width=800` (fading seamlessly over the contact-sheet tile with zero black flash or aspect-ratio jump), while neighboring Overview albums remain on their contact sheets; Print Focus fetches `?width=2048` only for the focused print and ±1 neighbor.
- **Macro Zoom-Out (`scale < 0.25`)**:
  - **WHEN** a visitor zooms all the way out to Macro tier
  - **THEN** zero new per-photo `?width=256` requests SHALL fire (reusing the cached contact-sheet WebPs and instant `ThumbHash` cells).
- **Curator Studio Backfill & Unsaved Reorder Preview (`/photos/admin`)**:
  - **WHEN** a curator clicks **Settings → Rebuild Contact Sheets** and then reorders photos in `AlbumEditor` (before and after clicking **Save Order**)
  - **THEN** existing published albums receive contact sheets cleanly, unsaved drag-reorder reflects live in `<GalleryCanvas mode="preview" />` immediately (bypassing the stale sheet), and clicking **Save Order** generates a new `sheet-{newHash}.webp`, deletes the old sheet from storage, and updates `/photos` immediately.
