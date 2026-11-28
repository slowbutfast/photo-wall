> [!NOTE]
> This document specifies **technical system architecture only**: client state, request sequencing and the refresh wiring.
> The card label copy is in `design.md`.

## Context

`FolderDropzone` creates each album with `POST /api/admin/albums`, which makes it a server-side draft (`repository.ts:273`). It then uploads the files sequentially in `uploadDraftFiles` (`FolderDropzone.tsx:264-346`).

The optional settings form (`settingsRef`) is written to the server only by `publishDraft` (`L348-365`), which sends the whole form plus `status: 'published'` and then refreshes the **public** wall. `discardDraft` (`L367-382`) refreshes nothing.

`CuratorStudio` owns the draft-aware preview (`manifest`) and the Exhibitions list (`loadAdminAlbums`), but passes no callback into `FolderDropzone` (`CuratorStudio.tsx:657`).

## System Architecture Diagram

```mermaid
sequenceDiagram
  participant U as uploadDraftFiles(albumId)
  participant D as draftsRef (sync)
  participant API as PATCH /api/admin/albums/[id]
  participant CS as CuratorStudio.refreshStudio
  U->>U: upload loop (unchanged)
  alt not cancelled
    alt all files done and card not published/discarding and settings changed since last save
      U->>D: saving=true
      U->>API: { title, ...settings }  (NO status)
      API-->>U: 200 / error
      U->>D: saving=false, savedSettings=snapshot | publishError
    end
    U->>CS: onWallChanged()
  end
  Note over D: publishDraft reads D.saving → no-op while true
  participant P as publishDraft
  P->>D: saving=true
  P->>API: { status:'published', ...diff(form, savedSettings) }
  API-->>P: 200
  P->>D: published=true
  P->>CS: onWallChanged()
```

## Goals / Non-Goals

**Goals**
- The draft and its metadata are visible in the Studio as soon as an upload completes.
- No request can ever demote a published album.
- Publish never overwrites Exhibitions edits.
- No API change.

**Non-goals**
- Server-side metadata capture.
- A "Save draft" button.
- Changing the upload loop, compression, retries or abort semantics.
- Per-card settings forms.

## Technical Decisions

### D1. The auto-save omits `status`
- `buildAlbumPatchBody(title, settings, { publish: boolean, since: OptionalSettings | null, titleSince: string | null })` is pure and exported.
- With `publish: false` it never emits `status`. With `publish: true` it emits `status: 'published'`.
- **Field selection.** When `since` is non-null, it emits only the fields whose value differs from `since`. When `since` is null, it emits all of them, as today.
  - The mapping is unchanged: `cameraName`, `dateLabel`, `locationLabel`, `soundtrackArtist`, `soundtrackTitle`, `soundtrackDurationSec`, and `youtubeVideoId` when `videoId` is truthy.
  - When `videoId` changed to `null` since the last save, it emits `youtubeVideoId: null`, which the route treats as clearing the soundtrack.
- `title` is emitted when `titleSince` is null or differs.
- **Alternative rejected:** `status: 'draft'` (research.md, Candidate tech).

### D2. Card state
`Draft` gains three fields:
- `saving: boolean`;
- `savedSettings: OptionalSettings | null`;
- `discarding: boolean`.

Auto-save and publish errors both use the existing `publishError` field, since the card shows one error line. All three new fields are initialised in `beginUpload` (`L414-431`).

### D3. Sequencing and guards
- **End of `uploadDraftFiles`,** after the existing controller cleanup (`L342-345`) and only if the run wasn't aborted:
  1. Re-read the card from `draftsRef`.
  2. Run the auto-save when all of these hold:
     - every file is `done`;
     - `!published`;
     - `!discarding`;
     - `!saving`;
     - the settings or title differ from `savedSettings`, or `savedSettings === null`.

     The auto-save is `saveDraftMetadata(albumId)`: it sets `saving: true`, sends `PATCH buildAlbumPatchBody(title, settingsRef.current, { publish: false, since: null })`, and on success stores `savedSettings` as a copy of the snapshot that was sent.
  3. Then, auto-save or not, `await notifyWallChanged()`.
- **Late results:** after the auto-save's `await`, if the card is gone or `discarding`, return without touching state.
- **`publishDraft`:**
  - It returns immediately if `draftsRef` shows `saving`, `published` or not-all-done.
  - Otherwise it sets `saving: true`, sends `buildAlbumPatchBody(title, settingsRef.current, { publish: true, since: card.savedSettings, titleSince: card.savedSettings ? card.title : null })`, and on success sets `published: true`.
  - It then calls `notifyWallChanged()`. `saving` is cleared in a `finally`.
- **`discardDraft`:**
  - It sets `discarding: true` first, then keeps the existing abort-and-DELETE behaviour.
  - It removes the card and calls `notifyWallChanged()`.
- **`notifyWallChanged`:** `onWallChanged ? onWallChanged() : refreshWall()`. It's wrapped in try/catch, so a refresh failure never surfaces as a card error.

### D4. Studio wiring
- `CuratorStudio` extracts `const refreshStudio = useCallback(() => Promise.all([manifest.refresh(), loadAdminAlbums()]).then(() => undefined), [manifest, loadAdminAlbums])`.
- It reuses that in `handleEditorDeleted` (`L358-361`) and passes it as `<FolderDropzone onWallChanged={refreshStudio} />` (`L657`).
- **Why reuse it:** it avoids a second, near-identical callback drifting from the first.

### D5. Label
- `getDraftStatusLabel({ published, saving, failed, savedSettings !== null, allDone, done, total })` is pure and exported, and implements the spec's precedence.
- **Why `failed` comes before `Saved as draft`:** a later retry that fails again must not keep showing a stale success.

### D6. Date and time are two form fields, one persisted label
- `OptionalSettings` replaces `dateLabel: string` with `dateIso: string` and `time24: string`, and gains `caption: string`.
- `buildAlbumPatchBody` computes `dateLabel` as `formatCombinedDateLabel(dateIso, time24)`, imported from `photoOrderState.ts`, the same helper the Album Editor uses. The "changed since the last save" comparison runs on the formatted label, so a time-only edit that formats identically isn't re-sent.
- The labels sent for an empty date and time are `''`, as before. The route turns that into `null`.
- **Alternative rejected:** keeping a free-text label and parsing it. The editor's own rule is that legacy text is never guessed at (`parseCombinedDateLabel`).

### D7. The caption names a single-folder drop
- `resolveAlbumTitle(caption, folder, groupCount)` is pure and exported: a trimmed non-empty caption wins when `groupCount === 1`; otherwise the folder name; otherwise `Untitled Album`.
- `beginUpload` calls it once per group, from `settingsRef.current.caption`, before `createAlbum`. The title then flows through `Draft.title` to the card and every PATCH.
- `Draft` records `folder` and `single` (the group was dropped alone) so the title can be recomputed later (D8).
- **Why single-folder only:** the form is shared by every album in a drop (research.md, Raised but not acted on).

### D8. The form stays attached to the latest drop
- **Current albums.** `Draft` gains `dropId`. `beginUpload` takes the next value of a ref counter, so the latest drop is the highest `dropId`. A draft is **current** when it is in the latest drop and neither `published` nor `discarding`.
- **Before the auto-save.** An effect on `settings` updates `Draft.title` locally for current, unsaved, single-folder drafts (the card header follows the caption). The auto-save then sends the values in the form when it runs, title included (`saveDraftMetadata` recomputes the title from the live form).
- **After the auto-save.** The same effect starts a `500ms` debounce (cleared and restarted on every change, cleared on unmount). When it fires it runs `syncDraftEdits(albumId)` for each current, saved draft.
- **`syncDraftEdits(albumId)`.** Up to 5 passes:
  1. Re-read the draft from `draftsRef`; stop if it isn't current, is saving, or was never saved.
  2. Build `buildAlbumPatchBody(liveTitle, snapshot, { publish: false, since: savedSettings, titleSince: draft.title })`. An empty object means nothing changed: stop.
  3. Set `saving`, send, then store `savedSettings = snapshot` and `title = liveTitle`.
  4. Loop: an edit made during the request produces a non-empty diff on the next pass.
  A failure clears `saving`, shows the error on the card and stops. `notifyWallChanged()` runs once after the effect-driven sync if anything was sent.
- **End of the upload run.** After `saveDraftMetadata`, call `syncDraftEdits` once so edits made during the first save are sent, then the existing single `notifyWallChanged()`.
- **Publish.** `publishDraft` computes the title and settings from the live form, as it already does for settings, so a pending debounce can't be lost (the diff against `savedSettings` carries it).
- **`liveTitle(draft, settings)`** is `resolveAlbumTitle(settings.caption, draft.folder, 1)` for a current `single` draft, and `draft.title` otherwise.
- **Alternatives rejected:** applying edits to every unpublished card (a caption for album B would rename an older, forgotten draft A), and a per-card form (a bigger redesign).

## Risks / Trade-offs

- **[The Upload form is shared by every card in a multi-folder drop]** → Each card snapshots the form at its own auto-save. Publish diffs against that card's snapshot. The form remains one shared form, which is today's UX and out of scope.
- **[Form edits reach an album the curator thought was finished]** → Only the latest drop's unpublished albums are attached, and Publish or Discard detaches an album. The hint under the Caption field says what it names.
- **[A refresh storm on a multi-folder drop]** → It's one Studio refresh per card per run. Both endpoints are cheap and uncached for admin. Acceptable.
- **[The curator closes the tab mid-auto-save]** → The album is still a valid draft server-side, with its photos; only the metadata is lost. Same as today.
- **[Diff semantics surprise: a field cleared in the Upload form after the auto-save]** → An empty string differs from the saved value, so it's sent. The route's `nullableString` maps it as before.

## Migration & Rollback Plan

- No migration.
- One commit for `FolderDropzone` and `CuratorStudio`, one for tests. Reverting restores publish-only metadata writes.
