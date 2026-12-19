## ADDED Requirements

### Requirement: Additive video media columns on the photos table
The `photos` table SHALL include seven additive, backward-compatible columns shipped in Drizzle migration `drizzle/0001_video_media.sql`:
- `media_type` (`text`, enum `'image' | 'video'`, `NOT NULL`, default `'image'`)
- `poster_path` (`text`, nullable)
- `video_provider` (`text`, enum `'local' | 'bunny_stream'`, nullable)
- `video_provider_id` (`text`, nullable)
- `video_status` (`text`, enum `'ready' | 'processing' | 'failed'`, `NOT NULL`, default `'ready'`)
- `video_resolutions` (`text`, nullable — comma-separated sorted available MP4 heights such as `'360,480,720,1080'`)
- `duration_sec` (`real`, nullable)

Existing image rows SHALL remain valid with `media_type = 'image'`, `video_status = 'ready'`, and `null` for the five nullable video columns without data backfill.

#### Scenario: Migration upgrades an existing database without breaking image rows
- **WHEN** Drizzle applies `0001_video_media.sql` against a database containing existing image rows in `photos`
- **THEN** all existing rows SHALL read back with `mediaType === 'image'`, `videoStatus === 'ready'`, `posterPath === null`, `videoProvider === null`, `videoProviderId === null`, `videoResolutions === null`, and `durationSec === null`

#### Scenario: Mixed image and video rows share album ordering and cascade deletion
- **WHEN** an album contains both `mediaType = 'image'` and `mediaType = 'video'` rows ordered by `sortOrder`
- **THEN** `listAlbumsWithPhotos`, `getAlbumWithActivePhotos`, `reorderAlbumPhotos`, `countActivePhotos`, and `deleteAlbumRows` SHALL treat them uniformly within the same `MAX_PHOTOS_PER_ALBUM` sequence

### Requirement: Wall manifest video metadata and videoCdnBase
`WallSummary` returned by `GET /api/wall` and `GET /api/admin/wall-preview` SHALL include `videoCdnBase: string | null` (the normalized `BUNNY_STREAM_CDN_HOST` when Bunny Stream is configured, or `null` otherwise). Each `WallPhoto` entry SHALL include `mediaType`, `posterPath`, `videoProvider`, `videoStatus`, `videoResolutions` (parsed ascending `number[]`), and `durationSec` (with optional typing so static demo fixtures defaulting to images remain compatible).

#### Scenario: Manifest exposes video metadata and videoCdnBase for ready and processing videos
- **WHEN** a published album contains a ready Bunny Stream video (`videoResolutions: '360,480,720,1080'`), a processing video, and a still photograph
- **THEN** `GET /api/wall` SHALL return `videoCdnBase` alongside `cdnBase`, emit `mediaType: 'video'`, `posterPath`, `videoProvider: 'bunny_stream'`, `videoStatus`, `videoResolutions: [360, 480, 720, 1080]`, and `durationSec` for the videos, and emit `mediaType: 'image'` for the still photograph
