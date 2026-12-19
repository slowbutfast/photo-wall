## Why

Today, zooming in or out on the gallery wall (via laptop trackpad two-finger pinch/scroll, mouse wheel, or mobile two-finger pinch) moves only the camera while leaving `viewMode` (`overview` / `album` / `print`), `focusedAlbumId`, and `focusedPhotoId` frozen on whatever was last clicked. As a result, zooming into a photo never activates crisp `PrintSharpOverlay`, `PhotoFocusBar`, lifted frame lighting, or mobile gyroscope glare, zooming out from a focused photo leaves `PhotoFocusBar` and `PrintSharpOverlay` stuck on screen, and macOS Safari laptop trackpad pinch gestures (`gesturechange`) are currently swallowed without zooming at all.

## What Changes

- **Automatic zoom-driven focus tier transitions across desktop & mobile (`src/lib/camera/zoomFocus.ts`)**:
  - **Zooming in (`overview → album → print`)**: When a user actively zooms in over an album past its relative enter threshold (`camera.z <= albumFitZ * 1.22`), focus automatically promotes to `'album'` on that album; continuing to zoom in over an individual print past its relative enter threshold (`camera.z <= printFitZ * 1.30`) automatically promotes to `'print'` on that photo—activating `PrintSharpOverlay`, `PhotoFocusBar`, lifted frame lighting, and (where permitted) mobile gyroscope tilt.
  - **Zooming out (`print → album → overview`)**: When a user actively zooms out from `'print'` past `camera.z >= printFitZ * 1.60`, focus automatically reverts back one tier to `'album'` (dismissing `PhotoFocusBar` and `PrintSharpOverlay` while keeping `focusedAlbumId`); continuing to zoom out past `camera.z >= albumFitZ * 1.48` (or into `macro` tier `scale < 0.25`) automatically reverts one tier back to `'overview'` (activating the `Overview` HUD state and pausing any playing soundtrack). A fast zoom-out crossing both boundaries steps cleanly all the way to `'overview'`.
  - **Panning while focused**: Panning at album depth onto a neighboring album updates `focusedAlbumId` smoothly; panning a focused print out of the viewport cleanly unfocuses back one tier to `'album'` (or switches to the newly centered print if still within print zoom depth).
  - **Non-yanking camera behavior**: Introduce `syncFocusFromZoom(...)` (`focusSource: 'zoom'`) in `useWallStore` so zoom-driven focus transitions NEVER trigger `flyTo()` or bump `overviewNonce` and never fight the user's fingers or cursor. Explicit clicks and keyboard shortcuts (`Esc`, `0`, `ArrowLeft`/`ArrowRight`) keep `focusSource: 'explicit'` and their smooth van Wijk `flyTo` flights, during which zoom-focus auto-transitions are suspended.
- **Intuitive laptop trackpad two-finger zoom support (`GalleryCanvas.tsx`)**:
  - Give Chrome/Firefox/Edge trackpad pinch (`WheelEvent` with `ctrlKey: true`) responsive pinch gain (`0.008`, with `deltaMode` normalization and per-event factor clamping) while preserving standard wheel/two-finger scroll zooming (`0.0014`).
  - Enable macOS Safari laptop trackpad two-finger pinch (`gesturestart` / `gesturechange` / `gestureend` using cumulative `event.scale` anchored at the cursor) strictly when `pointers.length === 0` so iOS Safari touch pinch (already owned by `pinchGesture.ts`) never double-zooms.
- **Curator Studio safety**: In `<GalleryCanvas mode="preview" />`, automatic zoom focus transitions update only `useWallStore` focus state and never invoke `onSelectAlbum`, so zooming around the Studio preview wall never overwrites or resets an open `AlbumEditor` draft.

## Capabilities

### New Capabilities
*(None — extends the existing `spatial-camera-navigation` capability.)*

### Modified Capabilities
- `spatial-camera-navigation`: Add automatic direction-gated, hysteresis-backed focus tier transitions (`overview ↔ album ↔ print`) driven by continuous zoom/pan on both desktop and mobile, non-yanking `syncFocusFromZoom` store semantics, responsive laptop trackpad two-finger pinch (`ctrlKey` wheel gain + macOS Safari `gesturechange` scaling without iOS touch double-zoom), and Studio `mode="preview"` draft isolation.

## Impact

- **Store**: `src/store/useWallStore.ts` adds `focusSource: 'explicit' | 'zoom'` and `syncFocusFromZoom(target)` (backward compatible with all existing actions and selectors).
- **Camera & Input**: New pure module `src/lib/camera/zoomFocus.ts`; updates in `src/components/wall/GalleryCanvas.tsx` (`onWheel`, `onGesture`, `zoomBy`, `panByPixels`, focus `useEffect`).
- **Tests**: New unit tests in `src/lib/camera/__tests__/zoomFocus.test.ts` and store/input tests; zero changes to CSS files, DB, API routes, or public/admin boundaries.
