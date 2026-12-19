> [!NOTE]
> This document specifies **technical system architecture only** (data flow, state machine, input normalization, concurrency, and invariants).
> All visual, aesthetic, and UI design decisions are defined in `design.md`.

## Context

`GalleryCanvas` owns a single camera loop (`cameraRef`, `targetRef`, `flightRef`, `worldRef`) paired with `useWallStore` (`viewMode`, `focusedAlbumId`, `focusedPhotoId`, `overviewNonce`, `soundtrack`). Currently, `viewMode` changes exclusively via click handlers (`enterAlbum`, `enterPrint`, empty-wall `returnOneLevel`/`goOverview`) and keyboard shortcuts (`Esc`, `0`, `ArrowLeft`/`ArrowRight`), each of which triggers a `620–720ms` van Wijk `flyTo` in `GalleryCanvas`. Meanwhile, continuous zoom inputs (wheel, trackpad pinch, mobile pinch) only update `cameraRef` and `targetRef`, leaving `viewMode` stale—and macOS Safari trackpad `gesturechange` events are currently prevented without reading `event.scale`.

## System Architecture Diagram

```mermaid
stateDiagram-v2
  [*] --> overview: Initial Row-0 load (explicit)

  overview --> album: Zoom IN over album\n(z <= albumFitZ * 1.22)\n[syncFocusFromZoom]
  album --> print: Zoom IN over print\n(z <= printFitZ * 1.30)\n[syncFocusFromZoom]
  overview --> print: Fast zoom IN over print\n(z <= printFitZ * 1.30)\n[syncFocusFromZoom]

  print --> album: Zoom OUT past printFitZ * 1.60\nOR pan focused print off-screen\n[syncFocusFromZoom]
  album --> overview: Zoom OUT past albumFitZ * 1.48\nOR scale < 0.25 (macro)\n[syncFocusFromZoom]
  print --> overview: Fast zoom OUT past albumFitZ * 1.48\n[syncFocusFromZoom]

  note right of album
    Hysteresis deadband:
    Enter 1.22 vs Exit 1.48 (~21%)
    Explicit click/Esc/0 still use flyTo
  end note

  note right of print
    Hysteresis deadband:
    Enter 1.30 vs Exit 1.60 (~23%)
    Evaluated with bottomInsetPx = 0
    to prevent PhotoFocusBar feedback loop
  end note
```

## Goals / Non-Goals

**Goals:**
- Synchronize logical focus tiers (`overview ↔ album ↔ print`) automatically and smoothly during continuous zoom/pan on both desktop and mobile without ever yanking the camera.
- Provide responsive two-finger laptop trackpad zoom across Chrome/Firefox/Edge (`wheel` with `ctrlKey: true`) AND macOS Safari (`GestureEvent.scale`) while strictly preventing double-zoom on iOS Safari touch pinch.
- Keep all geometry hit-testing, fit-distance calculations, and hysteresis transitions inside a pure, React-free, unit-testable module (`src/lib/camera/zoomFocus.ts`).
- Preserve 100% of existing click/keyboard `flyTo` navigation, mobile touch pinch-pan (`pinchGesture.ts`), and Curator Studio `AlbumEditor` draft safety.

**Non-Goals:**
- Changing two-finger trackpad vertical scroll from zoom to pan (preserves existing desktop wheel contract).
- Adding magnetic snap-to-center animations on gesture release (would fight user positioning).
- Modifying CSS, layout math (`islandLayout.ts`), or public/admin bundle boundaries.

## Technical Decisions

1. **Pure State Machine in `src/lib/camera/zoomFocus.ts`**
   - *Decision:* Centralize `computeWheelZoomFactor`, `resolveZoomFocusTransition`, `hitTestAlbum`, `hitTestPhoto`, and the 4 relative hysteresis constants (`ALBUM_ENTER_Z_RATIO = 1.22`, `ALBUM_EXIT_Z_RATIO = 1.48`, `PRINT_ENTER_Z_RATIO = 1.30`, `PRINT_EXIT_Z_RATIO = 1.60`) in one pure module.
   - *Rationale:* Every edge case (desktop 1440×900, mobile 390×844, 2–5 column albums, portrait/landscape prints, fast multi-tier jumps, deadband stability, pan off-screen) can be verified deterministically in Vitest without DOM or React mocks.

2. **`focusSource: 'explicit' | 'zoom'` + `syncFocusFromZoom()` in `useWallStore.ts`**
   - *Decision:* Add `focusSource` state and a single idempotent `syncFocusFromZoom(next)` action that updates `viewMode`, `focusedAlbumId`, `focusedPhotoId`, and `soundtrack` without touching `overviewNonce` and marks `focusSource: 'zoom'`. Existing `enterAlbum`/`enterPrint`/`goOverview`/`returnOneLevel`/`stepPhoto` mark `focusSource: 'explicit'`.
   - *Rationale:* `GalleryCanvas`'s focus `useEffect` simply checks `if (focusSource === 'zoom') return;` — cleanly decoupling logical focus synchronization from programmatic camera flights.

3. **Zero-`bottomInsetPx` Reference Framing for Threshold Stability**
   - *Decision:* `zoomFocus.ts` calls `fitBoundsToViewport(..., { bottomInsetPx: 0 })` when computing reference `albumFitZ` / `printFitZ` thresholds.
   - *Rationale:* Entering `'print'` mounts `PhotoFocusBar` (`bottomInsetPx ≈ 56px`). Evaluating thresholds against `bottomInsetPx: 0` guarantees mounting/unmounting the bottom bar cannot shift `printFitZ` and cause focus oscillation.

4. **Gesture Origin Guards for macOS Safari vs. iOS Safari**
   - *Decision:* Track `safariGestureScaleRef` in `GalleryCanvas.tsx`; inside `gesturestart`/`gesturechange`/`gestureend`, always call `event.preventDefault()`, and apply incremental `zoomBy(x, y, event.scale / prevScale)` ONLY when `gestureRef.current.pointers.length === 0`.
   - *Rationale:* macOS Safari trackpad pinch fires `GestureEvent` with 0 active touch pointers; iOS Safari two-finger touch fires both `PointerEvent` (`pointers.length >= 2`) and `GestureEvent`. Gating on `pointers.length === 0` gives MacBook Safari native pinch zoom while keeping iOS strictly single-path via `pinchGesture.ts`.

5. **Evaluation Cadence Inside User-Gesture Paths Only**
   - *Decision:* Invoke `evaluateZoomFocus(direction, anchorWorld)` at the end of `zoomBy` (passing `factor > 1 ? 'in' : 'out'` and the cursor/pinch-midpoint world anchor) and `panByPixels` (passing `'pan'` and viewport center), skipped whenever `flightRef.current !== null`.
   - *Rationale:* Guarantees `0` extra work at rest, zero false triggers during initial Row-0 load or `flyTo` transitions, and immediate focus response mid-gesture with zero lag.

## Risks / Trade-offs

- **[Risk] Fast trackpad inertia continuing right after an explicit `Esc` or click `flyTo`** → *Mitigation:* Starting any manual `zoomBy` already cancels `flightRef.current = null` (existing behavior at `GalleryCanvas.tsx:L620`); while `flightRef.current !== null` (user hasn't touched trackpad), auto-focus evaluation is skipped completely.
- **[Risk] Rapid store updates during pan/zoom causing extra React renders** → *Mitigation:* `syncFocusFromZoom` is strictly idempotent (no-op when `viewMode`, `focusedAlbumId`, and `focusedPhotoId` are unchanged), so continuous zooming within a tier triggers `0` store updates until a boundary is actually crossed.
- **[Risk] iOS `DeviceOrientationEvent.requestPermission()` cannot prompt during a pinch gesture** → *Mitigation:* `useGyroTilt` silently activates gyroscope tilt on pinch-into-Print when permission was already granted (or on Android where no prompt is needed), and silently skips without error when not yet granted; tapping a print continues to trigger the iOS permission prompt.
- **[Risk] Curator Studio `AlbumEditor` losing unsaved edits if zoom changes selected album** → *Mitigation:* `syncFocusFromZoom` never invokes `onSelectAlbum`; Studio sidebar album selection remains strictly click-driven.

## Migration & Rollback Plan

- Pure client-side camera/store enhancement with zero DB schema, API, or environment changes.
- Rollback is a single clean git revert of `zoomFocus.ts`, `useWallStore.ts`, and `GalleryCanvas.tsx`.
