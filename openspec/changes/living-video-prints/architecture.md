> [!NOTE]
> This document specifies **technical system architecture only** (data flow, storage, APIs, concurrency, state synchronization, and security).
> All visual, aesthetic, and UI design decisions (colors, typography, component styling, responsive layout) are defined in `design.md`.

## Context

Chiaroscuro Gallery deploys to **Vercel Serverless** (Next.js 16 with `cacheComponents: true` under `BASE_PATH = '/photos'`) backed by **Turso (LibSQL)** and **Bunny.net Storage + Pull Zone**, with **SQLite + local disk** (`STORAGE_DRIVER=local`) for development. Vercel Serverless Functions enforce a hard `4.5 MB` request body limit, whereas phone video clips routinely range from `8 MB` to `100 MB`. At the same time, the public `/photos` bundle is strictly isolated from `/admin` (`publicBoundaryAudit.test.ts`), and all gallery walls use a unified `photos` ordering model (`MAX_PHOTOS_PER_ALBUM = 20`) with three-tier rendering (`macro` → `album` → `print`).

## System Architecture Diagram

```mermaid
sequenceDiagram
  autonumber
  participant Studio as Curator Studio (Browser)
  participant Init as POST /api/admin/albums/:id/videos/init
  participant Local as POST /api/admin/albums/:id/videos/local
  participant Status as GET /api/admin/videos/:id/status
  participant DB as LibSQL (photos)
  participant ImgStore as StorageAdapter (Bunny/Local)
  participant Stream as Bunny Stream API & TUS

  Studio->>Studio: prepareVideoFile(): extract poster JPEG, ThumbHash, dims, duration
  Studio->>Init: FormData(poster JPEG <4MB, photoId, metadata)
  Init->>ImgStore: putObject(/albums/{albumId}/{photoId}-poster.jpg)

  alt Production (BUNNY_STREAM_* configured)
    Init->>Stream: POST /library/{id}/videos -> guid
    Init->>DB: INSERT photos (mediaType=video, videoStatus=processing, videoProviderId=guid)
    Init-->>Studio: 201 { mode: bunny_stream, photo, tus: { signature, expire, libraryId, videoId } }
    Studio->>Stream: Direct TUS PATCH chunks -> https://video.bunnycdn.com/tusupload
    loop Every 3s until ready/failed
      Studio->>Status: GET /api/admin/videos/{photoId}/status
      Status->>Stream: GET /library/{id}/videos/{guid}
      alt status === 4 (finished)
        Status->>DB: UPDATE videoStatus=ready, videoResolutions, width, height, durationSec
        Status->>Status: revalidateTag('wall', { expire: 0 })
      end
      Status-->>Studio: { photo, encodeProgress }
    end
  else Local Dev (STORAGE_DRIVER=local)
    Init-->>Studio: 200 { mode: local, uploadUrl }
    Studio->>Local: FormData(video file, poster JPEG, photoId, metadata)
    Local->>Local: sanitizeVideo() + sanitizeImage()
    Local->>ImgStore: putObject(video) + putObject(poster)
    Local->>DB: INSERT photos (mediaType=video, videoProvider=local, videoStatus=ready)
    Local-->>Studio: 201 AdminPhotoDto
  end
```

## Goals / Non-Goals

**Goals:**
- Bypass Vercel's `4.5 MB` body cap for large videos (`<= 100 MB`) using Bunny Stream Direct TUS uploads signed with server-side SHA-256 credentials (`BUNNY_STREAM_API_KEY` never leaves the server).
- Deliver cross-browser native `<video>` LOD playback (`360p`/`480p` in Album View, `720p`/`1080p` in Print Focus) via Bunny Stream MP4 Fallback with zero extra JS runtime in `/photos`.
- Support offline local development (`STORAGE_DRIVER=local`) with pure-TS MP4/WebM header validation, lossless `udta`/`meta` → `free` privacy sanitization, and RFC 9110 HTTP `Range` (`206`) streaming.
- Guarantee zero orphan artifacts across upload rollback and single-photo / full-album tombstone deletions.
- Coordinate client `<video>` playback imperatively via `videoPlaybackRegistry` (continuous `currentTime` handoff, viewport `IntersectionObserver`, tab visibility pause, `prefers-reduced-motion` gating, and `12` desktop / `4` mobile decoder caps).

**Non-Goals:**
- Adding HLS (`hls.js`) or DASH adaptive streaming runtimes to the public bundle.
- Client-side browser video transcoding (`ffmpeg.wasm` / `MediaRecorder`).
- Audio playback controls, scrubbing bars, or captions on living prints.
- Changing album layout math (`islandLayout.ts`) or `MAX_PHOTOS_PER_ALBUM`.

## Technical Decisions

1. **Unified `photos` table with additive columns (`drizzle/0001_video_media.sql`)**
   - *Decision:* Keep videos in `photos` with `media_type = 'video'` and 6 additive columns (`poster_path`, `video_provider`, `video_provider_id`, `video_status`, `video_resolutions`, `duration_sec`).
   - *Rationale:* Reuses `sortOrder`, `reorderAlbumPhotos`, `MAX_PHOTOS_PER_ALBUM`, `islandLayout`, `WallAlbum.photos[]`, and `PhotoFocusBar` `PREV`/`NEXT` stepping with zero join complexity.
   - *Alternative rejected:* Separate `videos` table — would break permutation reordering and fragment manifest queries.

2. **Bunny Stream Direct TUS Upload + MP4 Fallback (`play_{res}p.mp4`)**
   - *Decision:* Mint short-lived (`1h`) SHA-256 `AuthorizationSignature` on `POST /api/admin/albums/[id]/videos/init` and upload directly from the Studio browser via admin-only `tus-js-client`; read back `availableResolutions` once `status === 4`.
   - *Rationale:* Uses the existing Bunny.net vendor, handles arbitrary iPhone `.mov`/4K inputs, strips container EXIF/GPS during transcode, and serves progressive MP4 LODs natively in `<video>` with 0 bytes added to `/photos`.
   - *Alternative rejected:* Routing video through Vercel Serverless (blocked at 4.5 MB), Cloudflare R2 (second vendor, no transcoding/LODs), or `hls.js` (bundle weight + MSE complexity).

3. **Sanitized Poster Stored in Existing `StorageAdapter`**
   - *Decision:* Extract a JPEG poster client-side, sanitize it via `sanitizeImage`, and store it at `/albums/{albumId}/{photoId}-poster.jpg` via `getStorageAdapter()`.
   - *Rationale:* Immediately powers `MacroIsland` (`256px` canvas mosaic), `AlbumEditor` thumbnails (`256px`), `ThumbHash`, and pre-buffer/processing fallbacks through the exact existing `buildLodUrl` pipeline without waiting for Bunny Stream transcoding.

4. **Lossless Local MP4 Privacy Sanitization (`sanitizeVideo.ts`) + HTTP Range Streaming**
   - *Decision:* Overwrite ISO BMFF `udta`/`meta` 4-byte types with `'free'` and zero payloads in-place; stream local files with `fs.createReadStream` and HTTP `206 Partial Content` / `Accept-Ranges: bytes`.
   - *Rationale:* Preserves `stco`/`co64` offsets losslessly without requiring an `ffmpeg` binary, and satisfies WebKit/Safari's strict `Range: bytes=0-1` requirement for `<video>` playback.

5. **Single Active Decoder Handoff (`FramedPrint` → `PrintSharpOverlay`) & Imperative Registry**
   - *Decision:* Pause/unmount the Album-tier `<video>` on the focused print while `PrintSharpOverlay` plays the HD `<video>` with restored `currentTime`; manage viewport visibility and decoder caps (`12` fine / `4` coarse) in `videoPlaybackRegistry.ts` outside React state.
   - *Rationale:* Eliminates duplicate decoders and frame drift during 3D tilt/gyroscope inspection, and prevents rAF/React re-render churn.

6. **CSP Isolation**
   - *Decision:* Add `media-src 'self' blob: [cdnOrigin] [videoCdnOrigin]` to both public and Studio CSP; add `https://video.bunnycdn.com` to `connect-src` ONLY on Studio (`/admin*`).
   - *Rationale:* Keeps public `/photos` egress locked to `'self'` while allowing direct browser TUS uploads in Studio.

## Risks / Trade-offs

- **[Risk] Bunny Stream Library missing `EnableMP4Fallback: true` or having MediaCage DRM enabled** → *Mitigation:* Document prerequisite clearly in `.env.example`, `README.md`, and error messaging; `selectVideoResolution` returns `null` when `availableResolutions` is empty so the wall falls back gracefully to the crisp poster `<img>` instead of firing 404 requests.
- **[Risk] Album deletion orphaning Bunny Stream videos** → *Mitigation:* `purgeAlbumTombstone` queries `listPhotosForAlbum(albumId)` and deletes every `bunny_stream` `videoProviderId` before prefix/DB deletion; `deleteVideo` treats `404` as idempotent so tombstone retries remain safe.
- **[Risk] Mobile GPU/decoder exhaustion in video-heavy albums** → *Mitigation:* `videoPlaybackRegistry` pauses off-screen videos via `IntersectionObserver`, pauses all background wall videos during Print Focus and tab hide, and caps active coarse-pointer decoders at `4`.
- **[Risk] Safari/WebKit hardware `<video>` compositing punching through `mix-blend-mode` overlays** → *Mitigation:* `isolation: isolate` on `.photo-window` and `.print-sharp-overlay` with explicit `z-index` layering (`1` video, `2` `.photo-paper-grain`, `3` `.photo-sheen`); verified manually on Safari/iOS.
- **[Risk] Public bundle regression from `tus-js-client`** → *Mitigation:* Import `tus-js-client` strictly inside `src/components/admin/videoPreparer.ts`, enforced by `src/lib/__tests__/publicBoundaryAudit.test.ts`.

## Migration & Rollback Plan

1. **Deploy DB Migration:** `drizzle/0001_video_media.sql` ships automatically via `outputFileTracingIncludes` and runs on first `getDb()` connection. All 7 new columns are additive with safe defaults (`'image'`, `'ready'`, or `NULL`).
2. **Production Config:** Create Bunny Stream Library with `EnableMP4Fallback: true` (DRM off), add `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, `BUNNY_STREAM_CDN_HOST` to Vercel env, and redeploy (required so build-time CSP picks up `BUNNY_STREAM_CDN_HOST`).
3. **Rollback:** Because the schema columns are additive and existing image rows/routes are untouched, rolling back the app release leaves all image albums working normally; any uploaded video rows remain harmlessly stored as poster-backed rows if rolled back after migration, or can be deleted via Studio prior to rollback.
