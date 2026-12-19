# admin-auth-and-crud-api Specification

## Purpose
Secures owner-only gallery curation with a fail-closed admin route proxy gate, route-handler authentication, CSRF protection, an explicit multipart upload contract with server-authoritative dimensions and EXIF allowlisting, draft reservation/resume/discard, an uncached draft-aware preview manifest, and immediate cache invalidation.
## Requirements
### Requirement: Hardened route-handler authentication and CSRF protection
Admin authentication (`GET`, `POST`, `DELETE` at `/api/admin/auth`) SHALL live inside route handlers (not middleware). It SHALL rate-limit login attempts (`429 Too Many Requests`) keyed by a client identifier that trusts `X-Forwarded-For` (N hops from the right) and `X-Real-IP` only when `TRUSTED_PROXY_HOPS` is configured, returning the `'direct'` key otherwise. It SHALL reject any configured `ADMIN_PASSWORD` shorter than 16 characters, so that password can never authenticate (returning `false` per request without throwing), and it SHALL compare passwords via SHA-256 + `timingSafeEqual`. It SHALL issue an `HttpOnly`, `SameSite=Lax` (`Secure` in production) JWT cookie named `photowall_session` with `Path` equal to `BASE_PATH` (`/photos`), and clear it with the same name and `Path`. It SHALL reject unauthenticated mutations with `401 Unauthorized` and mutating requests whose `Origin` host is not a trusted origin host with `403 Forbidden`. Trusted origin hosts are the request's `Host`, its `x-forwarded-host` values, the host of `request.url`, and every host in the comma-separated `TRUSTED_ORIGIN_HOSTS` env var (trimmed, lower-cased, empty entries ignored).

#### Scenario: Session status endpoint reports authentication state
- **WHEN** a client sends `GET /api/admin/auth`
- **THEN** the endpoint SHALL return `{ authenticated: true | false }` without leaking secrets

#### Scenario: Brute-force login attempts are rate-limited
- **WHEN** repeated invalid password attempts exceed the login rate limit
- **THEN** `POST /api/admin/auth` SHALL respond with `429 Too Many Requests`

#### Scenario: Unauthenticated or cross-origin mutation is rejected
- **WHEN** a request mutates `/api/admin/*` without a valid session cookie or with a mismatched `Origin` header
- **THEN** the route SHALL reject with `401 Unauthorized` or `403 Forbidden` respectively

#### Scenario: Session cookie is scoped to the base path
- **WHEN** a successful `POST /api/admin/auth` issues a session and a later `DELETE /api/admin/auth` clears it
- **THEN** both `Set-Cookie` headers SHALL use the name `photowall_session` and `Path=/photos`, and neither SHALL contain `Path=/;`

#### Scenario: Proxy origin allowed through TRUSTED_ORIGIN_HOSTS
- **WHEN** `TRUSTED_ORIGIN_HOSTS` is `gregory-lazatin.com, www.gregory-lazatin.com` and a mutation arrives with `Origin: https://gregory-lazatin.com` and `Host: photo-wall.vercel.app`, with no `x-forwarded-host`
- **THEN** `isSameOriginRequest` SHALL return `true`

#### Scenario: Unlisted origin still rejected when TRUSTED_ORIGIN_HOSTS is set
- **WHEN** `TRUSTED_ORIGIN_HOSTS` is `gregory-lazatin.com` and a mutation arrives with `Origin: https://evil.example` and `Host: photo-wall.vercel.app`
- **THEN** `isSameOriginRequest` SHALL return `false`

### Requirement: Explicit multipart photo upload contract with Orientation-only EXIF and DB-first idempotency
`POST /api/admin/albums/[id]/photos` SHALL accept `multipart/form-data` fields `file` (required), `photoId` (required UUIDv7), `thumbHash` (optional), `dominantColor` (optional), and `sortOrder` (optional). The server SHALL reject uploads with `409 Conflict` if the target album has `status === 'deleting'`, compute `contentHash` as SHA-256 of the **raw uploaded bytes**, check the database **before** calling storage `PUT` so an identical `(photoId, contentHash)` retry returns `200 OK` without touching storage (`409 Conflict` if `photoId` is reused with different bytes), derive `width`, `height`, and `aspectRatio` directly from the decoded image header *after* EXIF orientation 5–8 rotation, and strip all camera/GPS EXIF and XMP metadata while preserving an Orientation-only EXIF tag.

#### Scenario: Uploaded photo persists no auto-extracted EXIF or GPS fields
- **WHEN** a client uploads a JPEG containing GPS and camera EXIF tags
- **THEN** the persisted photo record and public endpoints SHALL expose zero auto-extracted EXIF or GPS fields

#### Scenario: Upload to an album in deleting state is rejected
- **WHEN** a client sends `POST /api/admin/albums/[id]/photos` for an album whose `status` is `'deleting'`
- **THEN** the server SHALL respond with `409 Conflict` before writing to storage or database

### Requirement: Optional YouTube soundtrack extraction and manual album metadata
The admin API SHALL provide `POST /api/admin/youtube/inspect` to validate a YouTube URL, extract its 11-character `videoId`, construct the oEmbed request strictly from `videoId` (never fetching arbitrary user-supplied URLs to prevent SSRF), and return `{ videoId, artistGuess, titleGuess }` (splitting `title` on `" - "`, stripping suffixes such as `"(Official Video)"`, and falling back to `author_name`). `PATCH /api/admin/albums/[id]` SHALL accept optional owner-entered `cameraName`, `dateLabel`, `locationLabel` (null/empty by default) and soundtrack fields (`youtubeVideoId`, `soundtrackArtist`, `soundtrackTitle`, `soundtrackDurationSec`, where `durationSec` is captured client-side via hidden `YT.Player.getDuration()`).

#### Scenario: Invalid or SSRF-attempt non-YouTube URL is rejected
- **WHEN** an admin submits a non-YouTube URL or private-IP URL to `POST /api/admin/youtube/inspect`
- **THEN** the endpoint SHALL respond with `400 Bad Request` without making any outbound network request

#### Scenario: Retrying the same photoId with identical bytes returns 200 without touching storage
- **WHEN** a client retries `POST /api/admin/albums/[id]/photos` with the same `photoId` and identical raw file bytes
- **THEN** the server SHALL return `200 OK` from the DB pre-check without overwriting or deleting the live storage object

### Requirement: Draft lifecycle, completion rule, and immediate tag revalidation
Albums SHALL be created in `draft` status with `expectedCount` (without reserving wall space), support listing/resuming/discarding drafts and listing/retrying `'deleting'` tombstones in the admin API (`GET /api/admin/albums`, `POST /api/admin/deletions/retry`), and transition to `published` via `PATCH /api/admin/albums/[id]` only when `uploadedCount === expectedCount` (or an explicit `allowPartial: true` override is passed). Publishing, reordering (`sortOrder`), deleting, or changing `gridColumns` SHALL call `revalidateTag('wall', { expire: 0 })` for immediate read-after-write consistency.

#### Scenario: Interrupted upload stays draft and can be resumed or discarded
- **WHEN** an admin uploads 8 of 12 expected photos and does not publish
- **THEN** the album SHALL remain in `draft` status (excluded from `GET /api/wall`), appear in `GET /api/admin/albums`, and reject `PATCH` publish without `allowPartial: true`

### Requirement: Fail-closed admin route proxy gate and uncached draft preview manifest
The application SHALL gate `/admin`, `/admin/:path*`, `/api/admin`, and `/api/admin/:path*` (auto-prefixed with `BASE_PATH = '/photos'`) in `src/proxy.ts` while retaining `requireAdmin` and `guardAdminMutation` inside every route handler as defense in depth. When `process.env.ADMIN_ENABLED !== 'true'`, `src/proxy.ts` SHALL return `404 Not Found`. When `ADMIN_ENABLED === 'true'`, `src/proxy.ts` SHALL set `X-Robots-Tag: noindex, nofollow` and verify the `photowall_session` JWT via `jose`, redirecting unauthenticated `/admin` requests (other than `/admin/login`) to `/photos/admin/login` and returning `401 Unauthorized` for unauthenticated `/api/admin/*` requests (other than `/api/admin/auth`). An authenticated, uncached `GET /api/admin/wall-preview` endpoint SHALL return published and draft albums laid out via `computeWallGridPositions(..., { includeStatuses: ['published', 'draft'] })` with `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`.

#### Scenario: Disabled admin kill switch returns 404
- **WHEN** `ADMIN_ENABLED` is unset or not `'true'` and a request hits `/photos/admin` or `/photos/api/admin/auth`
- **THEN** `src/proxy.ts` SHALL return `404 Not Found`

#### Scenario: Unauthenticated Studio request redirects to login
- **WHEN** `ADMIN_ENABLED === 'true'` and an unauthenticated browser requests `/photos/admin`
- **THEN** `src/proxy.ts` SHALL redirect to `/photos/admin/login` with `X-Robots-Tag: noindex, nofollow`

#### Scenario: Authenticated wall-preview returns published and draft albums uncached
- **WHEN** an authenticated curator requests `GET /photos/api/admin/wall-preview`
- **THEN** the response SHALL be `200 OK` with `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, and both `published` and `draft` albums laid out for `<GalleryCanvas mode="preview" />`, while `GET /photos/api/wall` continues excluding drafts

### Requirement: Single-album admin read and atomic full-permutation photo and album reordering
The admin API SHALL provide:
- `GET /api/admin/albums/[id]` (guarded by `requireAdmin`) returning `{ album, photos, cdnBase }` with all `status = 'active'` photos ordered by `(sortOrder, createdAt)` for both `published` and `draft` albums (`404` if missing, `409 album_deleting` if deleting).
- `PUT /api/admin/albums/[id]/photo-order` (guarded by `guardAdminMutation`) accepting `{ photoIds: string[] }`, validating that `photoIds` is an exact permutation of the album's active (`status = 'active'`) photo IDs (no duplicates, no missing IDs, no foreign/cross-album/deleting IDs), returning `409 order_stale` with `{ error: 'order_stale', activePhotoIds }` on mismatch, persisting dense `sortOrder = 0..n-1` atomically in a single `db.batch([...])`, and calling `revalidateTag('wall', { expire: 0 })` exactly once.
- `PUT /api/admin/album-order` (guarded by `guardAdminMutation`) accepting `{ albumIds: string[] }`, validating an exact permutation of all non-`deleting` album IDs (`published` and `draft`), returning `409 order_stale` with `{ error: 'order_stale', activeAlbumIds }` on mismatch, persisting dense `sortOrder = 0..m-1` atomically in a single `db.batch([...])`, and calling `revalidateTag('wall', { expire: 0 })` exactly once.

#### Scenario: Atomic photo reorder persists across wall and Print Focus navigation
- **WHEN** an authenticated curator sends `PUT /photos/api/admin/albums/[id]/photo-order` with a valid permutation of all active photo IDs in that album
- **THEN** the server SHALL return `200`, assign dense `sortOrder` `0..n-1` atomically without altering any other album, revalidate the `wall` cache tag once, and subsequent `GET /photos/api/wall` and `GET /photos/api/admin/albums/[id]` responses SHALL return photos in that exact order

#### Scenario: Stale, duplicate, missing, or cross-album photo IDs return 409 order_stale
- **WHEN** `PUT /photos/api/admin/albums/[id]/photo-order` receives a list missing an active photo, containing a duplicate ID, containing a photo from another album, or containing a `deleting` photo
- **THEN** the server SHALL reject the request with `409` `{ error: 'order_stale', activePhotoIds }` without modifying any `sortOrder`

#### Scenario: Atomic cross-wall album reorder persists and rejects stale lists
- **WHEN** an authenticated curator sends `PUT /photos/api/admin/album-order` with an exact permutation of non-`deleting` album IDs
- **THEN** the server SHALL return `200` and persist dense `albums.sortOrder` `0..m-1` atomically; if the list is stale or incomplete, it SHALL return `409` `{ error: 'order_stale', activeAlbumIds }`

#### Scenario: Unauthenticated or cross-origin reorder requests are rejected
- **WHEN** a client sends `PUT /photos/api/admin/albums/[id]/photo-order` or `PUT /photos/api/admin/album-order` without a valid `photowall_session` cookie or with an untrusted `Origin`
- **THEN** the server SHALL return `401 Unauthorized` or `403 Forbidden` respectively

### Requirement: Authenticated video upload initialization, local upload, and encoding status sync
The admin API SHALL provide three endpoints protected by `guardAdminMutation` / `requireAdmin` and `src/proxy.ts`:
- `POST /api/admin/albums/[id]/videos/init` (`guardAdminMutation`): Accepts lightweight `multipart/form-data` (`< 4.5 MB` Vercel-safe) containing `photoId` (UUIDv7), `poster` (required JPEG `Blob`), `filename`, `contentHash`, `width`, `height`, `durationSec`, `thumbHash`, `dominantColor`, and optional `sortOrder`. Enforces album existence (`404`), non-deleting state (`409 album_deleting`), DB-first idempotency on `photoId` (`200` on identical `(albumId, contentHash)` — including fresh signed `tus` credentials whenever a `bunny_stream` row has `videoStatus !== 'ready'`, `409 photo_id_conflict` on mismatch), and `MAX_PHOTOS_PER_ALBUM` cap (`409 album_photo_limit`). Sanitizes `poster` with `sanitizeImage` and stores it at `/albums/{albumId}/{photoId}-poster.jpg`.
  - When Bunny Stream is configured (`mode === 'bunny_stream'`), creates a Bunny Stream video, inserts the `photos` row with `mediaType: 'video'`, `videoProvider: 'bunny_stream'`, `videoProviderId: guid`, `storagePath: '/${guid}'`, `posterPath`, `videoStatus: 'processing'`, calls `revalidateTag('wall', { expire: 0 })`, and returns `201` with `{ mode: 'bunny_stream', photo, tus: { endpoint, libraryId, videoId, authorizationSignature, authorizationExpire } }`. If DB insert fails because of a concurrent duplicate matching `(albumId, contentHash)`, deletes only the loser's `videoGuid` (deleting `posterPath` only if it differs from `winner.posterPath`) and returns `200` with `winner` and fresh `tus` credentials when `winner.videoStatus !== 'ready'`. For non-duplicate DB failures or mid-flight album tombstoning, deletes both the poster object and the Bunny Stream video.
  - When in local mode (`STORAGE_DRIVER=local` and no Bunny Stream), returns `200` with `{ mode: 'local', uploadUrl }` without requiring Bunny Stream credentials.
  - When `STORAGE_DRIVER=bunny` and Bunny Stream env vars are absent, returns `400 { error: 'video_storage_unconfigured', message }`.
- `POST /api/admin/albums/[id]/videos/local` (`guardAdminMutation`): Active only in `'local'` video mode (`409` otherwise). Accepts `multipart/form-data` with `file` (video `Blob`), `poster` (JPEG `Blob`), `photoId`, `thumbHash`, `dominantColor`, and `sortOrder`; validates & sanitizes both files via `sanitizeVideo` and `sanitizeImage`; stores `/albums/{albumId}/{photoId}.{ext}` and `/albums/{albumId}/{photoId}-poster.jpg`; inserts the `photos` row with `mediaType: 'video'`, `videoProvider: 'local'`, `videoStatus: 'ready'`; calls `revalidateTag('wall', { expire: 0 })`; and returns `201` with `AdminPhotoDto`.
- `GET /api/admin/videos/[id]/status` (`requireAdmin`): Queries Bunny Stream for a `'processing'` video row (`404` if missing or not a video). When Bunny reports `status === 4` (finished), updates `videoStatus = 'ready'`, `videoResolutions`, and authoritative `width`, `height`, `aspectRatio`, `durationSec`, and calls `revalidateTag('wall', { expire: 0 })`. When Bunny reports `status === 5` or `6`, marks `videoStatus = 'failed'` and calls `revalidateTag('wall', { expire: 0 })`. Returns `{ photo: AdminPhotoDto, encodeProgress }`.

#### Scenario: Bunny Stream init stores sanitized poster, returns signed TUS headers, and never leaks API key
- **WHEN** an authenticated curator posts valid poster + video metadata to `POST /api/admin/albums/[id]/videos/init` with Bunny Stream configured
- **THEN** the route SHALL store the sanitized poster JPEG, create the Bunny Stream placeholder video, insert a `videoStatus: 'processing'` row, return `201` with `tus.authorizationSignature`, `tus.authorizationExpire`, `tus.libraryId`, `tus.videoId`, and `tus.endpoint`, and the response body SHALL NOT contain `BUNNY_STREAM_API_KEY`

#### Scenario: Idempotent retry of a non-ready Bunny Stream upload returns fresh TUS credentials
- **WHEN** an authenticated curator retries `POST /api/admin/albums/[id]/videos/init` with the same `(photoId, contentHash)` for a `bunny_stream` row whose `videoStatus !== 'ready'`
- **THEN** the route SHALL return `200` without creating a second Bunny Stream video and SHALL include fresh signed `tus` credentials for the existing `videoProviderId`

#### Scenario: Video status poll promotes finished Bunny Stream video to ready and revalidates wall cache
- **WHEN** `GET /api/admin/videos/[id]/status` queries Bunny Stream and receives `status: 4`, `availableResolutions: '360p,480p,720p,1080p'`, `width: 1920`, `height: 1080`, `length: 6.4`
- **THEN** the server SHALL persist `videoStatus = 'ready'`, `videoResolutions = '360,480,720,1080'`, `width = 1920`, `height = 1080`, `durationSec = 6.4`, call `revalidateTag('wall', { expire: 0 })`, and return the updated `AdminPhotoDto`

#### Scenario: Local video upload sanitizes video and poster and becomes immediately ready
- **WHEN** an authenticated curator uploads a valid MP4 and JPEG poster to `POST /api/admin/albums/[id]/videos/local` in local mode
- **THEN** the route SHALL sanitize both payloads, store the video and poster, insert a `videoStatus: 'ready'` row with `videoProvider: 'local'`, revalidate `'wall'`, and return `201`
