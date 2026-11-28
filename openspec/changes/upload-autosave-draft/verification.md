# Verification: upload-autosave-draft

## 1. Executive summary

A completed upload now saves itself as a draft in Curator Studio, with no new button.

- **Auto-save:** when every file of an album is `done`, `FolderDropzone` sends one metadata `PATCH` with the title and the optional settings and **no `status` key**. Every album is already a draft, so a late save can never unpublish one.
- **Studio sync:** `CuratorStudio` extracts one `refreshStudio` (the existing `manifest.refresh()` plus `loadAdminAlbums()` pair) and passes it as `onWallChanged`. It runs after each upload run (partial runs included), after Publish, and after Discard. Without the prop, `FolderDropzone` falls back to `refreshWall()`.
- **Publish:** it sends `status: 'published'` plus only the fields that differ from the auto-saved settings, so edits made in Exhibitions survive.
- **Races:** Publish and Discard guard on the synchronously updated draft ref, and a discarded card ignores late save results.
- **Unchanged:** no API, DB or dependency change. `git diff 5188316 -- src/app src/db` is empty.
- **Second scope extension:** the form stays attached to the albums of the latest drop: values entered while files upload go into the auto-save, and later edits are PATCHed to the same draft after a 500 ms debounce. See §9.
- **First scope extension (maintainer request, same PR):** the Upload form's free-text "Timestamp" field is now a Date input and a Time input like the Album Editor's, saved through the same `formatCombinedDateLabel`, and a new optional Caption input names the album when a single folder is dropped. See §8.

**Result:** full suite 843/843 across 57 files; tsc, eslint and the production build exit 0. On local dev, the real Studio passed all 24 end-to-end checks (§4, §8, §9), including the draft badge appearing on the preview wall straight after the upload.

**Not verified:** the Exhibitions-tab edit that Publish must preserve was not driven in a browser. It's covered by the diff-body unit tests (§3). Nothing here needs a device.

## 2. Environment

- **Base:** `origin/main` @ `5188316`. **Branch:** `feat/multi-20261128-0606`. **Implementation commit:** `925e82b`.
- **Node:** v22.23.2. **Next.js:** 16.4.6 (Turbopack). **Vitest:** 5.1.1.
- **Local dev only:** `next dev -p 3217` with `ADMIN_ENABLED=true`, `STORAGE_DRIVER=local`, and a throwaway SQLite file and upload directory **outside the repo** (`$CLAUDE_JOB_DIR/tmp/studio2/`). Nothing ran against preview or production, which share the production Turso DB and Bunny storage. The harness refuses any `BASE_URL` that isn't localhost.
- **Browser:** Playwright Chromium (headless), 1440×900. The folder inputs use the committed `public/demo` photos.
- **Note:** the first runs kept the DB inside the repo and Turbopack hot-reloaded the page on every database write, so it moved out. A `drizzle-kit push` onto a DB the app then also initialised caused a `table already exists` error; the final run used a fresh file the app created itself.

## 3. Requirement Adherence Audit Matrix

All scenarios are from `specs/gallery-hud-and-curator-ui/spec.md`, requirement "Upload auto-saves completed albums as drafts and syncs the Studio preview".

| Scenario | Verified by | Result |
| :--- | :--- | :--- |
| Completed upload appears on the Studio preview as a draft with its metadata | `FolderDropzone.autosave.test.tsx` › sends one metadata PATCH without status, then refreshes the Studio (one PATCH, `locationLabel: 'Kyoto'`, no `status`, `onWallChanged` once, notice `Saved Untitled Album as draft`); Playwright flow 1: one save PATCH, the preview and album list refetched about 1.2 s after it, `.album-island.is-draft` count 0 → 1, screenshot `parity/studio-after-autosave.png` shows the placard with `DRAFT` badge and `Kyoto`; the Exhibitions list is refetched (`GET /api/admin/albums`) | PASS (the Exhibitions list is checked by its refetch, not visually) |
| Partial upload still shows on the preview without auto-saving metadata | `FolderDropzone.autosave.test.tsx` › refreshes the preview but sends no metadata while a file has failed (0 PATCHes, `onWallChanged` once, `1 failed`, Retry and Discard visible) | PASS |
| Retry completes the album and triggers the auto-save | `FolderDropzone.autosave.test.tsx` › auto-saves once the retry completes the album (exactly one PATCH, no `status`, `Saved as draft`) | PASS |
| Publishing during an auto-save is ignored | `FolderDropzone.autosave.test.tsx` › ignores Publish while the auto-save is in flight (button disabled, a click leaves the PATCH count at 1 until the gate opens and after it) | PASS. The ref guard in `publishDraft` can't be reached from the DOM while the button is disabled, so the test proves the observable contract |
| Publish keeps edits made in Exhibitions | `folderDropzoneDraft.test.ts` › with the same settings as the last save, sends nothing but the status; `FolderDropzone.autosave.test.tsx` › sends only the status when the form is unchanged; Playwright: the publish PATCH body is exactly `{"status":"published"}` | PASS. The Exhibitions edit itself wasn't clicked through, and the route maps `''` to `null` (§4), so the old full re-send would have cleared such a value |
| Publish carries Upload-form edits made after the auto-save | `FolderDropzone.autosave.test.tsx` › carries only the Upload-form edits made after the auto-save (`{ status, dateLabel }` only); `folderDropzoneDraft.test.ts` › sends only the fields that changed | PASS |
| Discard removes the draft from the preview | `FolderDropzone.autosave.test.tsx` › removes a saved draft from the preview when discarded (one DELETE, `onWallChanged` called once more); Playwright flow 2: one `DELETE`, cards 2 → 1, draft islands 1 → 0, refetch after | PASS |
| Discard during an auto-save stays quiet | `FolderDropzone.autosave.test.tsx` › stays quiet when Discard lands during a failing auto-save (the PATCH answers 404 after the card is gone: no `.admin-error`, no card, `onWallChanged` called) | PASS |

Also covered, from the requirement text:
- **Status label precedence:** `folderDropzoneDraft.test.ts` › follows the documented precedence, and › does not keep claiming a save after a later failure.
- **No new buttons:** the autosave test asserts only `Publish album` and `Discard draft` on a saved card; Playwright confirms the same.
- **No `status: 'draft'` ever:** the autosave test (every request) and the Playwright log (all three PATCHes).
- **`refreshWall` fallback** without the prop: the autosave test.

## 4. Resolved assumptions and empirical proof

| Assumption / finding | Outcome | Evidence |
| :--- | :--- | :--- |
| `nullableString('')` stores `null` for empty strings (research.md) | **Verified.** `route.ts:41-47` trims and returns `null` for an empty string. So an unchanged-empty field sent by the old publish would have cleared an Exhibitions-edited value, which is why Publish now diffs. | `src/app/api/admin/albums/[id]/route.ts:41-47` |
| Metadata `PATCH` without `status` is accepted | **Verified live.** `PATCH` with `{"title", "cameraName":"", …, "soundtrackDurationSec":null}` returned 200 and the draft appeared. | `logs/3.2-studio-autosave.log` |
| The real flow sends exactly one save per album | **Verified.** Requests in order: `POST` album → `PATCH` (no status) → preview and list refetch; `PATCH {"status":"published"}` → refetch; second album `POST` → `PATCH` → refetch → `DELETE` → refetch. | `logs/3.2-studio-autosave.log` |
| `@testing-library/react` is available | **No.** The component test drives `react-dom/client` with `act`, as `MacroIsland.test.tsx` does. No dependency was added. | `package.json` unchanged |

**Edited existing assertions:** none in the original implementation. The scope extension edited three of this change's own assertions (§8). `routes.test.ts` and every other pre-existing test are unedited and green.

**Verdict block from the live run** (all `true`): one save PATCH per album, one publish PATCH, the notice names the draft, the save PATCH has no `status` and carries the location, the card reads `Saved as draft`, no extra buttons, the preview refetched after the save, the draft badge appears, publish sends only `status`, publishing removes the draft island, no `status: 'draft'` anywhere, discard sends one `DELETE`, and discard removes the card and the draft island.

## 5. Nomenclature audit (research.md glossary)

| Term | Where used | Consistent? |
| :--- | :--- | :--- |
| **draft** (server) vs **Draft card** (client) | `Draft` stays the client card type; comments say "album is already a draft" for the server row | Yes |
| **auto-save** | `saveDraftMetadata`, the `'Draft save'` error verb, the `Saving…` and `Saved as draft` labels; always the status-less metadata `PATCH` | Yes |
| **saved settings** | `Draft.savedSettings`: the snapshot the last successful auto-save sent | Yes |
| **Studio refresh** | `refreshStudio` in `CuratorStudio`, passed as `onWallChanged`; never confused with `useWallStore.refreshWall` (the published-only fallback) | Yes |

## 6. Pending manual checks

None blocking. Optional, in a browser on local dev:
- Edit the album's location in Exhibitions → editor, then click Publish album on the Upload card: the edited value should survive (covered by unit tests, not clicked through).
- The mobile Studio layout (< 1024 px): the card behaves the same, but wasn't exercised.

## 7. Verbatim logs

All under `logs/` (screenshots and the harness under `parity/`):
- `1.3-tdd-red.log`: the red run (23 failed) before implementation.
- `3.1-safe-test.log`: `safe-test` aborting with `RangeError: WebAssembly.instantiate(): Out of memory`.
- `3.1-vitest-full.log`: 57 files, 818 tests passed.
- `3.1-tsc.log`, `3.1-eslint.log`, `3.1-build.log`: all exit 0.
- `3.2-studio-autosave.log`: the live Studio run with its request log and verdict block.

## 8. Scope extension: native date and time inputs and a caption

Requested after the first implementation (research.md, Source material). Requirement: "Upload form uses native date and time inputs and an optional caption". Commit `ff7b53b`.

### Audit matrix

| Scenario | Verified by | Result |
| :--- | :--- | :--- |
| Date and time are native inputs | `FolderDropzone.autosave.test.tsx` › offers date and time inputs instead of a free-text timestamp (`input[type="date"]#upload-date`, `input[type="time"]#upload-time`, no `October 2025` placeholder, no "Timestamp" text); Playwright: `{"date":"date","time":"time","caption":"text","legacyTimestampField":false}` | PASS |
| Date and time are saved as the combined label | `FolderDropzone.autosave.test.tsx` › saves the picked date and time as the combined label (`Nov 28, 2026 · 8:30 PM`) and › saves a date alone without a stray separator (`Nov 28, 2026`); `folderDropzoneDraft.test.ts` › combines date and time like the Album Editor, › has no stray separator; Playwright: the save PATCH carried `dateLabel: "Nov 28, 2026 · 8:30 PM"` | PASS |
| A date change after the auto-save is carried by Publish | `FolderDropzone.autosave.test.tsx` › carries only the Upload-form edits made after the auto-save (`{ status, dateLabel: 'Mar 2, 2026' }`); `folderDropzoneDraft.test.ts` › re-sends the label when only the time changed, › does not re-send an unchanged date and time | PASS |
| Caption names a single dropped album | `FolderDropzone.autosave.test.tsx` › names a single dropped album with the caption (POST body title, card header, PATCH title and the notice all `Kyoto in autumn`); `folderDropzoneDraft.test.ts` › `resolveAlbumTitle` uses the caption for a single folder and trims it; Playwright: POST title, save PATCH title and card header all `Kyoto in autumn` | PASS |
| Multiple folders keep their folder names | `folderDropzoneDraft.test.ts` › `resolveAlbumTitle` keeps each folder name when several folders are dropped (2 and 5 groups) | PASS (unit). A multi-folder drop wasn't driven in a browser: the file-input path yields one group |
| Empty caption keeps today's behaviour | `folderDropzoneDraft.test.ts` › falls back to the folder name, then Untitled Album (empty, whitespace, no folder); `FolderDropzone.autosave.test.tsx` › keeps the Untitled Album fallback for an empty or blank caption | PASS |

Also covered: the caption never appears in a PATCH body (`folderDropzoneDraft.test.ts`), and the form shows the hint that the caption names a single dropped folder (the autosave test and the screenshot).

### Resolved findings

| Finding | Outcome | Evidence |
| :--- | :--- | :--- |
| The Album Editor's inputs are native | **Verified.** `type="date"` and `type="time"` at `AlbumEditor.tsx:895-917`, combined by `formatCombinedDateLabel` (`photoOrderState.ts:169`). The Upload form reuses that helper, so both write the same label format. | Source |
| The route accepts the combined label | **Verified live.** The PATCH with `dateLabel: "Nov 28, 2026 · 8:30 PM"` returned 200 and the draft's placard on the wall shows `Nov 28, 2026 · 8:30 PM`. | `logs/4.6-studio-form.log`, `parity/studio-after-autosave.png` |
| One form feeds every album in a drop | **Design decision.** The caption applies to a single-folder drop only (architecture D7), and the form says so. A per-album caption would need per-card editing. | architecture.md D7 |

### Edited existing assertions (this change's own tests)

All in this change's two test files, because `OptionalSettings.dateLabel` (a free-text string) became `dateIso` and `time24`:
- `folderDropzoneDraft.test.ts`: the `SETTINGS` fixture (`dateLabel: 'October 2025'` → `dateIso: '2025-10-14'`, `time24: ''`, plus `caption: ''`); the full-body expectation (`dateLabel: 'October 2025'` → `'Oct 14, 2025'`); the changed-field case (`dateLabel: 'Spring 2026'` → `dateIso: '2026-03-02'`, expecting `'Mar 2, 2026'`).
- `FolderDropzone.autosave.test.tsx`: the post-auto-save date edit goes through `#upload-date` instead of the old free-text placeholder, expecting `'Mar 2, 2026'`.

No test outside this change was edited.

### Gates and live run

- Red run before implementation: `logs/4.2-tdd-red.log` (16 failed, 22 passed).
- Full suite: `logs/4.6-vitest-full.log`, 57 files and 833 tests passed. `logs/4.6-tsc.log`, `logs/4.6-eslint.log`, `logs/4.6-build.log`: all exit 0.
- Live Studio (local dev, throwaway DB and uploads outside the repo): `logs/4.6-studio-form.log`, all 18 verdicts `true`, including `dateAndTimeAreNativeInputs`, `captionNamedTheAlbum` and `savePatchHasCombinedDateLabel`. Screenshots in `parity/` were regenerated by this run.

### Pending

None blocking. The native pickers render per browser (the screenshot is Chromium's `11/28/2026` and `08:30 PM`); Safari and Firefox pickers weren't viewed.

## 9. Scope extension: the form stays attached to the album being uploaded

Requested after the previous extension (research.md, second scope extension). Requirement: "Upload form edits apply to the album being uploaded or already uploaded". Commit `3fd1454`. Design: architecture D8.

Before this, the form mattered only when an upload completed and when Publish was clicked, and the caption was frozen at creation. Now it follows the **current albums**: those of the latest drop that are not published or discarded.

### Audit matrix

| Scenario | Verified by | Result |
| :--- | :--- | :--- |
| Fields filled while the upload runs are saved with the album | `FolderDropzone.autosave.test.tsx` › applies fields filled while the files are still uploading (uploads held open, caption and date entered, card title follows at once with no PATCH yet, then one POST in total and an auto-save carrying `title: 'Kyoto'` and `dateLabel: 'Nov 28, 2026'`) | PASS |
| A field changed after the upload is saved to the same album | `FolderDropzone.autosave.test.tsx` › saves a field changed after the upload to the same album, with no new album (second PATCH to the same URL, body exactly `{ dateLabel: '9:15 AM' }`, one POST, back to `Saved as draft`, `onWallChanged` called again); Playwright: one PATCH to the same album with `title`, `dateLabel`, `locationLabel` only, zero new albums, and the card and the preview wall both show the new title (`parity/studio-after-live-edit.png`) | PASS |
| A caption change renames a saved single-folder draft | `FolderDropzone.autosave.test.tsx` › renames a saved single-folder draft when the caption changes (body `{ title: 'Kyoto' }`, header renamed); Playwright: `Kyoto in autumn` → `Kyoto at night` | PASS |
| Typing quickly sends one request | `FolderDropzone.autosave.test.tsx` › sends one request for several quick edits (three keystrokes, one PATCH `{ locationLabel: 'Kyo' }`, still one after waiting further) | PASS |
| An edit during a save is not lost | `FolderDropzone.autosave.test.tsx` › does not lose an edit made while the auto-save is in flight (edit while `Saving…`, gate opened, follow-up PATCH `{ locationLabel: 'Osaka' }`) | PASS |
| Published, discarded and earlier albums are left alone | `FolderDropzone.autosave.test.tsx` › leaves a published album alone (no PATCH after Publish) and › attaches edits only to the albums of the latest drop (two drops, the edit reaches `album-2` only). Discarded cards are excluded by `isCurrent` and covered by the existing Discard tests | PASS |
| A multi-folder drop shares fields but not the caption | `FolderDropzone.autosave.test.tsx` › shares fields across a multi-folder drop but not the caption (two folders dropped through a mocked folder reader: titles stay `folder-1` and `folder-2` after caption edits, a Location edit PATCHes both albums with only `locationLabel`) | PASS (unit; a real multi-folder drop wasn't driven in a browser) |
| Publish carries a pending edit | `FolderDropzone.autosave.test.tsx` › carries a pending edit with Publish (edit then immediate Publish gives `{ status: 'published', locationLabel: 'Nara' }`) | PASS |

### Resolved findings

| Finding | Outcome | Evidence |
| :--- | :--- | :--- |
| After a live edit, Publish still sends only `status` | **Verified live.** The edit PATCH updates `savedSettings`, so Publish's diff is empty. | `logs/5.4-studio-live-edit.log`: `PATCH {"status":"published"}` |
| A second drop takes over the form | **By design.** The first drop's albums stop following the form as soon as the next drop creates an album, and Publish or Discard also detaches an album. After publishing, the form (whose values are not cleared) feeds the next album's auto-save, as before. | architecture D8; the live log shows album 2 created with the earlier values |
| `react-hooks/set-state-in-effect` | The form effect only schedules timers and the card-title update runs from a 0 ms timer callback, so no state is set in an effect body. Handlers are reached through a ref refreshed each render. | `eslint` clean |

### Edited existing assertions

None. All new cases were added; the existing ones, including the first extension's, still pass unedited. Harness changes in the same test file, with no assertion change: album ids are now incrementing (`album-1`, `album-2`) instead of constant, uploads can be held open, and the folder reader can be mocked for a multi-folder drop.

### Gates and live run

- Red run before implementation: `logs/5.1-tdd-red.log` (7 failed, 20 passed; the failures are timeouts for the missing sync).
- The behaviour file was run three times in a row, 27/27 each, to check the 500 ms debounce isn't flaky.
- Full suite: `logs/5.4-vitest-full.log`, 57 files and 843 tests passed. `logs/5.4-tsc.log`, `logs/5.4-eslint.log`, `logs/5.4-build.log`: all exit 0.
- Live Studio (local dev, throwaway DB and uploads outside the repo): `logs/5.4-studio-live-edit.log`, all 24 verdicts `true`.

### Pending

None blocking. Editing during a real, slow upload wasn't driven in a browser (the demo photos upload in about a second); that path is covered by the held-upload unit test.
