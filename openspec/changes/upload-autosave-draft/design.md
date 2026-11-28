## Overview
**Status: Small UI change.** No new components, styles or tokens. The form gains three inputs that reuse the existing `admin-field` and `admin-field-grid` classes, and the card's status text changes.

### Form inputs (scope extension)

| Field | Control | Notes |
| :--- | :--- | :--- |
| Caption (optional) | `<input type="text" id="upload-caption">` | Placeholder `Defaults to the folder name`. A line under it, in `admin-note`, reads `Names the album when you drop a single folder; several folders keep their folder names.` |
| Date (optional) | `<input type="date" id="upload-date">` | Replaces "Timestamp (optional)". Same `admin-field` label markup as the Album Editor's Date. |
| Time (optional) | `<input type="time" id="upload-time">` | Sits beside Date in an `admin-field-grid`, as in the Album Editor. |
| Geotag / Location (optional) | unchanged | Now on its own row under Date and Time. |

Field order: Caption, then Date and Time, then Location, then the YouTube block.

### Upload card

The upload card (`.admin-draft`) keeps its existing markup, classes and buttons. Only the status text in `.admin-draft-status` and the notice line change:

| Card situation | `.admin-draft-status` text |
| :--- | :--- |
| Published | `Published` |
| Auto-save or publish request in flight | `Saving…` (with U+2026) |
| Any file failed | `<n> failed` |
| Auto-saved | `Saved as draft` |
| All done, not yet auto-saved (or the auto-save failed) | `Ready to publish` |
| Uploading | `<done>/<total>` |

- **Notice after an auto-save:** `Saved <title> as draft`.
- **Notice after Publish:** `Published <title>`, unchanged.
- **Buttons:**
  - **Publish album** is `disabled` while `busy || saving`.
  - **Discard draft** is `disabled` while `discarding`.
  - Visibility rules are unchanged.

**DON'T** add buttons, CSS rules or new class names. The inputs use the classes the form already uses.
