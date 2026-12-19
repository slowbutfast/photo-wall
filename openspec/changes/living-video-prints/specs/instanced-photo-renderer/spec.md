## ADDED Requirements

### Requirement: Color-faithful silent looping living prints with preserved 3D tilt, paper grain, and specular glare
When a `WallPhoto` has `mediaType === 'video'`, `FramedPrint`, `PrintSharpOverlay`, and `MacroIsland` SHALL render it as a physical living photograph with zero player controls and zero CSS color/contrast filters:
- **Macro tier (`MacroIsland`, `scale < 0.25`):** `useWallManifest.lodUrl` SHALL resolve video prints through `resolvePosterStoragePath(photo)` (`posterPath`), so `MacroIsland` paints `256px` poster tiles onto its `<canvas>` mosaic and mounts zero `<video>` elements.
- **Album tier (`FramedPrint`):** Inside `.photo-window` (with `isolation: isolate`), `FramedPrint` SHALL always render the poster `<img className="photo-img">` as the base layer and, when `tier === 'album' && !focused` and `videoUrl(photo, 'album')` is non-null, mount a `<video className="photo-video">` with `muted`, `loop`, `playsInline`, `preload="metadata"`, `disablePictureInPicture`, `disableRemotePlayback`, `pointer-events: none`, `aria-hidden="true"`, and `tabIndex={-1}` layered at `z-index: 1` strictly beneath stationary `.photo-paper-grain` (`z-index: 2`) and `.photo-sheen` (`z-index: 3`). The video SHALL start at `opacity: 0` and fade to `opacity: 1` (`.is-ready`) once `loadeddata` fires so no black flash occurs. All existing `.photo-frame` mouse hover 3D tilt, cast shadow shift (`--tilt-sx`, `--tilt-sy`), overhead spotlight falloff (`is-lit::after`), and `.photo-sheen` glare sweep SHALL apply identically to video prints without adding any new `:hover` rules to `wall.css`.
- **Print Focus (`PrintSharpOverlay`):** When focusing a ready video print (`tier === 'print'`), the in-world `FramedPrint` SHALL pause and unmount its Album-tier `<video>` (showing its poster) while `PrintSharpOverlay` mounts a single HD `<video className="print-sharp-video">` (`videoUrl(photo, 'print')`) above the `2048px` poster `<img>` and beneath `.photo-paper-grain` (`z-index: 2`) and `.photo-sheen` (`z-index: 3`) inside an `isolation: isolate` `.print-sharp-overlay`, inheriting the mirrored 3D mouse/gyroscope `DOMMatrix` transform and `.photo-sheen` specular glare automatically.
- **Graceful fallback for processing/failed videos:** Videos with `videoStatus !== 'ready'` SHALL render their crisp poster `<img>` cleanly with zero broken `<video>` elements.

#### Scenario: Living print in Album View inherits hover tilt, stationary paper grain, and glare with zero controls
- **WHEN** a ready video print renders in Album View on a desktop browser
- **THEN** `.photo-window` SHALL contain the poster `<img>`, a muted/looping/playsInline `<video className="photo-video">` without `controls` or CSS color filters at `z-index: 1`, `.photo-paper-grain` at `z-index: 2`, and `.photo-sheen` at `z-index: 3`, and moving the mouse across `.photo-frame` SHALL tilt the frame and sweep `.photo-sheen` identically to still photographs

#### Scenario: Print Focus hands off playback continuously to PrintSharpOverlay HD video
- **WHEN** a visitor clicks a playing living print at `currentTime = 2.4s` to enter Print Focus
- **THEN** `videoPlaybackRegistry` SHALL save `2.4s`, pause background wall decoders, unmount the in-world Album-tier `<video>`, restore `currentTime ≈ 2.4s` on `PrintSharpOverlay`'s HD `<video>`, and mirror desktop hover or mobile gyroscope tilt and `.photo-sheen` onto the HD video; returning to Album View SHALL hand `currentTime` back seamlessly

#### Scenario: Macro tier mounts zero video elements
- **WHEN** the camera zooms out to `scale < 0.25` on a wall containing video albums
- **THEN** `MacroIsland` SHALL paint each video slot using its `256px` poster image and mount zero `<video>` DOM elements

### Requirement: Bounded wall video decoder budget, viewport gating, and reduced-motion support
A client-side `videoPlaybackRegistry` SHALL coordinate wall `<video>` playback imperatively (zero React re-renders per visibility or scroll tick):
- Off-screen video prints (outside `IntersectionObserver` `rootMargin: '120px'`) and all wall videos while `document.visibilityState !== 'visible'` or while Print Focus is active SHALL be paused.
- Simultaneously playing Album-tier `<video>` elements SHALL be capped at `12` on `(pointer: fine)` devices and `4` on `(pointer: coarse)` devices, prioritizing the focused album and prints closest to the viewport center.
- When `prefers-reduced-motion: reduce` is active, Album-tier ambient video loops SHALL remain paused on their poster frame.

#### Scenario: Coarse-pointer mobile device caps simultaneous wall video decoders at 4
- **WHEN** 8 ready video prints are simultaneously visible in Album View on a `(pointer: coarse)` device
- **THEN** `videoPlaybackRegistry` SHALL allow at most `4` wall `<video>` elements to play concurrently and pause the remaining `4`

#### Scenario: Print Focus pauses background wall videos and tab hide pauses all videos
- **WHEN** a visitor enters Print Focus (or switches browser tabs so `document.visibilityState === 'hidden'`)
- **THEN** all Album-tier wall `<video>` elements SHALL be paused immediately, and eligible visible wall videos SHALL resume when returning to Album View with the tab visible

#### Scenario: Reduced motion keeps ambient wall videos paused on their poster frame
- **WHEN** `prefers-reduced-motion: reduce` matches
- **THEN** Album-tier wall `<video>` elements SHALL remain paused while their crisp poster frames remain visible
