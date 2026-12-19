## Why

Chiaroscuro Gallery currently accepts only still photographs (`JPG`, `PNG`, `WebP`) and skips video files on drop. Adding first-class living print support lets curators mount short or long videos directly onto the gallery wall alongside photographs so they behave like Harry Potter moving-newspaper prints—silent, continuously looping, color-faithful, and physically integrated beneath the same archival cotton mat, stationary paper grain, 3D mouse/gyroscope tilt, and specular glare sweep—while bypassing Vercel's `4.5 MB` serverless body limit for large video files.

## What Changes

- **Unified photo/video persistence & manifest**: Add 7 backward-compatible columns to `photos` (`media_type`, `poster_path`, `video_provider`, `video_provider_id`, `video_status`, `video_resolutions`, `duration_sec`) via Drizzle migration `0001_video_media.sql`, and include optional video fields on `WallPhoto` plus `videoCdnBase` on `WallSummary`.
- **Large-video upload pipeline bypassing Vercel's 4.5 MB cap**:
  - In production (`BUNNY_STREAM_*` configured), mint server-signed Bunny Stream direct TUS upload credentials (`POST /api/admin/albums/[id]/videos/init`) so the Curator Studio browser uploads video chunks directly to `https://video.bunnycdn.com/tusupload` via admin-only `tus-js-client`, then polls `GET /api/admin/videos/[id]/status` to sync `availableResolutions` and flip `videoStatus` to `'ready'`.
  - In local development (`STORAGE_DRIVER=local`), accept videos via `POST /api/admin/albums/[id]/videos/local` with pure TypeScript magic-byte validation, dimension/rotation/duration parsing, and lossless MP4 `udta`/`meta` → `free` metadata zeroing (`sanitizeVideo.ts`), and serve them with RFC 9110 HTTP `Range` (`206 Partial Content`, `Accept-Ranges: bytes`) from `/api/local-uploads/[...path]`.
  - In both modes, extract a sanitized poster JPEG client-side and store it at `/albums/{albumId}/{photoId}-poster.jpg` so `MacroIsland`, `AlbumEditor` thumbnails, `ThumbHash`, and pre-buffer fallbacks reuse the existing `buildLodUrl` pipeline seamlessly.
  - Extend single-photo and album tombstone deletion (`deletions.ts`) to delete poster images and Bunny Stream video GUIDs cleanly.
- **Color-faithful living print rendering**:
  - Render ready videos inside `.photo-window` as muted, looping, inline `<video>` elements with zero UI controls and zero CSS color/contrast filters, layered strictly beneath stationary `.photo-paper-grain` and `.photo-sheen` inside an `isolation: isolate` stacking context so hover tilt, mobile gyroscope tilt, cast shadows, and specular glare match still photos identically.
  - Hand off playback seamlessly (preserving `currentTime`) from Album View `FramedPrint` (`360p`/`480p` Bunny Stream MP4 fallback or local file) to crisp device-resolution `PrintSharpOverlay` (`720p`/`1080p`) while pausing background wall decoders (`videoPlaybackRegistry.ts`, capped at `12` desktop / `4` mobile decoders and respecting `prefers-reduced-motion: reduce`).
- **Curator Studio video ingestion & CSP updates**:
  - Accept `.mp4`, `.mov`, `.webm`, and `.m4v` in `FolderDropzone` and `AlbumEditor` `+ Add Print`, sort mixed photo+video drops chronologically via MP4 `moov -> mvhd` creation time alongside EXIF, and show Studio-only `VIDEO` / `ENCODING…` badges.
  - Add `media-src` (`'self'`, `blob:`, `cdnOrigin`, `videoCdnOrigin`) to the static CSP and Studio-only `https://video.bunnycdn.com` to `connect-src`.

## Capabilities

### New Capabilities
*(None — all requirements extend existing capabilities cleanly without splitting the print model.)*

### Modified Capabilities
- `wall-manifest-and-db`: Additive video columns on `photos`, backward-compatible `WallPhoto` video fields, and `WallSummary.videoCdnBase`.
- `storage-and-cdn-pipeline`: Bunny Stream direct TUS signing & MP4 Fallback LOD resolution, local lossless MP4/WebM validation & privacy sanitization, HTTP `Range` (`206`) local streaming, poster storage, and Bunny Stream tombstone cleanup.
- `admin-auth-and-crud-api`: Authenticated `POST /api/admin/albums/[id]/videos/init`, `POST /api/admin/albums/[id]/videos/local`, and `GET /api/admin/videos/[id]/status` endpoints with idempotency, album cap, and orphan rollback.
- `instanced-photo-renderer`: Silent, color-faithful looping `<video>` living prints in `FramedPrint` and `PrintSharpOverlay` with preserved 3D tilt/gyro/sheen/paper-grain, continuous `currentTime` handoff, bounded decoder budget, and poster-backed `MacroIsland`.
- `gallery-hud-and-curator-ui`: Supported video ingestion in `FolderDropzone` and `AlbumEditor`, MP4 `mvhd` chronological ordering, poster extraction, encoding status polling, and Studio-only video badges.
- `subpath-deployment`: Static CSP `media-src` directive and Studio-only Bunny Stream upload `connect-src` allowance.

## Impact

- **Database**: Additive migration `drizzle/0001_video_media.sql` (7 columns on `photos`; zero breaking schema changes).
- **Dependencies**: Adds `tus-js-client` (imported exclusively in `src/components/admin/*`; `publicBoundaryAudit.test.ts` ensures 0 bytes in `/photos`).
- **Environment**: Optional production env vars `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, `BUNNY_STREAM_CDN_HOST` (Bunny Stream Library must have `EnableMP4Fallback: true` and DRM off). Local dev needs no new env vars.
- **Codebase**: Touches `src/db/*`, `src/lib/{layout,storage,upload,cdn,security,manifest}*`, `src/app/api/{local-uploads,admin}/*`, `src/components/{wall,admin}/*`, `src/styles/{wall,studio}.css`, and `next.config.ts`. All existing audit gates (`publicBoundaryAudit`, `cssBoundaryAudit`, `sheenGlareAudit`, `touchAudit`, `rawUrlAudit`) remain intact.
