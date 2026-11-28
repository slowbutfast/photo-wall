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

**Caption.** When one folder is dropped, a non-empty trimmed caption SHALL be the album title, used for `POST /api/admin/albums`, the card header and every later `PATCH`. When several folders are dropped, every album SHALL keep its folder name. An empty caption falls back to the folder name, then to `Untitled Album`. The caption keeps naming the album while it is an unpublished draft of the latest drop, as set out in "Upload form edits apply to the album being uploaded or already uploaded". The form SHALL show a hint saying that the caption names a single dropped folder.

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

### Requirement: Upload form edits apply to the album being uploaded or already uploaded
The Upload form SHALL stay attached to the albums of the **latest drop** that are neither published nor being discarded (the **current albums**). Filling or changing a field SHALL apply to those albums without dropping another folder.

**While files are uploading.** The card title SHALL follow the caption immediately. The values in the form when the upload completes SHALL be what the auto-save sends.

**After the auto-save.** A change to any form field SHALL, after `500ms` without a further change, send one `PATCH` per current album that carries only the fields whose value differs from that album's saved settings (and the title when it differs), with no `status`. While it is in flight the card SHALL read `Saving…`, and afterwards `Saved as draft`. After it, `onWallChanged` SHALL be called. A change that formats to the same saved value SHALL send nothing. No album SHALL be created.

**Edits during a save.** A change made while a save for that album is in flight SHALL be sent by a following `PATCH`, never lost.

**Scope.**
- **Caption:** it SHALL rename only a current album that was dropped alone. Albums of a multi-folder drop keep their folder names.
- **Other fields:** they SHALL apply to every current album.
- **Not current:** published albums, discarded cards and albums of an earlier drop SHALL NOT be changed by form edits.
- **Publish:** it SHALL carry any change that is still waiting for the `500ms` delay, so a quick edit followed by Publish loses nothing.

#### Scenario: Fields filled while the upload runs are saved with the album
- **WHEN** the curator drops a folder, and while its files are still uploading types a caption and picks a date
- **THEN** the card title SHALL change to the caption at once, and the auto-save PATCH SHALL carry that title and the formatted date, with one album created in total

#### Scenario: A field changed after the upload is saved to the same album
- **WHEN** after `Saved as draft` the curator picks a time
- **THEN** after about `500ms` one `PATCH` to the same album SHALL be sent carrying only `dateLabel`, with no `status` and no new album, the card SHALL pass through `Saving…` back to `Saved as draft`, and `onWallChanged` SHALL be called

#### Scenario: A caption change renames a saved single-folder draft
- **WHEN** after the auto-save the curator types a caption into the form
- **THEN** a PATCH carrying only `title` SHALL be sent and the card header SHALL show the caption

#### Scenario: Typing quickly sends one request
- **WHEN** the curator changes the Location field three times within `500ms`
- **THEN** exactly one PATCH SHALL be sent, carrying the last value

#### Scenario: An edit during a save is not lost
- **WHEN** the curator edits the Location while the auto-save PATCH is still in flight
- **THEN** a second PATCH carrying the new Location SHALL follow once the first settles

#### Scenario: Published, discarded and earlier albums are left alone
- **WHEN** an album has been published, or a later folder has been dropped, and the curator edits the form
- **THEN** no PATCH SHALL be sent for the published album, and edits SHALL reach only the albums of the latest drop

#### Scenario: A multi-folder drop shares fields but not the caption
- **WHEN** two folders are dropped together and then the curator changes the caption and the Location
- **THEN** both albums SHALL receive the Location, and neither SHALL be renamed by the caption

#### Scenario: Publish carries a pending edit
- **WHEN** the curator changes the Location and clicks Publish album within `500ms`
- **THEN** the publish PATCH SHALL contain `status: 'published'` and the new Location
