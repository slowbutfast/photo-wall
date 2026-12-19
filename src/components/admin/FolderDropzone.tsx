'use client';

/**
 * Recursive folder dropzone for the Curator Drawer.
 *
 * Reads every folder through the looping `readEntries()` helper (Chrome returns
 * at most 100 entries per page), skips videos with a notice, prepares each
 * image through `prepareUploadFile` (byte-identical passthrough under 4.0 MiB,
 * ThumbHash + dominant colour, deterministic compression ladder above it),
 * streams each prepared payload through XHR (`upload.onprogress`) with UUIDv7
 * ids, retries transient failures, and issues the explicit `PATCH` publish only
 * on request. The prepared payload is cached on the draft so retries reuse the
 * exact bytes, and a per-album `AbortController` cancels in-flight
 * preparation/XHR when the draft is discarded.
 *
 * `upload-autosave-draft`: once every file of an album is uploaded, its optional
 * metadata is saved with one `PATCH` that carries no `status` (every album is
 * already a draft, so a late save can never demote a published one), and the
 * Studio preview and Exhibitions list refresh through `onWallChanged`. Publish
 * then sends only what changed since that save, so Exhibitions edits survive.
 *
 * The form stays attached to the albums of the latest drop that are not yet
 * published: edits made while files upload are included in the auto-save, and
 * edits made afterwards are PATCHed to the same draft after a short debounce.
 */

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { v7 as uuidv7 } from 'uuid';

import { withBase } from '@/lib/basePath';
import { MAX_PHOTOS_PER_ALBUM } from '@/lib/layout/islandLayout';
import { loadYouTubeIframeApi } from '@/lib/youtube/iframeApi';
import { useWallStore } from '@/store/useWallStore';

import { orderByCaptureTime, readCaptureBytes } from './captureTime';
import {
  isImageFileName,
  isSupportedVideoFileName,
  readDroppedFolders,
  splitAlbumCap,
  type DataTransferItemLike,
  type FolderContents,
} from './folderReader';
import { formatCombinedDateLabel } from './photoOrderState';
import {
  ensurePrepared,
  formatUploadHttpError,
  isRetryableUploadError,
  prepareUploadFile,
  UploadHttpError,
  type PreparedUpload,
} from './imageCompressor';
import {
  pollVideoUntilReady,
  prepareVideoFile,
  uploadPreparedVideo,
  type PreparedVideo,
} from './videoPreparer';

type FileState = 'pending' | 'uploading' | 'encoding' | 'done' | 'failed';

interface DraftFile {
  key: string;
  name: string;
  file: File;
  kind: 'image' | 'video';
  photoId: string;
  prepared: PreparedUpload | null;
  preparedVideo: PreparedVideo | null;
  state: FileState;
  progress: number;
  error: string | null;
}

interface Draft {
  albumId: string;
  title: string;
  files: DraftFile[];
  skipped: string[];
  published: boolean;
  publishError: string | null;
  /** An auto-save or publish request is in flight. */
  saving: boolean;
  /** The settings the last successful auto-save sent; `null` before it. */
  savedSettings: OptionalSettings | null;
  /** Discard started: late auto-save results for this card are ignored. */
  discarding: boolean;
  /** Folder name the album was created from (its title fallback). */
  folder: string;
  /** The album was the only folder in its drop, so the caption may name it. */
  single: boolean;
  /** Which drop created it; only the latest drop follows the form. */
  dropId: number;
}

export interface OptionalSettings {
  /** Names the album when one folder is dropped. Sent as the title, never as its own field. */
  caption: string;
  cameraName: string;
  /** Native date input value (`YYYY-MM-DD`), or ''. */
  dateIso: string;
  /** Native time input value (`HH:MM`), or ''. */
  time24: string;
  locationLabel: string;
  youtubeUrl: string;
  artist: string;
  song: string;
  videoId: string | null;
  durationSec: number | null;
}

const EMPTY_SETTINGS: OptionalSettings = {
  caption: '',
  cameraName: '',
  dateIso: '',
  time24: '',
  locationLabel: '',
  youtubeUrl: '',
  artist: '',
  song: '',
  videoId: null,
  durationSec: null,
};

const MAX_ATTEMPTS = 2;

/** How long the form must stay still before an edit is saved to the draft. */
export const LIVE_SYNC_MS = 500;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Upload failed';
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

async function createAlbum(title: string, expectedCount: number): Promise<string | null> {
  try {
    const response = await fetch(withBase('/api/admin/albums'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, expectedCount, gridColumns: 4 }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { id?: string };
    return payload.id ?? null;
  } catch {
    return null;
  }
}

function uploadPhoto(
  albumId: string,
  draftFile: DraftFile,
  prepared: PreparedUpload,
  sortOrder: number,
  onProgress: (progress: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', withBase(`/api/admin/albums/${encodeURIComponent(albumId)}/photos`));
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };

    const handleAbort = () => {
      xhr.abort();
    };
    signal.addEventListener('abort', handleAbort, { once: true });
    const stopListening = () => signal.removeEventListener('abort', handleAbort);

    xhr.onload = () => {
      stopListening();
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      reject(new UploadHttpError(xhr.status, formatUploadHttpError(xhr.status, xhr.responseText)));
    };
    xhr.onerror = () => {
      stopListening();
      reject(new Error('network_error'));
    };
    xhr.ontimeout = () => {
      stopListening();
      reject(new Error('timeout'));
    };
    xhr.onabort = () => {
      stopListening();
      reject(abortError());
    };

    const form = new FormData();
    form.append('file', prepared.blob, prepared.filename);
    form.append('photoId', draftFile.photoId);
    if (prepared.thumbHash) form.append('thumbHash', prepared.thumbHash);
    if (prepared.dominantColor) form.append('dominantColor', prepared.dominantColor);
    form.append('sortOrder', String(sortOrder));
    xhr.send(form);
  });
}

export interface AlbumPatchOptions {
  /** Send `status: 'published'`. The auto-save never does. */
  publish: boolean;
  /** Settings the last auto-save sent; only differing fields are sent. `null` sends all. */
  since: OptionalSettings | null;
  /** Title the last auto-save sent; `null` always sends the title. */
  titleSince: string | null;
}

/**
 * Body for `PATCH /api/admin/albums/[id]`. Albums are created as drafts, so the
 * auto-save omits `status`; Publish adds it and, after an auto-save, carries
 * only the fields the Upload form changed since (an Exhibitions edit made in
 * between must not be overwritten by stale form values).
 */
export function buildAlbumPatchBody(
  title: string,
  settings: OptionalSettings,
  { publish, since, titleSince }: AlbumPatchOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (titleSince === null || title !== titleSince) body.title = title;
  if (publish) body.status = 'published';

  const fields: Array<[string, unknown, unknown]> = [
    ['cameraName', settings.cameraName, since?.cameraName],
    [
      'dateLabel',
      formatCombinedDateLabel(settings.dateIso, settings.time24),
      since ? formatCombinedDateLabel(since.dateIso, since.time24) : undefined,
    ],
    ['locationLabel', settings.locationLabel, since?.locationLabel],
    ['soundtrackArtist', settings.artist, since?.artist],
    ['soundtrackTitle', settings.song, since?.song],
    ['soundtrackDurationSec', settings.durationSec, since?.durationSec],
  ];
  for (const [key, value, previous] of fields) {
    if (since === null || value !== previous) body[key] = value;
  }

  if (settings.videoId) {
    if (since === null || settings.videoId !== since.videoId) body.youtubeVideoId = settings.videoId;
  } else if (since?.videoId) {
    // The soundtrack was removed since the last save: null clears it server-side.
    body.youtubeVideoId = null;
  }
  return body;
}

/**
 * Album title for one dropped group. The Upload form is shared by every album in
 * a drop, so the caption names the album only when a single folder is dropped;
 * several folders keep their folder names. Empty falls back to the folder name,
 * then `Untitled Album`.
 */
export function resolveAlbumTitle(caption: string, folder: string, groupCount: number): string {
  const trimmed = caption.trim();
  if (groupCount === 1 && trimmed) return trimmed;
  return folder || 'Untitled Album';
}

/** Status text on an Upload card. Precedence matters: a failure beats a stale "saved". */
export function getDraftStatusLabel(params: {
  published: boolean;
  saving: boolean;
  failed: number;
  savedAsDraft: boolean;
  allDone: boolean;
  done: number;
  total: number;
}): string {
  if (params.published) return 'Published';
  if (params.saving) return 'Saving…';
  if (params.failed > 0) return `${params.failed} failed`;
  if (params.savedAsDraft) return 'Saved as draft';
  if (params.allDone) return 'Ready to publish';
  return `${params.done}/${params.total}`;
}

async function patchAlbum(
  albumId: string,
  body: Record<string, unknown>,
  verb: 'Publish' | 'Draft save',
): Promise<void> {
  const response = await fetch(withBase(`/api/admin/albums/${encodeURIComponent(albumId)}`), {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let message = `${verb} failed (${response.status})`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // Keep the status message.
    }
    throw new Error(message);
  }
}

export interface FolderDropzoneProps {
  /**
   * Refresh the Studio's draft-aware preview wall and album list. Without it
   * (outside the Studio) the public wall is refreshed instead.
   */
  onWallChanged?: () => void | Promise<void>;
}

export default function FolderDropzone({ onWallChanged }: FolderDropzoneProps = {}) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const draftsRef = useRef<Draft[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [settings, setSettings] = useState<OptionalSettings>(EMPTY_SETTINGS);
  const settingsRef = useRef<OptionalSettings>(EMPTY_SETTINGS);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortControllersRef = useRef(new Map<string, AbortController>());
  const dropCounterRef = useRef(0);
  const liveEditsRef = useRef<{ titles: () => void; sync: () => Promise<void> }>({
    titles: () => {},
    sync: async () => {},
  });
  const durationHostRef = useRef<HTMLDivElement>(null);
  const durationPlayerRef = useRef<{ destroy: () => void } | null>(null);
  const refreshWall = useWallStore((state) => state.refreshWall);

  /** Best-effort: a failed preview refresh never surfaces as a card error. */
  const notifyWallChanged = async () => {
    try {
      if (onWallChanged) await onWallChanged();
      else await refreshWall();
    } catch {
      // The next manual refresh picks the change up.
    }
  };

  useEffect(() => {
    const input = fileInputRef.current;
    if (input) {
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
  }, []);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Keep the latest handlers reachable from the timers below without making the
  // settings effect depend on closures that change every render.
  useEffect(() => {
    liveEditsRef.current = { titles: applyLiveTitles, sync: runLiveSync };
  });

  // The form follows the current albums: the card title right away while files
  // upload, and a debounced PATCH once an album has been saved. Both run from
  // timer callbacks, never as state updates in the effect body.
  useEffect(() => {
    const titles = window.setTimeout(() => liveEditsRef.current.titles(), 0);
    const sync = window.setTimeout(() => {
      void liveEditsRef.current.sync();
    }, LIVE_SYNC_MS);
    return () => {
      window.clearTimeout(titles);
      window.clearTimeout(sync);
    };
  }, [settings]);

  useEffect(() => {
    return () => {
      try {
        durationPlayerRef.current?.destroy();
      } catch {
        // Ignore teardown errors.
      }
    };
  }, []);

  const commitDrafts = (next: Draft[]) => {
    draftsRef.current = next;
    setDrafts(next);
  };

  const updateDraft = (albumId: string, updater: (draft: Draft) => Draft) => {
    commitDrafts(
      draftsRef.current.map((draft) => (draft.albumId === albumId ? updater(draft) : draft)),
    );
  };

  const updateFile = (
    albumId: string,
    fileKey: string,
    updater: (file: DraftFile) => DraftFile,
  ) => {
    updateDraft(albumId, (draft) => ({
      ...draft,
      files: draft.files.map((file) => (file.key === fileKey ? updater(file) : file)),
    }));
  };

  const uploadDraftFiles = async (albumId: string) => {
    const draft = draftsRef.current.find((candidate) => candidate.albumId === albumId);
    if (!draft) return;

    // A fresh controller per run also covers manual "Retry failed" clicks.
    const controller = new AbortController();
    abortControllersRef.current.set(albumId, controller);
    const { signal } = controller;
    const fileCount = draft.files.length;

    for (let index = 0; index < fileCount; index += 1) {
      if (signal.aborted) return;
      const current = draftsRef.current
        .find((candidate) => candidate.albumId === albumId)
        ?.files[index];
      if (!current || current.state === 'done') continue;

      updateFile(albumId, current.key, (file) => ({
        ...file,
        state: 'uploading',
        progress: 0,
        error: null,
      }));

      if (current.kind === 'video') {
        let preparedVideo = current.preparedVideo;
        try {
          if (!preparedVideo) {
            preparedVideo = await prepareVideoFile(current.file, { signal });
            updateFile(albumId, current.key, (file) => ({ ...file, preparedVideo }));
          }
        } catch (error) {
          if (signal.aborted) return;
          updateFile(albumId, current.key, (file) => ({
            ...file,
            state: 'failed',
            error: errorMessage(error),
          }));
          continue;
        }
        if (signal.aborted) return;

        let uploadResult: Awaited<ReturnType<typeof uploadPreparedVideo>> | null = null;
        let lastVideoError: unknown = null;
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
          if (signal.aborted) return;
          try {
            uploadResult = await uploadPreparedVideo({
              albumId,
              photoId: current.photoId,
              file: current.file,
              prepared: preparedVideo,
              sortOrder: index,
              onProgress: (progress) => {
                updateFile(albumId, current.key, (file) => ({ ...file, progress }));
              },
              signal,
            });
            lastVideoError = null;
            break;
          } catch (error) {
            if (signal.aborted) return;
            lastVideoError = error;
            if (!isRetryableUploadError(error)) break;
          }
        }
        if (signal.aborted) return;

        if (lastVideoError || !uploadResult) {
          updateFile(albumId, current.key, (file) => ({
            ...file,
            state: 'failed',
            error: lastVideoError ? errorMessage(lastVideoError) : 'Video upload failed',
          }));
          continue;
        }

        if (uploadResult.needsEncodingPoll) {
          updateFile(albumId, current.key, (file) => ({
            ...file,
            state: 'encoding',
            progress: 1,
            error: null,
          }));
          void pollVideoUntilReady(uploadResult.photo.id, {
            signal,
            onUpdate: (updated) => {
              if (updated.videoStatus === 'ready') {
                updateFile(albumId, current.key, (file) => ({
                  ...file,
                  state: 'done',
                  progress: 1,
                  error: null,
                }));
                void notifyWallChanged();
              } else if (updated.videoStatus === 'failed') {
                updateFile(albumId, current.key, (file) => ({
                  ...file,
                  state: 'failed',
                  error: 'Video encoding failed.',
                }));
              }
            },
          });
        } else {
          updateFile(albumId, current.key, (file) => ({
            ...file,
            state: 'done',
            progress: 1,
            error: null,
          }));
        }
        continue;
      }

      let prepared: PreparedUpload;
      try {
        prepared = await ensurePrepared(
          current,
          (file) => prepareUploadFile(file, { signal }),
          (next) => updateFile(albumId, current.key, (file) => ({ ...file, prepared: next })),
        );
      } catch (error) {
        // Discard cancels in-flight preparation: never mark a cancelled file
        // (or the remaining ones) as failed.
        if (signal.aborted) return;
        updateFile(albumId, current.key, (file) => ({
          ...file,
          state: 'failed',
          error: errorMessage(error),
        }));
        continue;
      }
      if (signal.aborted) return;

      let lastError: unknown = null;

      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        if (signal.aborted) return;
        try {
          await uploadPhoto(
            albumId,
            current,
            prepared,
            index,
            (progress) => {
              updateFile(albumId, current.key, (file) => ({ ...file, progress }));
            },
            signal,
          );
          lastError = null;
          break;
        } catch (error) {
          if (signal.aborted) return;
          lastError = error;
          // Deterministic 4xx rejections must not re-send a multi-MB body.
          if (!isRetryableUploadError(error)) break;
        }
      }
      if (signal.aborted) return;

      updateFile(albumId, current.key, (file) => ({
        ...file,
        state: lastError ? 'failed' : 'done',
        progress: lastError ? file.progress : 1,
        error: lastError ? errorMessage(lastError) : null,
      }));
    }

    // Finished without cancellation: drop the controller, never abort it.
    if (abortControllersRef.current.get(albumId) === controller) {
      abortControllersRef.current.delete(albumId);
    }

    // Every file is up: persist the optional metadata once. Partial runs skip the
    // save but still refresh, because the draft already exists server-side.
    const finished = draftsRef.current.find((candidate) => candidate.albumId === albumId);
    if (
      finished &&
      !finished.published &&
      !finished.discarding &&
      !finished.saving &&
      finished.savedSettings === null &&
      finished.files.length > 0 &&
      finished.files.every((file) => file.state === 'done')
    ) {
      await saveDraftMetadata(albumId);
      // Anything typed while that first save was in flight goes out next.
      await syncDraftEdits(albumId);
    }
    await notifyWallChanged();
  };

  /** In the latest drop and neither published nor being discarded. */
  const isCurrent = (draft: Draft) =>
    !draft.published && !draft.discarding && draft.dropId === dropCounterRef.current;

  /** The title the form implies: the caption for a current album dropped alone. */
  const liveTitle = (draft: Draft, snapshot: OptionalSettings) =>
    isCurrent(draft) && draft.single
      ? resolveAlbumTitle(snapshot.caption, draft.folder, 1)
      : draft.title;

  const applyLiveTitles = () => {
    for (const draft of draftsRef.current) {
      if (!isCurrent(draft) || !draft.single || draft.savedSettings !== null) continue;
      const title = liveTitle(draft, settingsRef.current);
      if (title !== draft.title) updateDraft(draft.albumId, (card) => ({ ...card, title }));
    }
  };

  /**
   * Save form edits to an already-saved current album. Loops while edits keep
   * arriving during the request, so a change made mid-save is never lost.
   * Resolves true when at least one PATCH went out.
   */
  const syncDraftEdits = async (albumId: string): Promise<boolean> => {
    let sent = false;
    for (let pass = 0; pass < 5; pass += 1) {
      const draft = draftsRef.current.find((candidate) => candidate.albumId === albumId);
      if (!draft || !isCurrent(draft) || draft.saving || draft.savedSettings === null) break;

      const snapshot: OptionalSettings = { ...settingsRef.current };
      const title = liveTitle(draft, snapshot);
      const body = buildAlbumPatchBody(title, snapshot, {
        publish: false,
        since: draft.savedSettings,
        titleSince: draft.title,
      });
      if (Object.keys(body).length === 0) break;

      updateDraft(albumId, (card) => ({ ...card, saving: true, publishError: null }));
      try {
        await patchAlbum(albumId, body, 'Draft save');
      } catch (error) {
        const current = draftsRef.current.find((candidate) => candidate.albumId === albumId);
        if (current && !current.discarding) {
          updateDraft(albumId, (card) => ({ ...card, saving: false, publishError: errorMessage(error) }));
        }
        break;
      }
      const current = draftsRef.current.find((candidate) => candidate.albumId === albumId);
      if (!current || current.discarding) break;
      updateDraft(albumId, (card) => ({ ...card, saving: false, savedSettings: snapshot, title }));
      sent = true;
    }
    return sent;
  };

  const runLiveSync = async () => {
    const ids = draftsRef.current
      .filter((draft) => isCurrent(draft) && draft.savedSettings !== null)
      .map((draft) => draft.albumId);
    let anySent = false;
    for (const id of ids) {
      if (await syncDraftEdits(id)) anySent = true;
    }
    if (anySent) await notifyWallChanged();
  };

  const saveDraftMetadata = async (albumId: string) => {
    const draft = draftsRef.current.find((candidate) => candidate.albumId === albumId);
    if (!draft || draft.published || draft.discarding || draft.saving) return;

    const snapshot: OptionalSettings = { ...settingsRef.current };
    const title = liveTitle(draft, snapshot);
    updateDraft(albumId, (current) => ({ ...current, saving: true, publishError: null }));
    try {
      await patchAlbum(
        albumId,
        buildAlbumPatchBody(title, snapshot, { publish: false, since: null, titleSince: null }),
        'Draft save',
      );
      // A Discard that landed meanwhile owns this card now.
      const current = draftsRef.current.find((candidate) => candidate.albumId === albumId);
      if (!current || current.discarding) return;
      updateDraft(albumId, (card) => ({ ...card, saving: false, savedSettings: snapshot, title }));
      setNotice(`Saved ${title} as draft`);
    } catch (error) {
      const current = draftsRef.current.find((candidate) => candidate.albumId === albumId);
      if (!current || current.discarding) return;
      updateDraft(albumId, (card) => ({
        ...card,
        saving: false,
        publishError: errorMessage(error),
      }));
    }
  };

  const publishDraft = async (albumId: string) => {
    const draft = draftsRef.current.find((candidate) => candidate.albumId === albumId);
    // The guard reads the synchronously updated ref, not render state: a fast
    // click between "all done" and "saving" rendering must still be a no-op.
    if (!draft || draft.saving || draft.published || draft.discarding) return;
    const allUploaded = draft.files.every(
      (file) => file.state === 'done' || file.state === 'encoding',
    );
    if (!allUploaded) return;

    const title = liveTitle(draft, settingsRef.current);
    updateDraft(albumId, (current) => ({ ...current, saving: true, publishError: null }));
    try {
      await patchAlbum(
        albumId,
        buildAlbumPatchBody(title, settingsRef.current, {
          publish: true,
          since: draft.savedSettings,
          titleSince: draft.savedSettings ? draft.title : null,
        }),
        'Publish',
      );
      const current = draftsRef.current.find((candidate) => candidate.albumId === albumId);
      if (!current || current.discarding) return;
      updateDraft(albumId, (card) => ({
        ...card,
        saving: false,
        published: true,
        publishError: null,
        title,
      }));
      setNotice(`Published ${title}`);
      await notifyWallChanged();
    } catch (error) {
      const current = draftsRef.current.find((candidate) => candidate.albumId === albumId);
      if (!current || current.discarding) return;
      updateDraft(albumId, (card) => ({
        ...card,
        saving: false,
        publishError: errorMessage(error),
      }));
    }
  };

  const discardDraft = async (albumId: string) => {
    updateDraft(albumId, (current) => ({ ...current, discarding: true }));
    // Stop preparation between steps and abort any in-flight XHR before the
    // DELETE tombstones the album.
    const controller = abortControllersRef.current.get(albumId);
    abortControllersRef.current.delete(albumId);
    controller?.abort();
    try {
      await fetch(withBase(`/api/admin/albums/${encodeURIComponent(albumId)}`), {
        method: 'DELETE',
        credentials: 'same-origin',
      });
    } catch {
      // The tombstone sweep will retry storage deletes.
    }
    commitDrafts(draftsRef.current.filter((draft) => draft.albumId !== albumId));
    await notifyWallChanged();
  };

  const beginUpload = async (groups: FolderContents[]) => {
    if (groups.length === 0) {
      setNotice('No photos found in that drop.');
      return;
    }
    setBusy(true);
    setNotice(null);

    // Taken when the first album of this drop exists, so a drop that creates
    // nothing doesn't detach the albums that are still current.
    let dropId = 0;
    try {
      for (const group of groups) {
        // Order the original files before the cap, so an oversized folder keeps
        // its earliest photos instead of whichever ones the browser listed first.
        const ordered = await orderByCaptureTime(group.files, readCaptureBytes);
        const { accepted, overflow } = splitAlbumCap(ordered, MAX_PHOTOS_PER_ALBUM);
        if (accepted.length === 0) {
          setNotice(
            group.skipped.length > 0
              ? `${group.skipped.length} non-image file${group.skipped.length === 1 ? '' : 's'} skipped.`
              : 'No photos found in that drop.',
          );
          continue;
        }

        const title = resolveAlbumTitle(settingsRef.current.caption, group.folder, groups.length);
        const albumId = await createAlbum(title, accepted.length);
        if (!albumId) {
          setNotice('Could not create the album draft. Are you still signed in?');
          continue;
        }

        if (dropId === 0) {
          dropCounterRef.current += 1;
          dropId = dropCounterRef.current;
        }
        const draft: Draft = {
          albumId,
          title,
          files: accepted.map((file, index) => ({
            key: `${albumId}-${index}`,
            name: file.name,
            file,
            kind: isSupportedVideoFileName(file.name) ? 'video' : 'image',
            photoId: uuidv7(),
            prepared: null,
            preparedVideo: null,
            state: 'pending',
            progress: 0,
            error: null,
          })),
          skipped: group.skipped,
          published: false,
          publishError: null,
          saving: false,
          savedSettings: null,
          discarding: false,
          folder: group.folder,
          single: groups.length === 1,
          dropId,
        };
        commitDrafts([...draftsRef.current, draft]);

        const notices: string[] = [];
        if (overflow > 0) {
          notices.push(
            `${overflow} photo${overflow === 1 ? '' : 's'} over the ${MAX_PHOTOS_PER_ALBUM}-photo cap skipped.`,
          );
        }
        if (group.skipped.length > 0) {
          notices.push(
            `${group.skipped.length} unsupported file${
              group.skipped.length === 1 ? '' : 's'
            } skipped while reading ${title}.`,
          );
        }
        if (notices.length > 0) setNotice(notices.join(' '));

        await uploadDraftFiles(albumId);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    // Snapshot entries and files synchronously: both the DataTransfer and
    // `webkitGetAsEntry()` become invalid after the event handler returns.
    const items = Array.from(event.dataTransfer.items).map<DataTransferItemLike>((item) => {
      const entry = item.webkitGetAsEntry?.() ?? null;
      const file = item.getAsFile?.() ?? null;
      return {
        kind: item.kind,
        webkitGetAsEntry: () => entry,
        getAsFile: () => file,
      };
    });
    const groups = await readDroppedFolders(items);
    await beginUpload(groups);
  };

  const handleFileInput = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;
    const accepted = files.filter(
      (file) =>
        isImageFileName(file.name) ||
        isSupportedVideoFileName(file.name) ||
        file.type === 'image/jpeg' ||
        file.type === 'image/png' ||
        file.type === 'image/webp' ||
        file.type === 'video/mp4' ||
        file.type === 'video/quicktime' ||
        file.type === 'video/webm',
    );
    const skipped = files.filter((file) => !accepted.includes(file)).map((file) => file.name);
    await beginUpload([{ folder: '', files: accepted, skipped }]);
  };

  const inspectYoutube = async () => {
    if (!settings.youtubeUrl.trim()) return;
    try {
      const response = await fetch(withBase('/api/admin/youtube/inspect'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: settings.youtubeUrl.trim() }),
      });
      if (!response.ok) {
        setNotice('Could not read that YouTube URL.');
        return;
      }
      const payload = (await response.json()) as {
        videoId: string;
        artistGuess: string | null;
        titleGuess: string | null;
      };
      setSettings((previous) => ({
        ...previous,
        videoId: payload.videoId,
        artist: payload.artistGuess ?? previous.artist,
        song: payload.titleGuess ?? previous.song,
        durationSec: null,
      }));
      void captureDuration(payload.videoId);
    } catch {
      setNotice('Could not read that YouTube URL.');
    }
  };

  const captureDuration = async (videoId: string) => {
    const api = await loadYouTubeIframeApi();
    if (!api || !durationHostRef.current) return;
    try {
      durationPlayerRef.current?.destroy();
    } catch {
      // Ignore stale players.
    }
    try {
      const player = new api.Player(durationHostRef.current, {
        videoId,
        width: 1,
        height: 1,
        playerVars: { autoplay: 0, controls: 0, playsinline: 1 },
        events: {
          onReady: (event) => {
            window.setTimeout(() => {
              try {
                const duration = event.target.getDuration();
                if (Number.isFinite(duration) && duration > 0) {
                  setSettings((previous) => ({
                    ...previous,
                    durationSec: Math.round(duration),
                  }));
                }
              } catch {
                // Duration capture is best-effort.
              }
              try {
                event.target.destroy();
              } catch {
                // Ignore teardown errors.
              }
            }, 1400);
          },
        },
      });
      durationPlayerRef.current = player;
    } catch {
      // Best-effort: leave the duration empty.
    }
  };

  const retryDraft = async (albumId: string) => {
    setBusy(true);
    try {
      await uploadDraftFiles(albumId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-section">
      <div
        className={`folder-dropzone${dragging ? ' dragging' : ''}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          void handleDrop(event);
        }}
        role="button"
        tabIndex={0}
        onClick={() => fileInputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') fileInputRef.current?.click();
        }}
      >
        <span className="folder-dropzone-title">Drop an album folder</span>
        <span className="folder-dropzone-sub">
          Recursive read — JPG, PNG, WebP, MP4, MOV and WebM.
        </span>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="sr-only"
          onChange={(event) => {
            void handleFileInput(event);
          }}
        />
      </div>

      {busy ? <p className="admin-note">Uploading…</p> : null}
      {notice ? <p className="admin-note">{notice}</p> : null}

      <label className="admin-field" htmlFor="upload-caption">
        <span>Caption (optional)</span>
        <input
          id="upload-caption"
          type="text"
          value={settings.caption}
          onChange={(event) =>
            setSettings((previous) => ({ ...previous, caption: event.target.value }))
          }
          placeholder="Defaults to the folder name"
        />
      </label>
      <p className="admin-note">
        Names the album when you drop a single folder; several folders keep their folder names.
      </p>

      <div className="admin-field-grid">
        <label className="admin-field" htmlFor="upload-date">
          <span>Date (optional)</span>
          <input
            id="upload-date"
            type="date"
            value={settings.dateIso}
            onChange={(event) =>
              setSettings((previous) => ({ ...previous, dateIso: event.target.value }))
            }
          />
        </label>
        <label className="admin-field" htmlFor="upload-time">
          <span>Time (optional)</span>
          <input
            id="upload-time"
            type="time"
            value={settings.time24}
            onChange={(event) =>
              setSettings((previous) => ({ ...previous, time24: event.target.value }))
            }
          />
        </label>
      </div>

      <label className="admin-field" htmlFor="upload-location">
        <span>Geotag / Location (optional)</span>
        <input
          id="upload-location"
          type="text"
          value={settings.locationLabel}
          onChange={(event) =>
            setSettings((previous) => ({ ...previous, locationLabel: event.target.value }))
          }
          placeholder="Shibuya, Tokyo"
        />
      </label>

      <div className="admin-field-grid">
        <label className="admin-field admin-field-wide">
          <span>YouTube soundtrack URL (optional)</span>
          <div className="admin-inline">
            <input
              type="url"
              value={settings.youtubeUrl}
              onChange={(event) =>
                setSettings((previous) => ({ ...previous, youtubeUrl: event.target.value }))
              }
              placeholder="https://www.youtube.com/watch?v=…"
            />
            <button type="button" className="admin-button" onClick={() => void inspectYoutube()}>
              Inspect
            </button>
          </div>
        </label>
        <label className="admin-field">
          <span>Artist</span>
          <input
            type="text"
            value={settings.artist}
            onChange={(event) =>
              setSettings((previous) => ({ ...previous, artist: event.target.value }))
            }
          />
        </label>
        <label className="admin-field">
          <span>Song Title</span>
          <input
            type="text"
            value={settings.song}
            onChange={(event) => setSettings((previous) => ({ ...previous, song: event.target.value }))}
          />
        </label>
      </div>

      <div ref={durationHostRef} className="admin-hidden-player" aria-hidden="true" />

      <div className="admin-draft-list">
        {drafts.map((draft) => {
          const done = draft.files.filter((file) => file.state === 'done').length;
          const encoding = draft.files.filter((file) => file.state === 'encoding').length;
          const failed = draft.files.filter((file) => file.state === 'failed').length;
          const allUploaded = done + encoding === draft.files.length && draft.files.length > 0;
          return (
            <article key={draft.albumId} className="admin-draft">
              <header className="admin-draft-header">
                <strong>{draft.title}</strong>
                <span className="admin-draft-status">
                  {encoding > 0 && allUploaded
                    ? draft.published
                      ? `Published · ${encoding} encoding…`
                      : `Ready (${encoding} encoding…)`
                    : getDraftStatusLabel({
                        published: draft.published,
                        saving: draft.saving,
                        failed,
                        savedAsDraft: draft.savedSettings !== null,
                        allDone: allUploaded,
                        done: done + encoding,
                        total: draft.files.length,
                      })}
                </span>
              </header>
              <div className="admin-progress" aria-hidden="true">
                <span
                  style={{
                    width: `${draft.files.length ? ((done + encoding) / draft.files.length) * 100 : 0}%`,
                  }}
                />
              </div>
              {draft.skipped.length > 0 ? (
                <p className="admin-note">
                  Skipped {draft.skipped.length} unsupported file
                  {draft.skipped.length === 1 ? '' : 's'}.
                </p>
              ) : null}
              {failed > 0 ? (
                <ul className="admin-failed-list">
                  {draft.files
                    .filter((file) => file.state === 'failed')
                    .map((file) => (
                      <li key={file.key}>
                        {file.name} — {file.error ?? 'failed'}
                      </li>
                    ))}
                </ul>
              ) : null}
              {draft.publishError ? <p className="admin-error">{draft.publishError}</p> : null}
              <div className="admin-draft-actions">
                {failed > 0 ? (
                  <button
                    type="button"
                    className="admin-button"
                    disabled={busy}
                    onClick={() => void retryDraft(draft.albumId)}
                  >
                    Retry failed uploads
                  </button>
                ) : null}
                {allUploaded && !draft.published ? (
                  <button
                    type="button"
                    className="admin-button admin-button-primary"
                    disabled={busy || draft.saving}
                    onClick={() => void publishDraft(draft.albumId)}
                  >
                    Publish album
                  </button>
                ) : null}
                {!draft.published ? (
                  <button
                    type="button"
                    className="admin-button"
                    disabled={draft.discarding}
                    onClick={() => void discardDraft(draft.albumId)}
                  >
                    Discard draft
                  </button>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
