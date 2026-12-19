/**
 * Imperative playback coordinator for living video prints.
 *
 * - Preserves `currentTime` across `FramedPrint` ↔ `PrintSharpOverlay` handoffs
 *   (LRU capped at 64 entries) so loops never jump back to 0.0s.
 * - Caps simultaneously playing Album-tier wall videos (`12` fine pointer,
 *   `4` coarse mobile pointer), prioritizing focused/closest prints.
 * - Pauses all background wall videos while Print Focus is active, when the
 *   tab is hidden (`document.visibilityState !== 'visible'`), or when
 *   `prefers-reduced-motion: reduce` matches.
 *
 * Zero React state updates: everything runs imperatively on `<video>` nodes.
 */

export const MAX_WALL_VIDEOS_FINE = 12;
export const MAX_WALL_VIDEOS_COARSE = 4;
const MAX_TIME_CACHE = 64;

const playbackTimes = new Map<string, number>();

export function savePlaybackTime(photoId: string | null | undefined, timeSec: number): void {
  if (!photoId || !Number.isFinite(timeSec) || timeSec < 0) return;
  playbackTimes.delete(photoId);
  playbackTimes.set(photoId, timeSec);
  while (playbackTimes.size > MAX_TIME_CACHE) {
    const oldest = playbackTimes.keys().next().value;
    if (oldest === undefined) break;
    playbackTimes.delete(oldest);
  }
}

export function consumePlaybackTime(photoId: string | null | undefined): number | null {
  if (!photoId) return null;
  const time = playbackTimes.get(photoId);
  if (time === undefined) return null;
  // Refresh LRU recency.
  playbackTimes.delete(photoId);
  playbackTimes.set(photoId, time);
  return time;
}

export function clearPlaybackTimes(): void {
  playbackTimes.clear();
}

export interface WallVideoEntryOptions {
  visible: boolean;
  /** Lower number = higher playback priority (e.g. distance from viewport center). */
  priority: number;
}

interface WallVideoEntry {
  id: string;
  video: HTMLVideoElement;
  visible: boolean;
  priority: number;
}

export interface VideoPlaybackRegistryDeps {
  isCoarsePointer: () => boolean;
  isReducedMotion: () => boolean;
  isDocumentVisible: () => boolean;
}

export interface VideoPlaybackRegistry {
  register(id: string, video: HTMLVideoElement, options: WallVideoEntryOptions): void;
  update(id: string, options: Partial<WallVideoEntryOptions>): void;
  unregister(id: string): void;
  setPrintFocusActive(active: boolean): void;
  reconcile(): void;
  dispose(): void;
}

function defaultIsCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

function defaultIsReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function defaultIsDocumentVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'visible';
}

function safePlay(video: HTMLVideoElement): void {
  if (!video.paused) return;
  try {
    const promise = video.play?.();
    if (promise && typeof promise.catch === 'function') promise.catch(() => undefined);
  } catch {
    // Autoplay policies or detached nodes must never crash the wall.
  }
}

function safePause(video: HTMLVideoElement): void {
  if (video.paused) return;
  try {
    video.pause?.();
  } catch {
    // Ignore detached media node teardown errors.
  }
}

export function createVideoPlaybackRegistry(
  overrides: Partial<VideoPlaybackRegistryDeps> = {},
): VideoPlaybackRegistry {
  const deps: VideoPlaybackRegistryDeps = {
    isCoarsePointer: overrides.isCoarsePointer ?? defaultIsCoarsePointer,
    isReducedMotion: overrides.isReducedMotion ?? defaultIsReducedMotion,
    isDocumentVisible: overrides.isDocumentVisible ?? defaultIsDocumentVisible,
  };

  const entries = new Map<string, WallVideoEntry>();
  let printFocusActive = false;

  const reconcile = () => {
    const canPlay =
      !printFocusActive && deps.isDocumentVisible() && !deps.isReducedMotion();
    if (!canPlay) {
      for (const entry of entries.values()) safePause(entry.video);
      return;
    }

    const budget = deps.isCoarsePointer() ? MAX_WALL_VIDEOS_COARSE : MAX_WALL_VIDEOS_FINE;
    const eligible = [...entries.values()]
      .filter((entry) => entry.visible)
      .sort((a, b) => a.priority - b.priority);

    const allowed = new Set<string>();
    for (let i = 0; i < eligible.length && i < budget; i += 1) {
      allowed.add(eligible[i].id);
    }

    for (const entry of entries.values()) {
      if (allowed.has(entry.id)) safePlay(entry.video);
      else safePause(entry.video);
    }
  };

  return {
    register(id, video, options) {
      entries.set(id, { id, video, visible: options.visible, priority: options.priority });
      reconcile();
    },
    update(id, options) {
      const existing = entries.get(id);
      if (!existing) return;
      if (options.visible !== undefined) existing.visible = options.visible;
      if (options.priority !== undefined) existing.priority = options.priority;
      reconcile();
    },
    unregister(id) {
      const existing = entries.get(id);
      if (!existing) return;
      savePlaybackTime(id, existing.video.currentTime);
      safePause(existing.video);
      entries.delete(id);
      reconcile();
    },
    setPrintFocusActive(active) {
      if (printFocusActive === active) return;
      printFocusActive = active;
      reconcile();
    },
    reconcile,
    dispose() {
      for (const entry of entries.values()) safePause(entry.video);
      entries.clear();
    },
  };
}

let sharedRegistry: VideoPlaybackRegistry | null = null;
let listenersAttached = false;

export function getVideoPlaybackRegistry(): VideoPlaybackRegistry {
  if (!sharedRegistry) {
    sharedRegistry = createVideoPlaybackRegistry();
  }
  if (!listenersAttached && typeof document !== 'undefined' && typeof window !== 'undefined') {
    listenersAttached = true;
    document.addEventListener('visibilitychange', () => sharedRegistry?.reconcile());
    const reducedQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    reducedQuery?.addEventListener?.('change', () => sharedRegistry?.reconcile());
  }
  return sharedRegistry;
}
