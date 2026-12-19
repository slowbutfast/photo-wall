## Source material

> **User request (2026-12-14):**
> "Can you propose how we can add video support to the photo wall where we can upload videos and now in addition to photos, but then also have it ideally maintain the same glare and like rotation that you can do on current photos. I want the effect to look almost like a video on like a paper that's close to like how the newspapers looked in like Harry Potter or something."

> **User design decisions (2026-12-14, clarifying Q&A):**
> - **Playback & audio:** "(Recommended) Silent ambient loops on the wall + in Print Focus — zero buttons on the frame, auto-loops silently like a Harry Potter newspaper without clashing with the album soundtrack"
> - **Paper-print visual treatment:** "Color-faithful match — identical to photos (only stationary paper grain, glare, and 3D tilt, with no color/contrast filter on the video)"
> - **Vercel 4.5 MB limit & storage:** "Large video support via a new storage integration (e.g., Bunny Stream or S3/R2 presigned uploads) to bypass Vercel's 4.5 MB request limit"

> **User approval (2026-12-18):**
> "This looks good to me. Can you fast forward the open spec artifacts for this change?"

### Raised but not acted on

- **Unmute / play-pause controls on the frame or `PhotoFocusBar`:** Rejected by the user in favor of silent ambient loops with zero UI chrome so living prints match the Harry Potter moving-newspaper illusion and never compete with the album's YouTube soundtrack.
- **Vintage / newsprint color grading or matte ink CSS filter:** Rejected by the user in favor of a color-faithful match to still prints (relying on the existing cotton mat, recessed window shadow, stationary `.photo-paper-grain`, 3D tilt, and `.photo-sheen` specular glare, preserving `DESIGN.md`'s achromatic shading rule).
- **Client-side browser video transcoding/compression (`ffmpeg.wasm` / `MediaRecorder`):** Rejected because `ffmpeg.wasm` adds ~30 MB and COOP/COEP header requirements that break `youtube-nocookie.com` embeds, while `MediaRecorder` codec support is inconsistent across Safari/Firefox/Chrome. Direct upload to Bunny Stream handles arbitrary sizes and transcodes server-side.
- **Short-only `<= 4 MB` video cap through the existing Next.js route:** Rejected because phone video clips routinely exceed 4.5 MB (Vercel's serverless body ceiling).

## Glossary

| Term | Means | Does NOT mean |
| :--- | :--- | :--- |
| Living print | A video row in `photos` (`mediaType = 'video'`) mounted inside `.photo-frame` / `.photo-window` as a silent, looping `<video>` behind `.photo-paper-grain` and `.photo-sheen` with zero player chrome. | An interactive video player with scrub bar, play button, or sound controls. |
| Poster image (`posterPath`) | A sanitized JPEG frame extracted client-side during upload and stored in the existing image `StorageAdapter` (`/albums/{albumId}/{photoId}-poster.jpg`) so `MacroIsland`, `AlbumEditor` thumbnails, `ThumbHash`, and pre-buffer fallbacks use the exact existing `buildLodUrl` pipeline. | Bunny Stream's auto-generated `thumbnail.jpg` (though Bunny Stream also generates one, storing our own sanitized poster guarantees immediate availability before transcoding finishes and full Bunny Optimizer / local sharp LOD support). |
| Bunny Stream MP4 Fallback | Progressive H.264 `.mp4` files generated alongside HLS by a Bunny Stream Video Library when `EnableMP4Fallback: true` is enabled (`https://{BUNNY_STREAM_CDN_HOST}/{guid}/play_{res}p.mp4`), playable directly in native `<video>` elements with zero HLS JS runtime. | HLS `.m3u8` adaptive streaming (which requires `hls.js` on non-Safari browsers) or Bunny Storage (`storage.bunnycdn.com`, which is raw object storage without transcoding or presigned browser uploads). |
| Direct TUS upload | Resumable chunked upload sent straight from the Curator Studio browser to `https://video.bunnycdn.com/tusupload` using a short-lived SHA-256 `AuthorizationSignature` minted by an authenticated admin route, bypassing Vercel's 4.5 MB body limit. | Routing raw video bytes through Next.js API routes in production. |
| `photos` table | The existing SQLite/LibSQL table holding all prints in an album, extended with `media_type` (`'image' \| 'video'`) so photos and videos share `sortOrder`, `MAX_PHOTOS_PER_ALBUM`, reordering, and layout geometry. | A separate `videos` table requiring dual-table ordering joins. |
| `free`-box zeroing | Replacing ISO BMFF `udta`/`meta` box types with `'free'` and overwriting payload bytes with `0x00` in-place during local video sanitization so GPS/device metadata is wiped without shifting `stco`/`co64` chunk offsets. | Lossy re-encoding or deleting bytes before `mdat`. |

## External research

| Source | What it establishes | Licence | Accessed |
| :--- | :--- | :--- | :--- |
| Bunny.net Stream TUS Resumable Upload docs (`docs.bunny.net/reference/tus-resumable-uploads`) | Creating a placeholder video (`POST https://video.bunnycdn.com/library/{libraryId}/videos`), computing `SHA256(libraryId + apiKey + expirationTime + videoId)` for `AuthorizationSignature`, and uploading to `https://video.bunnycdn.com/tusupload` with headers `AuthorizationSignature`, `AuthorizationExpire`, `LibraryId`, `VideoId`. | Documentation (protocol specification) | 2026-12-14 |
| Bunny.net Stream MP4 Fallback & Get Video API docs (`docs.bunny.net/docs/stream-mp4-fallback`) | Enabling `EnableMP4Fallback: true` (incompatible with MediaCage DRM) generates `https://{pullZone}/{videoId}/play_{resolution}p.mp4` for portrait and landscape videos once `status === 4`; `availableResolutions` lists generated heights (e.g. `240p,360p,480p,720p,1080p`). | Documentation (API contract) | 2026-12-14 |
| ISO/IEC 14496-12 (ISO Base Media File Format) | Box layout (`size` + `type` + payload), `ftyp` brands, `moov -> mvhd` creation time (UTC seconds since 1904-01-01) and duration, `trak -> tkhd` width/height and 3×3 rotation matrix, and `free` skip boxes preserving `stco`/`co64` offsets. | Standard specification | 2026-12-14 |
| RFC 9110 §14 (HTTP Range Requests) | `Accept-Ranges: bytes`, `Range: bytes=start-end`, `206 Partial Content`, `Content-Range`, and `416 Range Not Satisfiable`, required by WebKit/Safari for `<video>` playback and looping. | IETF Standard | 2026-12-14 |

## Candidate tech

| Option | Decision | Reason | Date |
| :--- | :--- | :--- | :--- |
| **Bunny Stream (Direct TUS + MP4 Fallback)** | **Adopted (production)** | Same vendor as existing Bunny Storage/Pull Zone; bypasses Vercel's 4.5 MB limit via server-signed TUS direct uploads; auto-transcodes HEVC `.mov`/4K into cross-browser H.264 MP4 LODs (`360p`/`480p` wall, `720p`/`1080p` Print Focus) and strips source metadata. | 2026-12-14 |
| **`tus-js-client`** | **Adopted (admin-only)** | Mature, small TUS 1.0.0 client with chunking, progress callbacks, retries, and abort support; imported exclusively under `src/components/admin/*` so public `/photos` ships 0 extra bytes. | 2026-12-14 |
| **Local disk + HTTP Range (`/api/local-uploads`)** | **Adopted (local dev)** | Lets local development (`STORAGE_DRIVER=local`) upload, sanitize, and play videos with zero external credentials and full Safari/Chrome seeking support. | 2026-12-14 |
| **Cloudflare R2 / AWS S3 presigned PUT** | **Rejected** | Introduces a second cloud vendor/billing account and does not transcode HEVC `.mov` or generate resolution LODs (360p/480p vs 1080p). | 2026-12-14 |
| **`hls.js` adaptive streaming** | **Rejected** | Adds client JS runtime to the public `/photos` bundle and complex MSE lifecycle management for short looping clips when Bunny Stream MP4 Fallback plays natively in `<video>` across all browsers. | 2026-12-14 |
| **`ffmpeg.wasm` client transcode** | **Rejected** | Heavy (~30 MB) WASM download and requires `Cross-Origin-Embedder-Policy: require-corp`, which breaks `youtube-nocookie.com` soundtrack iframes. | 2026-12-14 |

## Patterns adopted

- **Dual-layer poster + `<video>` fade-in inside `.photo-window` and `PrintSharpOverlay`:** Mirrors the existing `PrintSharpOverlay` crisp-layer pattern (`src/components/wall/PrintSharpOverlay.tsx`) so `<video>` starts hidden (`opacity: 0`) over the already-loaded poster `<img>` and fades in on `loadeddata`, eliminating black flashes while keeping `.photo-paper-grain` (`z-index: 2`) and `.photo-sheen` (`z-index: 3`) composited cleanly via `isolation: isolate`.
- **Injectable browser adapters for client media prep:** Adopted from `src/components/admin/imageCompressor.ts` so `src/components/admin/videoPreparer.ts` runs deterministically in Vitest/Node without DOM globals.
- **Byte-level lossless sanitization without native binaries:** Adopted from `src/lib/upload/sanitizeImage.ts` for `src/lib/upload/sanitizeVideo.ts` (pure TypeScript MP4/WebM header inspection and `udta`/`meta` → `free` zeroing).

## Verified facts

| Claim | Value | How verified | Date | Volatility |
| :--- | :--- | :--- | :--- | :--- |
| Vercel Serverless request body ceiling | `4.5 MB` (client image cap `4.0 MiB`) | Read `src/components/admin/imageCompressor.ts:L4-L24` | 2026-12-14 | stable |
| `.photo-frame` tilt/glare ownership | `.photo-frame` owns `transform`, `--tilt-sx`, `--tilt-sy`, `.photo-sheen` inline styles; `PrintSharpOverlay` mirrors them every woken rAF | Read `src/components/wall/FramedPrint.tsx:L76-L246` and `PrintSharpOverlay.tsx:L89-L186` | 2026-12-14 | stable |
| `touchAudit.test.ts` exact `:hover` count | `src/styles/wall.css` expects exactly `4` `:hover` rules; `hud.css` expects `3`, all inside `@media (hover: hover) and (pointer: fine)` | Read `src/lib/__tests__/touchAudit.test.ts:L132-L151` | 2026-12-14 | stable |
| `sheenGlareAudit.test.ts` invariants | Requires `--sheen-strength: 0.8` once on `.playground-wall-root`, `--sheen-intensity: 0.44`, `mix-blend-mode: screen` on base `.photo-sheen`, and `--sheen-anchor: 65% 35%` + `mix-blend-mode: normal` under `(pointer: coarse)` | Read `src/lib/__tests__/sheenGlareAudit.test.ts:L144-L207` | 2026-12-14 | stable |
| `publicBoundaryAudit.test.ts` isolation | `src/app/(gallery)` must never transitively import `@/components/admin/*` or reference `/api/admin` | Read `src/lib/__tests__/publicBoundaryAudit.test.ts:L103-L120` | 2026-12-14 | stable |
| `csp.ts` currently omits `media-src` | `media-src` falls back to `default-src 'self'`; Studio `connect-src` is `'self'` (+ `ws:` in dev) | Read `src/lib/security/csp.ts:L43-L58` | 2026-12-14 | stable |
| Local uploads route lacks `Range` support | `GET /api/local-uploads/[...path]` reads entire file with `readFile()` and returns `200` without `Accept-Ranges` or `206` | Read `src/app/api/local-uploads/[...path]/route.ts:L115-L158` | 2026-12-14 | stable |
| `purgeAlbumTombstone` only deletes storage prefix | Calls `storage.deletePrefix` + `purgeWildcard` + `deleteAlbumRows`; does not inspect individual photo rows for external providers | Read `src/lib/storage/deletions.ts:L17-L22` | 2026-12-14 | stable |
| `MacroIsland` paints `256px` `new Image()` onto canvas | Uses `lodUrl(photo, 256)` for every cell | Read `src/components/wall/MacroIsland.tsx:L28,L122-L129` | 2026-12-14 | stable |
| `folderReader.ts` currently skips videos | `collectImagesFromEntries` keeps only `jpg`, `jpeg`, `png`, `webp` and pushes `.mp4`/`.mov`/etc. into `skipped` | Read `src/components/admin/folderReader.ts:L45-L47,L142-L156` | 2026-12-14 | stable |
| Next.js version & `cacheComponents` | `next@16.4.6`, `cacheComponents: true`, `revalidateTag('wall', { expire: 0 })`, `params: Promise<...>` | Read `package.json:L24`, `next.config.ts:L26`, `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md` | 2026-12-14 | stable |

## Unverified assumptions

- **Bunny Stream `EnableMP4Fallback` live account toggle:** We have not yet queried the user's live Bunny.net account; the curator must enable `EnableMP4Fallback` (and keep MediaCage DRM off) on their Bunny Stream Library before uploading production videos. Checking costs ~1 minute in the Bunny dashboard.
- **Safari GPU `mix-blend-mode` compositing over hardware-decoded `<video>`:** `isolation: isolate` on `.photo-window` / `.print-sharp-overlay` plus explicit `z-index` layering is the standard fix, but real iOS Safari / macOS Safari visual inspection is required during manual verification. Checking costs 5 minutes on a Safari device during verification.
- **Concurrent hardware video decoder ceiling on older iPhones:** Capping active wall decoders at `4` on `(pointer: coarse)` and `12` on `(pointer: fine)` is conservative based on WebKit's typical 4–8 hardware decoder pool, but real-device thermal/jank testing with a video-heavy album is needed in verification.

## Superseded claims

*(None yet — first revision of research.)*

## Links out

- [DESIGN.md](../../../DESIGN.md) — Chiaroscuro Gallery visual system, achromatic shading rule, stylesheet ownership map.
- [openspec/specs/storage-and-cdn-pipeline/spec.md](../../specs/storage-and-cdn-pipeline/spec.md) — Existing image upload, storage, and tombstone deletion contracts.
- [openspec/specs/instanced-photo-renderer/spec.md](../../specs/instanced-photo-renderer/spec.md) — Existing `FramedPrint`, `PrintSharpOverlay`, `MacroIsland`, gyroscope, and sheen glare contracts.
- [openspec/specs/gallery-hud-and-curator-ui/spec.md](../../specs/gallery-hud-and-curator-ui/spec.md) — Existing Curator Studio, `FolderDropzone`, `AlbumEditor`, and capture-time ordering contracts.
- [openspec/specs/subpath-deployment/spec.md](../../specs/subpath-deployment/spec.md) — Base path `/photos`, `withBase()`, and static CSP contract.
