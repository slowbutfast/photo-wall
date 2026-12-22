## ADDED Requirements

### Requirement: Viewport-measured mount gate, initial Row-0 camera snap, and zoom-aware culling margin
`GalleryCanvas` and `visibleIslands` SHALL eliminate initial-load phantom image requests while keeping the exact 3-album Row-0 Overview framing (`entryFirstRowCount`) unchanged:
- `GalleryCanvas` SHALL defer mounting `<MacroIsland>` and `<AlbumTier>` children inside `.wings-container` until the first real `ResizeObserver` viewport measurement (`viewportMeasured === true`, `width > 1 && height > 1`), preventing the `{ width: 1, height: 1 }` SSR placeholder from entering `'macro'` tier and firing imperative `MacroIsland` fetches.
- On the first measured entry (`entryNonceRef.current === null && viewMode === 'overview' && albums.length > 0`), `GalleryCanvas` SHALL snap `cameraRef`, `targetRef`, and `snapshot` synchronously to the exact Row-0 entry camera instead of sweeping from `DEFAULT_CAMERA (0, 0, 44)` via `flyTo`. Explicit `Overview` button clicks and `0` key presses (`overviewNonce > 0`) SHALL retain the smooth `620ms` `flyTo` animation.
- `visibleIslands.ts` SHALL export `computeCullMargin(camera, viewport)` returning `Math.min(1.5, Math.max(0.4, visibleHeight * 0.06))` (replacing the fixed `margin = 3` world units), and `GalleryCanvas` SHALL pass `computeCullMargin` into both its React `visible` computation and its rAF snapshot key so off-screen rows stay unmounted and make zero image requests.

#### Scenario: Initial load mounts zero islands before viewport measurement and snaps straight to Row 0
- **WHEN** `GalleryCanvas` mounts on a `1440×900` desktop viewport with 9 published albums
- **THEN** zero `<MacroIsland>` or `<FramedPrint>` elements SHALL mount while `viewport` is `{ 1, 1 }`; upon first measurement the camera SHALL snap directly to the 3-album Row-0 Overview position without sweeping from `(0, 0, 44)`, and `computeCullMargin` SHALL keep off-screen Row 2 albums unmounted

#### Scenario: Clicking Overview or pressing 0 still flies smoothly back to Row 0
- **WHEN** a visitor pans/zooms away from Row 0 and clicks `Overview` or presses `0`
- **THEN** `overviewNonce` SHALL increment and `GalleryCanvas` SHALL animate smoothly via `flyTo(..., 620)`

### Requirement: Zero-network ThumbHash placeholders and single-request Album Contact-Sheet rendering
The wall renderer SHALL decode already-stored `thumbHash` values locally and serve Overview/Macro tiers from each album's single contact-sheet WebP before upgrading to individual CDN photos:
- `src/components/wall/thumbHashCache.ts` SHALL maintain a bounded LRU cache (`MAX_ENTRIES = 512`) decoding base64 `thumbHash` via `thumbHashToDataURL` / `thumbHashToRGBA` with zero network requests and safe `null` fallback on malformed input.
- `useWallManifest` SHALL expose `contactSheetUrl(album)` returning `buildRawUrl(wall.cdnBase, album.contactSheetPath)` when `album.contactSheetPath` is non-null, else `null`.
- **`MacroIsland` (`scale < 0.25`)**: SHALL synchronously paint each cell's decoded `ThumbHash` (or `dominantColor` fallback) immediately on creation (`0` network requests). When `contactSheetUrl` is non-null, it SHALL load **1 single `Image`** (`contactSheetUrl`) and blit all album cells using `computeContactSheetLayout(album.photos)`; only when `contactSheetUrl` is `null` SHALL it fall back to per-photo `lodUrl(photo, 256)`.
- **`FramedPrint` (`AlbumTier`)**: SHALL set each `.photo-window`'s immediate backdrop from `dominantColor` and decoded `thumbHash` data URL. When `contactSheetUrl` and its tile layout exist and `!focused`:
  - At `lodWidth <= 256`, `FramedPrint` SHALL render strictly from the shared `<img className="photo-sprite-img" src={contactSheetUrl}>` positioned with the tile's CSS percentages and SHALL NOT mount an individual `<img className="photo-img" src={lodUrl(photo, 256)}>`, issuing **0 individual per-photo requests** to Bunny.net.
  - When `lodWidth >= 800 || focused`, `FramedPrint` SHALL mount `<img className="photo-img" src={lodUrl(photo, focused ? PRINT_FOCUS_LOD_WIDTH : lodWidth)}>` on top of the sprite so zoomed/focused prints upgrade seamlessly to sharp `800px`/`2048px` with zero flash.
  - When `contactSheetUrl` is `null`, `FramedPrint` SHALL fall back directly to `<img className="photo-img" src={lodUrl(photo, ...)}>`.
- No new `:hover` CSS rules SHALL be added to `src/styles/wall.css`.

#### Scenario: MacroIsland loads at most 1 image per album when contactSheetUrl is present
- **WHEN** `MacroIsland` builds a mosaic for a 20-photo album with `contactSheetUrl = '/photos/api/local-uploads/albums/a1/sheet-abc123def456.webp'`
- **THEN** it SHALL paint `ThumbHash`/`dominantColor` cells synchronously and construct exactly `1` `Image` targeting `contactSheetUrl` (never `20` per-photo `lodUrl` images)

#### Scenario: FramedPrint at Overview (lodWidth = 256) issues zero individual per-photo requests and upgrades seamlessly at 800px
- **WHEN** a 20-photo published album with a contact sheet renders in `AlbumTier` at `lodWidth = 256` (`focused = false`)
- **THEN** all 20 `FramedPrint` slots SHALL render `<img className="photo-sprite-img">` referencing the single shared `contactSheetUrl` and zero `<img className="photo-img">` elements targeting `?width=256`; AND WHEN the user zooms in so `lodWidth = 800` (or focuses a print for `2048`), `<img className="photo-img">` SHALL mount for that print over the sprite tile
