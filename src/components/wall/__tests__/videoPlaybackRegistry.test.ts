import { describe, expect, it } from 'vitest';

import {
  clearPlaybackTimes,
  consumePlaybackTime,
  createVideoPlaybackRegistry,
  savePlaybackTime,
} from '../videoPlaybackRegistry';

function makeFakeVideo(readyState = 4) {
  let paused = true;
  let playCalls = 0;
  let pauseCalls = 0;
  const video = {
    readyState,
    currentTime: 0,
    duration: 10,
    get paused() {
      return paused;
    },
    play() {
      playCalls += 1;
      paused = false;
      return Promise.resolve();
    },
    pause() {
      pauseCalls += 1;
      paused = true;
    },
    get playCalls() {
      return playCalls;
    },
    get pauseCalls() {
      return pauseCalls;
    },
  };
  return video;
}

describe('playback time handoff cache', () => {
  it('saves and consumes currentTime across focus handoffs', () => {
    clearPlaybackTimes();
    savePlaybackTime('v1', 2.45);
    expect(consumePlaybackTime('v1')).toBeCloseTo(2.45, 5);
    // Consuming clears or returns same? Returns saved value and allows subsequent fresh checks
    expect(consumePlaybackTime('missing')).toBeNull();
  });

  it('ignores non-finite or negative times', () => {
    clearPlaybackTimes();
    savePlaybackTime('v-bad', -1);
    savePlaybackTime('v-nan', Number.NaN);
    expect(consumePlaybackTime('v-bad')).toBeNull();
    expect(consumePlaybackTime('v-nan')).toBeNull();
  });
});

describe('videoPlaybackRegistry', () => {
  it('caps concurrent wall videos at 12 on fine pointers and 4 on coarse pointers', () => {
    const coarse = createVideoPlaybackRegistry({
      isCoarsePointer: () => true,
      isReducedMotion: () => false,
      isDocumentVisible: () => true,
    });
    const coarseVideos = Array.from({ length: 8 }, (_, index) => {
      const video = makeFakeVideo();
      coarse.register(`c-${index}`, video as unknown as HTMLVideoElement, {
        visible: true,
        priority: index,
      });
      return video;
    });
    expect(coarseVideos.filter((video) => !video.paused)).toHaveLength(4);

    const fine = createVideoPlaybackRegistry({
      isCoarsePointer: () => false,
      isReducedMotion: () => false,
      isDocumentVisible: () => true,
    });
    const fineVideos = Array.from({ length: 16 }, (_, index) => {
      const video = makeFakeVideo();
      fine.register(`f-${index}`, video as unknown as HTMLVideoElement, {
        visible: true,
        priority: index,
      });
      return video;
    });
    expect(fineVideos.filter((video) => !video.paused)).toHaveLength(12);
  });

  it('pauses all background wall videos when Print Focus is active and resumes on exit', () => {
    const registry = createVideoPlaybackRegistry({
      isCoarsePointer: () => false,
      isReducedMotion: () => false,
      isDocumentVisible: () => true,
    });
    const v1 = makeFakeVideo();
    registry.register('v1', v1 as unknown as HTMLVideoElement, { visible: true, priority: 0 });
    expect(v1.paused).toBe(false);

    registry.setPrintFocusActive(true);
    expect(v1.paused).toBe(true);

    registry.setPrintFocusActive(false);
    expect(v1.paused).toBe(false);
  });

  it('pauses all wall videos when tab is hidden or prefers-reduced-motion is active', () => {
    let visible = true;
    let reduced = false;
    const registry = createVideoPlaybackRegistry({
      isCoarsePointer: () => false,
      isReducedMotion: () => reduced,
      isDocumentVisible: () => visible,
    });
    const v1 = makeFakeVideo();
    registry.register('v1', v1 as unknown as HTMLVideoElement, { visible: true, priority: 0 });
    expect(v1.paused).toBe(false);

    visible = false;
    registry.reconcile();
    expect(v1.paused).toBe(true);

    visible = true;
    reduced = true;
    registry.reconcile();
    expect(v1.paused).toBe(true);

    reduced = false;
    registry.reconcile();
    expect(v1.paused).toBe(false);
  });

  it('prioritizes visible closer videos over offscreen or lower-priority ones', () => {
    const registry = createVideoPlaybackRegistry({
      isCoarsePointer: () => true,
      isReducedMotion: () => false,
      isDocumentVisible: () => true,
    });
    const videos = Array.from({ length: 6 }, (_, index) => {
      const video = makeFakeVideo();
      registry.register(`v-${index}`, video as unknown as HTMLVideoElement, {
        visible: index !== 0,
        priority: 100 - index * 10, // higher index = higher priority
      });
      return video;
    });
    expect(videos[0].paused).toBe(true); // offscreen
    expect(videos[1].paused).toBe(true); // lowest visible priority
    expect(videos.slice(2).every((video) => !video.paused)).toBe(true);
  });
});
