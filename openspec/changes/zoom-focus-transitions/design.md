## 1. Aesthetic Philosophy & Visual Direction

This change introduces **zero new visual chrome or CSS rules**—its entire visual purpose is making Chiaroscuro Gallery's existing physical focus cues (`Overview` HUD contrast flip, lifted Print Focus mat elevation, overhead dimming veil removal, crisp `PrintSharpOverlay`, and `PhotoFocusBar`) respond organically to continuous spatial distance on laptop trackpads and mobile touchscreens. As a visitor physically leans in (zooms in) toward an exhibition or print, the gallery responds naturally at that depth; as they step back (zoom out), each layer recedes one tier at a time (`Print → Album → Overview`) without ever yanking the camera out of their hands.

---

## 2. Color Palette & Contrast Compliance

No new colors or tokens are introduced. All focus-driven surfaces keep their existing WCAG-compliant tokens from `src/styles/hud.css` and `src/styles/wall.css`:

| Token / Surface | Foreground | Background | Contrast Ratio | WCAG Status |
| :--- | :--- | :--- | :--- | :--- |
| `.hud-button.active` (`Overview` active) | `#111111` | `#FFFFFF` | `21.0:1` | **PASS (AAA)** |
| `.hud-button` (`Overview` inactive in Album/Print) | `#FFFFFF` | `#111111` | `21.0:1` | **PASS (AAA)** |
| `.photo-focus-bar` (Print Focus bottom bar) | `#111111` | `rgba(244, 244, 242, 0.92)` | `17.2:1` | **PASS (AAA)** |

---

## 3. Typography Hierarchy

Unchanged — reuses existing TeX Gyre Heros HUD and placard typography (`src/styles/tokens.css`, `src/styles/hud.css`).

---

## 4. Component Anatomy & States

### Component: Focus Tier Transitions (`GalleryHud`, `PhotoFocusBar`, `FramedPrint`, `PrintSharpOverlay`)

- **Visual Hierarchy & Placement**: Existing DOM structure and stylesheets remain 100% unchanged.
- **Component States**:
  - **Overview (`viewMode === 'overview'`)**: Top-right `Overview` HUD button renders active white fill (`#FFFFFF` / `#111111`); `PhotoFocusBar` and `PrintSharpOverlay` unmounted; any playing soundtrack pauses.
  - **Album Focus (`viewMode === 'album'`)**: Reached either by click or by zooming in past `albumFitZ * 1.22` (or reverting one tier from Print Focus past `printFitZ * 1.60`). `Overview` HUD button flips to inactive dark fill (`#111111` / `#FFFFFF`); `PhotoFocusBar` and `PrintSharpOverlay` unmounted; album soundtrack remains eligible/playing.
  - **Print Focus (`viewMode === 'print'`)**: Reached either by click or by zooming in past `printFitZ * 1.30`. The focused `.photo-frame` lifts forward (`focused` class, clearing its overhead falloff veil), `PrintSharpOverlay` activates at full `2048px` (or HD video) device resolution, `PhotoFocusBar` appears at the bottom with `← PREV` / `NEXT →` / caption / `RETURN [ESC]`, and mobile gyroscope tilt/glare activates when permitted.

---

## 5. Responsive Layout & Breakpoints

| Viewport | Breakpoint | Layout Pattern | Navigation / Sizing Rules |
| :--- | :--- | :--- | :--- |
| **Mobile (`pointer: coarse`)** | `< 1024px` | Aspect-aware portrait/landscape framing (`aspect < 0.9` frames photo grid for `albumFitZ`) | Two-finger pinch-in promotes `Overview → Album → Print`; two-finger pinch-out reverts `Print → Album → Overview` cleanly without fighting fingers; initial Row-0 Overview (1 album) stays `'overview'` until an active pinch-in occurs. |
| **Desktop (`pointer: fine`)** | `≥ 1024px` | Full viewport wall + split Studio preview | Laptop two-finger pinch (`ctrlKey` wheel on Chrome/Firefox/Edge + `gesturechange` on macOS Safari), two-finger scroll/mouse wheel, and `+/-` keys all drive identical non-yanking focus tier promotion/demotion; explicit click/`Esc`/`0`/`Prev`/`Next` keep smooth `flyTo`. |

---

## 6. Interaction, Motion & Sound

- **Transitions**: Camera stays strictly locked to cursor/pinch-midpoint during continuous zoom (zero competing `flyTo` animations); `.photo-frame.focused` (`transform 0.24s`), `.photo-frame.is-lit.focused::after` (`opacity 0.28s`), and `PrintSharpOverlay` (`opacity 0.14s` + `300ms` settling tail) ease cleanly in and out as tiers change.
- **Hysteresis Stability**: ~21% deadband between `ALBUM_ENTER_Z_RATIO` (`1.22`) and `ALBUM_EXIT_Z_RATIO` (`1.48`), and ~23% deadband between `PRINT_ENTER_Z_RATIO` (`1.30`) and `PRINT_EXIT_Z_RATIO` (`1.60`) eliminate flicker during trackpad momentum or finger-lift micro-jitter.
- **Audio Affordance**: Zooming out from Album or Print Focus all the way to Overview automatically dispatches `enter-overview` to the soundtrack state machine, pausing the YouTube soundtrack plaque just like clicking `Overview` or pressing `0`.

---

## 7. Do's and Don'ts

- **DO** keep continuous zoom strictly non-yanking (`syncFocusFromZoom` with `focusSource: 'zoom'`).
- **DO** preserve explicit click and keyboard `flyTo` animations untouched (`focusSource: 'explicit'`).
- **DON'T** add any new CSS rules or alter `:hover` counts in `wall.css` or `hud.css`.
- **DON'T** trigger `onSelectAlbum` in Curator Studio `mode="preview"` on zoom-driven focus changes.
