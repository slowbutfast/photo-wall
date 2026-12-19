## ADDED Requirements

### Requirement: Curator Studio contact-sheet backfill control and unsaved-order preview bypass
In `/photos/admin`:
- The **Settings** tab in `CuratorStudio` SHALL include a **Album Contact Sheets** maintenance section with a **Rebuild Contact Sheets** button calling `POST /api/admin/contact-sheets/rebuild` (via `withBase()`) and displaying the `{ rebuilt, skipped, failed }` result, refreshing the preview manifest afterwards.
- When `AlbumEditor` has unsaved photo-order edits overlaid into `CuratorStudio`'s `previewAlbums`, `CuratorStudio` SHALL clear `contactSheetPath: null` on that edited album in the optimistic preview so `<GalleryCanvas mode="preview" />` renders the curator's live unsaved order accurately instead of the persisted pre-edit sprite.

#### Scenario: Curator triggers contact-sheet backfill from Studio Settings
- **WHEN** an authenticated curator clicks **Rebuild Contact Sheets** in Curator Studio **Settings**
- **THEN** Studio SHALL send `POST /photos/api/admin/contact-sheets/rebuild`, show a clear status summary of rebuilt/skipped/failed albums, and refresh the preview wall manifest

#### Scenario: Unsaved photo reordering in AlbumEditor bypasses stale contact sheet in live preview
- **WHEN** a curator drags photo #5 to slot #1 in `AlbumEditor` without clicking **Save Order** yet
- **THEN** the optimistic album passed to `<GalleryCanvas mode="preview" />` SHALL set `contactSheetPath: null` so the preview wall immediately renders photo #5 in slot #1
