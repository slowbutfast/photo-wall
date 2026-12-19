## Automated Tests

- `npm test -- src/lib/camera/__tests__/zoomFocus.test.ts`: Verifies `computeWheelZoomFactor` (`ctrlKey: true` `0.008` pinch gain vs. `0.0014` standard wheel gain, `deltaMode` line/page normalization, and `[0.5, 2.0]` clamping), `hitTestAlbum` / `hitTestPhoto` across multi-column albums and portrait/landscape aspect ratios, `resolveZoomFocusTransition` across `overview → album → print` zoom-in promotion, `print → album → overview` single-tier and fast multi-tier zoom-out demotion, hysteresis deadband stability (`1.22`/`1.48` and `1.30`/`1.60`), narrow mobile (`390×844`) non-promotion without active zoom-in, zero-`bottomInsetPx` threshold invariance when `PhotoFocusBar` mounts, and pan coherence (neighboring album switch and off-screen print unfocus).
- `npm test -- src/store/__tests__/useWallStore.test.ts` (or store tests): Verifies `syncFocusFromZoom` sets `focusSource: 'zoom'`, updates `viewMode`/`focusedAlbumId`/`focusedPhotoId` + `soundtrack` idempotently without incrementing `overviewNonce`, while `enterAlbum`/`enterPrint`/`goOverview`/`returnOneLevel`/`stepPhoto` set `focusSource: 'explicit'`.
- `npm test`: Runs the complete Vitest suite including existing `cameraMath.test.ts`, `pinchGesture.test.ts`, `snapshotKey.test.ts`, `soundtrackState.test.ts`, `touchAudit.test.ts`, `cssBoundaryAudit.test.ts`, and `publicBoundaryAudit.test.ts`.
- `npm run typecheck && npm run lint && npm run build`: Verifies strict TypeScript compilation, ESLint compliance, and clean production build.

## Manual Verification

- **Desktop Laptop Trackpad (macOS Safari + Chrome/Firefox, plus Windows Precision Touchpad)**:
  - **WHEN** a visitor starts in Overview on `/photos`, hovers over an album, two-finger pinches (or two-finger scrolls) IN smoothly into the album and then further into an individual print, and then two-finger zooms OUT smoothly
  - **THEN** the camera never yanks or fights the trackpad; `Overview` HUD flips inactive upon entering Album depth; `PrintSharpOverlay` and `PhotoFocusBar` appear cleanly upon entering Print depth; zooming out reverts first to Album (`PhotoFocusBar` and `PrintSharpOverlay` dismiss cleanly) and then to Overview (`Overview` HUD reactivates and soundtrack pauses); holding near a boundary produces zero flicker.
- **Explicit Click & Keyboard Compatibility**:
  - **WHEN** a visitor clicks a print to fly into Print Focus, presses `→` (`NEXT`), then zooms out with trackpad/wheel past the Print exit threshold
  - **THEN** click and `NEXT` still animate via smooth van Wijk `flyTo`, and zooming out cleanly reverts to Album View without getting stuck in Print Focus or snapping the camera back.
- **Mobile Touch Pinch (iOS Safari + Android Chrome)**:
  - **WHEN** a mobile visitor loads `/photos` (verifying initial Overview stays `'overview'`), two-finger pinches IN on an album and into a print, and then two-finger pinches OUT back to Album and Overview
  - **THEN** pinch zoom never double-zooms on iOS Safari, page zoom remains locked at scale 1, focus tiers promote and revert smoothly in sync with pinch depth, and panning a focused print off-screen unfocuses back to Album cleanly.
- **Curator Studio Preview Isolation (`/photos/admin`)**:
  - **WHEN** a curator opens Album A in `AlbumEditor`, makes an unsaved edit, and zooms in/out over Album B on the live preview wall
  - **THEN** Album A remains open in `AlbumEditor` with unsaved edits intact.
