## ADDED Requirements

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
When operating in `'local'` video mode, `sanitizeVideo(input)` SHALL validate video uploads up to `MAX_LOCAL_VIDEO_BYTES` (`100 MB`, returning `413` above limit), sniff magic bytes to accept only MP4/M4V/MOV (`ftyp` with video brand allowlist, rejecting AVIF/HEIC brands with `415`) and WebM (`1A 45 DF A3` with `DocType: webm`), reject unsupported or malformed containers with `415`, extract authoritative dimensions (swapping `width`/`height` for `tkhd` 90°/270° rotation matrices) and duration from binary container headers, and wipe ISO BMFF privacy metadata (`udta` and `meta` boxes) losslessly by overwriting the 4-byte box type with `'free'` and zeroing the payload bytes in-place so `stco`/`co64` chunk offsets remain untouched.

#### Scenario: Local MP4 with GPS udta/meta and 90-degree tkhd rotation is sanitized losslessly
- **WHEN** a `1920x1080` MP4 carrying a `udta`/`meta` GPS payload and a 90-degree `tkhd` rotation matrix is passed to `sanitizeVideo`
- **THEN** the returned bytes SHALL have identical byte length, replace the `udta`/`meta` type with `'free'` and zero its payload so GPS bytes no longer appear anywhere in the output, preserve `mdat`/`stco` offsets intact, and report `width = 1080`, `height = 1920`, `aspectRatio = 0.5625`

#### Scenario: Non-video or AVIF file is rejected by sanitizeVideo with 415
- **WHEN** a JPEG, AVIF (`ftypavif`), or arbitrary text buffer is passed to `sanitizeVideo`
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

## MODIFIED Requirements

### Requirement: Recoverable upload rollback and tombstone-backed wildcard purge
If storage `PUT` succeeds (or a Bunny Stream video is created) but DB upsert fails, the server SHALL delete every newly created artifact (uploaded object, poster object, and/or Bunny Stream video GUID) in cleanup—and only after a prior DB idempotency check confirms `(photoId, contentHash)` does not already exist. Deletions SHALL mark the album or photo as `'deleting'` (tombstone), execute Storage `DELETE` and wildcard CDN Pull Zone purge (`/albums/{albumId}/*` for albums, `/albums/{albumId}/{photoId}.*` plus `/albums/{albumId}/{photoId}-poster.*` for video photos), delete associated Bunny Stream videos (`videoProvider === 'bunny_stream'` with `videoProviderId`, including every Bunny Stream video belonging to an album before deleting album rows), and then remove the database row(s). Pending `'deleting'` tombstones SHALL be retried automatically on server startup and exposed via Curator Drawer **Pending Deletions** retry controls.

#### Scenario: Failed DB write cleans up orphaned storage upload
- **WHEN** a new photo upload succeeds to storage but the subsequent database upsert throws
- **THEN** the server SHALL delete the newly uploaded storage object and return an error response

#### Scenario: Album deletion purges Bunny Stream videos, storage prefix, and wildcard CDN cache
- **WHEN** an admin deletes an album containing 2 Bunny Stream videos and 3 images (or retries a failed `'deleting'` tombstone)
- **THEN** the server SHALL mark the album `'deleting'`, delete both Bunny Stream video GUIDs via `BunnyStreamClient.deleteVideo`, invoke recursive storage `DELETE` on `/albums/{albumId}/`, purge `/albums/{albumId}/*` on the CDN Pull Zone, and delete the DB rows

#### Scenario: Single video deletion cleans up poster object and Bunny Stream video
- **WHEN** an admin deletes a single `bunny_stream` video row
- **THEN** the server SHALL delete its `posterPath` from `StorageAdapter`, purge `/albums/{albumId}/{photoId}-poster.*`, delete `videoProviderId` from Bunny Stream, and delete the DB row
