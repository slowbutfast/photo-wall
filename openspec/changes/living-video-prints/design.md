## 1. Aesthetic Philosophy & Visual Direction

Living prints adopt the exact physical materiality of Chiaroscuro Gallery's archival prints (`DESIGN.md`): each video lives inside a 4-ply cotton rag mat (`#F6F4EF`), recessed behind the mat window shadow, lit by the shared overhead track spotlights, and overlaid with stationary paper fiber grain (`.photo-paper-grain`) and angle-reactive specular glass glare (`.photo-sheen`). The intended illusion is a **color-faithful moving photograph printed onto paper**—like a Harry Potter moving newspaper—rather than an embedded digital video screen. Consequently, living prints carry **zero player chrome** (no play icons, scrub bars, mute icons, or hover badges on the public wall) and **zero CSS color/contrast filters** on the video frames.

---

## 2. Color Palette & Contrast Compliance

All public wall surfaces reuse existing tokens from `src/styles/tokens.css` and `src/styles/wall.css`. Only one new surface token is introduced for the Studio-only video badge in `src/styles/studio.css`:

| Token / Surface | Foreground | Background | Contrast Ratio | WCAG Status |
| :--- | :--- | :--- | :--- | :--- |
| Public living print mat (`--frame-bg`) | N/A (media) | `#F6F4EF` | N/A | Archival mat (unchanged) |
| Studio `.album-editor-video-badge` (ready) | `#ECEAE4` | `rgba(20, 20, 18, 0.86)` | `13.4:1` | **PASS (AAA)** |
| Studio `.album-editor-video-badge.is-processing` | `#78350F` | `#FEF3C7` | `7.9:1` | **PASS (AAA)** |
| Studio `.album-editor-video-badge.is-failed` | `#FFFFFF` | `#8C2F24` | `7.1:1` | **PASS (AAA)** |

---

## 3. Typography Hierarchy

No new typography tokens are added to the public wall. Studio video badges reuse the existing TeX Gyre Heros uppercase micro-label style (`src/styles/studio.css`):

| Level | Font Family | Size | Weight | Line Height | Intended Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Studio `.album-editor-video-badge` | `var(--font-family-base)` (TeX Gyre Heros) | `9px` | `700` | `1.2` | Bottom-left `VIDEO` / `ENCODING…` / `FAILED` pill inside `AlbumEditor` thumbnails |

---

## 4. Component Anatomy & States

### Component: Living Print (`FramedPrint` + `PrintSharpOverlay`)

- **Visual Hierarchy & Placement**: Mounted inside `.photo-cell > button.photo-frame > span.photo-window` (with `isolation: isolate`) and mirrored during Print Focus inside `.print-sharp-layer > div.print-sharp-overlay` (with `isolation: isolate`). Layer order inside both windows:
  1. `z-index: 0` — Poster `<img className="photo-img">` / `<img className="print-sharp-img">` (`object-fit: cover`).
  2. `z-index: 1` — Silent looping `<video className="photo-video">` / `<video className="print-sharp-video">` (`position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; pointer-events: none;`).
  3. `z-index: 2` — `<span className="photo-paper-grain" />` (stationary SVG `feTurbulence`, `mix-blend-mode: soft-light` on fine pointers; `display: none` on coarse pointers per mobile render profile).
  4. `z-index: 3` — `<span className="photo-sheen" />` (elliptical radial-gradient glare scaled by `--sheen-strength: 0.8`, `mix-blend-mode: screen` on fine pointers, `mix-blend-mode: normal` + `--sheen-anchor: 65% 35%` on coarse pointers).
- **Component States**:
  - **Macro Tier (`scale < 0.25`)**: Rendered on `MacroIsland`'s 2D `<canvas>` using the `256px` poster image; zero `<video>` nodes mounted.
  - **Buffering / Processing / Reduced Motion**: Poster `<img>` displays crisply; `<video>` stays at `opacity: 0` (or unmounted when processing/reduced-motion) so no black frame ever appears.
  - **Playing (Album View)**: `<video className="photo-video is-ready">` fades to `opacity: 1` over `220ms ease` and loops silently.
  - **Hover (Desktop `(hover: hover) and (pointer: fine)`)**: Reuses existing `.photo-frame` 3D tilt (`±5°` Album / `±4°` Print Focus), `translateZ` lift, `--tilt-sx`/`--tilt-sy` cast shadow shift, and `.photo-sheen` 2D glare sweep. Zero new `:hover` selectors in `wall.css`.
  - **Focused (`tier === 'print'`)**: In-world `FramedPrint` unmounts its Album-tier `<video>` while `PrintSharpOverlay` renders the HD `<video className="print-sharp-video">` seamlessly at device resolution with mirrored mouse or gyroscope tilt and glare.

### Component: Studio Video Badge (`AlbumEditor` `SortablePhoto` — `/photos/admin` only)

- **Visual Hierarchy & Placement**: Positioned `bottom: 6px; left: 6px;` inside `.album-editor-photo-media`, clear of the top-left `#N` index and top-right `×` delete button.
- **Component States**:
  - **Ready**: `VIDEO` (or `VIDEO · 0:06`), dark gallery ink fill `rgba(20, 20, 18, 0.86)` with `#ECEAE4` text, `2px` sharp radius, `pointer-events: none`.
  - **Processing**: `ENCODING…`, warm draft-amber `#FEF3C7` background with `#78350F` text (matches `.placard-draft-badge`).
  - **Failed**: `FAILED`, `#8C2F24` background with `#FFFFFF` text.

---

## 5. Responsive Layout & Breakpoints

| Viewport | Breakpoint | Layout Pattern | Navigation / Sizing Rules |
| :--- | :--- | :--- | :--- |
| **Mobile (`pointer: coarse`)** | `< 1024px` | Mobile render profile preserved (`wall.css` `@media (pointer: coarse)`) | Inline playback (`playsInline`), max `4` concurrent Album-tier decoders, Print Focus gyroscope tilt + top-right `--sheen-anchor: 65% 35%` glare over HD video; `Studio` mobile switcher keeps video upload/encoding polling alive across tabs. |
| **Desktop (`pointer: fine`)** | `≥ 1024px` | Full 3D perspective wall + split `440px` Studio sidebar | Max `12` concurrent Album-tier decoders, full stationary `.photo-paper-grain` (`soft-light`) + `.photo-sheen` (`screen`) over moving video frames; hover 3D tilt and glare identical to still photos. |

---

## 6. Interaction, Motion & Sound

- **Transitions**: Poster-to-video crossfade uses `opacity 220ms ease` once `loadeddata` fires; existing `.photo-frame` `transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)` and `PrintSharpOverlay` `300ms` settling tail stay unchanged.
- **Continuous Motion Handoff**: Zooming into Print Focus or returning to Album View preserves `video.currentTime` via `videoPlaybackRegistry` so the loop flows continuously without jumping back to frame 0.
- **Reduced Motion**: Under `prefers-reduced-motion: reduce`, Album-tier living prints pause on their poster frame so the overview wall remains calm.
- **Audio Affordance**: Living prints are strictly **muted** (`muted={true}`, zero unmute UI) so they never clash with the album's optional YouTube `SoundtrackPlaque`.

---

## 7. Do's and Don'ts

- **DO** isolate `.photo-window` and `.print-sharp-overlay` (`isolation: isolate`) and keep `z-index` ordered (`video: 1 < paper-grain: 2 < sheen: 3`) so paper texture and specular glare stay anchored above moving frames.
- **DO** keep all Studio badge CSS exclusively inside `src/styles/studio.css` so `cssBoundaryAudit.test.ts` and `publicBoundaryAudit.test.ts` remain green.
- **DON'T** add any CSS color, sepia, saturation, or contrast filters to `.photo-video` or `.print-sharp-video` (color-faithful match to photos).
- **DON'T** add any new `:hover` rule to `src/styles/wall.css` or `src/styles/hud.css` (`touchAudit.test.ts` asserts exact hover rule counts).
- **DON'T** render play buttons, badges, or native browser controls on public `/photos` video frames.
