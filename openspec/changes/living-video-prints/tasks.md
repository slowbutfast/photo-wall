## 1. Test Scaffolding (TDD)

- [x] 1.1 Write failing unit tests in `src/lib/storage/__tests__/bunnyStream.test.ts` covering `isBunnyStreamConfigured`, `signTusUpload` SHA-256 hex digest, `parseAvailableResolutions`, and `BunnyStreamClient` (`createVideo`, `getVideo`, idempotent-404 `deleteVideo`)
- [x] 1.2 Write failing unit tests in `src/lib/upload/__tests__/sanitizeVideo.test.ts` covering MP4/MOV/WebM magic-byte sniffing, `415`/`413` rejections (including AVIF rejection), `tkhd` 90°/270° rotated dimension swapping, `mvhd` duration parsing, and lossless `udta`/`meta` → `free` zero-fill sanitization preserving byte length and `stco`/`co64` offsets
- [x] 1.3 Add failing tests in `src/lib/cdn/__tests__/lodUrl.test.ts` covering `resolvePosterStoragePath`, `selectVideoResolution` (`'album'` vs `'print'` tiers), and `buildVideoUrl` (`'bunny_stream'`, `'local'`, `'processing'`/`'failed'`)
- [x] 1.4 Add failing tests in `src/app/api/__tests__/localUploads.test.ts` covering RFC 9110 `Range` requests (`206 Partial Content`, `Content-Range`, `Accept-Ranges: bytes`, `416`) and video MIME types (`video/mp4`, `video/webm`, `video/quicktime`)
- [x] 1.5 Write failing integration tests in `src/app/api/__tests__/videoRoutes.test.ts` covering `POST /api/admin/albums/[id]/videos/init`, `POST /api/admin/albums/[id]/videos/local`, `GET /api/admin/videos/[id]/status`, orphan rollback, and single-photo + full-album tombstone Bunny Stream & poster cleanup
- [x] 1.6 Add failing CSP tests in `src/lib/security/__tests__/csp.test.ts` covering `media-src` (`'self'`, `blob:`, `cdnOrigin`, `videoCdnOrigin`) and Studio-only `https://video.bunnycdn.com` in `connect-src`
- [x] 1.7 Add failing admin unit tests in `src/components/admin/__tests__/folderReader.test.ts`, `captureTime.test.ts`, and `videoPreparer.test.ts` covering `.mp4`/`.mov`/`.webm`/`.m4v` acceptance, MP4 `mvhd` chronological ordering (head & tail `moov`), poster JPEG + `ThumbHash` extraction, abort handling, and Bunny TUS vs local upload dispatch
- [x] 1.8 Write failing unit tests in `src/components/wall/__tests__/videoPlaybackRegistry.test.ts` covering `currentTime` handoff cache, `12` fine / `4` coarse concurrent decoder caps, Print Focus background pause, hidden-tab pause, and `prefers-reduced-motion: reduce` gating

## 2. Database Schema, Migration & Manifest Types

- [x] 2.1 Add `mediaType`, `posterPath`, `videoProvider`, `videoProviderId`, `videoStatus`, `videoResolutions`, and `durationSec` to `photos` in `src/db/schema.ts` and generate/register `drizzle/0001_video_media.sql` in `drizzle/meta/_journal.json`
- [x] 2.2 Extend `WallPhoto` and `WallSummary` (`videoCdnBase`) in `src/lib/layout/types.ts`, update `src/db/repository.ts` (`CreatePhotoInput`, `PhotoPatch`, `AdminPhotoDto`, `toAdminPhotoDto`, `listPhotosForAlbum`), and populate video fields + `videoCdnBase` in `src/lib/manifest.ts`

## 3. Storage, Bunny Stream Client, Local Video Sanitizer & URLs

- [x] 3.1 Implement `src/lib/storage/bunnyStream.ts`, add video MIME entries in `src/lib/storage/local.ts`, expose `getVideoStorageMode` / `getVideoCdnBase` / `getBunnyStreamClient` in `src/lib/storage/index.ts`, and document `BUNNY_STREAM_*` variables in `.env.example`
- [x] 3.2 Update `src/lib/storage/deletions.ts` so `purgePhotoTombstone` deletes `posterPath` + Bunny Stream `videoProviderId` and `purgeAlbumTombstone` deletes all album Bunny Stream videos before prefix/DB removal
- [x] 3.3 Implement pure-TS `src/lib/upload/sanitizeVideo.ts` (magic-byte sniffing, MP4 `tkhd`/`mvhd` + WebM header inspection, lossless `udta`/`meta` → `free` zero-fill)
- [x] 3.4 Add `resolvePosterStoragePath`, `selectVideoResolution`, and `buildVideoUrl` to `src/lib/cdn/lodUrl.ts`

## 4. API Routes, Local Range Streaming & CSP

- [x] 4.1 Upgrade `src/app/api/local-uploads/[...path]/route.ts` to stream canonical files via `stat` + `createReadStream` with RFC 9110 `Accept-Ranges: bytes`, `Range` (`206`), and `416` handling while keeping sharp image derivative caching unchanged
- [x] 4.2 Implement `src/app/api/admin/albums/[id]/videos/init/route.ts`, `src/app/api/admin/albums/[id]/videos/local/route.ts`, and `src/app/api/admin/videos/[id]/status/route.ts` with auth guards, DB-first idempotency, `MAX_PHOTOS_PER_ALBUM` enforcement, orphan rollback, and `revalidateTag('wall', { expire: 0 })`
- [x] 4.3 Update `src/lib/security/csp.ts` and `next.config.ts` to add `media-src` (`cdnOrigin` + `videoCdnOrigin`) and Studio-only `https://video.bunnycdn.com` in `connect-src`

## 5. Living Print Wall Renderer & Glare/Tilt Preservation

- [x] 5.1 Implement `src/components/wall/videoPlaybackRegistry.ts` (continuous `currentTime` handoff cache, `12`/`4` decoder budget, visibility/focus/reduced-motion gating)
- [x] 5.2 Update `src/components/wall/useWallManifest.ts` (`lodUrl` via `resolvePosterStoragePath` + new `videoUrl(photo, tier)`) and thread `videoUrl` through `src/components/PhotoWallApp.tsx`, `PlaygroundGallery.tsx`, and `GalleryCanvas.tsx`
- [x] 5.3 Update `src/components/wall/FramedPrint.tsx`, `src/components/wall/PrintSharpOverlay.tsx`, and `src/styles/wall.css` to render color-faithful silent looping `<video>` layers beneath stationary `.photo-paper-grain` (`z-index: 2`) and `.photo-sheen` (`z-index: 3`) inside `isolation: isolate` windows with seamless `currentTime` handoff, zero player chrome, and zero new `:hover` rules

## 6. Curator Studio Ingestion, Ordering & Status Polling

- [x] 6.1 Add `tus-js-client` to `package.json`, update `src/components/admin/folderReader.ts` to accept `.mp4`/`.mov`/`.webm`/`.m4v`, and extend `src/components/admin/captureTime.ts` with ISO BMFF `moov -> mvhd` creation-time reading
- [x] 6.2 Implement `src/components/admin/videoPreparer.ts` (poster JPEG + `ThumbHash` extraction, init + Bunny TUS / local XHR upload, abort handling, and `3000ms` encoding status polling)
- [x] 6.3 Update `src/components/admin/FolderDropzone.tsx`, `src/components/admin/AlbumEditor.tsx`, `src/components/admin/CuratorStudio.tsx`, and `src/styles/studio.css` to upload mixed photos & videos, preserve video fields in live preview overlays, poll processing videos, and render Studio-only `VIDEO` / `ENCODING…` / `FAILED` badges

## 7. Verification & Empirical Audit

- [x] 7.1 Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`, verifying all new tests and architectural audit gates (`publicBoundaryAudit`, `cssBoundaryAudit`, `sheenGlareAudit`, `touchAudit`, `rawUrlAudit`) pass with zero regressions
- [x] 7.2 Populate `verification.md` with the Requirement Adherence Audit Matrix, resolved assumptions, and verbatim execution logs
