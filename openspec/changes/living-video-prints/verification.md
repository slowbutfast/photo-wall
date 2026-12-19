# Verification Report: `living-video-prints`

## Summary
- **Branch / Worktree**: `feat/multi-20261218-2143` (`.claude/worktrees/video-and-zoom-focus`)
- **Automated Verification (Post-Rebase + PR #26 Patch)**: `npm test` (64/64 files, 897/897 tests), `npm run typecheck` (0 errors), `npm run lint` (0 errors), `npm run build` (clean production build).
- **Specs Synced**: Merged all 6 delta specs into `openspec/specs/` (`admin-auth-and-crud-api`, `gallery-hud-and-curator-ui`, `instanced-photo-renderer`, `storage-and-cdn-pipeline`, `subpath-deployment`, `wall-manifest-and-db`).

## Requirement Adherence Audit Matrix

| Capability | Requirement | Status | Evidence |
| :--- | :--- | :--- | :--- |
| `wall-manifest-and-db` | Additive video columns on `photos` (`0001_video_media.sql`) | **PASS** | `src/db/schema.ts`, `drizzle/0001_video_media.sql`, `drizzle/meta/_journal.json`, `connection.test.ts` & `videoRoutes.test.ts` |
| `wall-manifest-and-db` | Wall manifest video metadata & `videoCdnBase` | **PASS** | `src/lib/layout/types.ts`, `src/db/repository.ts`, `src/lib/manifest.ts`, `videoRoutes.test.ts` |
| `storage-and-cdn-pipeline` | Bunny Stream direct TUS signing & MP4 Fallback LOD selection | **PASS** | `src/lib/storage/bunnyStream.ts`, `src/lib/cdn/lodUrl.ts`, `bunnyStream.test.ts` (6/6), `lodUrl.test.ts` (12/12) |
| `storage-and-cdn-pipeline` | Local lossless video validation & `udta`/`meta` → `free` sanitization | **PASS** | `src/lib/upload/sanitizeVideo.ts`, `sanitizeVideo.test.ts` (3/3) |
| `storage-and-cdn-pipeline` | HTTP Range (`206` / `416` / `Accept-Ranges: bytes`) streaming | **PASS** | `src/app/api/local-uploads/[...path]/route.ts`, `localUploads.test.ts` (12/12) |
| `storage-and-cdn-pipeline` | Rollback & tombstone cleanup for poster + Bunny Stream GUIDs | **PASS** | `src/lib/storage/deletions.ts` (throws if `bunnyStream` is null for Bunny videos in album tombstone purge), `videoRoutes.test.ts` (8/8) |
| `admin-auth-and-crud-api` | `POST .../videos/init`, `POST .../videos/local`, `GET /api/admin/videos/[id]/status` | **PASS** | Route handlers (fresh `tus` on idempotent retry + winner poster preservation on race) + `videoRoutes.test.ts` (8/8) |
| `instanced-photo-renderer` | Silent color-faithful living prints beneath `.photo-paper-grain` & `.photo-sheen` | **PASS** | `FramedPrint.tsx`, `PrintSharpOverlay.tsx`, `wall.css` (`isolation: isolate`, zero color filters, zero new `:hover` rules); `sheenGlareAudit.test.ts` (6/6), `touchAudit.test.ts` |
| `instanced-photo-renderer` | Bounded decoder budget (`12`/`4`), `currentTime` handoff, reduced-motion gating | **PASS** | `videoPlaybackRegistry.ts`, `videoPlaybackRegistry.test.ts` (6/6) |
| `gallery-hud-and-curator-ui` | Mixed photo+video drops, MP4 `mvhd` ordering, poster extraction, Studio badges | **PASS** | `folderReader.ts`, `captureTime.ts`, `videoPreparer.ts`, `FolderDropzone.tsx` (`notifyWallChanged()` on encode ready), `AlbumEditor.tsx` (surfaces `uploadPreparedVideo` errors), `CuratorStudio.tsx`, `studio.css`; `folderReader.test.ts`, `captureTime.test.ts`, `videoPreparer.test.ts` (6/6) |
| `subpath-deployment` | CSP `media-src` & Studio-only `connect-src https://video.bunnycdn.com` | **PASS** | `src/lib/security/csp.ts`, `next.config.ts`, `csp.test.ts` (14/14) |
| Audit Gates | Public bundle isolation, CSS boundaries, sheen glare, touch audit, raw URLs | **PASS** | `publicBoundaryAudit`, `cssBoundaryAudit`, `sheenGlareAudit`, `touchAudit`, `rawUrlAudit` all green |

## Pending Manual / Live-Hardware Checks
- **Bunny Stream live account**: Create Library with `EnableMP4Fallback: true` (MediaCage DRM off), set `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, `BUNNY_STREAM_CDN_HOST` on Vercel, redeploy, and test a `> 10 MB` video upload end-to-end.
- **Safari / iOS visual compositing**: Confirm `isolation: isolate` keeps `.photo-paper-grain` and `.photo-sheen` properly composited over hardware-decoded `<video>` frames on macOS Safari and iOS Safari, including gyroscope tilt in Print Focus.
- **Older iPhone decoder ceiling**: Confirm smooth scrolling with 4 concurrent Album-tier decoders in video-heavy albums.

## Verbatim Execution Summary
- `npm test`: `Test Files 64 passed (64)`, `Tests 897 passed (897)`, Duration `32.57s`.
- `npm run typecheck`: exit 0 (`tsc --noEmit`).
- `npm run lint`: exit 0 (`eslint .`).
- `npm run build`: exit 0 (Next.js 16.4.6 Turbopack; all routes compiled including `/api/admin/albums/[id]/videos/init`, `/api/admin/albums/[id]/videos/local`, and `/api/admin/videos/[id]/status`).
