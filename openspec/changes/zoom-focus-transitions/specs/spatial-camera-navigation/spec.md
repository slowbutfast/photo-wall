## ADDED Requirements

### Requirement: Automatic zoom-driven focus tier transitions with relative hysteresis
Continuous user zoom gestures on both desktop (trackpad two-finger pinch, trackpad scroll-zoom, mouse wheel, keyboard `+/-`) and mobile (two-finger pinch) SHALL automatically synchronize the wall's logical focus tier (`viewMode`: `'overview' | 'album' | 'print'`, `focusedAlbumId`, `focusedPhotoId`, and `soundtrack`) via a pure `resolveZoomFocusTransition` evaluator (`src/lib/camera/zoomFocus.ts`) using viewport-relative hysteresis thresholds computed with `fitBoundsToViewport(..., { bottomInsetPx: 0 })`:
- **Relative hysteresis constants** (exported from `zoomFocus.ts`):
  - `ALBUM_ENTER_Z_RATIO = 1.22` and `ALBUM_EXIT_Z_RATIO = 1.48`
  - `PRINT_ENTER_Z_RATIO = 1.30` and `PRINT_EXIT_Z_RATIO = 1.60`
- **Promoting on zoom-in (`direction === 'in'`):**
  - From `'overview'`: when the zoom anchor world point (or viewport center fallback) lands inside an album's bounding box (with small hit margin) and `camera.z <= albumFitZ * ALBUM_ENTER_Z_RATIO`, focus SHALL promote to `{ viewMode: 'album', albumId }`. If `camera.z` also satisfies a specific print's enter threshold (`camera.z <= printFitZ * PRINT_ENTER_Z_RATIO`) on a single fast zoom-in, focus SHALL promote directly to `{ viewMode: 'print', albumId, photoId }`.
  - From `'album'`: when the zoom anchor (or viewport center) lands inside a print frame/cell of an album and `camera.z <= printFitZ * PRINT_ENTER_Z_RATIO`, focus SHALL promote to `{ viewMode: 'print', albumId, photoId }`.
- **Reverting one tier on zoom-out (`direction === 'out'`):**
  - From `'print'`: when `camera.z >= printFitZ * PRINT_EXIT_Z_RATIO` for the currently focused print, focus SHALL revert back one level to `{ viewMode: 'album', albumId: focusedAlbumId }` (dismissing `PhotoFocusBar` and `PrintSharpOverlay`). If `camera.z` simultaneously exceeds `albumFitZ * ALBUM_EXIT_Z_RATIO` (or `scale < MACRO_SCALE_THRESHOLD`), focus SHALL step all the way back to `{ viewMode: 'overview' }`.
  - From `'album'`: when `camera.z >= albumFitZ * ALBUM_EXIT_Z_RATIO` for the currently focused album (or `scale < MACRO_SCALE_THRESHOLD`), focus SHALL revert back one level to `{ viewMode: 'overview' }` (clearing `focusedAlbumId`, activating the `Overview` HUD indicator, and dispatching `enter-overview` to the soundtrack state machine).
- **Panning coherence while focused:**
  - When panning while in `'album'` view, if the viewport center moves cleanly into a neighboring album's bounding box at album zoom depth, `focusedAlbumId` SHALL update to that album without yanking the camera.
  - When panning while in `'print'` view, if the focused print's center moves outside the viewport bounds, focus SHALL revert back one tier to `'album'` (or switch to a newly centered print if its frame contains the viewport center and `camera.z <= printFitZ * PRINT_ENTER_Z_RATIO`).
- **Non-yanking camera & flight suppression:**
  - Zoom- and pan-driven focus transitions SHALL call `useWallStore.syncFocusFromZoom(...)` (`focusSource: 'zoom'`), which updates `viewMode`, `focusedAlbumId`, `focusedPhotoId`, and `soundtrack` WITHOUT incrementing `overviewNonce` and WITHOUT triggering `GalleryCanvas`'s `flyTo(...)` effect.
  - Explicit clicks (`FramedPrint`, `AlbumPlacard`, `MacroIsland`, empty plaster click) and keyboard shortcuts (`Esc`, `0`, `ArrowLeft`, `ArrowRight`) SHALL continue using `focusSource: 'explicit'` and triggering smooth van Wijk `flyTo` transitions.
  - Automatic zoom-focus transitions SHALL be suspended during initial mount, programmatic `flyTo` flights (`flightRef.current !== null`), and window resizes (so narrow portrait mobile Overview framing 1 album never falsely promotes to `'album'` on load).
  - In Curator Studio (`mode="preview"`), automatic zoom-focus transitions SHALL NOT call `onSelectAlbum`, preserving any open `AlbumEditor` draft.

#### Scenario: Zooming in on desktop or mobile promotes Overview → Album → Print without yanking camera
- **WHEN** a visitor starts in `'overview'` and zooms in continuously toward print #3 of Album A until `camera.z <= albumFitZ * 1.22`, and then continues zooming in until `camera.z <= printFitZ * 1.30`
- **THEN** focus SHALL promote `'overview' → 'album'` (`focusedAlbumId = Album A`) and then `'album' → 'print'` (`focusedPhotoId = print #3`, activating `PrintSharpOverlay` and `PhotoFocusBar`), `focusSource` SHALL be `'zoom'`, and zero `flyTo` animations SHALL fire to override the user's zoom position

#### Scenario: Zooming out from Print Focus reverts one level to Album, then one level to Overview
- **WHEN** a visitor is in `'print'` focus on print #3 of Album A (whether entered by click or by zoom) and zooms out past `printFitZ * 1.60`, and then continues zooming out past `albumFitZ * 1.48`
- **THEN** focus SHALL first revert one tier to `'album'` (`focusedAlbumId = Album A`, `focusedPhotoId = null`, dismissing `PhotoFocusBar` and `PrintSharpOverlay`), and then revert one tier to `'overview'` (`focusedAlbumId = null`, lighting `Overview` HUD active and pausing soundtrack), all without triggering a camera `flyTo` yank

#### Scenario: Hysteresis deadband prevents focus flicker at tier boundaries
- **WHEN** a visitor zooms in just past `albumFitZ * 1.22` (entering `'album'`) and experiences a small `10%` trackpad rebound zoom-out to `albumFitZ * 1.34` (still below `albumFitZ * 1.48`)
- **THEN** focus SHALL remain stably in `'album'` without bouncing back to `'overview'`

#### Scenario: Narrow portrait mobile Overview does not auto-enter Album on initial load
- **WHEN** the gallery opens on a `390×844` portrait phone where Row-0 Overview frames 1 album
- **THEN** `viewMode` SHALL remain `'overview'` until the user actively pinches in (`direction === 'in'`) or taps the album

#### Scenario: Mounting PhotoFocusBar never causes exit-threshold feedback loop
- **WHEN** zooming in promotes focus from `'album'` to `'print'` and `PhotoFocusBar` mounts (increasing `bottomInsetPx` from `0` to `56`)
- **THEN** `zoomFocus.ts` SHALL evaluate `printFitZ` with `bottomInsetPx: 0` so the focus state remains stably in `'print'` and never oscillates back to `'album'`

#### Scenario: Curator Studio preview zoom does not hijack AlbumEditor selection
- **WHEN** a curator is editing Album A in `AlbumEditor` and zooms in over Album B in `<GalleryCanvas mode="preview" />`
- **THEN** `onSelectAlbum` SHALL NOT be called by the zoom transition, leaving Album A open with unsaved edits intact

### Requirement: Responsive laptop trackpad two-finger pinch across Chrome, Firefox, Edge, and macOS Safari
`GalleryCanvas` SHALL handle laptop two-finger pinch-to-zoom smoothly across all desktop browsers without breaking iOS/Android touch pinch:
- In `onWheel`: normalize `event.deltaY` by `event.deltaMode` (`DOM_DELTA_LINE` → `× 16`, `DOM_DELTA_PAGE` → `× 800`), apply a dedicated pinch sensitivity gain (`0.008`) when `event.ctrlKey === true` (synthesized trackpad pinch in Chrome/Firefox/Edge) vs. the standard `0.0014` gain when `event.ctrlKey === false`, and clamp per-event zoom factor cleanly (e.g. `[0.5, 2.0]`) to prevent sudden delta spikes.
- In macOS Safari `gesturestart` / `gesturechange` / `gestureend`: track cumulative `event.scale` starting from `1` on `gesturestart` and apply incremental `factor = event.scale / lastScale` anchored at `(event.clientX - rect.left, event.clientY - rect.top)` ONLY when `gestureRef.current.pointers.length === 0` (desktop trackpad gesture). When any touch pointer is active (`pointers.length > 0`, e.g. iOS Safari), `gesturestart`/`gesturechange` SHALL still call `event.preventDefault()` to suppress browser page zoom without applying duplicate camera scaling.

#### Scenario: Chrome/Firefox laptop trackpad pinch applies responsive ctrlKey gain
- **WHEN** a `wheel` event fires with `ctrlKey: true` and `deltaY: -10`
- **THEN** `computeWheelZoomFactor` SHALL apply the `0.008` pinch gain (`Math.exp(10 * 0.008) ≈ 1.0833`) rather than the sluggish `0.0014` scroll gain (`≈ 1.014`)

#### Scenario: macOS Safari trackpad gesturechange zooms about cursor while iOS touch pinch never double-zooms
- **WHEN** `gesturestart` (`scale: 1`) and `gesturechange` (`scale: 1.25`) fire with `pointers.length === 0`
- **THEN** `GalleryCanvas` SHALL zoom by factor `1.25` anchored at the cursor and evaluate automatic zoom focus transitions; AND WHEN `gesturechange` fires while `pointers.length >= 1` (iOS two-finger touch), it SHALL call `event.preventDefault()` without zooming so `pinchGesture.ts` remains the sole zoom driver
