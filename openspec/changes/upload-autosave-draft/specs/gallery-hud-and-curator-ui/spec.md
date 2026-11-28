## ADDED Requirements

### Requirement: Upload auto-saves completed albums as drafts and syncs the Studio preview
**Auto-save.** When an upload run (initial or retry) of a Draft card ends without cancellation and every file is `done`, `FolderDropzone` SHALL send exactly one `PATCH /api/admin/albums/[id]`, with these properties:
- **body:** the album title and the optional settings (camera, date, location, soundtrack artist, title and duration, and `youtubeVideoId` when present) from the Upload form at that moment;
- **no `status` key;**
- **not sent again** for that card unless a later run completes after new files were retried.

**Card state during the auto-save.**
- While the request is in flight, the card SHALL show `Saving…`, and Publish SHALL be a no-op. That guard SHALL read the synchronously updated `draftsRef`.
- On success, the card SHALL show `Saved as draft`, the notice SHALL read `Saved <title> as draft`, and the sent settings SHALL be stored on the card as its **saved settings**.
- On failure, the card SHALL show the error and keep Publish and Discard available.

**Publish.** Publish SHALL send:
- `status: 'published'`;
- the title, if it changed;
- only the optional fields whose current Upload-form value differs from the saved settings.

Before any successful auto-save, Publish SHALL send all the optional fields, as it does today.

**Studio refresh.** `FolderDropzone` SHALL accept an optional `onWallChanged` prop and call it after each of these:
- every auto-save attempt;
- a successful Publish;
- every Discard;
- the end of every upload run that wasn't cancelled.

`CuratorStudio` SHALL pass a callback running `manifest.refresh()` and `loadAdminAlbums()` concurrently. Without the prop, `FolderDropzone` SHALL call `useWallStore.refreshWall()`.

**Discard.** A card that's being discarded SHALL ignore any later auto-save result.

**Status label precedence:**
1. `Published`
2. `Saving…`
3. `<n> failed`
4. `Saved as draft`
5. `Ready to publish`
6. `<done>/<total>`

**No new buttons.** The card SHALL show no new buttons. Retry failed uploads, Publish album and Discard draft keep their current visibility rules.

#### Scenario: Completed upload appears on the Studio preview as a draft with its metadata
- **WHEN** a curator fills in Location `Kyoto` on the Upload tab, drops a 6-photo folder, and all 6 uploads succeed
- **THEN** exactly one PATCH SHALL be sent with `locationLabel: 'Kyoto'` and no `status` key, the card SHALL read `Saved as draft`, and after `onWallChanged` resolves, the album SHALL appear on the Studio preview wall with a dashed mat and `Draft` badge and in Exhibitions under drafts

#### Scenario: Partial upload still shows on the preview without auto-saving metadata
- **WHEN** 5 of 6 uploads succeed and 1 fails
- **THEN** no metadata PATCH SHALL be sent, `onWallChanged` SHALL be called once at the end of the run, and the card SHALL read `1 failed` with Retry failed uploads and Discard draft visible

#### Scenario: Retry completes the album and triggers the auto-save
- **WHEN** the curator clicks Retry failed uploads and the remaining file succeeds
- **THEN** exactly one metadata PATCH without `status` SHALL be sent, and the card SHALL read `Saved as draft`

#### Scenario: Publishing during an auto-save is ignored
- **WHEN** Publish is triggered while the auto-save PATCH is still pending
- **THEN** no publish PATCH SHALL be sent until the auto-save settles, and the album SHALL never be sent `status: 'draft'`

#### Scenario: Publish keeps edits made in Exhibitions
- **WHEN** after the auto-save the curator changes the album's location to `Osaka` in Exhibitions → AlbumEditor, leaves the Upload form unchanged, and clicks Publish album on the upload card
- **THEN** the publish PATCH SHALL contain `status: 'published'` and SHALL NOT contain `locationLabel`, so `Osaka` is kept

#### Scenario: Publish carries Upload-form edits made after the auto-save
- **WHEN** after the auto-save the curator changes the Upload form's Date to `Spring 2026` and clicks Publish album
- **THEN** the publish PATCH SHALL contain `status: 'published'` and `dateLabel: 'Spring 2026'`, and no other unchanged optional field

#### Scenario: Discard removes the draft from the preview
- **WHEN** the curator clicks Discard draft on an auto-saved card
- **THEN** `DELETE /api/admin/albums/[id]` SHALL be sent, the card SHALL be removed, `onWallChanged` SHALL be called, and the album SHALL disappear from the Studio preview and Exhibitions

#### Scenario: Discard during an auto-save stays quiet
- **WHEN** Discard draft is clicked while the auto-save PATCH is pending, and that PATCH later fails because the album is tombstoned
- **THEN** no error SHALL be shown, and no card SHALL reappear

### Requirement: Upload form uses native date and time inputs and an optional caption
The Upload tab's metadata form SHALL offer:
- a **Date** input (`type="date"`) and a **Time** input (`type="time"`), in place of the free-text "Timestamp" field, both optional;
- an optional **Caption** text input.

**Date and time.** The two inputs SHALL be persisted as the single combined label the Album Editor writes, `formatCombinedDateLabel(dateIso, time24)`: `Nov 28, 2026 · 8:30 PM`, with no stray separator when only one half is set, and an empty label when neither is. The auto-save and Publish SHALL compare and send that formatted label.

**Caption.** When one folder is dropped, a non-empty trimmed caption SHALL be the album title, used for `POST /api/admin/albums`, the card header and every later `PATCH`. When several folders are dropped, every album SHALL keep its folder name. An empty caption falls back to the folder name, then to `Untitled Album`. The caption is read when the album is created, so editing it afterwards doesn't rename an existing draft. The form SHALL show a hint saying that the caption names a single dropped folder.

#### Scenario: Date and time are native inputs
- **WHEN** a curator opens the Upload tab
- **THEN** the form SHALL contain an input of type `date` and an input of type `time` and SHALL NOT contain a free-text "Timestamp" field

#### Scenario: Date and time are saved as the combined label
- **WHEN** the curator picks `2026-11-28` and `20:30` and an upload completes
- **THEN** the auto-save PATCH SHALL carry `dateLabel: 'Nov 28, 2026 · 8:30 PM'`, and with only the date picked it SHALL carry `dateLabel: 'Nov 28, 2026'`

#### Scenario: A date change after the auto-save is carried by Publish
- **WHEN** after the auto-save the curator changes the Date input and clicks Publish album
- **THEN** the publish PATCH SHALL contain `status: 'published'` and the new formatted `dateLabel`, and no other unchanged optional field

#### Scenario: Caption names a single dropped album
- **WHEN** the curator types `Kyoto in autumn` as the caption and drops one folder named `IMG_2026`
- **THEN** the album SHALL be created with title `Kyoto in autumn`, the card SHALL show that title, and the auto-save PATCH SHALL carry it

#### Scenario: Multiple folders keep their folder names
- **WHEN** a caption is set and two folders are dropped together
- **THEN** each album SHALL keep its own folder name as its title

#### Scenario: Empty caption keeps today's behaviour
- **WHEN** the caption is empty or whitespace
- **THEN** the album title SHALL be the folder name, or `Untitled Album` when there is none
