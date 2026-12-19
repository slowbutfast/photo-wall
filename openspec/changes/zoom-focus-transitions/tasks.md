## 1. Test Scaffolding (TDD)

- [ ] 1.1 Write failing unit tests in `src/lib/camera/__tests__/zoomFocus.test.ts` covering `computeWheelZoomFactor` (`ctrlKey` pinch gain `0.008` vs. standard `0.0014`, `deltaMode` normalization, `[0.5, 2.0]` clamping), `hitTestAlbum`, `hitTestPhoto`, `resolveZoomFocusTransition` (`overview → album → print` promotion, `print → album → overview` single-step & multi-step demotion, hysteresis deadband stability, narrow mobile Overview guard, zero-`bottomInsetPx` invariance, and pan coherence)
- [ ] 1.2 Write failing unit tests in `src/store/__tests__/useWallStore.test.ts` covering `syncFocusFromZoom` (`focusSource: 'zoom'`, idempotent no-op when target matches, soundtrack state updates without incrementing `overviewNonce`) and `focusSource: 'explicit'` on `enterAlbum` / `enterPrint` / `goOverview` / `returnOneLevel` / `stepPhoto`

## 2. Pure Zoom-Focus State Machine & Store Sync

- [ ] 2.1 Create `src/lib/camera/zoomFocus.ts` exporting `ALBUM_ENTER_Z_RATIO` (`1.22`), `ALBUM_EXIT_Z_RATIO` (`1.48`), `PRINT_ENTER_Z_RATIO` (`1.30`), `PRINT_EXIT_Z_RATIO` (`1.60`), `computeWheelZoomFactor`, `hitTestAlbum`, `hitTestPhoto`, and `resolveZoomFocusTransition`
- [ ] 2.2 Extend `src/store/useWallStore.ts` with `focusSource: 'explicit' | 'zoom'` and `syncFocusFromZoom(target)` (idempotent focus + soundtrack sync without bumping `overviewNonce`)

## 3. GalleryCanvas Trackpad Pinch & Automatic Focus Integration

- [ ] 3.1 Update `src/components/wall/GalleryCanvas.tsx` focus `useEffect` (`L552-L591`) to skip `flyTo` when `focusSource === 'zoom'`, and wire `evaluateZoomFocus` at the end of `zoomBy` and `panByPixels` (suspended whenever `flightRef.current !== null`, and never invoking `onSelectAlbum` in `mode="preview"`)
- [ ] 3.2 Update `onWheel` in `src/components/wall/GalleryCanvas.tsx` (`L682-L688`) to use `computeWheelZoomFactor(event)` for responsive Chrome/Firefox/Edge trackpad `ctrlKey` pinch + `deltaMode` normalization
- [ ] 3.3 Update Safari `gesturestart` / `gesturechange` / `gestureend` handlers in `src/components/wall/GalleryCanvas.tsx` (`L774-L798`) to zoom smoothly about `(event.clientX, event.clientY)` via incremental `event.scale` ONLY when `gestureRef.current.pointers.length === 0`, while keeping `event.preventDefault()` unconditionally so iOS Safari touch pinch stays single-path through `pinchGesture.ts`

## 4. Verification & Empirical Audit

- [ ] 4.1 Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`, verifying all new unit tests and existing camera/touch/CSS/boundary audit suites pass with zero regressions
- [ ] 4.2 Populate `verification.md` with the Requirement Adherence Audit Matrix, resolved assumptions, and verbatim execution logs
