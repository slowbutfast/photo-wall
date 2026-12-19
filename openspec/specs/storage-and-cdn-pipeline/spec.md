# storage-and-cdn-pipeline Specification

## Purpose
Manages buffered original-pixel image uploads (`<= 25 MB`) with lossless GPS/XMP privacy stripping, immutable `albumId`-keyed storage paths, shared longest-edge LOD URLs, and tombstone-recoverable deletion with wildcard CDN purge.
## Requirements
### Requirement: Storage adapter keyed by immutable albumId
All uploaded objects SHALL be stored under `/albums/{albumId}/{photoId}.{ext}` via a unified `StorageAdapter` supporting Bunny.net Storage (`PUT`, recursive directory `DELETE`, wildcard Pull Zone Purge) and a local dev filesystem adapter served through `/api/local-uploads/[...path]`. Longest-edge Optimizer URL construction SHALL live in a single shared pure module (`lodUrl.ts`).

#### Scenario: Renaming an album preserves storage paths
- **WHEN** an admin renames an album's title or slug
- **THEN** all existing photo `storagePath` values under `/albums/{albumId}/` SHALL remain valid without moving objects in storage

### Requirement: Buffered magic-byte validation, Orientation-only EXIF allowlist, and lossless GPS/XMP stripping
The upload pipeline SHALL buffer uploads up to `25 MB` (returning `413 Payload Too Large` above `25 MB`), sniff magic bytes to accept only `JPEG`, `PNG`, and `WebP`; AVIF SHALL return `415 Unsupported Media Type` until a full HEIF/AVIF item-graph rewriter exists (videos or spoofed files are also rejected with `415`) — enforce max pixel-dimension caps, strip all XMP packets and all GPS/camera EXIF tags while preserving an **Orientation-only EXIF allowlist** (rebuilding a minimal `APP1`/EXIF block containing only `Orientation`) and preserving compressed pixel data and ICC color profiles, and compute authoritative `width`, `height`, and `aspectRatio` *after* applying EXIF orientations 5–8.

#### Scenario: Oversized file is rejected with 413
- **WHEN** a client uploads a file larger than `25 MB`
- **THEN** the server SHALL reject the request with `413 Payload Too Large` before writing to storage

#### Scenario: Video or spoofed file is rejected with 415
- **WHEN** a client uploads a `.mp4` or non-image file even with an image extension
- **THEN** the server SHALL reject the request with `415 Unsupported Media Type` before writing to storage

#### Scenario: Orientation-6 JPEG preserves orientation and swaps authoritative dimensions without leaking GPS or camera tags
- **WHEN** a `4000x3000` JPEG with EXIF `Orientation = 6`, `GPSLatitude`/`GPSLongitude`, camera Make/Model, XMP packets, and an `APP2` Display P3 ICC profile is uploaded
- **THEN** the stored object SHALL retain only `Orientation = 6` in its minimal EXIF block alongside the intact pixels and ICC profile, strip all GPS/camera/XMP metadata, and record `width = 3000`, `height = 4000`, `aspectRatio = 0.75`

### Requirement: Recoverable upload rollback and tombstone-backed wildcard purge
If storage `PUT` succeeds (or a Bunny Stream video is created) but DB upsert fails, the server SHALL delete every newly created artifact (uploaded object, poster object, and/or Bunny Stream video GUID) in cleanup—and only after a prior DB idempotency check confirms `(photoId, contentHash)` does not already exist. Deletions SHALL mark the album or photo as `'deleting'` (tombstone), execute Storage `DELETE` and wildcard CDN Pull Zone purge (`/albums/{albumId}/*` for albums, `/albums/{albumId}/{photoId}.*` plus `/albums/{albumId}/{photoId}-poster.*` for video photos), delete associated Bunny Stream videos (`videoProvider === 'bunny_stream'` with `videoProviderId`, including every Bunny Stream video belonging to an album before deleting album rows, throwing to preserve the tombstone if `getBunnyStreamClient()` is null), and then remove the database row(s). Pending `'deleting'` tombstones SHALL be retried automatically on server startup and exposed via Curator Drawer **Pending Deletions** retry controls.

#### Scenario: Failed DB write cleans up orphaned storage upload
- **WHEN** a new photo upload succeeds to storage but the subsequent database upsert throws
- **THEN** the server SHALL delete the newly uploaded storage object and return an error response

#### Scenario: Album deletion purges Bunny Stream videos, storage prefix, and wildcard CDN cache
- **WHEN** an admin deletes an album containing 2 Bunny Stream videos and 3 images (or retries a failed `'deleting'` tombstone)
- **THEN** the server SHALL mark the album `'deleting'`, delete both Bunny Stream video GUIDs via `BunnyStreamClient.deleteVideo`, invoke recursive storage `DELETE` on `/albums/{albumId}/`, purge `/albums/{albumId}/*` on the CDN Pull Zone, and delete the DB rows

#### Scenario: Single video deletion cleans up poster object and Bunny Stream video
- **WHEN** an admin deletes a single `bunny_stream` video row
- **THEN** the server SHALL delete its `posterPath` from `StorageAdapter`, purge `/albums/{albumId}/{photoId}-poster.*`, delete `videoProviderId` from Bunny Stream, and delete the DB row

### Requirement: Public CDN base resolution
`getCdnBase()` SHALL return the base the browser uses to load photos. With `STORAGE_DRIVER=bunny`, it SHALL return `CDN_BASE_URL` when set and non-empty, falling back to `BUNNY_PULL_ZONE_URL`, and it SHALL throw when neither is set. With the local driver, it SHALL return `withBase('/api/local-uploads')`. Bunny cache purges SHALL keep targeting `BUNNY_PULL_ZONE_URL` regardless of `CDN_BASE_URL`.

#### Scenario: Custom hostname wins for public URLs
- **WHEN** `STORAGE_DRIVER=bunny`, `BUNNY_PULL_ZONE_URL=https://zone.b-cdn.net` and `CDN_BASE_URL=https://cdn.gregory-lazatin.com`
- **THEN** `getCdnBase()` SHALL return `https://cdn.gregory-lazatin.com`, and `buildPurgeUrl` SHALL still be called with `https://zone.b-cdn.net`

#### Scenario: Pull zone fallback
- **WHEN** `STORAGE_DRIVER=bunny`, `BUNNY_PULL_ZONE_URL=https://zone.b-cdn.net` and `CDN_BASE_URL` is unset or empty
- **THEN** `getCdnBase()` SHALL return `https://zone.b-cdn.net`

#### Scenario: Local driver base carries the base path
- **WHEN** the local storage driver is active
- **THEN** `getCdnBase()` SHALL return `/photos/api/local-uploads`, and a `buildLodUrl` result built from it SHALL resolve to a `200` image under the running dev server

#### Scenario: Demo manifest base carries the base path
- **WHEN** a `?demo=` fake manifest is built
- **THEN** its `cdnBase` SHALL be `/photos/demo`

### Requirement: Bunny Stream direct TUS upload signing and MP4 Fallback resolution selection
When `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, and `BUNNY_STREAM_CDN_HOST` are configured, the video storage pipeline SHALL operate in `'bunny_stream'` mode:
- `BunnyStreamClient` SHALL create placeholder videos via `POST https://video.bunnycdn.com/library/{libraryId}/videos`, inspect status via `GET .../videos/{guid}`, and delete videos via `DELETE .../videos/{guid}` (treating `404` as idempotent success), authenticating with `AccessKey: BUNNY_STREAM_API_KEY` exclusively server-side.
- `signTusUpload` SHALL compute `SHA256(libraryId + apiKey + expiresAtSec + videoId)` as lowercase hex for direct browser uploads to `https://video.bunnycdn.com/tusupload`, never exposing `BUNNY_STREAM_API_KEY` to the browser.
- `parseAvailableResolutions` SHALL normalize Bunny Stream's `availableResolutions` (comma-separated string such as `"240p,360p,480p,720p,1080p"` or string array) into sorted ascending unique integer heights.
- `lodUrl.ts` SHALL provide pure helpers:
  - `resolvePosterStoragePath(photo)` returning `photo.posterPath ?? photo.storagePath` for `mediaType === 'video'` and `photo.storagePath` for images;
  - `selectVideoResolution(available, tier)` choosing `480` (else `360`, else smallest `>= 360`, else largest available) for `'album'` tier and the largest available `<= 1080` for `'print'` tier;
  - `buildVideoUrl(cdnBase, videoCdnBase, photo, tier)` returning `${normalizeCdnBase(videoCdnBase)}/${guid}/play_${res}p.mp4` for ready `'bunny_stream'` videos, `buildRawUrl(cdnBase, photo.storagePath)` for ready `'local'` videos, and `null` for non-videos or videos whose `videoStatus !== 'ready'`.

#### Scenario: TUS upload signature matches Bunny Stream SHA-256 contract
- **WHEN** `signTusUpload({ libraryId: '123', apiKey: 'secret', videoId: 'guid-1', expiresAtSec: 1700000000 })` is called
- **THEN** it SHALL return the exact lowercase hex SHA-256 digest of `'123secret1700000000guid-1'`

#### Scenario: Video LOD selects lightweight resolution on wall and HD resolution in Print Focus
- **WHEN** a ready Bunny Stream video has `videoResolutions: [240, 360, 480, 720]` (a 720p source)
- **THEN** `buildVideoUrl` SHALL return `.../play_480p.mp4` for `'album'` tier and `.../play_720p.mp4` for `'print'` tier without ever requesting a non-existent `play_1080p.mp4`

#### Scenario: Processing or failed video returns null video URL while poster LOD stays valid
- **WHEN** a video row has `videoStatus: 'processing'` and `posterPath: '/albums/a1/p1-poster.jpg'`
- **THEN** `buildVideoUrl` SHALL return `null` and `resolvePosterStoragePath` SHALL return `'/albums/a1/p1-poster.jpg'`

### Requirement: Local-mode lossless video validation and metadata privacy sanitization
When operating in `'local'` video mode, `sanitizeVideo(input)` SHALL validate video uploads up to `MAX_LOCAL_VIDEO_BYTES` (`100 MB`, returning `413` above limit), sniff magic bytes to accept only MP4/M4V/MOV (`ftyp` with video brand allowlist, rejecting AVIF/HEIC major brands immediately with `415` even when compatible brands include `isom`/`iso2`) and WebM (`1A 45 DF A3` with `DocType: webm`), reject unsupported or malformed containers with `415`, extract authoritative dimensions (swapping `width`/`height` for `tkhd` 90°/270° rotation matrices) and duration from binary container headers, and wipe ISO BMFF privacy metadata (`udta` and `meta` boxes) losslessly by overwriting the 4-byte box type with `'free'` and zeroing the payload bytes in-place so `stco`/`co64` chunk offsets remain untouched.

#### Scenario: Local MP4 with GPS udta/meta and 90-degree tkhd rotation is sanitized losslessly
- **WHEN** a `1920x1080` MP4 carrying a `udta`/`meta` GPS payload and a 90-degree `tkhd` rotation matrix is passed to `sanitizeVideo`
- **THEN** the returned bytes SHALL have identical byte length, replace the `udta`/`meta` type with `'free'` and zero its payload so GPS bytes no longer appear anywhere in the output, preserve `mdat`/`stco` offsets intact, and report `width = 1080`, `height = 1920`, `aspectRatio = 0.5625`

#### Scenario: Non-video or AVIF file is rejected by sanitizeVideo with 415
- **WHEN** a JPEG, AVIF (`ftypavif`, including with compatible `isom`), HEIC, or arbitrary text buffer is passed to `sanitizeVideo`
- **THEN** it SHALL throw `VideoValidationError` with HTTP status `415`

### Requirement: Local upload route supports HTTP byte-range streaming for video playback
`GET /api/local-uploads/[...path]` SHALL serve video MIME types (`mp4`/`m4v` → `video/mp4`, `webm` → `video/webm`, `mov` → `video/quicktime`) and support RFC 9110 HTTP `Range` requests on canonical non-derivative files:
- Responses SHALL advertise `Accept-Ranges: bytes`.
- A valid `Range: bytes=start-end` (including open-ended `bytes=start-` and suffix `bytes=-N`) SHALL stream only the requested byte slice with `206 Partial Content`, `Content-Range: bytes {start}-{end}/{total}`, and `Content-Length: {end - start + 1}`.
- An unsatisfiable range SHALL respond `416 Range Not Satisfiable` with `Content-Range: bytes */{total}`.
- Requests without `Range` SHALL stream the full file with `200 OK`, preserving the existing `?width=256|800|2048` / `?height=` disk-cached image derivative behavior unchanged.

#### Scenario: Safari Range probe receives 206 Partial Content with exact byte slice
- **WHEN** a client requests `GET /api/local-uploads/albums/a1/v1.mp4` with header `Range: bytes=0-1`
- **THEN** the route SHALL respond `206`, set `Content-Type: video/mp4`, `Accept-Ranges: bytes`, `Content-Range: bytes 0-1/{total}`, `Content-Length: 2`, and return the exact first two bytes

#### Scenario: Out-of-bounds Range header returns 416
- **WHEN** a client requests `Range: bytes=9999999-` past the end of a local video file
- **THEN** the route SHALL respond `416` with `Content-Range: bytes */{total}`

