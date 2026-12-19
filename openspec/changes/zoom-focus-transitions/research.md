## Source material

> **User request (2026-12-18):**
> "And then can you propose another change where for on desktop, we make the controls more intuitive, specifically for people on a laptop where when you two fingers zoom in, can we make it so that you are like sort of automatically focused into an album? Then if you two fingers zoom out, you automatically are unfocused from an album. And then can we make this work at every view from the album view to like the individual photo view? And then if you zoom out far enough, you just unfocused or like you revert back one layer, if that makes sense, or like revert back one level and be focused tier? And then can you make that similar to like specifically with the automatically changing focus levels where if on mobile, if you zoom out far enough from either a photo view or an album view, you also automatically focus out or in depending on if you zoom out or in."

### Raised but not acted on

- **Replacing two-finger scroll-zoom with two-finger pan on trackpads:** Not requested and would change existing desktop mouse/trackpad zoom expectations covered by `spatial-camera-navigation`; instead we keep `wheel` zooming, improve laptop trackpad pinch responsiveness (`ctrlKey` wheel gain + macOS Safari `gesturechange` scaling), and drive automatic focus tier transitions from *all* continuous zoom gestures (trackpad pinch, trackpad scroll-zoom, mouse wheel, keyboard `+/-`, and mobile two-finger pinch).
- **Magnetic camera snap / forced `flyTo` during continuous zoom:** Deliberately avoided. Triggering a `720ms` `flyTo` while a user is mid-pinch or mid-scroll yanks the camera away from their cursor/fingers. Explicit clicks and keyboard shortcuts (`Esc`, `0`, `ArrowLeft`/`ArrowRight`) retain `flyTo`; continuous zoom uses non-yanking focus synchronization (`syncFocusFromZoom`) with hysteresis.

## Glossary

| Term | Means | Does NOT mean |
| :--- | :--- | :--- |
| Focus tier (`viewMode`) | Logical focus state in `useWallStore`: `'overview'` (`focusedAlbumId = null, focusedPhotoId = null`), `'album'` (`focusedAlbumId = id, focusedPhotoId = null`), or `'print'` (`focusedAlbumId = id, focusedPhotoId = pid`). Drives HUD `Overview` active state, `PhotoFocusBar`, `PrintSharpOverlay`, soundtrack state, and coarse-pointer gyroscope listening. | Visual render tier `ZoomTier` (`'macro' | 'album' | 'print'` in `zoomTier.ts`), where `'macro'` is `scale < 0.25`. |
| Non-yanking focus sync (`syncFocusFromZoom`) | Updating `viewMode`, `focusedAlbumId`, `focusedPhotoId`, and `soundtrack` in `useWallStore` with `focusSource = 'zoom'` so `GalleryCanvas`'s `flyTo` effect does NOT animate or move the camera away from the user's continuous zoom/pan gesture. | Calling `enterAlbum`, `enterPrint`, or `goOverview` (which set `focusSource = 'explicit'` and trigger a `620–720ms` van Wijk `flyTo`). |
| Relative hysteresis threshold | Enter/exit camera `z` boundaries expressed as multiples of the candidate target's own `fitBoundsToViewport(..., bottomInsetPx: 0)` distance (`albumFitZ` or `printFitZ`), separated by a ~21–23% deadband (`enter < exit`) so boundary jitter never flickers focus state. | Hardcoded absolute `camera.z` constants (which break across 1440×900 laptops vs. 390×844 portrait phones and 2-col vs. 5-col albums). |
| Laptop two-finger zoom | Either (a) Chrome/Firefox/Edge trackpad pinch (`WheelEvent` with `ctrlKey: true` and small `deltaY`), (b) macOS Safari trackpad pinch (`gesturestart`/`gesturechange` carrying `event.scale` while zero touch pointers are down), or (c) two-finger vertical scroll (`WheelEvent` with `ctrlKey: false`). | iOS Safari two-finger touch pinch (which fires BOTH `pointermove` and `gesturechange`; Safari `gesturechange` zoom MUST be suppressed when `pointers.length > 0` to avoid double-zooming on phones). |

## External research

| Source | What it establishes | Licence | Accessed |
| :--- | :--- | :--- | :--- |
| W3C UI Events / Chromium & Firefox Trackpad Pinch Convention | Browsers synthesize trackpad two-finger pinch-to-zoom as cancelable `wheel` events with `ctrlKey === true` and small fractional `deltaY` (typically `1–10` per frame), requiring higher sensitivity (~`0.008–0.01` vs. `0.0014` for standard wheel ticks) plus `deltaMode` normalization (`DOM_DELTA_LINE = 16px`, `DOM_DELTA_PAGE = 800px`). | W3C / browser convention | 2026-12-18 |
| Apple WebKit `GestureEvent` (`gesturestart` / `gesturechange` / `gestureend`) | macOS Safari does NOT emit `ctrlKey` `wheel` events for trackpad pinch; it emits `GestureEvent` with cumulative `event.scale` relative to `gesturestart` (`scale = 1.0`) and `clientX`/`clientY` cursor coordinates. iOS Safari also fires `GestureEvent` during two-finger touch alongside Pointer Events. | WebKit documentation | 2026-12-18 |

## Candidate tech

| Option | Decision | Reason | Date |
| :--- | :--- | :--- | :--- |
| **Pure `src/lib/camera/zoomFocus.ts` state machine** | **Adopted** | Keeps hit-testing, relative `fitBoundsToViewport` hysteresis thresholds, and focus transitions 100% pure and unit-testable in Node/Vitest (matching `cameraMath.ts` and `pinchGesture.ts`), with zero React or DOM coupling. | 2026-12-18 |
| **Native `wheel` (`ctrlKey` gain + `deltaMode`) + macOS Safari `GestureEvent` scaling** | **Adopted** | Zero external gesture libraries; integrates directly into `GalleryCanvas.tsx`'s existing rAF-coalesced input pipeline and keeps iOS touch pinch strictly on `pinchGesture.ts`. | 2026-12-18 |
| **Third-party gesture library (`@use-gesture/react`)** | **Rejected** | Unnecessary bundle weight and conflicts with the repo's rAF-coalesced `pinchGesture.ts` + WebKit `pointermove` handling verified in `mobile-touch-compatibility`. | 2026-12-18 |

## Patterns adopted

- **Direction-gated relative hysteresis (`enterRatio < exitRatio`)**: Standard spatial-UI pattern (Google Maps / Figma / Apple Photos) where promoting into a deeper focus tier requires zooming **in** past `enterRatio * targetFitZ` and demoting out requires zooming **out** past `exitRatio * currentFitZ`, preventing oscillation and preventing narrow mobile Overview (which fits 1 album on initial load) from auto-entering `'album'` without an explicit zoom-in gesture.
- **Zero-`bottomInsetPx` reference `printFitZ` for threshold evaluation**: Prevents a feedback loop where entering `'print'` mounts `PhotoFocusBar` (`bottomInsetPx ≈ 56px`), increasing `fitBoundsToViewport`'s `z` and perturbing the exit threshold.

## Verified facts

| Claim | Value | How verified | Date | Volatility |
| :--- | :--- | :--- | :--- | :--- |
| Current `viewMode` only changes on click/keyboard | `useWallStore` only transitions `viewMode` inside `enterAlbum`, `enterPrint`, `goOverview`, `returnOneLevel`, `stepPhoto`, and `setWall`; zooming never updates `viewMode` | Read `src/store/useWallStore.ts:L127-L221` and `src/components/wall/GalleryCanvas.tsx:L605-L799` | 2026-12-18 | stable |
| `GalleryCanvas` fires `flyTo` on every `viewMode`/`focused*` change | `useEffect` at `L552-L591` calls `flyTo(target, 720)` whenever `viewMode`, `focusedAlbumId`, or `focusedPhotoId` changes (for non-overview) | Read `src/components/wall/GalleryCanvas.tsx:L552-L591` | 2026-12-18 | stable |
| `onWheel` uses uniform `0.0014` gain and ignores `ctrlKey` / `deltaMode` | `const factor = Math.exp(-event.deltaY * 0.0014)` at `L685` | Read `src/components/wall/GalleryCanvas.tsx:L682-L688` | 2026-12-18 | stable |
| Safari `gesturechange` currently discards `event.scale` | `onGesture` only calls `event.preventDefault()` at `L777-L779` | Read `src/components/wall/GalleryCanvas.tsx:L774-L788` | 2026-12-18 | stable |
| Narrow mobile Overview already frames 1 album | `entryFirstRowCount(albums.length, aspect)` frames 1 album when `aspect < 0.9` | Read `src/components/wall/GalleryCanvas.tsx:L544-L548` and `L563-L575` | 2026-12-18 | stable |
| `CuratorStudio` passes `onSelectAlbum` to `GalleryCanvas mode="preview"` | `selectAlbum` calls `onSelectAlbum?.(albumId)` then `enterAlbum(albumId)` (`L244-L250`); `onSelectAlbum` opens `AlbumEditor` and resets draft state on album switch | Read `src/components/wall/GalleryCanvas.tsx:L244-L250` and `src/components/admin/CuratorStudio.tsx:L295-L327` | 2026-12-18 | stable |
| `soundtrackReducer` handles `enter-overview`, `enter-album`, `focus-print` | `enter-overview` pauses active soundtrack; `enter-album` / `focus-print` keep it scoped cleanly | Read `src/store/useWallStore.ts:L158-L191` and `GalleryCanvas.tsx:L594-L598` | 2026-12-18 | stable |
| Print geometry is deterministic via `computeAlbumGrid` + `fitFrameInCell` | `GalleryCanvas.photoBounds` computes exact world-space `{ x, y, width, height }` for every photo in an album | Read `src/components/wall/GalleryCanvas.tsx:L504-L520` | 2026-12-18 | stable |

## Unverified assumptions

- **Exact trackpad `ctrlKey` wheel gain (`0.008`) and hysteresis ratios (`ALBUM_ENTER = 1.22`, `ALBUM_EXIT = 1.48`, `PRINT_ENTER = 1.30`, `PRINT_EXIT = 1.60`)**: Mathematically well-spaced (~21–23% deadband across 1440×900 and 390×844 viewports), but tactile feel on a physical MacBook trackpad, Windows Precision Touchpad, and iPhone should be verified during manual verification and tuned via exported constants if desired. Checking costs 5 minutes of interactive testing.

## Superseded claims

*(None yet — first revision of research.)*

## Links out

- [openspec/specs/spatial-camera-navigation/spec.md](../../specs/spatial-camera-navigation/spec.md) — Existing clamped cursor-anchored zoom, Row-0 entry framing, van Wijk fly-to, and mobile two-finger pinch contracts.
- [openspec/specs/instanced-photo-renderer/spec.md](../../specs/instanced-photo-renderer/spec.md) — `PrintSharpOverlay`, `ZoomTier`, `FramedPrint`, and coarse-pointer gyroscope contracts that activate when `viewMode === 'print'`.
- [openspec/specs/gallery-hud-and-curator-ui/spec.md](../../specs/gallery-hud-and-curator-ui/spec.md) — `GalleryHud` `Overview` button and `PhotoFocusBar` contracts tied to `viewMode`.
