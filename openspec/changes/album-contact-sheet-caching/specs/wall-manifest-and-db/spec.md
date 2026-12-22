## ADDED Requirements

### Requirement: Album contact-sheet metadata columns and manifest exposure
The `albums` table SHALL include two additive nullable columns shipped in a Drizzle migration (`contact_sheet_path` and `contact_sheet_hash`). `AlbumPatch` SHALL permit updating both columns, and `WallAlbum` (in `GET /api/wall` and `GET /api/admin/wall-preview`) and `AdminAlbumDto` SHALL expose `contactSheetPath: string | null` (typed optionally on `WallAlbum` so static demo fixtures defaulting to `null` remain valid). Existing albums without a built contact sheet SHALL remain readable with `contactSheetPath: null`.

#### Scenario: Migration adds nullable contact-sheet columns without breaking existing albums
- **WHEN** Drizzle applies the contact-sheet migration against a database containing existing published and draft albums
- **THEN** all existing albums SHALL read back with `contactSheetPath === null` and `contactSheetHash === null`, and `GET /api/wall` SHALL continue succeeding cleanly

#### Scenario: Manifest emits contactSheetPath once built
- **WHEN** a published album has `contactSheetPath = '/albums/a1/sheet-0123456789ab.webp'`
- **THEN** `GET /api/wall` SHALL include `contactSheetPath: '/albums/a1/sheet-0123456789ab.webp'` on that album entry
