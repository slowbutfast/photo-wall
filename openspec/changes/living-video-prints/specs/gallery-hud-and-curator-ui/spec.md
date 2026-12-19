## ADDED Requirements

### Requirement: Curator Studio video ingestion, poster extraction, and encoding status visibility
The Curator Studio **Upload** tab (`FolderDropzone`) and **Album Editor** (`+ Add Print` and `SortablePhoto`) SHALL accept supported video formats (`.mp4`, `.mov`, `.webm`, `.m4v`, case-insensitive) alongside supported images (`JPG`, `PNG`, `WebP`), while continuing to skip unsupported formats (e.g. `.avi`, `.mkv`, `.heic`, `.txt`) with a clear notice:
- `videoPreparer.ts` (admin-only, never imported from `src/app/(gallery)`) SHALL prepare each accepted video via injectable browser adapters: validating file type and size ceiling (`100 MB`), decoding metadata (`videoWidth`, `videoHeight`, `duration`), seeking to `Math.min(0.1, duration / 2)`, encoding a JPEG poster (`maxEdge <= 2048px`, `<= 4.0 MiB`), and computing `thumbHash` and `dominantColor`, releasing object URLs and scratch canvases in `finally`.
- `uploadPreparedVideo` SHALL initialize via `POST /api/admin/albums/[id]/videos/init`, then either stream the video file directly to Bunny Stream via `tus-js-client` (with live progress and `AbortSignal` cancellation on Draft Discard) when `mode === 'bunny_stream'`, or upload via XHR to `POST /api/admin/albums/[id]/videos/local` when `mode === 'local'`.
- After a Bunny Stream upload completes (and whenever `AlbumEditor` displays any row with `videoStatus === 'processing'`), Studio SHALL poll `GET /api/admin/videos/[id]/status` every `3000ms` until `videoStatus` becomes `'ready'` or `'failed'`, refreshing the live `<GalleryCanvas mode="preview" />` automatically once ready.
- `SortablePhoto` thumbnails in `AlbumEditor` SHALL render the video's `256px` poster image (`resolvePosterStoragePath`) overlaid with a Studio-only badge (`VIDEO` when ready, `ENCODING…` while processing, `FAILED` on error) styled strictly in `src/styles/studio.css`. The public gallery (`/photos`) SHALL display zero video badges.

#### Scenario: Dropping a mixed folder of photos and MP4/MOV clips uploads both into one album
- **WHEN** a curator drops a folder containing 4 JPEGs, 2 `.mp4` clips, 1 `.mov` clip, and 1 `.mkv` file into `FolderDropzone`
- **THEN** `readDroppedFolders` SHALL accept the 4 JPEGs and 3 supported videos into the album draft, report the `.mkv` file as skipped, upload images through `/photos` and videos through `/videos/init` + TUS (or `/videos/local`), and keep draft cancellation wired to `AbortController`

#### Scenario: Adding a video in Album Editor displays a Studio-only badge and updates live preview when encoding finishes
- **WHEN** a curator selects an `.mp4` via `+ Add Print` in `AlbumEditor` under Bunny Stream mode
- **THEN** the new tile SHALL appear with its extracted poster thumbnail and an `ENCODING…` badge, poll `/api/admin/videos/[id]/status` until `videoStatus === 'ready'`, update the badge to `VIDEO`, and begin looping in `<GalleryCanvas mode="preview" />`

## MODIFIED Requirements

### Requirement: New album uploads default to chronological capture-time order
When the Studio **Upload** tab (`FolderDropzone`) creates a new draft album from a folder drop or a file pick, it SHALL order that album's accepted image and video files by capture time, oldest first, before applying the `MAX_PHOTOS_PER_ALBUM` cap and before creating the draft.

Capture time SHALL be read from the original `File` bytes, before `prepareUploadFile` or `prepareVideoFile` runs:
- For images (`JPEG` `APP1`, `PNG` `eXIf`, `WebP` `EXIF`), using these tags in order of preference:
  1. the Exif sub-IFD's `DateTimeOriginal` (`0x9003`);
  2. otherwise `DateTimeDigitized` (`0x9004`);
  3. otherwise IFD0 `DateTime` (`0x0132`).
- For ISO BMFF videos (`.mp4`, `.mov`, `.m4v`), reading the `moov -> mvhd` creation time (UTC seconds since `1904-01-01T00:00:00Z`, reading head `256 KiB` and falling back to tail `256 KiB` when `moov` trails `mdat`), treating `0` or pre-1970 values as undated.

Capture times SHALL be compared as `YYYYMMDDHHMMSS` strings. Ties SHALL be broken by `SubSecTimeOriginal` (`0x9291`, `.0` for videos and images without sub-seconds), then by natural filename order (numeric-aware, case-insensitive). Files with no valid capture time SHALL follow every dated file, in natural filename order. A malformed, truncated or all-zero (`0000:00:00 00:00:00`) timestamp SHALL count as no capture time and SHALL NOT reject or fail the upload.

Each file's position in the resulting order SHALL be the `sortOrder` sent with its upload. That position SHALL stay fixed across retries.

`+ Add Print` in the Album Editor SHALL keep appending to the end of the existing album unchanged.

#### Scenario: Mixed folder of EXIF JPEGs and MP4 videos sorts chronologically together
- **WHEN** a curator drops a folder containing `late.jpg` (`2025:10:05 18:00:00`), `middle.mp4` (`mvhd` creation time `2025-10-05T12:30:00Z`), and `early.jpg` (`2025:10:05 09:00:00`)
- **THEN** `orderByCaptureTime` SHALL order them `early.jpg` (`sortOrder: 0`), `middle.mp4` (`sortOrder: 1`), `late.jpg` (`sortOrder: 2`) without loading the full video file into memory
