## 1. Aesthetic Philosophy & Visual Direction

This change preserves Chiaroscuro Gallery's exact 3-album Row-0 Overview visual appearance (`DESIGN.md`) while eliminating blank `#141412` loading boxes and redundant network chatter. Prints appear instantaneously with soft true-color `ThumbHash` atmospheres, resolve cleanly from each album's single contact-sheet WebP, and crossfade seamlessly into sharp `800px` / `2048px` prints on close inspection—with zero visual seams, zero cropping distortion, and zero layout shifts.

---

## 2. Color Palette & Contrast Compliance

No new public color tokens are added. Studio's new **Album Contact Sheets** Settings card reuses existing `.admin-section`, `.admin-button`, and `.admin-note` tokens from `src/styles/studio.css`:

| Token / Surface | Foreground | Background | Contrast Ratio | WCAG Status |
| :--- | :--- | :--- | :--- | :--- |
| `.photo-window` fallback backdrop | N/A | `photo.dominantColor ?? #141412` | N/A | Archival window backing |
| Studio `.admin-button` ("Rebuild Contact Sheets") | `#1A1B19` | `#FFFFFF` | `17.5:1` | **PASS (AAA)** |

---

## 3. Typography Hierarchy

Unchanged — reuses existing TeX Gyre Heros tokens (`src/styles/tokens.css`, `src/styles/studio.css`).

---

## 4. Component Anatomy & States

### Component: Progressive Print Window (`FramedPrint` + `MacroIsland`)

- **Visual Hierarchy & Placement**: Inside `.photo-window` (`overflow: hidden`):
  1. **Backdrop (`0 ms`, `0` requests)**: Inline `backgroundColor` (`dominantColor ?? '#141412'`) + `backgroundImage: url(decodeThumbHashDataUrl(photo.thumbHash))` (`backgroundSize: 'cover'`).
  2. **Contact-Sheet Sprite Layer (`lodWidth <= 256 && !focused`)**: `<img className="photo-sprite-img" src={contactSheetUrl}>` (`position: absolute; left: 0; top: 0; max-width: none; max-height: none; pointer-events: none;`) scaled and translated via exact tile percentages so only this print's uncropped `256px` tile is visible inside `.photo-window`.
  3. **High-Res Upgrade Layer (`lodWidth >= 800 || focused || !contactSheetUrl`)**: `<img className="photo-img" src={lodUrl(photo, ...)}>` positioned above the sprite layer, fading cleanly on load so zooming from `256px` → `800px` → `2048px` never flickers back to dark background.
  4. **Materiality Overlays**: Existing `.photo-paper-grain` and `.photo-sheen` remain strictly on top, unchanged.
- **Component States**:
  - **Initial Unmeasured Frame**: `.wings-container` renders empty until `viewportMeasured === true` (zero flash of unframed `(0, 0, 44)` albums).
  - **Macro Tier (`scale < 0.25`)**: `MacroIsland` paints `ThumbHash` / `dominantColor` synchronously, then upgrades all cells in one shot when the album's single contact-sheet WebP finishes loading.
  - **Overview / Album View (`lodWidth <= 256`)**: Renders directly from the shared contact-sheet sprite with `0` individual photo requests.
  - **Zoomed Album / Print Focus (`lodWidth >= 800` / `focused`)**: Seamless upgrade to individual `800px` / `2048px` prints and `PrintSharpOverlay`.

### Component: Studio Settings — Album Contact Sheets (`CuratorStudio.tsx`)

- **Visual Hierarchy & Placement**: Placed inside the **Settings** tab alongside **Pending Deletions**, using `.admin-section` + `.admin-section-header` + `.admin-button`.
- **Component States**:
  - **Idle**: Button enabled (`Rebuild Contact Sheets`), helper note explaining it backfills published albums missing a cached contact sheet.
  - **Running**: Button disabled (`Rebuilding…`).
  - **Done / Error**: Quiet `.admin-note` summary (e.g. `Rebuilt 4, skipped 2.`) or `.admin-error` on network/HTTP failure.

---

## 5. Responsive Layout & Breakpoints

| Viewport | Breakpoint | Layout Pattern | Navigation / Sizing Rules |
| :--- | :--- | :--- | :--- |
| **Mobile (`pointer: coarse`)** | `< 1024px` | Keeps existing 1-album / 2-album Row-0 entry framing + mobile render profile | Zero phantom `{1, 1}` Macro burst; tight `computeCullMargin` keeps below-fold albums unmounted; `ThumbHash` + 1 contact-sheet WebP per visible album cuts cellular cold-load requests by ~95%. |
| **Desktop (`pointer: fine`)** | `≥ 1024px` | Keeps exact 3-album Row-0 Overview framing | Snaps cleanly to Row-0 entry camera on first measure; serves all visible Row-0/Row-1 albums from 1 WebP each at Overview (`lodWidth <= 256`), upgrading only zoomed/focused prints to `800px`/`2048px`. |

---

## 6. Interaction, Motion & Sound

- **Transitions**: Initial entry snaps cleanly on first viewport measurement (no distracting zoom-in sweep from `(0, 0, 44)`); clicking `Overview` or pressing `0` preserves the smooth `620ms` van Wijk `flyTo`. High-res `800px` upgrade fades over the sprite tile without exposing `#141412` background.
- **Audio Affordance**: Unchanged (`SoundtrackPlaque` unaffected).

---

## 7. Do's and Don'ts

- **DO** keep `max-width: none; max-height: none;` on `.photo-sprite-img` so Tailwind Preflight's `img { max-width: 100%; height: auto; }` never crushes the oversized sprite sheet width.
- **DO** keep `contactSheetPath: null` on unsaved reordered drafts in `CuratorStudio`'s `previewAlbums` overlay.
- **DON'T** add any new `:hover` rule to `src/styles/wall.css` (`touchAudit.test.ts` pins exact `:hover` count at `4`).
- **DON'T** crop portrait or landscape photos into square sprite slots (always pack with exact uncropped `aspectRatio` + `4px` anti-bleed gutter).
