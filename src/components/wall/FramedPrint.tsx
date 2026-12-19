'use client';

/**
 * Recessed archival print frame.
 *
 * Owns the local pointer hover tilt and `.photo-sheen` glare on its own
 * `<button>`, plus the `.photo-cell` grid slot. Camera ownership, tier
 * resolution and drag suppression stay in `GalleryCanvas`; `wasDragged()`
 * keeps a completed pan from firing the click.
 *
 * On coarse-pointer devices `useGyroTilt` feeds only the focused Print Focus
 * print the same normalized `(nx, ny)` space the mouse uses, imperatively (no
 * React state per sensor tick): the frame tilts and lifts, its cast shadow
 * shifts, and its sheen sweeps. Album View never subscribes — coarse-pointer
 * Album View sheen is CSS-off. `PrintSharpOverlay` mirrors the focused frame's
 * computed transform and sheen every rAF, so it needs no changes here.
 */

import { useCallback, useEffect, useRef } from 'react';

import type { WallPhoto } from '@/lib/layout/types';
import { useWallStore } from '@/store/useWallStore';

import type { TiltVector } from './gyroTilt';
import { prefetchPrintImage } from './printImagePrefetch';
import type { GyroPermissionRequester, GyroSubscribe } from './useGyroTilt';
import {
  consumePlaybackTime,
  getVideoPlaybackRegistry,
  savePlaybackTime,
} from './videoPlaybackRegistry';
import { PRINT_FOCUS_LOD_WIDTH, type ZoomTier } from './zoomTier';

export interface FramedPrintProps {
  albumId: string;
  albumTitle: string;
  photo: WallPhoto;
  index: number;
  /** Frame box in island-local CSS pixels. */
  frameSize: { width: number; height: number };
  lodUrl: (photo: WallPhoto, longestEdge: number) => string;
  /** Optional progressive video URL builder for ready living video prints. */
  videoUrl?: (photo: WallPhoto, tier: 'album' | 'print') => string | null;
  lodWidth: number;
  tier: ZoomTier;
  scale: number;
  focused: boolean;
  albumFocused?: boolean;
  /** Per-print `--lit*` custom properties from `playgroundLighting`. */
  lightingVars?: Record<string, string>;
  onSelectAlbum: (albumId: string) => void;
  onSelectPhoto: (albumId: string, photoId: string) => void;
  wasDragged: () => boolean;
  /** Imperative smoothed gyro tilt feed; omitted on desktop-only renders. */
  gyroSubscribe?: GyroSubscribe;
  /** iOS 13+ motion permission prompt, fired from the Print Focus tap. */
  requestGyroPermission?: GyroPermissionRequester;
}

function isCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

export default function FramedPrint({
  albumId,
  albumTitle,
  photo,
  index,
  frameSize,
  lodUrl,
  videoUrl,
  lodWidth,
  tier,
  scale,
  focused,
  albumFocused = false,
  lightingVars,
  onSelectAlbum,
  onSelectPhoto,
  wasDragged,
  gyroSubscribe,
  requestGyroPermission,
}: FramedPrintProps) {
  const frameRef = useRef<HTMLButtonElement>(null);
  // Stable store action: reading it never re-renders the print.
  const toggleGlare = useWallStore((store) => store.toggleGlare);
  const videoRef = useRef<HTMLVideoElement>(null);
  const albumVideoSrc =
    photo.mediaType === 'video' && tier === 'album' && !focused
      ? (videoUrl?.(photo, 'album') ?? null)
      : null;

  useEffect(() => {
    const video = videoRef.current;
    const frame = frameRef.current;
    if (!albumVideoSrc || !video || !frame) return undefined;

    const registry = getVideoPlaybackRegistry();
    const computePriority = () => {
      const rect = frame.getBoundingClientRect();
      const cx = rect.left + rect.width / 2 - window.innerWidth / 2;
      const cy = rect.top + rect.height / 2 - window.innerHeight / 2;
      const dist = Math.hypot(cx, cy);
      return albumFocused ? dist * 0.25 : dist + 1000;
    };

    const onLoadedMetadata = () => {
      const saved = consumePlaybackTime(photo.id);
      if (saved !== null && Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = saved % video.duration;
      }
    };
    const onLoadedData = () => {
      video.classList.add('is-ready');
      registry.reconcile();
    };

    if (video.readyState >= 2) video.classList.add('is-ready');
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('loadeddata', onLoadedData);

    registry.register(photo.id, video, { visible: true, priority: computePriority() });

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          registry.update(photo.id, {
            visible: entry.isIntersecting,
            priority: computePriority(),
          });
        },
        { rootMargin: '120px' },
      );
      observer.observe(frame);
    }

    return () => {
      observer?.disconnect();
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('loadeddata', onLoadedData);
      savePlaybackTime(photo.id, video.currentTime);
      video.classList.remove('is-ready');
      registry.unregister(photo.id);
    };
  }, [albumVideoSrc, albumFocused, photo.id]);

  /** Undo every gyro-written inline style so CSS and the mouse path own them again. */
  const resetGyroStyles = useCallback(() => {
    const frameElement = frameRef.current;
    if (!frameElement) return;
    frameElement.style.transform = '';
    frameElement.style.removeProperty('--tilt-sx');
    frameElement.style.removeProperty('--tilt-sy');
    const sheen = frameElement.querySelector<HTMLElement>('.photo-sheen');
    if (sheen) {
      sheen.style.transform = '';
      sheen.style.opacity = '';
    }
  }, []);

  useEffect(() => {
    if (!gyroSubscribe) return undefined;
    // Only Print Focus subscribes on coarse pointers. Album View sheen is
    // CSS-off, so a per-print sensor subscription there would be pure churn.
    if (tier !== 'print' || !focused) return undefined;

    // Cache the sheen node once per subscription: the callback runs at the
    // sensor rate (60–120Hz across many mounted prints), so a per-tick
    // `querySelector` would be pure DOM churn. `resetGyroStyles` still
    // re-queries on cleanup.
    const sheen = frameRef.current?.querySelector<HTMLElement>('.photo-sheen') ?? null;

    // Last strings written by this subscription. A resting phone still emits
    // micro-tilts, and re-assigning an identical inline style forces a style
    // recalc, so every write is compared against the previous formatted value.
    let lastFrameTransform: string | null = null;
    let lastTiltSx: string | null = null;
    let lastTiltSy: string | null = null;
    let lastSheenTransform: string | null = null;
    let lastSheenOpacity: string | null = null;

    const unsubscribe = gyroSubscribe((tilt: TiltVector) => {
      const frameElement = frameRef.current;
      if (!frameElement) return;
      const { nx, ny } = tilt;

      // ±4° at ±0.5, same curve as the mouse hover path in Print Focus.
      const rotY = nx * 8;
      const rotX = -ny * 8;
      const frameTransform = `translateZ(58px) rotateY(${rotY.toFixed(2)}deg) rotateX(${rotX.toFixed(2)}deg)`;
      if (frameTransform !== lastFrameTransform) {
        frameElement.style.transform = frameTransform;
        lastFrameTransform = frameTransform;
      }
      const tiltSx = `${(-rotY * 2.4).toFixed(2)}px`;
      if (tiltSx !== lastTiltSx) {
        frameElement.style.setProperty('--tilt-sx', tiltSx);
        lastTiltSx = tiltSx;
      }
      const tiltSy = `${(rotX * 2.4).toFixed(2)}px`;
      if (tiltSy !== lastTiltSy) {
        frameElement.style.setProperty('--tilt-sy', tiltSy);
        lastTiltSy = tiltSy;
      }
      if (sheen) {
        const sheenTransform = `translate3d(${(-nx * 38).toFixed(1)}%, ${(-ny * 38).toFixed(1)}%, 0)`;
        if (sheenTransform !== lastSheenTransform) {
          sheen.style.transform = sheenTransform;
          lastSheenTransform = sheenTransform;
        }
        if (lastSheenOpacity !== '0.92') {
          sheen.style.opacity = '0.92';
          lastSheenOpacity = '0.92';
        }
      }
    });

    return () => {
      unsubscribe();
      resetGyroStyles();
      lastFrameTransform = null;
      lastTiltSx = null;
      lastTiltSy = null;
      lastSheenTransform = null;
      lastSheenOpacity = null;
    };
  }, [gyroSubscribe, tier, focused, resetGyroStyles]);

  return (
    <div className={`photo-cell${focused ? ' is-focused-cell' : ''}`}>
      <button
        type="button"
        ref={frameRef}
        className={`photo-frame is-lit${focused ? ' focused' : ''}`}
        style={{
          width: frameSize.width,
          height: frameSize.height,
          ...(lightingVars ?? {}),
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (wasDragged()) return;
          if (tier === 'macro' || (scale < 0.52 && !albumFocused)) {
            onSelectAlbum(albumId);
            return;
          }
          // `print-glare-tap-toggle`: re-selecting the print that is already
          // focused did nothing, so on touch that tap hides (or restores) the
          // glare instead. Still the user gesture iOS needs for motion access.
          if (tier === 'print' && focused && isCoarsePointer()) {
            void requestGyroPermission?.();
            toggleGlare();
            return;
          }
          onSelectPhoto(albumId, photo.id);
          // iOS 13+ only hands out motion data if the prompt is answered inside
          // the user-gesture stack, so ask on the tap that opens Print Focus.
          // One prompt per session; denied/unsupported stays silent.
          if (isCoarsePointer()) void requestGyroPermission?.();
        }}
        onPointerEnter={() => {
          // Warm the full-resolution file so a click lands on a sharp print.
          if (tier !== 'macro' && albumFocused) prefetchPrintImage(lodUrl(photo, PRINT_FOCUS_LOD_WIDTH));
        }}
        onPointerMove={(event) => {
          // Tilt, lift and sheen are hover affordances: touch and pen taps must
          // never leave a print frozen mid-tilt after the finger lifts.
          if (event.pointerType !== 'mouse') return;
          if (wasDragged()) return;
          const frameElement = event.currentTarget;
          const isFocused = frameElement.classList.contains('focused');
          if (tier === 'print' && !isFocused) return;
          const rect = frameElement.getBoundingClientRect();
          const nx = (event.clientX - rect.left) / rect.width - 0.5;
          const ny = (event.clientY - rect.top) / rect.height - 0.5;
          const maxTilt = isFocused ? Math.min(4, 5 * 0.75) : 5;
          const liftZ = isFocused ? 58 : 36;
          const rotY = nx * maxTilt * 2;
          const rotX = -ny * maxTilt * 2;
          frameElement.style.transform = `translateZ(${liftZ}px) rotateY(${rotY.toFixed(2)}deg) rotateX(${rotX.toFixed(2)}deg)`;
          frameElement.style.setProperty('--tilt-sx', `${(-rotY * 2.4).toFixed(2)}px`);
          frameElement.style.setProperty('--tilt-sy', `${(rotX * 2.4).toFixed(2)}px`);
          const sheen = frameElement.querySelector<HTMLElement>('.photo-sheen');
          if (sheen) {
            sheen.style.transform = `translate3d(${(-nx * 38).toFixed(1)}%, ${(-ny * 38).toFixed(1)}%, 0)`;
            sheen.style.opacity = '0.92';
          }
        }}
        onPointerLeave={(event) => {
          // Only the mouse ever applies a tilt, so nothing to unwind on touch.
          if (event.pointerType !== 'mouse') return;
          const frameElement = event.currentTarget;
          frameElement.style.transform = frameElement.classList.contains('focused')
            ? 'translateZ(54px)'
            : '';
          frameElement.style.removeProperty('--tilt-sx');
          frameElement.style.removeProperty('--tilt-sy');
          const sheen = frameElement.querySelector<HTMLElement>('.photo-sheen');
          if (sheen) {
            sheen.style.transform = '';
            sheen.style.opacity = '';
          }
        }}
        aria-label={`${albumTitle}, print ${index + 1}`}
        title={`${albumTitle}, print ${index + 1}`}
      >
        <span className="photo-window">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="photo-img"
            src={lodUrl(photo, focused ? PRINT_FOCUS_LOD_WIDTH : lodWidth)}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
          />
          {albumVideoSrc ? (
            <video
              ref={videoRef}
              className="photo-video"
              src={albumVideoSrc}
              muted
              loop
              playsInline
              preload="metadata"
              disablePictureInPicture
              disableRemotePlayback
              aria-hidden="true"
              tabIndex={-1}
            />
          ) : null}
          <span className="photo-paper-grain" />
          <span className="photo-sheen" />
        </span>
      </button>
    </div>
  );
}
