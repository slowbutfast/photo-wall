## ADDED Requirements

### Requirement: Automatic contact-sheet refresh on published album mutations and backfill endpoint
The admin API SHALL keep published album contact sheets up to date automatically and provide an authenticated backfill endpoint:
- Publishing an album (`PATCH /api/admin/albums/[id]` transitioning to `status: 'published'`), adding a photo to a `'published'` album (`POST /api/admin/albums/[id]/photos`), deleting a photo from a `'published'` album (`DELETE /api/admin/photos/[id]`), or reordering a `'published'` album (`PUT /api/admin/albums/[id]/photo-order`) SHALL invoke `rebuildAlbumContactSheet(albumId)` (best-effort, non-fatal so a transient sheet build error never fails the primary mutation) before calling `revalidateTag('wall', { expire: 0 })`.
- `POST /api/admin/contact-sheets/rebuild` (guarded by `guardAdminMutation`) SHALL iterate over all `published` albums, build contact sheets for those missing one (or all published albums when `{ force: true }` is passed in the JSON body), call `revalidateTag('wall', { expire: 0 })`, and return `200 { rebuilt, skipped, failed }`.

#### Scenario: Publishing an album builds its contact sheet before revalidating the wall manifest
- **WHEN** an authenticated curator publishes a draft album via `PATCH /api/admin/albums/[id]`
- **THEN** `rebuildAlbumContactSheet` SHALL persist `contactSheetPath` on the album before `revalidateTag('wall', { expire: 0 })`, so the next `GET /api/wall` serves the contact sheet immediately

#### Scenario: Backfill endpoint rebuilds missing published contact sheets and rejects unauthenticated callers
- **WHEN** an unauthenticated request hits `POST /api/admin/contact-sheets/rebuild`
- **THEN** it SHALL return `401 Unauthorized`
- **AND WHEN** an authenticated curator calls `POST /api/admin/contact-sheets/rebuild` with two published albums lacking contact sheets and one already built
- **THEN** it SHALL build the two missing sheets, skip the up-to-date album, revalidate `'wall'`, and return `200 { rebuilt: 2, skipped: 1, failed: 0 }`
