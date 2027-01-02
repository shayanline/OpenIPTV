import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  DEFAULT_SEGMENT_SECONDS,
  SEEK_SETTLE_MS,
  safeLiveTarget,
} from "../src/services/playbackRange";
import type { PlaybackClock, PlayerEvent } from "../src/services/player";
import { ANDROID_VISIBILITY_EVENT } from "../src/services/android";
import {
  clearPlaybackTrackChoices,
  playbackTrackChoices,
  rememberPlaybackQuality,
  rememberPlaybackTrackChoice,
} from "../src/services/playbackTrackChoices";
import { fixedStreamQuality, type StreamQualityMode } from "../src/services/playbackQuality";
import type { MediaTrack, PlaybackTarget } from "../src/types";

const playerMock = vi.hoisted(() => ({
  tizen: false,
  instances: [] as Array<{
    emit: (event: PlayerEvent) => void;
    play: ReturnType<typeof vi.fn>;
    attach: ReturnType<typeof vi.fn>;
    detach: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    canPause: ReturnType<typeof vi.fn>;
    canChangeTracks: ReturnType<typeof vi.fn>;
    holdPreparation: ReturnType<typeof vi.fn>;
    confirmPlayback: ReturnType<typeof vi.fn>;
    setTrackChangesAllowed: ReturnType<typeof vi.fn>;
    resumePlayback: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    seekTo: ReturnType<typeof vi.fn>;
    warmRecover: ReturnType<typeof vi.fn>;
    hide: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    getTracks: ReturnType<typeof vi.fn>;
    selectTrack: ReturnType<typeof vi.fn>;
    getQualityRenditions: ReturnType<typeof vi.fn>;
    requestQualities: ReturnType<typeof vi.fn>;
    selectQuality: ReturnType<typeof vi.fn>;
    clock: PlaybackClock;
  }>,
}));

const repairMock = vi.hoisted(() => ({
  idleRepair: vi.fn(),
  prepare: vi.fn(),
  revalidate: vi.fn(),
  stopRepair: vi.fn(),
}));

vi.mock("../src/services/player", () => ({
  onTizen: () => playerMock.tizen,
  Player: class {
    play = vi.fn();
    attach = vi.fn();
    detach = vi.fn();
    pause = vi.fn(() => true);
    holdPreparation = vi.fn();
    confirmPlayback = vi.fn();
    setTrackChangesAllowed = vi.fn();
    resumePlayback = vi.fn(() => true);
    stop = vi.fn();
    seekTo = vi.fn().mockResolvedValue(true);
    warmRecover = vi.fn(() => false);
    hide = vi.fn();
    show = vi.fn();
    clock: PlaybackClock = {
      position: 0,
      duration: 100,
      seekableStart: null,
      seekableEnd: null,
      engineLiveEdge: null,
      segmentSeconds: null,
    };
    constructor(public emit: (event: PlayerEvent) => void) {
      playerMock.instances.push(this);
    }
    setFit() {}
    setMuted() {}
    adjustVolume() {}
    canPause = vi.fn(() => true);
    canChangeTracks = vi.fn(() => true);
    getTracks = vi.fn(() => [] as MediaTrack[]);
    selectTrack = vi.fn(() => false);
    getQualityRenditions = vi.fn(() => []);
    requestQualities = vi.fn();
    selectQuality = vi.fn(() => true);
    getStats() {
      return { engine: "AVPlay", switches: 0 };
    }
    getClock() {
      return this.clock;
    }
    getPosition() {
      return this.clock.position;
    }
    getDuration() {
      return this.clock.duration;
    }
  },
}));

vi.mock("../src/services/repair", () => ({
  idleRepair: repairMock.idleRepair,
  pauseRepair: vi.fn(),
  prepare: repairMock.prepare,
  repair: vi.fn(),
  rememberNeedsRepair: vi.fn(),
  revalidate: repairMock.revalidate,
  resumeRepair: vi.fn(),
  stopRepair: repairMock.stopRepair,
}));

import {
  canUseHttpFallback,
  httpFallback,
  usePlaybackController,
} from "../src/hooks/usePlaybackController";

const live: PlaybackTarget = {
  id: "live-1",
  playlistId: "playlist-1",
  mode: "live",
  kind: "live",
  name: "Live",
  group: "News",
  logo: "",
  url: "http://example.invalid/live.m3u8",
};

const movie: PlaybackTarget = {
  id: "movie-1",
  playlistId: "playlist-1",
  mode: "finite",
  kind: "movie",
  name: "Movie",
  group: "Cinema",
  logo: "",
  url: "http://example.invalid/movie.mp4",
  resumeAt: 25,
};

const episode: PlaybackTarget = {
  ...movie,
  id: "episode-1",
  kind: "episode",
  name: "Episode",
  url: "http://example.invalid/episode.mp4",
};

const progressEpisode = (
  seriesId: string,
  episodeId: string,
  playlistId = episode.playlistId,
  resumeAt = 0,
): PlaybackTarget => {
  const itemKey = `xtream:${playlistId}:episode:1:${episodeId}`;
  return {
    ...episode,
    id: itemKey,
    playlistId,
    url: `http://example.invalid/episode-${episodeId}.mp4`,
    resumeAt,
    progress: {
      itemKey,
      playlistId,
      kind: "episode",
      providerId: episodeId,
      episodeIdentity: episodeId,
      categoryKey: "series:20",
      name: episode.name,
      logo: "",
      parentKey: `xtream:${playlistId}:series:${seriesId}`,
      parentProviderId: seriesId,
      season: 1,
    },
  };
};

const cachedPreparation = {
  url: live.url,
  upstream: live.url,
  browser: false,
  repaired: false,
  bufferSeconds: 6,
  segmentSeconds: 3,
  cached: true,
};

function mount(
  compatibility = false,
  continuousReconnect = false,
  streamQuality: StreamQualityMode = "adaptive",
) {
  const video = { current: document.createElement("video") };
  const options = {
    fit: "fit" as const,
    video,
    compatibility,
    continuousReconnect,
    streamQuality,
    onNamed: vi.fn(),
    onPicture: vi.fn(),
    onMessage: vi.fn(),
    onEnded: vi.fn(),
    onStopped: vi.fn(),
    rememberLast: vi.fn(),
  };
  return {
    ...renderHook((props: typeof options) => usePlaybackController(props), {
      initialProps: options,
    }),
    options,
  };
}

function mockPageVisibility() {
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  return (hidden: boolean) => {
    act(() => {
      visibility.mockReturnValue(hidden);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  clearPlaybackTrackChoices();
  playerMock.instances.length = 0;
  playerMock.tizen = false;
  repairMock.idleRepair.mockReset();
  repairMock.prepare.mockReset().mockResolvedValue(null);
  repairMock.revalidate.mockReset().mockResolvedValue(false);
  repairMock.stopRepair.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("reconnection resumes a movie from the last known clock after its engine loses the clock", () => {
  const { result, unmount } = mount();
  act(() => result.current.start(movie));
  const player = playerMock.instances[0];
  player.clock.position = 72;
  act(() => player.emit({ type: "playing" }));
  player.clock.position = null;

  act(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
  });
  expect(player.play).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(1000));
  expect(player.play).toHaveBeenCalledTimes(2);
  expect(player.play.mock.calls[1][0]).toMatchObject({
    url: movie.url,
    mode: "finite",
    startSeconds: 72,
  });

  unmount();
  act(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  expect(player.play).toHaveBeenCalledTimes(2);
});

test.each([live, movie])(
  "reconnection waits for Play without opening $kind twice",
  (target) => {
    const { result } = mount();
    act(() => result.current.start(target));
    const player = playerMock.instances[0];
    act(() => player.emit({ type: "playing" }));
    act(() => result.current.setPlaying(false));

    act(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(result.current.snapshot.paused).toBe(true);

    act(() => result.current.setPlaying(true));
    act(() => vi.advanceTimersByTime(1000));
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(result.current.snapshot.paused).toBe(false);
  },
);

test.each([false, true])(
  "Live keeps its alternate upstream and attempts it once when Tizen is %s",
  async (tizen) => {
    playerMock.tizen = tizen;
    const { result } = mount();
    const channel = {
      id: "channel",
      name: "Channel",
      group: "News",
      logo: "",
      quality: "",
      number: 1,
      url: live.url,
      fallbackUrl: "http://advertised.invalid/live.m3u8",
    };
    act(() => result.current.start(channel));
    const player = playerMock.instances[0];
    await act(async () => {
      player.emit({ type: "error", code: "NETWORK_ERROR", warmKind: "network" });
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(player.play.mock.calls[1][0].url).toBe(channel.fallbackUrl);
    expect(result.current.snapshot.target).toMatchObject({
      url: channel.url,
      fallbackUrl: channel.fallbackUrl,
    });

    await act(async () => {
      player.emit({ type: "error", code: "NETWORK_ERROR", warmKind: "network" });
      await vi.advanceTimersByTimeAsync(1000);
    });
    const addresses = player.play.mock.calls.map(([request]) => request.url);
    expect(addresses.filter((url) => url === channel.fallbackUrl)).toHaveLength(1);
    if (tizen) expect(player.play).toHaveBeenCalledTimes(2);
    else expect(addresses[2]).toContain(encodeURIComponent(channel.fallbackUrl));
  },
);

test("a silent Samsung episode tries video once and retains the resume point", async () => {
  playerMock.tizen = true;
  const { result } = mount();
  act(() => result.current.start(episode));
  const player = playerMock.instances[0];
  await act(async () => vi.advanceTimersByTimeAsync(4_999));
  expect(player.play).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(player.play.mock.calls[1][0]).toMatchObject({
    url: episode.url,
    startSeconds: 25,
    videoFallback: true,
  });
  await act(async () => {
    player.emit({ type: "error", code: "VIDEO_FALLBACK_FAILED", warmKind: null });
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(player.play.mock.calls[2][0].videoFallback).toBeFalsy();
  await act(async () => vi.advanceTimersByTimeAsync(40_000));
  expect(player.play.mock.calls.filter(([request]) => request.videoFallback)).toHaveLength(1);
});

test("a title that played in video starts there next time, until video fails", async () => {
  localStorage.removeItem("openiptv.videoEngine");
  playerMock.tizen = true;
  const { result } = mount();
  act(() => result.current.start(episode));
  const player = playerMock.instances[0];
  expect(player.play.mock.calls[0][0].videoFallback).toBeFalsy();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  act(() => player.emit({ type: "playing" }));
  act(() => result.current.start(movie));
  expect(player.play.mock.calls.at(-1)![0].videoFallback).toBeFalsy();
  act(() => result.current.start(episode));
  expect(player.play.mock.calls.at(-1)![0].videoFallback).toBe(true);
  expect(localStorage.getItem("openiptv.videoEngine")).not.toContain("http");
  await act(async () => {
    player.emit({ type: "error", code: "VIDEO_FALLBACK_FAILED", warmKind: null });
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(player.play.mock.calls.at(-1)![0].videoFallback).toBeFalsy();
  act(() => result.current.start(movie));
  act(() => result.current.start(episode));
  expect(player.play.mock.calls.at(-1)![0].videoFallback).toBeFalsy();
});

test("the alternate provider precedes Samsung video and a new selection starts on AVPlay", async () => {
  playerMock.tizen = true;
  const { result } = mount();
  const fallbackUrl = "https://alternate.invalid/movie.mp4";
  act(() => result.current.start({ ...movie, fallbackUrl }));
  const player = playerMock.instances[0];
  const fail = () => player.emit({
    type: "error",
    code: "PLAYER_ERROR_CONNECTION_FAILED",
    warmKind: null,
  });
  await act(async () => {
    fail();
    await vi.advanceTimersByTimeAsync(1000);
    fail();
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(player.play.mock.calls[1][0].url).toBe(fallbackUrl);
  expect(player.play.mock.calls[1][0].videoFallback).toBeFalsy();
  expect(player.play.mock.calls[2][0]).toMatchObject({ url: fallbackUrl, videoFallback: true });
  act(() => result.current.start(episode));
  expect(player.play.mock.calls[3][0].videoFallback).toBeFalsy();
});

test.each([
  [true, "PLAYER_ERROR_CONNECTION_FAILED (http 403)", false],
  [true, "PLAYER_ERROR_CONNECTION_FAILED (http 429)", false],
  [true, "PLAYER_ERROR_CONNECTION_FAILED (http 503)", false],
  [true, "PLAYER_ERROR_CONNECTION_FAILED", true],
  [false, "PLAYER_ERROR_CONNECTION_FAILED", false],
] as const)("video fallback exclusions: Tizen %s, %s, started %s", async (tizen, code, started) => {
  playerMock.tizen = tizen;
  const { result } = mount();
  act(() => result.current.start(movie));
  const player = playerMock.instances[0];
  await act(async () => {
    if (started) player.emit({ type: "playing" });
    player.emit({ type: "error", code, warmKind: null });
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(player.play.mock.calls.some(([request]) => request.videoFallback)).toBe(false);
});

test("a finite upstream fallback preserves resume position before the first picture", async () => {
  const { result } = mount();
  const target = {
    ...movie,
    resumeAt: 75,
    fallbackUrl: "http://advertised.invalid/movie.mp4",
  };
  act(() => result.current.start(target));
  const player = playerMock.instances[0];
  await act(async () => {
    player.emit({ type: "error", code: "NETWORK_ERROR", warmKind: "network" });
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(player.play.mock.calls[1][0]).toMatchObject({
    url: target.fallbackUrl,
    mode: "finite",
    startSeconds: 75,
  });
});

test("finite fallback and delayed retries retain the last picture position", async () => {
  const { result } = mount();
  act(() =>
    result.current.start({
      ...movie,
      resumeAt: 75,
      fallbackUrl: "http://advertised.invalid/movie.mp4",
    }),
  );
  const player = playerMock.instances[0];
  player.clock.position = 90;
  act(() => player.emit({ type: "playing" }));
  await act(async () => {
    player.emit({ type: "error", code: "NETWORK_ERROR", warmKind: "network" });
    await vi.advanceTimersByTimeAsync(1000);
  });
  player.clock.position = 0;
  await act(async () => {
    player.emit({ type: "error", code: "NETWORK_ERROR", warmKind: "network" });
    await vi.advanceTimersByTimeAsync(1000);
    player.emit({ type: "error", code: "NETWORK_ERROR", warmKind: "network" });
  });
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(player.play).toHaveBeenCalledTimes(4);
  expect(player.play.mock.calls.slice(1).map(([request]) => request.startSeconds)).toEqual([
    90, 90, 90,
  ]);
});

test("channel stepping names the landing channel now and tunes once the pressing stops", async () => {
  const { result } = mount();
  const first = { ...live, id: "live-1", url: "http://example.invalid/1.m3u8" };
  const second = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  const third = { ...live, id: "live-3", url: "http://example.invalid/3.m3u8" };

  act(() => result.current.start(first));
  act(() => result.current.step(1, [first, second, third]));
  expect(result.current.preview?.id).toBe("live-2");
  act(() => result.current.step(1, [first, second, third]));
  expect(result.current.preview?.id).toBe("live-3");
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);

  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(result.current.preview).toBeNull();
  const calls = playerMock.instances[0].play.mock.calls;
  expect(calls[calls.length - 1][0].url).toBe(third.url);
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
});

test("a normal channel press tunes after feedback paints without waiting for release", async () => {
  const { result } = mount();
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  act(() => result.current.start(live));
  act(() => result.current.step(1, [live, next]));
  expect(result.current.preview?.id).toBe(next.id);
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(48));
  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: next.url }),
  );
  expect(result.current.snapshot.target?.id).toBe(next.id);
});

test("a newer preview holds the first picture of the channel still loading", async () => {
  const { result, options } = mount();
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => result.current.step(1, [live, next]));
  expect(engine.holdPreparation).toHaveBeenCalledOnce();
  act(() => engine.emit({ type: "playing" }));
  expect(result.current.snapshot.phase).toBe("connecting");
  expect(options.onPicture).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(48));
  expect(result.current.snapshot.target?.id).toBe(next.id);
  act(() => engine.emit({ type: "playing" }));
  expect(options.onPicture).toHaveBeenCalledWith(expect.objectContaining({ id: next.id }));
});

test("channel preview preserves a picture that is already playing", () => {
  const { result } = mount();
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.step(1, [live, next]));
  expect(engine.holdPreparation).not.toHaveBeenCalled();
  expect(result.current.snapshot.phase).toBe("playing");
});

test("returning a preview to the held channel starts it again", async () => {
  const { result } = mount();
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  act(() => result.current.start(live));
  act(() => result.current.step(1, [live, next], true));
  act(() => result.current.step(-1, [live, next], true));
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(result.current.snapshot.target?.id).toBe(live.id);
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
});

test("compatibility preparation cannot open a channel after a newer preview", async () => {
  const { result } = mount(true);
  let finish!: (value: null) => void;
  repairMock.prepare.mockReturnValueOnce(
    new Promise<null>((resolve) => {
      finish = resolve;
    }),
  );
  act(() => result.current.start(live));
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  act(() => result.current.step(1, [live, next], true));
  await act(async () => finish(null));
  expect(playerMock.instances[0].play).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: next.url }),
  );
});

test("held channel repeats coalesce until release instead of opening every preview", async () => {
  const { result } = mount();
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  act(() => {
    result.current.start(live);
    result.current.step(1, [live, next], true);
  });
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);
  act(() => result.current.commitStep());
  await act(async () => vi.advanceTimersByTimeAsync(48));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
});

test("compatibility checks stop the old stream immediately without releasing its decoder", async () => {
  const { result } = mount(true);
  await act(async () => result.current.start(live));
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  let finish!: (value: null) => void;
  repairMock.prepare.mockReturnValueOnce(
    new Promise<null>((resolve) => {
      finish = resolve;
    }),
  );
  act(() => result.current.step(1, [live, next]));
  await act(async () => vi.advanceTimersByTimeAsync(48));
  expect(repairMock.prepare).toHaveBeenLastCalledWith(next.url, next.playlistId);
  expect(playerMock.instances[0].stop).toHaveBeenLastCalledWith(false);
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);
  expect(result.current.snapshot.target?.id).toBe(next.id);
  expect(result.current.snapshot.phase).toBe("connecting");
  await act(async () => finish(null));
  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: next.url }),
  );
});

test("a cached healthy selection opens immediately without an extra stop", () => {
  const { result } = mount(true);
  repairMock.prepare.mockReturnValueOnce(cachedPreparation);
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  expect(engine.play).toHaveBeenCalledOnce();
  expect(engine.stop).not.toHaveBeenCalled();
  expect(repairMock.revalidate).toHaveBeenCalledWith(live.url, live.playlistId);
});

test("a nonmanifest compatibility selection uses the direct tune path", () => {
  const { result } = mount(true);
  repairMock.prepare.mockReturnValueOnce(null);
  act(() => result.current.start({ ...live, url: "http://example.invalid/live.ts" }));
  const engine = playerMock.instances[0];
  expect(engine.play).toHaveBeenCalledOnce();
  expect(engine.stop).not.toHaveBeenCalled();
});

test("a revalidation reply cannot restart the older visit to the same channel", async () => {
  const { result } = mount(true);
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  let finish!: (changed: boolean) => void;
  repairMock.revalidate.mockReturnValue(
    new Promise<boolean>((resolve) => {
      finish = resolve;
    }),
  );
  repairMock.prepare
    .mockReturnValueOnce(cachedPreparation)
    .mockReturnValueOnce(null)
    .mockReturnValueOnce(cachedPreparation);
  act(() => result.current.start(live));
  act(() => result.current.start(next));
  act(() => result.current.start(live));
  await act(async () => finish(true));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(4);
});

test("a revalidation reply cannot restart a channel held by a newer preview", async () => {
  const { result } = mount(true);
  const next = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  let finish!: (changed: boolean) => void;
  repairMock.revalidate.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finish = resolve;
    }),
  );
  repairMock.prepare.mockReturnValueOnce(cachedPreparation);
  act(() => result.current.start(live));
  act(() => result.current.step(1, [live, next], true));
  await act(async () => finish(true));
  expect(playerMock.instances[0].play).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: next.url }),
  );
});

test("stale synchronous track events cannot recursively reapply an audio choice", () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const instance = playerMock.instances[0];
  const tracks: MediaTrack[] = [
    {
      id: "a",
      identity: "a",
      engineIndex: 1,
      kind: "audio",
      label: "A",
      language: "en",
      selected: true,
    },
    {
      id: "b",
      identity: "b",
      engineIndex: 2,
      kind: "audio",
      label: "B",
      language: "fa",
      selected: false,
    },
  ];
  instance.getTracks.mockReturnValue(tracks);
  act(() => instance.emit({ type: "playing" }));
  let calls = 0;
  instance.selectTrack.mockImplementation(() => {
    if (++calls < 4) instance.emit({ type: "tracks", tracks });
    return true;
  });
  act(() => result.current.selectTrack("audio", 2, { identity: "b" }));
  expect(calls).toBe(1);
  act(() => instance.emit({ type: "tracks", tracks }));
  expect(calls).toBe(2);
});

test("track choices return with their item after stop without changing a different item", () => {
  const { result } = mount();
  const first = { ...live, id: "first" };
  const other = { ...live, id: "other", url: "http://example.invalid/other.m3u8" };
  act(() => result.current.start(first));
  const instance = playerMock.instances[0];
  instance.selectTrack.mockReturnValue(true);
  const tracks: MediaTrack[] = [
    {
      id: "en",
      identity: "en",
      engineIndex: 1,
      kind: "audio",
      language: "en",
      label: "English",
      selected: true,
    },
    {
      id: "fa",
      identity: "fa",
      engineIndex: 2,
      kind: "audio",
      language: "fa",
      label: "Farsi",
      selected: false,
    },
    {
      id: "de",
      identity: "de",
      engineIndex: 3,
      kind: "subtitle",
      language: "de",
      label: "German",
      selected: true,
    },
  ];
  instance.getTracks.mockReturnValue(tracks);
  act(() => {
    instance.emit({ type: "playing" });
    result.current.selectTrack("audio", 2, { identity: "fa" });
    result.current.selectTrack("subtitle", null, { identity: null });
    result.current.stop();
    result.current.start(other);
  });
  instance.selectTrack.mockClear();
  act(() => {
    instance.emit({ type: "tracks", tracks });
    instance.emit({ type: "playing" });
  });
  expect(instance.selectTrack).not.toHaveBeenCalled();

  act(() => {
    result.current.stop();
    result.current.start(first);
  });
  instance.selectTrack.mockClear();
  act(() => instance.emit({ type: "tracks", tracks }));
  expect(instance.selectTrack).toHaveBeenCalledWith("audio", 2);
  act(() => instance.emit({ type: "playing" }));
  expect(instance.selectTrack).toHaveBeenCalledWith("audio", 2);
  expect(instance.selectTrack).toHaveBeenCalledWith("subtitle", null);
});

test.each([live, movie, episode])(
  "$kind restores saved tracks after reopening in a new controller, after Play resets defaults",
  (target) => {
    const tracks: MediaTrack[] = (["audio", "subtitle"] as const).flatMap((kind, group) =>
      ["en", "fa"].map((language, index) => ({
        id: `${kind}-${language}`,
        identity: `${kind}-${language}`,
        engineIndex: group * 2 + index,
        kind,
        language,
        label: language,
        selected: index === 0,
      })),
    );
    const first = mount();
    act(() => first.result.current.start(target));
    const original = playerMock.instances[0];
    original.getTracks.mockReturnValue(tracks);
    original.selectTrack.mockReturnValue(true);
    act(() => {
      original.emit({ type: "playing" });
      first.result.current.selectTrack("audio", 1, { identity: "audio-fa" });
      first.result.current.selectTrack("subtitle", 3, { identity: "subtitle-fa" });
      first.result.current.stop();
    });
    first.unmount();

    const reopened = mount();
    act(() =>
      reopened.result.current.start({
        ...target,
        resumeAt: target.mode === "finite" ? 64 : undefined,
      }),
    );
    const engine = playerMock.instances[1];
    // Metadata can still claim the desired tracks are selected while Play resets output.
    engine.canChangeTracks.mockReturnValue(false);
    engine.getTracks.mockReturnValue(
      tracks.map((track) => ({ ...track, selected: track.language === "fa" })),
    );
    let playing = false;
    const output: { audio: number | null; subtitle: number | null } = {
      audio: 0,
      subtitle: 2,
    };
    engine.selectTrack.mockImplementation(
      (kind: "audio" | "subtitle", index: number | null) => {
        if (!playing) return false;
        output[kind] = index;
        return true;
      },
    );
    act(() => engine.emit({ type: "tracks", tracks: engine.getTracks() }));
    expect(engine.selectTrack).not.toHaveBeenCalled();

    playing = true;
    engine.canChangeTracks.mockReturnValue(true);
    act(() => engine.emit({ type: "playing" }));
    expect(output).toEqual({ audio: 1, subtitle: 3 });
    engine.selectTrack.mockClear();
    act(() => engine.emit({ type: "playing" }));
    expect(engine.selectTrack).not.toHaveBeenCalled();
  },
);

test.each([movie, episode])(
  "$kind defers saved tracks until loading Pause is manually resumed",
  (target) => {
    rememberPlaybackTrackChoice(target, "audio", { identity: "audio-en" });
    rememberPlaybackTrackChoice(target, "subtitle", { identity: "subtitle-en" });
    const { result } = mount();
    const engine = playerMock.instances[0];
    const tracks: MediaTrack[] = (["audio", "subtitle"] as const).map((kind, index) => ({
      id: `${kind}-en`,
      identity: `${kind}-en`,
      engineIndex: index + 1,
      kind,
      language: "en",
      label: "English",
      selected: true,
    }));
    engine.getTracks.mockReturnValue(tracks);
    let decodingPaused = false;
    engine.pause.mockImplementation(() => {
      decodingPaused = true;
      return true;
    });
    engine.selectTrack.mockImplementation(() => {
      // AVPlay can restart decoding without changing its reported PAUSED state.
      decodingPaused = false;
      return true;
    });
    act(() => result.current.start({ ...target, resumeAt: 85 }));
    act(() => result.current.setPlaying(false));
    act(() => engine.emit({ type: "playing" }));
    expect(engine.selectTrack).not.toHaveBeenCalled();
    expect(result.current.snapshot).toMatchObject({ phase: "paused", paused: true });
    expect(decodingPaused).toBe(true);
    act(() => result.current.setPlaying(true));
    expect(engine.selectTrack).toHaveBeenCalledWith("audio", 1);
    expect(engine.selectTrack).toHaveBeenCalledWith("subtitle", 2);
    expect(result.current.snapshot.paused).toBe(false);
  },
);

test.each(["audio", "subtitle"] as const)(
  "paused %s changes queue only the latest duplicate and use current native indices on resume",
  (kind) => {
    const { result } = mount();
    const engine = playerMock.instances[0];
    const tracks: MediaTrack[] = [0, 1, 2].map((index) => ({
      id: `${kind}-${index}`,
      identity: `${kind}-english`,
      kind,
      engineIndex: 2 + index * 5,
      language: "en",
      label: "English",
      selected: index === 0,
    }));
    engine.getTracks.mockReturnValue(tracks);
    engine.selectTrack.mockReturnValue(true);
    act(() => result.current.start(movie));
    act(() => engine.emit({ type: "playing" }));
    act(() => result.current.setPlaying(false));
    engine.selectTrack.mockClear();
    act(() => {
      expect(result.current.selectTrack(kind, 7)).toBe(true);
      expect(result.current.selectTrack(kind, 12)).toBe(true);
    });
    const renumbered = tracks.map((track) => ({
      ...track,
      engineIndex: track.engineIndex + 20,
    }));
    engine.getTracks.mockReturnValue(renumbered);
    act(() => engine.emit({ type: "tracks", tracks: renumbered }));
    act(() => engine.emit({ type: "buffering-complete" }));
    act(() => engine.emit({ type: "playing" }));
    expect(engine.selectTrack).not.toHaveBeenCalled();
    expect(engine.setTrackChangesAllowed).toHaveBeenLastCalledWith(false);
    expect(result.current.snapshot.paused).toBe(true);
    expect(result.current.queuedTrackChoices?.[kind]?.trackId).toBe(tracks[2].id);
    expect(playbackTrackChoices(movie)[kind]?.trackId).toBe(tracks[2].id);
    act(() => result.current.setPlaying(true));
    expect(engine.selectTrack.mock.calls).toEqual([[kind, 32]]);
    expect(engine.setTrackChangesAllowed).toHaveBeenLastCalledWith(true);
    expect(result.current.queuedTrackChoices?.[kind]).toBeNull();
  },
);

test("subtitle Off queues without touching the decoder until Play", () => {
  const { result } = mount();
  const engine = playerMock.instances[0];
  const tracks: MediaTrack[] = [
    {
      id: "english",
      identity: "english",
      engineIndex: 3,
      kind: "subtitle",
      language: "en",
      label: "English",
      selected: true,
    },
  ];
  engine.getTracks.mockReturnValue(tracks);
  engine.selectTrack.mockReturnValue(true);
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  act(() => result.current.selectTrack("subtitle", null));
  act(() => engine.emit({ type: "tracks", tracks }));
  expect(engine.selectTrack).not.toHaveBeenCalled();
  expect(result.current.queuedTrackChoices?.subtitle).toEqual({ identity: null });
  act(() => result.current.setPlaying(true));
  expect(engine.selectTrack.mock.calls).toEqual([["subtitle", null]]);
});

test("quality changes while paused are remembered without reopening the decoder before Play", () => {
  const { result } = mount();
  const engine = playerMock.instances[0];
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  engine.selectQuality.mockClear();
  act(() => expect(result.current.selectQuality("highest")).toBe(true));
  expect(engine.selectQuality).not.toHaveBeenCalled();
  expect(playbackTrackChoices(movie).quality).toBe("highest");
  expect(result.current.quality.queued).toBe(true);
  act(() => result.current.setPlaying(true));
  act(() => engine.emit({ type: "playing" }));
  expect(engine.selectQuality).toHaveBeenCalledWith("highest", "adaptive");
  expect(result.current.quality.queued).toBe(false);
});

test.each([movie, episode])(
  "$kind accepts ready audio and quality choices while its first picture is loading",
  (target) => {
    const { result } = mount();
    act(() => result.current.start(target));
    const engine = playerMock.instances[0];
    const tracks: MediaTrack[] = [
      {
        id: "en",
        identity: "en",
        engineIndex: 0,
        kind: "audio",
        language: "en",
        label: "English",
        selected: true,
      },
      {
        id: "fa",
        identity: "fa",
        engineIndex: 1,
        kind: "audio",
        language: "fa",
        label: "Persian",
        selected: false,
      },
    ];
    engine.getTracks.mockReturnValue(tracks);
    engine.selectTrack.mockReturnValue(true);
    engine.selectQuality.mockReturnValue(true);
    act(() => engine.emit({ type: "tracks", tracks }));
    const attempts = engine.play.mock.calls.length;
    const stops = engine.stop.mock.calls.length;
    const choice = { mode: "fixed", width: 1280, height: 720, bitrate: 2_500_000 } as const;
    act(() => {
      result.current.selectTrack("audio", 1, { identity: "fa", trackId: "fa" });
      result.current.selectQuality(choice);
    });
    expect(engine.selectTrack).toHaveBeenCalledWith("audio", 1);
    expect(engine.selectQuality).toHaveBeenLastCalledWith(choice, "adaptive");
    expect(result.current.quality.queued).toBe(false);
    expect(engine.play).toHaveBeenCalledTimes(attempts);
    expect(engine.stop).toHaveBeenCalledTimes(stops);
  },
);

test("clearing a queued override returns to the already applied policy without reopening", () => {
  const { result } = mount();
  const engine = playerMock.instances[0];
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  engine.selectQuality.mockClear();
  act(() => result.current.selectQuality("highest"));
  act(() => result.current.selectQuality(null));
  act(() => result.current.setPlaying(true));
  act(() => engine.emit({ type: "playing" }));
  expect(engine.selectQuality).not.toHaveBeenCalled();
  expect(result.current.quality.queued).toBe(false);
  expect(playbackTrackChoices(movie).quality).toBeUndefined();
});

test("an unsupported queued quality stops waiting once playback is ready", () => {
  const { result, options } = mount();
  const engine = playerMock.instances[0];
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  engine.selectQuality.mockReturnValue(false);
  act(() => result.current.selectQuality("highest"));
  act(() => result.current.setPlaying(true));
  act(() => engine.emit({ type: "playing" }));
  expect(result.current.quality).toMatchObject({
    choice: "highest",
    queued: false,
    unavailable: true,
  });
  expect(options.onMessage).toHaveBeenCalledWith("quality.savedUnavailable");
});

test("an asynchronous quality failure sends one toast while the current picture remains available", () => {
  const { result, options } = mount();
  const engine = playerMock.instances[0];
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  const failure = {
    type: "qualities" as const,
    renditions: [],
    loading: false,
    unavailable: true,
  };

  act(() => engine.emit(failure));
  act(() => engine.emit(failure));
  expect(options.onMessage).toHaveBeenCalledExactlyOnceWith("quality.savedUnavailable");
  expect(result.current.snapshot.phase).toBe("playing");
  expect(result.current.snapshot.fault).toBeNull();

  act(() => engine.emit({ ...failure, loading: true, unavailable: false }));
  act(() => engine.emit(failure));
  expect(options.onMessage).toHaveBeenCalledTimes(2);
});

test("a remembered item policy reaches the initial decoder request", () => {
  rememberPlaybackQuality(movie, "lowest");
  const { result } = mount();
  act(() => result.current.start(movie));
  expect(playerMock.instances[0].play.mock.calls[0][0]).toMatchObject({
    quality: "lowest",
    defaultQuality: "adaptive",
  });
});

test("global quality changes apply during playback without replacing an item override", () => {
  const { result, rerender, options } = mount();
  const engine = playerMock.instances[0];
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  rerender({ ...options, streamQuality: "highest" });
  expect(engine.selectQuality).toHaveBeenCalledWith("highest", "highest");
  act(() => result.current.selectQuality("lowest"));
  rerender({ ...options, streamQuality: "adaptive" });
  expect(engine.selectQuality).toHaveBeenLastCalledWith("lowest", "adaptive");
  expect(playbackTrackChoices(movie).quality).toBe("lowest");
});

test("a paused return waits for Play before restoring the decoder or queued tracks", () => {
  const setHidden = mockPageVisibility();
  const { result } = mount();
  const engine = playerMock.instances[0];
  const tracks: MediaTrack[] = [1, 2].map((index) => ({
    id: `audio-${index}`,
    identity: `audio-${index}`,
    engineIndex: index,
    kind: "audio",
    language: index === 1 ? "en" : "fr",
    label: index === 1 ? "English" : "French",
    selected: index === 1,
  }));
  engine.getTracks.mockReturnValue(tracks);
  engine.selectTrack.mockReturnValue(true);
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  act(() => result.current.selectTrack("audio", 2));
  engine.resumePlayback.mockClear();
  setHidden(true);
  setHidden(false);
  expect(engine.show).not.toHaveBeenCalled();
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  expect(engine.selectTrack).not.toHaveBeenCalled();
  expect(result.current.snapshot.paused).toBe(true);
  act(() => result.current.setPlaying(true));
  expect(engine.show).toHaveBeenCalledOnce();
  expect(engine.resumePlayback).toHaveBeenCalledOnce();
  expect(engine.selectTrack).toHaveBeenCalledWith("audio", 2);
});

test("Play requested while a paused video buffers reaches the decoder on readiness", () => {
  const { result } = mount();
  const engine = playerMock.instances[0];
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  act(() => engine.emit({ type: "buffering-start" }));
  engine.resumePlayback.mockClear();
  act(() => result.current.setPlaying(true));
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  act(() => engine.emit({ type: "buffering-complete" }));
  expect(engine.resumePlayback).toHaveBeenCalledOnce();
  expect(result.current.snapshot).toMatchObject({ phase: "playing", paused: false });
});

test("a paused playback error cannot trigger recovery playback before Play", async () => {
  const { result } = mount();
  const engine = playerMock.instances[0];
  engine.clock.position = 27;
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  engine.play.mockClear();
  engine.resumePlayback.mockClear();
  act(() => engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: "network" }));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(engine.play).not.toHaveBeenCalled();
  expect(engine.warmRecover).not.toHaveBeenCalled();
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  expect(result.current.snapshot.paused).toBe(true);
  expect(result.current.snapshot.fault).toBeNull();
  act(() => result.current.setPlaying(true));
  expect(engine.play).toHaveBeenCalledWith(expect.objectContaining({ startSeconds: 27 }));
});

test("duplicate audio and subtitle choices restore independently after native indices change", () => {
  const tracks: MediaTrack[] = (["audio", "subtitle"] as const).flatMap((kind, group) =>
    [0, 1].map((occurrence) => ({
      id: `${kind}|en|english||${occurrence}`,
      identity: `${kind}|en|english|`,
      engineIndex: (group === 0 ? 2 : 3) + occurrence * 5,
      kind,
      label: "English",
      language: "en",
      selected: occurrence === 0,
    })),
  );
  const first = mount();
  act(() => first.result.current.start(movie));
  const original = playerMock.instances[0];
  original.getTracks.mockReturnValue(tracks);
  original.selectTrack.mockReturnValue(true);
  act(() => original.emit({ type: "playing" }));
  act(() => first.result.current.selectTrack("audio", 7, { identity: tracks[1].identity }));
  act(() => original.emit({ type: "subtitle", text: "Previous caption", durationMs: 5000 }));
  expect(first.result.current.subtitleCue).toBe("Previous caption");
  act(() => first.result.current.selectTrack("subtitle", 8, { identity: tracks[3].identity }));
  expect(first.result.current.subtitleCue).toBe("");
  expect(playbackTrackChoices(movie)).toEqual({
    audio: { identity: tracks[1].identity, trackId: tracks[1].id },
    subtitle: { identity: tracks[3].identity, trackId: tracks[3].id },
  });
  act(() => first.result.current.stop());
  first.unmount();

  const reopened = mount();
  act(() => reopened.result.current.start(movie));
  const engine = playerMock.instances[1];
  const renumbered = tracks.map((track) => ({ ...track, engineIndex: track.engineIndex + 20 }));
  engine.getTracks.mockReturnValue(renumbered);
  engine.selectTrack.mockReturnValue(true);
  act(() => engine.emit({ type: "playing" }));
  expect(engine.selectTrack.mock.calls).toEqual([
    ["audio", 27],
    ["subtitle", 28],
  ]);

  engine.selectTrack.mockClear();
  const partial = renumbered.filter((track) => track.selected);
  engine.getTracks.mockReturnValue(partial);
  act(() => engine.emit({ type: "tracks", tracks: partial }));
  expect(engine.selectTrack).not.toHaveBeenCalled();
});

test("an ambiguous legacy saved identity does not select a different duplicate by guesswork", () => {
  rememberPlaybackTrackChoice(movie, "audio", { identity: "audio|en|english|" });
  const { result } = mount();
  act(() => result.current.start(movie));
  const engine = playerMock.instances[0];
  engine.getTracks.mockReturnValue(
    [0, 1].map((index) => ({
      id: `duplicate-${index}`,
      identity: "audio|en|english|",
      engineIndex: index + 1,
      kind: "audio",
      label: "English",
      language: "en",
      selected: index === 0,
    })),
  );
  engine.selectTrack.mockReturnValue(true);
  act(() => engine.emit({ type: "playing" }));
  expect(engine.selectTrack).not.toHaveBeenCalled();
});

test("saved subtitle Off silences output even when AVPlay reports no selection flags", () => {
  rememberPlaybackTrackChoice(movie, "subtitle", { identity: null });
  const { result } = mount();
  act(() => result.current.start(movie));
  const engine = playerMock.instances[0];
  const tracks: MediaTrack[] = [
    {
      id: "subtitle-en",
      identity: "subtitle-en",
      engineIndex: 2,
      kind: "subtitle",
      language: "en",
      label: "English",
      selected: false,
    },
  ];
  engine.getTracks.mockReturnValue(tracks);
  engine.selectTrack.mockReturnValue(true);
  act(() => engine.emit({ type: "tracks", tracks }));
  expect(engine.selectTrack).not.toHaveBeenCalled();
  act(() => engine.emit({ type: "playing" }));
  expect(engine.selectTrack).toHaveBeenCalledWith("subtitle", null);
});

test("a rejected track selection cannot replace the saved choice", () => {
  const { result } = mount();
  act(() => result.current.start(live));
  playerMock.instances[0].getTracks.mockReturnValue(
    [1, 2].map((index) => ({
      id: String(index),
      identity: index === 1 ? "accepted" : "rejected",
      engineIndex: index,
      kind: "audio",
      language: "en",
      label: String(index),
      selected: index === 1,
    })),
  );
  act(() => playerMock.instances[0].emit({ type: "playing" }));
  playerMock.instances[0].selectTrack.mockReturnValue(true);
  act(() => result.current.selectTrack("audio", 1, { identity: "accepted" }));
  playerMock.instances[0].selectTrack.mockReturnValue(false);
  act(() => result.current.selectTrack("audio", 2, { identity: "rejected" }));
  expect(playbackTrackChoices(live).audio).toEqual({ identity: "accepted" });
});

test("a direct start cancels a pending channel preview", async () => {
  const { result } = mount();
  const second = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  const direct = { ...live, id: "live-3", url: "http://example.invalid/3.m3u8" };

  act(() => result.current.start(live));
  act(() => result.current.step(1, [live, second, direct]));
  act(() => result.current.start(direct));
  await act(async () => vi.advanceTimersByTimeAsync(450));

  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: direct.url }),
  );
});

test("releasing a channel step paints a preview then tunes without the fallback delay", async () => {
  const { result } = mount();
  const second = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  act(() => {
    result.current.start(live);
    result.current.step(1, [live, second]);
    result.current.commitStep();
  });
  expect(result.current.preview?.id).toBe(second.id);
  await act(async () => vi.advanceTimersByTimeAsync(16));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);

  await act(async () => vi.advanceTimersByTimeAsync(32));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
  expect(result.current.snapshot.target?.id).toBe(second.id);
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
});

test("a direct selection cancels a channel release waiting to paint", async () => {
  const { result } = mount();
  const second = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  const direct = { ...live, id: "live-3", url: "http://example.invalid/3.m3u8" };
  act(() => {
    result.current.start(live);
    result.current.step(1, [live, second, direct]);
    result.current.commitStep();
    result.current.start(direct);
  });
  await act(async () => vi.advanceTimersByTimeAsync(500));

  expect(result.current.snapshot.target?.id).toBe(direct.id);
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
});

test("channel presses arriving before a render advance every preview without retuning", async () => {
  const { result, options } = mount();
  const second = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  const third = { ...live, id: "live-3", url: "http://example.invalid/3.m3u8" };
  const list = [live, second, third];
  act(() => result.current.start(live));
  options.onNamed.mockClear();

  act(() => {
    const step = result.current.step;
    step(1, list);
    step(1, list);
  });

  expect(result.current.preview?.id).toBe(third.id);
  expect(options.onNamed.mock.calls.map(([target]) => target.id)).toEqual([
    second.id,
    third.id,
  ]);
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: third.url }),
  );
});

test("stopping clears the preview anchor before the next channel step", async () => {
  const { result } = mount();
  const second = { ...live, id: "live-2", url: "http://example.invalid/2.m3u8" };
  const list = [live, second];
  act(() => {
    result.current.start(live);
    result.current.step(1, list);
    result.current.stop();
    result.current.step(1, list);
  });

  expect(result.current.preview?.id).toBe(live.id);
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(result.current.snapshot.target?.id).toBe(live.id);
});

test.each([
  ["live channel", live],
  ["movie", movie],
  ["series episode", episode],
])("reselecting the current %s does not restart playback", (_label, target) => {
  const { result } = mount();

  act(() => result.current.start(target));
  act(() => result.current.start(target));

  expect(playerMock.instances[0].play).toHaveBeenCalledOnce();
});

test("reselecting a failed live channel starts a fresh recovery session", () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() =>
    engine.emit({ type: "error", code: "PLAYER_ERROR_NOT_SUPPORTED_FILE", warmKind: null }),
  );
  expect(result.current.snapshot.phase).toBe("failed");
  act(() => result.current.start(live));
  expect(engine.play).toHaveBeenCalledTimes(2);
  expect(engine.stop).toHaveBeenCalledOnce();
  expect(result.current.snapshot).toMatchObject({ phase: "connecting", fault: null });
  expect(result.current.recovery).toMatchObject({ attempt: 0, hasPlayed: false });
});

test("owned clock progress dismisses a terminal fault when native playback resumes", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));
  act(() =>
    engine.emit({ type: "error", code: "PLAYER_ERROR_NOT_SUPPORTED_FILE", warmKind: null }),
  );
  expect(result.current.snapshot.fault).toBeTruthy();
  engine.clock.position = 5;
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(result.current.snapshot).toMatchObject({ phase: "playing", fault: null });
  expect(result.current.recovery).toMatchObject({ stage: "idle", fault: null });
  expect(engine.play).toHaveBeenCalledOnce();
  expect(engine.confirmPlayback).toHaveBeenCalledTimes(2);
});

test("clock progress cannot clear a replacement channel fault before its first picture", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));
  act(() =>
    result.current.start({ ...live, id: "replacement", url: "http://example.invalid/2.m3u8" }),
  );
  act(() =>
    engine.emit({ type: "error", code: "PLAYER_ERROR_NOT_SUPPORTED_FILE", warmKind: null }),
  );
  engine.clock.position = 5;
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(result.current.snapshot.phase).toBe("failed");
  expect(result.current.snapshot.fault).toBe("PLAYER_ERROR_NOT_SUPPORTED_FILE");
});

test("video clock progress alone cannot dismiss an unsupported audio fault", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));
  act(() =>
    engine.emit({
      type: "error",
      code: "PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC",
      warmKind: null,
    }),
  );
  engine.clock.position = 5;
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(result.current.snapshot.fault).toBe("PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC");
});

test("a replacement target accepts Play/Pause while its track capabilities load", () => {
  const { result } = mount();
  act(() => result.current.start(live));
  act(() => playerMock.instances[0].emit({ type: "playing" }));
  expect(result.current.capabilities.canPause).toBe(true);

  act(() => result.current.start(movie));

  expect(result.current.snapshot.phase).toBe("connecting");
  expect(result.current.capabilities.canPause).toBe(true);
  expect(result.current.capabilities.audioTracks).toEqual([]);
  expect(result.current.capabilities.subtitleTracks).toEqual([]);
});

test.each(["failed", "ended"] as const)(
  "terminal %s playback rejects Pause and retries only when failed",
  async (phase) => {
    const { result } = mount();
    act(() => result.current.start(movie));
    const engine = playerMock.instances[0];
    act(() => {
      if (phase === "failed") {
        engine.emit({
          type: "error",
          code: "PLAYER_ERROR_NOT_SUPPORTED_FILE",
          warmKind: null,
        });
      } else if (phase === "ended") {
        engine.emit({ type: "ended" });
      }
    });

    await act(async () => {
      expect(result.current.setPlaying(false)).toBe(false);
      expect(result.current.setPlaying(true)).toBe(phase === "failed");
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(engine.play).toHaveBeenCalledTimes(phase === "failed" ? 2 : 1);
  },
);

test.each([live, movie, episode])(
  "$kind loads its first picture after Pause is requested",
  (target) => {
    const { result, options } = mount(false);
    act(() => result.current.start(target));
    const engine = playerMock.instances[0];
    expect(result.current.capabilities.canPause).toBe(true);
    act(() => {
      expect(result.current.setPlaying(false)).toBe(true);
    });
    expect(result.current.snapshot).toMatchObject({ phase: "connecting", paused: true });
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.stop).not.toHaveBeenCalled();
    act(() => engine.emit({ type: "buffering-complete" }));
    expect(result.current.snapshot).toMatchObject({ phase: "connecting", paused: true });
    act(() => engine.emit({ type: "playing" }));
    expect(engine.pause).toHaveBeenCalledOnce();
    expect(result.current.snapshot).toMatchObject({ phase: "paused", paused: true });
    expect(options.onPicture).toHaveBeenCalledWith(target);
  },
);

test.each([live, movie, episode])(
  "$kind applies the latest Play/Pause choice when loading finishes",
  (target) => {
    const { result } = mount(false);
    act(() => result.current.start(target));
    const engine = playerMock.instances[0];
    act(() => {
      result.current.togglePlaying();
      result.current.togglePlaying();
    });
    expect(result.current.snapshot).toMatchObject({ phase: "connecting", paused: false });
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    act(() => engine.emit({ type: "playing" }));
    expect(result.current.snapshot).toMatchObject({ phase: "playing", paused: false });
    expect(engine.pause).not.toHaveBeenCalled();
  },
);

test.each([live, movie, episode])(
  "$kind defers a pause during buffering without suppressing recovery",
  (target) => {
    const { result } = mount(false);
    const engine = playerMock.instances[0];
    act(() => result.current.start(target));
    act(() => engine.emit({ type: "playing" }));
    act(() => engine.emit({ type: "buffering-start" }));
    act(() => result.current.setPlaying(false));
    expect(result.current.snapshot).toMatchObject({ phase: "rebuffering", paused: true });
    expect(engine.pause).not.toHaveBeenCalled();
    act(() => engine.emit({ type: "paused" }));
    expect(result.current.snapshot).toMatchObject({ phase: "rebuffering", paused: true });
    act(() => engine.emit({ type: "buffering-complete" }));
    expect(engine.pause).toHaveBeenCalledOnce();
    expect(result.current.snapshot).toMatchObject({ phase: "paused", paused: true });
  },
);

test.each([live, movie, episode])(
  "$kind preserves Pause while a failed connection is reopened",
  async (target) => {
    const { result } = mount(false);
    const engine = playerMock.instances[0];
    act(() => result.current.start(target));
    act(() => engine.emit({ type: "playing" }));
    await act(async () => {
      engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: null });
      await vi.advanceTimersByTimeAsync(1000);
    });
    act(() => result.current.setPlaying(false));
    expect(result.current.snapshot.paused).toBe(true);
    expect(["connecting", "recovering"]).toContain(result.current.snapshot.phase);
    expect(engine.pause).not.toHaveBeenCalled();
    const opens = engine.play.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(engine.play.mock.calls.length).toBeGreaterThan(1);
    expect(engine.play).toHaveBeenCalledTimes(opens);
    expect(result.current.snapshot.paused).toBe(true);
    engine.pause.mockClear();
    act(() => engine.emit({ type: "playing" }));
    expect(result.current.snapshot).toMatchObject({ phase: "paused", paused: true });
    expect(engine.pause).toHaveBeenCalledOnce();
  },
);

test("a new target clears a queued pause while retuning preserves it", () => {
  const { result } = mount(false);
  act(() => result.current.start(movie));
  act(() => result.current.setPlaying(false));
  act(() => result.current.retune());
  expect(result.current.snapshot).toMatchObject({ phase: "connecting", paused: true });
  act(() => result.current.start(episode));
  expect(result.current.snapshot).toMatchObject({ phase: "connecting", paused: false });
  act(() => result.current.stop());
  expect(result.current.snapshot).toMatchObject({ phase: "idle", paused: false });
});

test.each([live, movie, episode])(
  "$kind retains picture history when the same target is retuned",
  (target) => {
    const { result } = mount(false);
    const engine = playerMock.instances[0];
    act(() => result.current.start(target));
    act(() => engine.emit({ type: "playing" }));
    act(() => result.current.retune());
    expect(result.current.snapshot.phase).toBe("connecting");
    expect(result.current.recovery).toMatchObject({ hasPlayed: true, statusVisible: true });
    act(() => result.current.stop());
    act(() => result.current.start(target));
    expect(result.current.recovery.hasPlayed).toBe(false);
  },
);

test("an engine that rejects a deferred pause reports the existing pause availability message", () => {
  const { result, options } = mount(false);
  const engine = playerMock.instances[0];
  act(() => result.current.start(movie));
  act(() => result.current.setPlaying(false));
  engine.pause.mockReturnValue(false);
  act(() => engine.emit({ type: "playing" }));
  expect(result.current.snapshot).toMatchObject({ phase: "playing", paused: false });
  expect(options.onMessage).toHaveBeenCalledWith("deck.pauseUnavailable");
});

test.each([live, movie, episode])(
  "$kind retains a loading Pause until the ready engine accepts it",
  (target) => {
    const { result, options } = mount(false);
    const engine = playerMock.instances[0];
    act(() => result.current.start(target));
    engine.canPause.mockReturnValue(false);
    act(() => result.current.setPlaying(false));
    act(() => engine.emit({ type: "playing" }));
    expect(result.current.snapshot.paused).toBe(true);
    expect(engine.pause).not.toHaveBeenCalled();
    expect(options.onMessage).not.toHaveBeenCalledWith("deck.pauseUnavailable");
    engine.canPause.mockReturnValue(true);
    act(() => vi.advanceTimersByTime(target.mode === "live" ? 2000 : 1000));
    expect(engine.pause).toHaveBeenCalledOnce();
    expect(result.current.snapshot).toMatchObject({ phase: "paused", paused: true });
    expect(engine.resumePlayback).not.toHaveBeenCalled();
  },
);

test.each(["resume", "replacement"] as const)(
  "%s cancels a Pause waiting for native readiness",
  (action) => {
    const { result } = mount(false);
    const engine = playerMock.instances[0];
    act(() => result.current.start(movie));
    engine.canPause.mockReturnValue(false);
    act(() => result.current.setPlaying(false));
    act(() => engine.emit({ type: "playing" }));
    expect(result.current.snapshot.paused).toBe(true);
    engine.canPause.mockReturnValue(true);
    if (action === "resume") act(() => result.current.setPlaying(true));
    else act(() => result.current.start(episode));
    act(() => vi.advanceTimersByTime(1000));
    expect(engine.pause).not.toHaveBeenCalled();
    expect(result.current.snapshot.paused).toBe(false);
    expect(result.current.snapshot.phase).toBe(action === "resume" ? "playing" : "connecting");
  },
);

test("target equality includes playlist and URL and clears a pending preview", async () => {
  const { result } = mount();
  const preview = { ...live, id: "live-2", url: "http://example.invalid/preview.m3u8" };
  act(() => result.current.start(live));
  act(() => playerMock.instances[0].emit({ type: "playing" }));
  act(() => result.current.step(1, [live, preview]));
  act(() => result.current.start(live));
  expect(result.current.preview).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);

  act(() => result.current.start({ ...live, playlistId: "playlist-2" }));
  act(() =>
    result.current.start({
      ...live,
      playlistId: "playlist-2",
      url: "http://example.invalid/replaced.m3u8",
    }),
  );
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(3);
});

test("the browser player follows the visible video element after a screen remount", () => {
  const { options, rerender } = mount();
  const engine = playerMock.instances[0];
  const first = options.video.current;
  const replacement = document.createElement("video");

  expect(engine.attach).toHaveBeenCalledWith(first);
  options.video.current = replacement;
  rerender(options);

  expect(engine.detach).toHaveBeenCalledOnce();
  expect(engine.attach).toHaveBeenLastCalledWith(replacement);
});

test.each([movie, episode])(
  "stopping $kind reports its own final clock before teardown",
  (target) => {
    const { result, options } = mount();
    act(() => result.current.start(target));
    playerMock.instances[0].clock = {
      ...playerMock.instances[0].clock,
      position: 47,
      duration: 120,
    };
    act(() => playerMock.instances[0].emit({ type: "playing" }));

    act(() => result.current.stop());

    expect(options.onStopped).toHaveBeenCalledWith(
      expect.objectContaining({ id: target.id }),
      expect.objectContaining({ position: 47, duration: 120 }),
    );
  },
);

test.each([
  {
    pair: "two movies",
    first: movie,
    next: {
      ...movie,
      id: "another-movie",
      url: "http://example.invalid/another.mp4",
      resumeAt: 0,
    },
  },
  {
    pair: "sibling episodes",
    first: progressEpisode("200", "201"),
    next: progressEpisode("200", "202"),
  },
  {
    pair: "episodes from different Series",
    first: progressEpisode("200", "201"),
    next: progressEpisode("300", "301", episode.playlistId, 73),
  },
  {
    pair: "a movie and an episode",
    first: movie,
    next: progressEpisode("200", "201"),
  },
  {
    pair: "an episode and a movie",
    first: progressEpisode("200", "201"),
    next: { ...movie, resumeAt: 45 },
  },
  {
    pair: "the same episode in different playlists",
    first: progressEpisode("200", "201"),
    next: progressEpisode("200", "201", "playlist-2"),
  },
])(
  "a failed resume cannot lend its clock between $pair or to stop callbacks",
  async ({ first, next }) => {
    const { result, options, unmount } = mount();
    const engine = playerMock.instances[0];
    const failed = { ...first, resumeAt: 2018 };
    act(() => result.current.start(failed));
    engine.clock = { ...engine.clock, position: 2018, duration: 6960 };
    act(() =>
      engine.emit({ type: "error", code: "FINITE_FORMAT_UNSUPPORTED", warmKind: null }),
    );
    act(() => result.current.stop());
    expect(options.onStopped).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: first.id, playlistId: first.playlistId }),
      expect.objectContaining({ position: null }),
    );

    act(() => result.current.start(next));
    act(() =>
      engine.emit({ type: "error", code: "FINITE_FORMAT_UNSUPPORTED", warmKind: null }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.snapshot.target?.id).toBe(next.id);
    expect(result.current.snapshot.position).toBe(next.resumeAt ?? 0);
    expect(result.current.snapshot.duration).toBeNull();
    expect(result.current.snapshot.seekRange).toBeNull();
    act(() => expect(result.current.retry()).toBe(true));
    expect(engine.play).toHaveBeenLastCalledWith(
      expect.objectContaining({ startSeconds: next.resumeAt ?? 0 }),
    );
    unmount();
    expect(options.onStopped).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: next.id, playlistId: next.playlistId }),
      expect.objectContaining({ position: null }),
    );
  },
);

test("finite targets bypass compatibility preparation and start at their resume position", () => {
  const { result } = mount(true);
  act(() => result.current.start(movie));

  expect(repairMock.prepare).not.toHaveBeenCalled();
  expect(repairMock.idleRepair).toHaveBeenCalledOnce();
  expect(playerMock.instances[0].play).toHaveBeenCalledWith({
    url: movie.url,
    browserRepair: false,
    bufferSeconds: 6,
    segmentSeconds: 3,
    mode: "finite",
    startSeconds: 25,
    quality: "adaptive",
    defaultQuality: "adaptive",
  });
});

test("a diagnosed playlist address reaches the open request when compatibility is on", async () => {
  repairMock.prepare.mockResolvedValue({
    url: "http://127.0.0.1:8123/live.m3u8",
    repaired: true,
    browser: false,
    bufferSeconds: 11,
    segmentSeconds: 7,
  });
  const { result } = mount(true);
  act(() => result.current.start(live));
  await act(async () => vi.advanceTimersByTimeAsync(0));

  expect(playerMock.instances[0].play).toHaveBeenCalledWith({
    url: "http://127.0.0.1:8123/live.m3u8",
    browserRepair: false,
    bufferSeconds: 11,
    segmentSeconds: 7,
    mode: "live",
    startSeconds: 0,
    quality: "adaptive",
    defaultQuality: "adaptive",
  });

  const engine = playerMock.instances[0];
  const tracks: MediaTrack[] = [
    {
      id: "audio-en",
      identity: "audio-en",
      engineIndex: 1,
      kind: "audio",
      language: "en",
      label: "English",
      selected: true,
    },
    {
      id: "subtitle-en",
      identity: "subtitle-en",
      engineIndex: 2,
      kind: "subtitle",
      language: "en",
      label: "English",
      selected: true,
    },
  ];
  engine.getTracks.mockReturnValue(tracks);
  engine.selectTrack.mockReturnValue(true);
  engine.clock = {
    ...engine.clock,
    position: 600,
    duration: null,
    seekableStart: 0,
    seekableEnd: 1200,
  };
  act(() => engine.emit({ type: "playing" }));
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current.snapshot.seekRange).toEqual({
    startSeconds: 0,
    endSeconds: 1200,
    liveEdge: false,
  });
  expect(result.current.capabilities.audioTracks).toEqual([tracks[0]]);
  expect(result.current.capabilities.subtitleTracks).toEqual([tracks[1]]);
  act(() => result.current.selectTrack("audio", 1, { identity: "audio-en" }));
  act(() => result.current.selectTrack("subtitle", 2, { identity: "subtitle-en" }));
  expect(engine.selectTrack).toHaveBeenCalledWith("audio", 1);
  expect(engine.selectTrack).toHaveBeenCalledWith("subtitle", 2);
  act(() => engine.emit({ type: "subtitle", text: "Caption", durationMs: 2000 }));
  expect(result.current.subtitleCue).toBe("Caption");
  act(() => result.current.seekTo(300));
  act(() => result.current.flushSeek());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(engine.seekTo).toHaveBeenCalledWith(300);
});

test("a warm engine fault is fixed in place before anything is torn down", () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  engine.warmRecover.mockReturnValue(true);
  act(() => engine.emit({ type: "error", code: "network unreachable", warmKind: "network" }));

  expect(engine.warmRecover).toHaveBeenCalledWith("network");
  expect(engine.play).toHaveBeenCalledTimes(1);
  expect(result.current.recovery.stage).toBe("warm");

  act(() => engine.emit({ type: "playing" }));
  expect(result.current.snapshot.phase).toBe("playing");
});

test("a fault compatibility mode can explain reopens through the repaired address", async () => {
  repairMock.prepare.mockResolvedValue({
    url: "http://127.0.0.1:8123/live.m3u8",
    repaired: true,
    browser: false,
    bufferSeconds: 11,
    segmentSeconds: 7,
  });
  const { result } = mount(true);
  act(() => result.current.start(live));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  const engine = playerMock.instances[0];
  expect(engine.play).toHaveBeenCalledTimes(1);

  act(() => engine.emit({ type: "error", code: "manifestLoadError", warmKind: null }));
  await act(async () => vi.advanceTimersByTimeAsync(0));

  expect(repairMock.prepare).toHaveBeenCalledWith(live.url, live.playlistId, true);
  expect(engine.play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: "http://127.0.0.1:8123/live.m3u8" }),
  );
});

test("recovery applies diagnosed buffer measurements to the reopen and its deadline", async () => {
  playerMock.tizen = true;
  repairMock.prepare.mockReturnValueOnce(null).mockResolvedValueOnce({
    ...cachedPreparation,
    url: "http://127.0.0.1:8123/live.m3u8",
    repaired: true,
    bufferSeconds: 31,
    segmentSeconds: 30,
  });
  const { result } = mount(true);
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  expect(engine.play).toHaveBeenLastCalledWith(
    expect.objectContaining({ bufferSeconds: 6, segmentSeconds: 3 }),
  );
  await act(async () => {
    engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: null });
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(engine.play).toHaveBeenLastCalledWith(
    expect.objectContaining({
      url: "http://127.0.0.1:8123/live.m3u8",
      bufferSeconds: 31,
      segmentSeconds: 30,
    }),
  );
  act(() => engine.emit({ type: "playing" }));
  act(() => engine.emit({ type: "buffering-start" }));
  await act(async () => vi.advanceTimersByTimeAsync(44_999));
  expect(result.current.recovery.stage).toBe("buffering");
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(result.current.recovery).toMatchObject({
    stage: "waiting",
    cause: "reported-buffer",
  });
});

test.each([false, true])(
  "disabling compatibility rebuilds a repaired request and preserves paused intent: %s",
  async (paused) => {
    playerMock.tizen = true;
    repairMock.prepare.mockReturnValueOnce({
      ...cachedPreparation,
      url: "http://127.0.0.1:8123/live.m3u8",
      repaired: true,
    });
    const { result, rerender, options } = mount(true);
    act(() => result.current.start(live));
    const engine = playerMock.instances[0];
    act(() => engine.emit({ type: "playing" }));
    if (paused) act(() => result.current.setPlaying(false));

    rerender({ ...options, compatibility: false });
    expect(repairMock.stopRepair).toHaveBeenCalledOnce();
    expect(engine.play).toHaveBeenCalledTimes(2);
    expect(engine.play).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: live.url, browserRepair: false }),
    );
    act(() => engine.emit({ type: "playing" }));
    expect(result.current.snapshot.paused).toBe(paused);
    await act(async () => {
      engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: null });
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(repairMock.prepare).toHaveBeenCalledTimes(1);
    expect(engine.play.mock.calls.slice(1).every(([request]) => request.url === live.url)).toBe(
      true,
    );
  },
);

test("disabling browser compatibility removes the repairing loader from the current request", () => {
  repairMock.prepare.mockReturnValueOnce({
    ...cachedPreparation,
    repaired: true,
    browser: true,
  });
  const { result, rerender, options } = mount(true);
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  expect(engine.play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: live.url, browserRepair: true }),
  );
  act(() => engine.emit({ type: "playing" }));
  rerender({ ...options, compatibility: false });
  expect(engine.play).toHaveBeenCalledTimes(2);
  expect(engine.play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: live.url, browserRepair: false }),
  );
  expect(repairMock.prepare).toHaveBeenCalledTimes(1);
});

test("compatibility changes update a healthy session without retuning it", async () => {
  playerMock.tizen = true;
  const { result, rerender, options } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));
  rerender({ ...options, compatibility: true });
  expect(engine.play).toHaveBeenCalledTimes(1);
  expect(repairMock.prepare).not.toHaveBeenCalled();
  rerender({ ...options, compatibility: false });
  await act(async () => {
    engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: null });
  });
  expect(repairMock.prepare).not.toHaveBeenCalled();
  expect(engine.play).toHaveBeenCalledTimes(1);
  act(() => engine.emit({ type: "playing" }));
  rerender({ ...options, compatibility: true });
  await act(async () => {
    engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: null });
  });
  expect(repairMock.prepare).toHaveBeenCalledWith(live.url, live.playlistId, true);
});

test.each([false, true])(
  "disabling compatibility fences an outstanding diagnosis with a repaired result: %s",
  async (repaired) => {
    let finish = (_value: typeof cachedPreparation | null) => {};
    repairMock.prepare.mockReturnValueOnce(null).mockReturnValueOnce(
      new Promise<typeof cachedPreparation | null>((resolve) => {
        finish = resolve;
      }),
    );
    const { result, rerender, options } = mount(true);
    act(() => result.current.start(live));
    const engine = playerMock.instances[0];
    act(() => engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: null }));
    expect(result.current.recovery.stage).toBe("compatibility");
    act(() => engine.emit({ type: "buffering-start" }));
    expect(result.current.recovery.stage).toBe("buffering");
    rerender({ ...options, compatibility: false });
    expect(engine.play).toHaveBeenCalledTimes(2);
    await act(async () => {
      finish(
        repaired
          ? {
              ...cachedPreparation,
              url: "http://127.0.0.1:8123/obsolete.m3u8",
              repaired: true,
            }
          : null,
      );
    });
    expect(engine.play).toHaveBeenCalledTimes(2);
    expect(engine.play).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: live.url, browserRepair: false }),
    );
    expect(result.current.recovery.stage).toBe("buffering");
  },
);

test("disabling compatibility fences initial preparation and opens the upstream immediately", async () => {
  let finish = (_value: typeof cachedPreparation) => {};
  repairMock.prepare.mockReturnValueOnce(
    new Promise<typeof cachedPreparation>((resolve) => {
      finish = resolve;
    }),
  );
  const { result, rerender, options } = mount(true);
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  expect(engine.play).not.toHaveBeenCalled();
  rerender({ ...options, compatibility: false });
  expect(engine.play).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ url: live.url, browserRepair: false }),
  );
  await act(async () => {
    finish({
      ...cachedPreparation,
      url: "http://127.0.0.1:8123/obsolete.m3u8",
      repaired: true,
    });
  });
  expect(engine.play).toHaveBeenCalledTimes(1);
});

test("HTTP pages retry failed HTTPS media once over HTTP, and only once per session", async () => {
  const secureMovie = { ...movie, url: "https://example.invalid/movie.mp4" };
  const { result } = mount();
  act(() => result.current.start(secureMovie));
  act(() =>
    playerMock.instances[0].emit({ type: "error", code: "manifestLoadError", warmKind: null }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));

  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: "http://example.invalid/movie.mp4" }),
  );
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);

  // The second fault in the same session must not try the fallback again.
  act(() =>
    playerMock.instances[0].emit({ type: "error", code: "manifestLoadError", warmKind: null }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
  expect(result.current.recovery.stage).toBe("waiting");
});

test("HTTP finite media retries once through the local relay at the current clock", async () => {
  const { result } = mount();
  act(() => result.current.start(movie));
  playerMock.instances[0].clock = { ...playerMock.instances[0].clock, position: 42 };
  act(() => playerMock.instances[0].emit({ type: "playing" }));
  act(() =>
    playerMock.instances[0].emit({ type: "error", code: "manifestLoadError", warmKind: null }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));

  const relayed = new URL("/__openiptv_http_relay__", window.location.origin);
  relayed.searchParams.set("url", movie.url);
  expect(playerMock.instances[0].play).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: relayed.toString(), startSeconds: 42 }),
  );
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
});

test("packaged TV fallback stays direct because no local relay exists", () => {
  expect(httpFallback("https://provider.example/movie.mp4", "file:", "null")).toBe(
    "http://provider.example/movie.mp4",
  );
  expect(httpFallback("http://provider.example/movie.mp4", "file:", "null")).toBe("");
});

test.each(["webos", "titan", "vidaa", "vizio", "vega"])(
  "%s does not try the development relay when hosted over HTTP",
  (target) => {
    const marker = document.createElement("meta");
    marker.name = "openiptv-platform";
    marker.content = target;
    document.head.append(marker);
    try {
      expect(canUseHttpFallback()).toBe(false);
    } finally {
      marker.remove();
    }
  },
);

test("an undecodable format is terminal and is never retried", async () => {
  const { result } = mount();
  act(() => result.current.start(movie));
  act(() =>
    playerMock.instances[0].emit({
      type: "error",
      code: "PLAYER_ERROR_NOT_SUPPORTED_FILE",
      warmKind: null,
    }),
  );

  expect(result.current.snapshot.phase).toBe("failed");
  expect(result.current.snapshot.fault).toBe("PLAYER_ERROR_NOT_SUPPORTED_FILE");
  act(() => vi.advanceTimersByTime(120_000));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);
});

test("a terminal finite error can be retried with OK while continuous recovery is off", async () => {
  const { result } = mount();
  act(() => result.current.start(movie));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "error", code: "FINITE_FORMAT_UNSUPPORTED", warmKind: null }));
  await act(async () => vi.advanceTimersByTimeAsync(120000));
  expect(result.current.snapshot.phase).toBe("failed");
  expect(engine.play).toHaveBeenCalledOnce();

  act(() => expect(result.current.retry()).toBe(true));
  expect(engine.play).toHaveBeenCalledTimes(2);
  act(() => engine.emit({ type: "error", code: "FINITE_FORMAT_UNSUPPORTED", warmKind: null }));
  expect(result.current.recovery.stage).toBe("terminal");
  await act(async () => vi.advanceTimersByTimeAsync(30000));
  expect(engine.play).toHaveBeenCalledTimes(2);
});

test("finite pause resumes in place and a coalesced seek never adds a preview pause", async () => {
  const { result } = mount();
  act(() => result.current.start(movie));
  act(() => playerMock.instances[0].emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  expect(playerMock.instances[0].pause).toHaveBeenCalledOnce();
  expect(result.current.snapshot.phase).toBe("paused");

  act(() => result.current.setPlaying(true));
  expect(playerMock.instances[0].resumePlayback).toHaveBeenCalledOnce();

  act(() => {
    result.current.seekBy(10);
    result.current.seekBy(10);
  });
  expect(playerMock.instances[0].pause).toHaveBeenCalledTimes(1);
  expect(result.current.quickSeek?.deltaSeconds).toBe(20);
  expect(playerMock.instances[0].seekTo).not.toHaveBeenCalled();

  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
  expect(playerMock.instances[0].seekTo).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(playerMock.instances[0].seekTo).toHaveBeenCalledWith(20);
  expect(playerMock.instances[0].pause).toHaveBeenCalledTimes(1);
  expect(playerMock.instances[0].resumePlayback).toHaveBeenCalledTimes(2);
  expect(result.current.quickSeek).toBeNull();
});

test("a held seek stays a preview until release settles the final target", async () => {
  const { result } = mount();
  act(() => result.current.start(movie));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.seekBy(10, true));
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(engine.seekTo).not.toHaveBeenCalled();
  expect(engine.pause).not.toHaveBeenCalled();
  act(() => result.current.seekTo(30, true));
  act(() => result.current.settleSeek());
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
  expect(engine.seekTo).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(30);
});

test.each([movie, live])(
  "a known $kind range accepts a new seek while buffering",
  async (target) => {
    const { result } = mount();
    const engine = playerMock.instances[0];
    engine.clock = {
      ...engine.clock,
      position: 60,
      duration: target.mode === "finite" ? 1200 : null,
      seekableStart: 0,
      seekableEnd: 1200,
      engineLiveEdge: 1200,
    };
    act(() => result.current.start(target));
    act(() => engine.emit({ type: "playing" }));
    act(() => result.current.seekTo(90));
    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS));
    act(() => engine.emit({ type: "buffering-start" }));
    expect(result.current.snapshot.seekRange).toBeTruthy();
    act(() => result.current.seekTo(120));
    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS));
    expect(engine.seekTo.mock.calls.map(([seconds]) => seconds)).toEqual([90, 120]);
  },
);

test.each(["ready", "empty"] as const)(
  "known playback options survive a native seek until %s metadata settles",
  async (discovery) => {
    playerMock.tizen = true;
    const { result } = mount();
    const engine = playerMock.instances[0];
    const track = (
      kind: "audio" | "subtitle",
      engineIndex: number,
      language: string,
      selected = false,
    ): MediaTrack => ({
      id: `${kind}-${language}`,
      identity: `${kind}|${language}`,
      kind,
      engineIndex,
      language,
      label: language,
      selected,
    });
    const knownTracks = [
      track("audio", 0, "en", true),
      track("audio", 1, "fr"),
      track("subtitle", 2, "en", true),
      track("subtitle", 3, "de"),
    ];
    const knownRenditions = [
      { id: "720", engineIndex: 0, width: 1280, height: 720, bitrate: 2_000_000 },
      { id: "1080", engineIndex: 1, width: 1920, height: 1080, bitrate: 6_000_000 },
    ];
    const quality = fixedStreamQuality(knownRenditions[1]);
    let tracks = knownTracks;
    let renditions = knownRenditions;
    engine.getTracks.mockImplementation(() => tracks);
    engine.getQualityRenditions.mockImplementation(() => renditions);
    engine.selectTrack.mockImplementation((kind: "audio" | "subtitle", index: number | null) => {
      tracks = tracks.map((item) => ({
        ...item,
        selected: item.kind === kind ? item.engineIndex === index : item.selected,
      }));
      return true;
    });
    engine.selectQuality.mockReturnValue(discovery === "ready");
    engine.clock = { ...engine.clock, position: 60, duration: 1200 };
    act(() => result.current.start(movie));
    act(() => {
      engine.emit({ type: "tracks", tracks });
      engine.emit({ type: "qualities", renditions, loading: false });
      engine.emit({ type: "playing" });
    });
    engine.selectTrack.mockClear();
    engine.selectQuality.mockClear();
    let finish!: (moved: boolean) => void;
    engine.seekTo.mockImplementation(() => new Promise<boolean>((resolve) => {
      finish = resolve;
    }));
    act(() => {
      result.current.seekTo(300);
      result.current.flushSeek();
      tracks = [];
      renditions = [];
      engine.emit({ type: "tracks", tracks });
      engine.emit({ type: "qualities", renditions, loading: true });
      engine.emit({ type: "buffering-start" });
    });
    expect(result.current.capabilities.audioTracks).toHaveLength(2);
    expect(result.current.capabilities.subtitleTracks).toHaveLength(2);
    expect(result.current.quality?.renditions).toEqual(knownRenditions);
    act(() => {
      expect(result.current.selectTrack("audio", 1, {
        identity: knownTracks[1].identity,
      })).toBe(true);
      expect(result.current.selectTrack("subtitle", 3, {
        identity: knownTracks[3].identity,
      })).toBe(true);
      expect(result.current.selectQuality?.(quality)).toBe(true);
    });
    expect(engine.selectTrack).not.toHaveBeenCalled();
    expect(engine.selectQuality).not.toHaveBeenCalled();
    expect(result.current.queuedTrackChoices?.audio?.identity).toBe(knownTracks[1].identity);
    expect(result.current.queuedTrackChoices?.subtitle?.identity).toBe(knownTracks[3].identity);
    expect(result.current.quality?.queued).toBe(true);
    tracks = discovery === "ready"
      ? knownTracks.map((item) => ({
        ...item,
        id: `refreshed-${item.id}`,
        engineIndex: item.engineIndex + 10,
      }))
      : [];
    renditions = discovery === "ready" ? knownRenditions : [];
    act(() => {
      engine.emit({ type: "tracks", tracks });
      engine.emit({ type: "qualities", renditions, loading: false });
    });
    expect(engine.selectTrack).not.toHaveBeenCalled();
    expect(engine.selectQuality).not.toHaveBeenCalled();
    engine.clock = { ...engine.clock, position: 300 };
    await act(async () => {
      engine.emit({ type: "playing" });
      finish(true);
      await Promise.resolve();
    });
    expect(result.current.seeking).toBe(false);
    if (discovery === "ready") {
      expect(engine.selectTrack).toHaveBeenCalledWith("audio", 11);
      expect(engine.selectTrack).toHaveBeenCalledWith("subtitle", 13);
      expect(engine.selectQuality).toHaveBeenCalledWith(quality, expect.any(String));
      expect(result.current.queuedTrackChoices?.audio).toBeNull();
      expect(result.current.queuedTrackChoices?.subtitle).toBeNull();
      expect(result.current.quality?.queued).toBe(false);
    } else {
      expect(engine.selectTrack).not.toHaveBeenCalled();
      expect(result.current.capabilities.audioTracks).toHaveLength(0);
      expect(result.current.capabilities.subtitleTracks).toHaveLength(0);
      expect(result.current.quality?.renditions).toHaveLength(0);
    }
  },
);

test("a native finite seek retains only the latest target and applies Pause after the final move", async () => {
  playerMock.tizen = true;
  const { result } = mount();
  const engine = playerMock.instances[0];
  engine.clock = { ...engine.clock, position: 60, duration: 1200 };
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  engine.play.mockClear();
  engine.stop.mockClear();
  const finishes: Array<(moved: boolean) => void> = [];
  engine.seekTo.mockImplementation(
    () => new Promise<boolean>((resolve) => finishes.push(resolve)),
  );
  act(() => {
    result.current.seekTo(300);
    result.current.flushSeek();
  });
  engine.clock = { ...engine.clock, position: null, duration: null };
  act(() => engine.emit({ type: "buffering-start" }));
  expect(result.current.snapshot.seekRange?.endSeconds).toBe(1200);
  expect(result.current.snapshot.position).toBe(60);
  act(() => {
    result.current.seekTo(360);
    result.current.flushSeek();
  });
  act(() => {
    result.current.seekTo(400);
    result.current.flushSeek();
  });
  act(() => result.current.setPlaying(false));
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(300);
  expect(engine.play).not.toHaveBeenCalled();
  expect(engine.stop).not.toHaveBeenCalled();
  expect(engine.pause).not.toHaveBeenCalled();
  expect(result.current.seeking).toBe(true);
  expect(result.current.seekTarget).toBe(400);
  engine.clock = { ...engine.clock, position: 300, duration: 1200 };
  await act(async () => {
    engine.emit({ type: "buffering-complete" });
    engine.emit({ type: "playing" });
    finishes[0](true);
    await Promise.resolve();
  });
  expect(engine.seekTo.mock.calls.map(([position]) => position)).toEqual([300, 400]);
  expect(result.current.seeking).toBe(true);
  expect(result.current.seekTarget).toBe(400);
  expect(result.current.snapshot.paused).toBe(true);

  engine.clock = { ...engine.clock, position: 400 };
  await act(async () => {
    engine.emit({ type: "buffering-complete" });
    engine.emit({ type: "playing" });
    finishes[1](true);
    await Promise.resolve();
  });
  expect(result.current.seeking).toBe(false);
  expect(result.current.seekTarget).toBeNull();
  expect(result.current.snapshot.paused).toBe(true);
  expect(result.current.snapshot.position).toBe(400);
  expect(result.current.snapshot.phase).toBe("paused");
  expect(engine.pause).toHaveBeenCalledOnce();
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  expect(engine.play).not.toHaveBeenCalled();
  expect(engine.stop).not.toHaveBeenCalled();
});

test.each([
  { target: movie, route: "seekBy" },
  { target: movie, route: "seekTo" },
  { target: episode, route: "seekBy" },
  { target: episode, route: "seekTo" },
  { target: live, route: "seekBy" },
  { target: live, route: "seekTo" },
] as const)(
  "$target.kind $route waits for idle after spaced presses and a direction reversal",
  async ({ target, route }) => {
    const { result } = mount();
    const engine = playerMock.instances[0];
    engine.clock = {
      ...engine.clock,
      position: 60,
      duration: target.mode === "live" ? null : 1200,
      seekableStart: 0,
      seekableEnd: 1200,
      engineLiveEdge: 1200,
    };
    act(() => result.current.start(target));
    act(() => engine.emit({ type: "playing" }));
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.snapshot.position).toBe(60);
    expect(result.current.snapshot.seekRange).toEqual(
      expect.objectContaining({ startSeconds: 0, endSeconds: 1200 }),
    );
    engine.seekTo.mockClear();
    engine.pause.mockClear();
    engine.resumePlayback.mockClear();

    act(() => result.current[route](route === "seekBy" ? 10 : 70));
    if (route === "seekBy") {
      expect(result.current.quickSeek).toEqual({ deltaSeconds: 10, targetSeconds: 70 });
    }
    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
    expect(engine.seekTo).not.toHaveBeenCalled();

    act(() => result.current[route](route === "seekBy" ? 10 : 80));
    if (route === "seekBy") {
      expect(result.current.quickSeek).toEqual({ deltaSeconds: 20, targetSeconds: 80 });
    }
    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
    expect(engine.seekTo).not.toHaveBeenCalled();

    act(() => result.current[route](route === "seekBy" ? -10 : 70));
    if (route === "seekBy") {
      expect(result.current.quickSeek).toEqual({ deltaSeconds: 10, targetSeconds: 70 });
    }
    expect(engine.seekTo).not.toHaveBeenCalled();
    expect(result.current.snapshot.phase).toBe("playing");
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
    expect(engine.seekTo).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.resumePlayback).toHaveBeenCalledOnce();
    expect(result.current.snapshot.phase).toBe("playing");
    expect(result.current.quickSeek).toBeNull();
  },
);

test("an originally paused seek resumes after settling", async () => {
  const { result } = mount();
  const engine = playerMock.instances[0];
  engine.clock = { ...engine.clock, position: 60, duration: 1200 };
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current.snapshot.seekRange).toEqual({
    startSeconds: 0,
    endSeconds: 1200,
    liveEdge: false,
  });
  act(() => result.current.setPlaying(false));
  expect(result.current.snapshot.phase).toBe("paused");
  engine.pause.mockClear();
  engine.resumePlayback.mockClear();
  engine.seekTo.mockClear();

  act(() => result.current.seekBy(10));
  expect(result.current.quickSeek?.targetSeconds).toBe(70);
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
  expect(engine.seekTo).not.toHaveBeenCalled();
  act(() => result.current.seekBy(-10));
  expect(result.current.quickSeek?.targetSeconds).toBe(60);
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
  expect(engine.seekTo).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));

  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(60);
  expect(engine.pause).not.toHaveBeenCalled();
  expect(engine.resumePlayback).toHaveBeenCalledOnce();
  expect(result.current.snapshot).toMatchObject({ phase: "playing", paused: false });
  expect(result.current.quickSeek).toBeNull();
});

test.each(["stop", "replacement", "unmount"] as const)(
  "%s cancels a seek that has not settled",
  async (action) => {
    const { result, unmount } = mount();
    const engine = playerMock.instances[0];
    engine.clock = { ...engine.clock, position: 60, duration: 1200 };
    act(() => result.current.start(movie));
    act(() => engine.emit({ type: "playing" }));
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.snapshot.seekRange).not.toBeNull();
    engine.seekTo.mockClear();
    engine.resumePlayback.mockClear();

    act(() => result.current.seekBy(10));
    expect(result.current.quickSeek?.targetSeconds).toBe(70);
    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
    expect(engine.seekTo).not.toHaveBeenCalled();
    if (action === "stop") act(() => result.current.stop());
    else if (action === "replacement") act(() => result.current.start(episode));
    else unmount();
    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS + 1));

    expect(engine.seekTo).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    if (action !== "unmount") {
      expect(result.current.quickSeek).toBeNull();
      expect(result.current.snapshot.target?.id ?? null).toBe(
        action === "replacement" ? episode.id : null,
      );
    }
  },
);

test("a pause before the first picture stays in the connecting phase", () => {
  const { result } = mount();
  act(() => result.current.start(movie));

  act(() => playerMock.instances[0].emit({ type: "paused" }));

  expect(result.current.snapshot.phase).toBe("connecting");
});

test("an engine initiated pause publishes the paused phase", () => {
  const { result } = mount();
  act(() => result.current.start(movie));
  act(() => playerMock.instances[0].emit({ type: "playing" }));

  act(() => playerMock.instances[0].emit({ type: "paused" }));

  expect(result.current.snapshot.phase).toBe("paused");
});

test("a stale seek completion cannot mutate a newer target", async () => {
  const { result, options } = mount();
  const engine = playerMock.instances[0];
  engine.clock = { ...engine.clock, position: 60, duration: 1200 };
  act(() => result.current.start(movie));
  act(() => engine.emit({ type: "playing" }));
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current.snapshot.seekRange).not.toBeNull();
  let finish: ((moved: boolean) => void) | undefined;
  engine.seekTo.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  act(() => result.current.seekTo(50));
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS));
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(50);
  expect(finish).toBeTypeOf("function");
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  act(() => result.current.start(episode));
  const replacement = result.current.snapshot;
  await act(async () => finish?.(false));

  expect(result.current.snapshot).toEqual(replacement);
  expect(result.current.snapshot.target?.id).toBe(episode.id);
  expect(result.current.snapshot.phase).toBe("connecting");
  expect(options.onMessage).not.toHaveBeenCalled();
  expect(engine.resumePlayback).not.toHaveBeenCalled();
});

test("a stale Go live completion cannot retune a newer target", async () => {
  const { result } = mount();
  const next = { ...live, id: "live-2", url: "http://example.invalid/next.m3u8" };
  act(() => result.current.start(live));
  playerMock.instances[0].clock = {
    ...playerMock.instances[0].clock,
    position: 20,
    seekableStart: 0,
    /* The window has to clear the usefulness floor for Go live to queue at all. */
    seekableEnd: 1000,
    engineLiveEdge: 1000,
  };
  act(() => vi.advanceTimersByTime(2_000));
  let finish: ((moved: boolean) => void) | undefined;
  playerMock.instances[0].seekTo.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finish = resolve;
    }),
  );
  act(() => result.current.goLive());
  expect(playerMock.instances[0].seekTo).toHaveBeenCalledOnce();
  act(() => result.current.start(next));
  await act(async () => finish?.(false));

  expect(result.current.snapshot.target?.id).toBe(next.id);
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(2);
});

test("finite timing is exposed and completion does not retry", async () => {
  const { result, options } = mount();
  act(() => result.current.start(movie));
  playerMock.instances[0].clock = {
    ...playerMock.instances[0].clock,
    position: 40,
    duration: 120,
  };
  act(() => playerMock.instances[0].emit({ type: "playing" }));
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current.snapshot.position).toBe(40);
  expect(result.current.snapshot.duration).toBe(120);

  act(() => playerMock.instances[0].emit({ type: "ended" }));
  expect(options.onEnded).toHaveBeenCalledWith(expect.objectContaining({ id: movie.id }));
  expect(options.onStopped).not.toHaveBeenCalled();
  expect(result.current.snapshot.phase).toBe("idle");
  expect(result.current.snapshot.target).toBeNull();
  expect(result.current.shown).toBeNull();
  expect(playerMock.instances[0].stop).toHaveBeenCalledOnce();
  act(() => vi.advanceTimersByTime(60_000));
  expect(playerMock.instances[0].play).toHaveBeenCalledTimes(1);
});

test("live completion remains an error and retains automatic retry", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "ended" }));
  // The relay fallback takes the first corrective step, the schedule the rest.
  await act(async () => vi.advanceTimersByTimeAsync(4_000));
  await act(async () => vi.advanceTimersByTimeAsync(4_000));
  expect(engine.play.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(result.current.snapshot.phase).not.toBe("ended");
});

test("a frozen playhead becomes a fault through the coordinator", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  engine.clock = { ...engine.clock, position: 12 };
  act(() => engine.emit({ type: "playing" }));
  expect(result.current.snapshot.phase).toBe("playing");

  // Nothing moves for twelve seconds of sampling: one tick to learn the position, then
  // four silent ticks before the limit is reached.
  act(() => vi.advanceTimersByTime(16_000));
  expect(result.current.recovery.cause).toBe("frozen-playhead");
  expect(result.current.snapshot.phase).toBe("recovering");
});

test("going off screen suspends the engine and returning coordinates one restore", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));

  const hidden = Object.getOwnPropertyDescriptor(document, "hidden");
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  try {
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(engine.hide).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(60_000));
    expect(engine.play).toHaveBeenCalledTimes(1);
  } finally {
    if (hidden) Object.defineProperty(document, "hidden", hidden);
    else Reflect.deleteProperty(document, "hidden");
  }
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(engine.show).toHaveBeenCalledOnce();
});

test("Android ignores a saved Samsung compatibility preference", () => {
  window.OpenIPTVAndroid = { postMessage: vi.fn() };
  try {
    const { result } = mount(true);
    act(() => result.current.start(live));
    expect(repairMock.prepare).not.toHaveBeenCalled();
    expect(playerMock.instances[0].play).toHaveBeenCalledWith(
      expect.objectContaining({ url: live.url, browserRepair: false }),
    );
  } finally {
    delete window.OpenIPTVAndroid;
  }
});

test("Android lifecycle messages suspend once without relying on DOM visibility", () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));
  const visibility = (hidden: boolean) =>
    act(() => {
      window.dispatchEvent(new CustomEvent(ANDROID_VISIBILITY_EVENT, { detail: { hidden } }));
    });
  visibility(true);
  visibility(true);
  expect(engine.hide).toHaveBeenCalledOnce();
  act(() => vi.advanceTimersByTime(60_000));
  expect(engine.play).toHaveBeenCalledOnce();
  visibility(false);
  visibility(false);
  expect(engine.show).toHaveBeenCalledOnce();
});

test("returning visible before the first picture rearms the startup watchdog", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  const hidden = Object.getOwnPropertyDescriptor(document, "hidden");
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  try {
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    act(() => vi.advanceTimersByTime(60_000));
    expect(engine.play).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(engine.play).toHaveBeenCalledTimes(2);
    expect(result.current.snapshot.phase).toBe("connecting");
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(result.current.recovery.cause).toBe("startup-timeout");
  } finally {
    if (hidden) Object.defineProperty(document, "hidden", hidden);
    else Reflect.deleteProperty(document, "hidden");
  }
});

test("a rebuffer under the status delay stays quiet, a real one announces itself", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "playing" }));

  act(() => engine.emit({ type: "buffering-start" }));
  await act(async () => vi.advanceTimersByTimeAsync(1_400));
  expect(result.current.recovery.statusVisible).toBe(false);

  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(result.current.recovery.statusVisible).toBe(true);
  expect(result.current.recovery.stage).toBe("buffering");

  act(() => engine.emit({ type: "buffering-complete" }));
  act(() => engine.emit({ type: "playing" }));
  expect(result.current.recovery.statusVisible).toBe(false);
});

test("a delayed retry counts down in the same compact state", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];
  act(() => engine.emit({ type: "error", code: "socket dropped", warmKind: null }));
  await act(async () => vi.advanceTimersByTimeAsync(0));

  expect(result.current.recovery.stage).toBe("waiting");
  expect(result.current.recovery.statusVisible).toBe(true);
  expect(result.current.recovery.retryIn).toBeGreaterThan(0);
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(result.current.recovery.retryIn).toBeLessThan(4);
});

test("continuous reconnect keeps a live channel retrying past the bounded schedule", async () => {
  const { result } = mount(false, true);
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];

  // Every bounded attempt and then some: a live session with the setting on never lands
  // on terminal while the same channel stays selected.
  for (let round = 0; round < 5; round++) {
    act(() => engine.emit({ type: "error", code: "socket dropped", warmKind: null }));
    await act(async () => vi.advanceTimersByTimeAsync(70_000));
  }

  expect(result.current.recovery.stage).not.toBe("terminal");
  expect(result.current.snapshot.phase).not.toBe("failed");
});

test("without the setting the same failures end at the bounded result", async () => {
  const { result } = mount();
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];

  for (let round = 0; round < 5; round++) {
    act(() => engine.emit({ type: "error", code: "socket dropped", warmKind: null }));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
  }

  expect(result.current.recovery.stage).toBe("terminal");
  expect(result.current.snapshot.phase).toBe("failed");
});

test("finite terminal errors stay in automatic recovery with continuous reconnect on", async () => {
  const { result } = mount(false, true);
  act(() => result.current.start(movie));
  const engine = playerMock.instances[0];

  for (let round = 0; round < 5; round++) {
    act(() =>
      engine.emit({ type: "error", code: "FINITE_FORMAT_UNSUPPORTED", warmKind: null }),
    );
    expect(result.current.snapshot.fault).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
  }

  expect(result.current.recovery.stage).not.toBe("terminal");
  expect(engine.play).toHaveBeenCalledTimes(6);
});

test("turning continuous reconnect off after the bounded budget ends its pending retry", async () => {
  const options = {
    compatibility: false,
    continuousReconnect: true,
  };
  const video = { current: document.createElement("video") };
  const base = {
    fit: "fit" as const,
    video,
    onNamed: vi.fn(),
    onPicture: vi.fn(),
    onMessage: vi.fn(),
    onEnded: vi.fn(),
    onStopped: vi.fn(),
    rememberLast: vi.fn(),
  };
  const { result, rerender } = renderHook(
    (props: typeof base & typeof options) => usePlaybackController(props),
    { initialProps: { ...base, ...options } },
  );
  act(() => result.current.start(live));
  const engine = playerMock.instances[0];

  // Exhaust the bounded retry budget while continuous recovery remains enabled.
  for (let round = 0; round < 4; round++) {
    act(() => engine.emit({ type: "error", code: "socket dropped", warmKind: null }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
  }
  act(() => engine.emit({ type: "error", code: "socket dropped", warmKind: null }));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(result.current.recovery.stage).toBe("waiting");

  rerender({ ...base, compatibility: false, continuousReconnect: false });
  expect(result.current.recovery.stage).toBe("terminal");
  expect(result.current.snapshot.phase).toBe("failed");
});

const mountSeekable = (target: PlaybackTarget = movie) => {
  const mounted = mount();
  const engine = playerMock.instances[0];
  engine.clock = {
    ...engine.clock,
    position: 60,
    duration: 1200,
    seekableStart: 0,
    seekableEnd: 1200,
    engineLiveEdge: 1200,
  };
  act(() => mounted.result.current.start(target));
  act(() => engine.emit({ type: "playing" }));
  act(() => vi.advanceTimersByTime(1000));
  engine.seekTo.mockClear();
  engine.pause.mockClear();
  engine.resumePlayback.mockClear();
  return { ...mounted, engine };
};

test.each(
  [movie, episode, live].flatMap((target) =>
    [false, true].map((paused) => ({ target, kind: target.kind, paused })),
  ),
)(
  "an accepted $kind seek autoplays from prior paused $paused without a preview pause",
  async ({ target, paused }) => {
    const { result, engine } = mountSeekable(target);
    if (paused) act(() => result.current.setPlaying(false));
    engine.pause.mockClear();
    engine.resumePlayback.mockClear();
    engine.play.mockClear();
    act(() => result.current.seekTo(125));
    expect(result.current.snapshot.paused).toBe(false);
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(engine.seekTo).not.toHaveBeenCalled();
    await act(async () => {
      result.current.flushSeek();
      await Promise.resolve();
    });
    expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(125);
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.resumePlayback).toHaveBeenCalledOnce();
    expect(result.current.snapshot.paused).toBe(false);
    expect(engine.play).not.toHaveBeenCalled();
  },
);

test.each(
  [movie, episode, live].flatMap((target) =>
    [false, true].map((paused) => ({ target, kind: target.kind, paused })),
  ),
)(
  "a later Pause survives $kind readiness during a seek from prior paused $paused",
  async ({ target, paused }) => {
    const { result, engine } = mountSeekable(target);
    if (paused) act(() => result.current.setPlaying(false));
    engine.pause.mockClear();
    engine.resumePlayback.mockClear();
    let finish = (_moved: boolean) => {};
    engine.seekTo.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => {
      result.current.seekTo(125);
      result.current.flushSeek();
    });
    act(() => result.current.setPlaying(false));
    act(() => {
      engine.emit({ type: "buffering-complete" });
      engine.emit({ type: "playing" });
    });
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(result.current.snapshot.paused).toBe(true);
    engine.clock = { ...engine.clock, position: 125 };
    await act(async () => finish(true));
    expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(125);
    expect(engine.pause).toHaveBeenCalledOnce();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(result.current.snapshot.paused).toBe(true);
    expect(result.current.snapshot.position).toBe(125);
  },
);

test("a seek rejected without a usable timeline does not change playback intent", () => {
  const { result } = mount();
  act(() => result.current.start(movie));
  act(() => result.current.setPlaying(false));
  expect(result.current.snapshot.paused).toBe(true);
  act(() => {
    result.current.seekTo(125);
    result.current.flushSeek();
  });
  expect(result.current.snapshot.paused).toBe(true);
  expect(playerMock.instances[0].seekTo).not.toHaveBeenCalled();
});

test("a completed stale seek cannot resume the next playback target", async () => {
  const { result, engine } = mountSeekable();
  let finish = (_moved: boolean) => {};
  engine.seekTo.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  act(() => {
    result.current.seekTo(125);
    result.current.flushSeek();
  });
  act(() => result.current.start(episode));
  act(() => engine.emit({ type: "playing" }));
  act(() => result.current.setPlaying(false));
  engine.resumePlayback.mockClear();
  engine.play.mockClear();
  await act(async () => finish(true));
  expect(result.current.snapshot.target?.id).toBe(episode.id);
  expect(result.current.snapshot.paused).toBe(true);
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  expect(engine.play).not.toHaveBeenCalled();
});

test("a failed decoder clock at zero retains the requested position for paused recovery", async () => {
  const { result, engine } = mountSeekable();
  let finish = (_moved: boolean) => {};
  engine.seekTo.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  act(() => {
    result.current.seekTo(125);
    result.current.flushSeek();
  });
  act(() => result.current.setPlaying(false));
  engine.clock = { ...engine.clock, position: 0 };
  engine.canPause.mockReturnValue(false);
  await act(async () => {
    engine.emit({ type: "error", code: "PLAYER_ERROR_CONNECTION_FAILED", warmKind: null });
    finish(false);
    await Promise.resolve();
  });
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(result.current.snapshot.position).toBe(125);
  expect(result.current.snapshot.paused).toBe(true);
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  act(() => result.current.setPlaying(true));
  expect(engine.play).toHaveBeenLastCalledWith(expect.objectContaining({ startSeconds: 125 }));
});

test.each([
  { tizen: false, paused: false },
  { tizen: false, paused: true },
  { tizen: true, paused: false },
  { tizen: true, paused: true },
])(
  "a queued seek waits for restoration and retains pause intent with Tizen $tizen and paused $paused",
  async ({ tizen, paused }) => {
    const setHidden = mockPageVisibility();
    playerMock.tizen = tizen;
    const { result, engine } = mountSeekable();
    engine.play.mockClear();
    engine.stop.mockClear();
    act(() => result.current.seekBy(10));
    act(() => result.current.seekBy(20));
    setHidden(true);
    if (paused) act(() => result.current.setPlaying(false));
    const clock = engine.clock;
    engine.clock = {
      ...clock,
      position: null,
      duration: null,
      seekableStart: null,
      seekableEnd: null,
    };
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    act(() => result.current.flushSeek());
    expect(engine.play).not.toHaveBeenCalled();
    expect(engine.seekTo).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(engine.stop).not.toHaveBeenCalled();

    engine.clock = clock;
    setHidden(false);
    await act(async () => Promise.resolve());
    expect(engine.play).not.toHaveBeenCalled();
    expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(90);
    expect(engine.resumePlayback).toHaveBeenCalledTimes(paused ? 0 : 1);
    expect(result.current.snapshot.paused).toBe(paused);
    setHidden(false);
    expect(engine.play).not.toHaveBeenCalled();
    expect(engine.seekTo).toHaveBeenCalledOnce();
  },
);

test.each([
  { newer: false, paused: false },
  { newer: false, paused: true },
  { newer: true, paused: false },
  { newer: true, paused: true },
])(
  "an inflight browser seek defers completion with a newer intent $newer and paused $paused",
  async ({ newer, paused }) => {
    const setHidden = mockPageVisibility();
    const { result, engine } = mountSeekable();
    let finish = (_moved: boolean) => {};
    engine.seekTo.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => result.current.seekBy(10));
    act(() => result.current.flushSeek());
    expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);
    setHidden(true);
    if (newer) act(() => result.current.seekBy(20));
    if (paused) act(() => result.current.setPlaying(false));
    await act(async () => finish(true));
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(engine.seekTo).toHaveBeenCalledTimes(1);

    setHidden(false);
    await act(async () => Promise.resolve());
    expect(engine.seekTo.mock.calls.map(([seconds]) => seconds)).toEqual(
      newer ? [70, 90] : [70],
    );
    expect(engine.resumePlayback).toHaveBeenCalledTimes(paused ? 0 : 1);
    expect(result.current.snapshot.paused).toBe(paused);
    expect(result.current.seeking).toBe(false);
  },
);

test.each(
  [false, true].flatMap((newer) =>
    [false, true].map((paused) => ({ newer, paused })),
  ),
)(
  "a hidden native seek cancels preparation and restores newer target $newer with paused $paused",
  async ({ newer, paused }) => {
    const setHidden = mockPageVisibility();
    playerMock.tizen = true;
    const { result, engine } = mountSeekable();
    let finish!: (moved: boolean) => void;
    engine.seekTo.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    engine.play.mockClear();
    engine.pause.mockClear();
    engine.stop.mockClear();
    act(() => result.current.seekTo(125));
    act(() => result.current.flushSeek());
    if (paused) act(() => result.current.setPlaying(false));
    expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(125);
    expect(engine.play).not.toHaveBeenCalled();
    setHidden(true);
    expect(engine.stop).toHaveBeenCalledOnce();
    if (newer) act(() => result.current.seekTo(175));
    if (paused) act(() => result.current.setPlaying(false));
    await act(async () => finish(false));
    act(() => engine.emit({ type: "playing" }));
    act(() => vi.advanceTimersByTime(1000));
    expect(engine.play).not.toHaveBeenCalled();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(engine.pause).not.toHaveBeenCalled();
    setHidden(false);
    expect(engine.show).not.toHaveBeenCalled();
    expect(engine.play).toHaveBeenCalledOnce();
    expect(engine.play).toHaveBeenLastCalledWith(
      expect.objectContaining({ startSeconds: newer ? 175 : 125 }),
    );
    expect(result.current.snapshot.target?.resumeAt).toBe(newer ? 175 : 125);
    expect(result.current.seekTarget).toBeNull();
    expect(engine.seekTo).toHaveBeenCalledOnce();
    act(() => engine.emit({ type: "playing" }));
    expect(result.current.snapshot.paused).toBe(paused);
    expect(engine.pause).toHaveBeenCalledTimes(paused ? 1 : 0);
  },
);

test("hiding a finite recovery attempt retains its adjusted resume position", async () => {
  const setHidden = mockPageVisibility();
  playerMock.tizen = true;
  const { result, engine } = mountSeekable();
  engine.clock.position = 85;
  act(() => vi.advanceTimersByTime(1000));
  await act(async () => {
    engine.emit({ type: "error", code: "NETWORK_ERROR", warmKind: null });
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(engine.play).toHaveBeenLastCalledWith(expect.objectContaining({ startSeconds: 85 }));
  setHidden(true);
  setHidden(false);
  expect(engine.play).toHaveBeenLastCalledWith(expect.objectContaining({ startSeconds: 85 }));
  expect(result.current.snapshot.target?.resumeAt).toBe(85);
});

test.each(
  [false, true].flatMap((paused) =>
    [false, true].map((pauseDuringLoad) => ({ paused, pauseDuringLoad })),
  ),
)(
  "native finite seeking starts from paused $paused and honors a Pause during loading $pauseDuringLoad",
  async ({ paused, pauseDuringLoad }) => {
    playerMock.tizen = true;
    const { result, engine } = mountSeekable();
    if (paused) act(() => result.current.setPlaying(false));
    engine.pause.mockClear();
    engine.play.mockClear();
    engine.stop.mockClear();
    let finish = (_moved: boolean) => {};
    engine.seekTo.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => result.current.seekBy(10));
    act(() => result.current.flushSeek());
    expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);
    expect(engine.pause).not.toHaveBeenCalled();
    expect(engine.stop).not.toHaveBeenCalled();
    expect(engine.play).not.toHaveBeenCalled();
    expect(result.current.seekTarget).toBe(70);
    expect(result.current.snapshot.paused).toBe(false);
    if (pauseDuringLoad) act(() => result.current.setPlaying(false));
    engine.clock.position = 70;
    await act(async () => {
      engine.emit({ type: "playing" });
      finish(true);
      await Promise.resolve();
    });
    expect(result.current.snapshot.phase).toBe(pauseDuringLoad ? "paused" : "playing");
    expect(result.current.snapshot.position).toBe(70);
    expect(result.current.snapshot.paused).toBe(pauseDuringLoad);
    expect(engine.pause).toHaveBeenCalledTimes(pauseDuringLoad ? 1 : 0);
    expect(result.current.seeking).toBe(false);
  },
);

test.each([false, true])(
  "a failed native seek with paused %s releases the queue without resuming at zero",
  async (paused) => {
    playerMock.tizen = true;
    const { result, engine } = mountSeekable();
    engine.resumePlayback.mockClear();
    let finish = (_moved: boolean) => {};
    engine.seekTo.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => {
      result.current.seekTo(300);
      result.current.flushSeek();
    });
    if (paused) act(() => result.current.setPlaying(false));
    engine.clock.position = 0;
    engine.canPause.mockReturnValue(false);
    await act(async () => {
      engine.emit({ type: "error", code: "SEEK_FAILED", warmKind: null });
      finish(false);
      await Promise.resolve();
    });
    expect(result.current.seeking).toBe(false);
    expect(result.current.seekTarget).toBeNull();
    expect(result.current.snapshot.position).toBe(300);
    expect(result.current.snapshot.paused).toBe(paused);
    expect(engine.resumePlayback).not.toHaveBeenCalled();

    act(() => {
      result.current.seekTo(400);
      result.current.flushSeek();
    });
    expect(engine.seekTo).toHaveBeenLastCalledWith(400);
    expect(result.current.seekTarget).toBe(400);
  },
);

test("flushSeek commits a pending seek immediately and clears the overlay", async () => {
  const { result, engine } = mountSeekable();
  act(() => result.current.seekBy(10));
  expect(result.current.quickSeek?.targetSeconds).toBe(70);
  act(() => result.current.flushSeek());
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);
  expect(result.current.quickSeek).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS));
  expect(engine.seekTo).toHaveBeenCalledOnce();
  expect(result.current.snapshot.phase).toBe("playing");
});

test("flushSeek does nothing without a pending seek", () => {
  const { result, engine } = mountSeekable();
  act(() => result.current.flushSeek());
  expect(engine.seekTo).not.toHaveBeenCalled();
  expect(result.current.seeking).toBe(false);
  act(() => result.current.flushSeek());
  expect(engine.seekTo).not.toHaveBeenCalled();
});

test("an already paused playback resumes after a flushed seek", async () => {
  const { result, engine } = mountSeekable();
  act(() => result.current.setPlaying(false));
  engine.pause.mockClear();
  engine.resumePlayback.mockClear();
  act(() => result.current.seekBy(10));
  expect(engine.pause).not.toHaveBeenCalled();
  act(() => result.current.flushSeek());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);
  expect(engine.resumePlayback).toHaveBeenCalledOnce();
  expect(result.current.snapshot).toMatchObject({ phase: "playing", paused: false });
});

test.each(
  [false, true].flatMap((paused) =>
    [false, true].map((afterCommit) => ({ paused, afterCommit })),
  ),
)(
  "a Pause toggle survives seeking from paused $paused when pressed after commit $afterCommit",
  async ({ paused, afterCommit }) => {
    const { result, engine } = mountSeekable();
    if (paused) act(() => result.current.setPlaying(false));
    engine.resumePlayback.mockClear();
    act(() => result.current.seekBy(10));
    if (afterCommit) act(() => result.current.flushSeek());
    act(() => result.current.togglePlaying());
    if (!afterCommit) act(() => result.current.flushSeek());
    expect(result.current.snapshot.paused).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(engine.seekTo).toHaveBeenCalledOnce();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(result.current.snapshot.phase).toBe("paused");
    expect(result.current.snapshot.paused).toBe(true);
  },
);

test("stopping cancels a pending seek and drops the flag", async () => {
  const { result, engine } = mountSeekable();
  act(() => result.current.seekBy(10));
  expect(result.current.seeking).toBe(false);
  expect(result.current.quickSeek?.deltaSeconds).toBe(10);
  act(() => result.current.stop());
  expect(result.current.seeking).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS));
  expect(engine.seekTo).not.toHaveBeenCalled();
});

test("a seek queued while one is in flight serializes and delivers only the latest target", async () => {
  const { result, engine } = mountSeekable();
  let resolveFirst!: (moved: boolean) => void;
  engine.seekTo.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (resolveFirst = resolve)),
  );
  act(() => result.current.seekBy(10));
  act(() => result.current.flushSeek());
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);

  act(() => result.current.seekBy(20));
  expect(result.current.quickSeek?.targetSeconds).toBe(90);
  /* The new intent is queued behind the running seek, so no parallel engine call. */
  act(() => result.current.flushSeek());
  expect(engine.seekTo).toHaveBeenCalledOnce();

  await act(async () => {
    resolveFirst(true);
    await Promise.resolve();
  });
  expect(engine.seekTo).toHaveBeenCalledTimes(2);
  expect(engine.seekTo).toHaveBeenLastCalledWith(90);
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(result.current.seeking).toBe(false);
  expect(result.current.snapshot.phase).toBe("playing");
});

test.each([false, true])(
  "reconnection during a seek retains the new decoder's loading state (buffering=%s)",
  async (buffering) => {
    const { result, engine } = mountSeekable();
    let resolveSeek!: (moved: boolean) => void;
    engine.seekTo.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (resolveSeek = resolve)),
    );
    if (buffering) act(() => engine.emit({ type: "buffering-start" }));
    act(() => result.current.seekBy(10));
    act(() => result.current.flushSeek());
    act(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    expect(engine.play).toHaveBeenCalledTimes(1);
    engine.clock.position = 70;
    await act(async () => resolveSeek(true));

    expect(engine.play).toHaveBeenCalledTimes(2);
    expect(engine.play.mock.calls[1][0].startSeconds).toBe(70);
    expect(result.current.snapshot.phase).toBe("connecting");
    expect(result.current.seeking).toBe(false);
    expect(engine.resumePlayback).not.toHaveBeenCalled();
  },
);

test("seeking stays true until the last operation settles", async () => {
  const { result, engine } = mountSeekable();
  let resolveSeek!: (moved: boolean) => void;
  engine.seekTo.mockImplementation(
    () => new Promise<boolean>((resolve) => (resolveSeek = resolve)),
  );
  act(() => result.current.seekBy(10));
  expect(result.current.seeking).toBe(false);
  act(() => result.current.flushSeek());
  expect(result.current.seeking).toBe(true);
  await act(async () => {
    resolveSeek(true);
    await Promise.resolve();
  });
  expect(result.current.seeking).toBe(false);
});

test("finite seeking retains a known duration when buffering withdraws clock metadata", async () => {
  const { result, engine } = mountSeekable();
  const knownRange = result.current.snapshot.seekRange;
  expect(knownRange).not.toBeNull();
  /*
   * The next clock tick must observe the missing range before the preview settles.
   */
  await act(async () => vi.advanceTimersByTimeAsync(1000 - Math.floor(SEEK_SETTLE_MS / 2)));
  act(() => result.current.seekBy(10));
  expect(result.current.seeking).toBe(false);

  engine.clock = {
    ...engine.clock,
    duration: null,
    seekableStart: null,
    seekableEnd: null,
    engineLiveEdge: null,
  };
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(result.current.snapshot.seekRange).toEqual(knownRange);

  act(() => result.current.flushSeek());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);
  expect(engine.resumePlayback).toHaveBeenCalledOnce();
  expect(result.current.seeking).toBe(false);
  expect(result.current.snapshot.phase).toBe("playing");

  /* The spent debounce stays dead: nothing arrives when its window would have ended. */
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS));
  expect(engine.seekTo).toHaveBeenCalledTimes(1);
});

/*
 * One seek running natively with a newer one already queued behind it: the pair is the
 * state every teardown path has to survive, because the queued session's debounce is
 * already spent while the engine's answer is still owed.
 */
const mountSeekablePair = () => {
  const mounted = mountSeekable();
  let resolveFirst!: (moved: boolean) => void;
  mounted.engine.seekTo.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (resolveFirst = resolve)),
  );
  act(() => mounted.result.current.seekBy(10));
  act(() => mounted.result.current.flushSeek());
  expect(mounted.engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);
  act(() => mounted.result.current.seekBy(20));
  act(() => mounted.result.current.flushSeek());
  expect(mounted.engine.seekTo).toHaveBeenCalledOnce();
  return { ...mounted, resolveFirst };
};

test.each(
  (["stop", "replacement", "unmount"] as const).flatMap((action) =>
    [true, false].map((moved) => ({ action, moved })),
  ),
)(
  "$action invalidates a queued seek behind one still running (moved=$moved)",
  async ({ action, moved }) => {
    const { result, options, engine, unmount, resolveFirst } = mountSeekablePair();
    if (action === "stop") act(() => result.current.stop());
    else if (action === "replacement") act(() => result.current.start(episode));
    else unmount();

    /* Whether the dead engine call reports success or failure, the answer belongs to a
       session that no longer exists and must not resume, complain or retarget. */
    await act(async () => {
      resolveFirst(moved);
      await Promise.resolve();
    });
    await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS + 1));

    /* The late answer belongs to a dead session: no resume, no failure message, no
       second engine call, and a replacement target is left exactly where it was. */
    expect(engine.seekTo).toHaveBeenCalledOnce();
    expect(engine.resumePlayback).not.toHaveBeenCalled();
    expect(options.onMessage).not.toHaveBeenCalledWith("error.seekUnavailable");
    if (action === "stop") {
      expect(result.current.snapshot.target).toBeNull();
      expect(result.current.snapshot.phase).toBe("idle");
    } else if (action === "replacement") {
      expect(result.current.snapshot.target?.id).toBe(episode.id);
      expect(result.current.snapshot.phase).toBe("connecting");
    }
  },
);

test("pausing during an active seek and across its queued replacement stays paused", async () => {
  const { result, engine } = mountSeekable();
  const pending: Array<(moved: boolean) => void> = [];
  engine.seekTo.mockImplementation(
    () => new Promise<boolean>((resolve) => pending.push(resolve)),
  );
  act(() => result.current.seekBy(10));
  act(() => result.current.flushSeek());
  act(() => result.current.seekBy(20));
  act(() => result.current.flushSeek());
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);

  /* The press updates the intent on both the running session and the queued one rather
     than toggling the engine underneath the seek. */
  act(() => result.current.setPlaying(false));
  act(() => result.current.flushSeek());
  await act(async () => {
    pending[0](true);
    await Promise.resolve();
  });
  expect(engine.seekTo).toHaveBeenCalledTimes(2);
  expect(engine.seekTo).toHaveBeenLastCalledWith(90);
  await act(async () => {
    pending[1](true);
    await Promise.resolve();
  });

  expect(engine.resumePlayback).not.toHaveBeenCalled();
  expect(result.current.snapshot.phase).toBe("paused");
  expect(result.current.snapshot.paused).toBe(true);
  expect(result.current.seeking).toBe(false);
});

test("a seek finishing before a newer debounce waits without briefly resuming", async () => {
  const { result, engine } = mountSeekable();
  let resolveFirst!: (moved: boolean) => void;
  engine.seekTo.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (resolveFirst = resolve)),
  );
  act(() => result.current.seekBy(10));
  act(() => result.current.flushSeek());
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(70);

  /* The replacement is still inside its settle period, so its intent is queued but not
     ready: the finished seek must not restore playback for the gap. */
  act(() => result.current.seekBy(20));
  await act(async () => {
    resolveFirst(true);
    await Promise.resolve();
  });
  expect(engine.seekTo).toHaveBeenCalledOnce();
  expect(engine.resumePlayback).not.toHaveBeenCalled();
  expect(result.current.snapshot.paused).toBe(false);
  expect(result.current.seeking).toBe(true);

  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS - 1));
  expect(engine.seekTo).toHaveBeenCalledOnce();
  expect(engine.resumePlayback).not.toHaveBeenCalled();

  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(engine.seekTo).toHaveBeenCalledTimes(2);
  expect(engine.seekTo).toHaveBeenLastCalledWith(90);
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(engine.resumePlayback).toHaveBeenCalledOnce();
  expect(result.current.snapshot.phase).toBe("playing");
  expect(result.current.seeking).toBe(false);
});

const mountLiveSeekable = () => {
  const mounted = mount();
  const engine = playerMock.instances[0];
  engine.clock = {
    ...engine.clock,
    position: 20,
    duration: null,
    seekableStart: 0,
    seekableEnd: 1000,
    engineLiveEdge: 1000,
  };
  act(() => mounted.result.current.start(live));
  act(() => engine.emit({ type: "playing" }));
  act(() => vi.advanceTimersByTime(2000));
  engine.seekTo.mockClear();
  engine.pause.mockClear();
  engine.resumePlayback.mockClear();
  engine.play.mockClear();
  return { ...mounted, engine };
};

test("Go live queues behind a running seek and delivers the safe target once", async () => {
  const { result, engine } = mountLiveSeekable();
  const pending: Array<(moved: boolean) => void> = [];
  engine.seekTo.mockImplementation(
    () => new Promise<boolean>((resolve) => pending.push(resolve)),
  );
  act(() => result.current.seekBy(10));
  act(() => result.current.flushSeek());
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(30);

  /* Go live rides the same queue: it waits for the running seek rather than calling the
     engine in parallel, then commits with the newest request's flag. */
  act(() => result.current.goLive());
  expect(engine.seekTo).toHaveBeenCalledOnce();
  const safe = safeLiveTarget(
    { startSeconds: 0, endSeconds: 1000 },
    DEFAULT_SEGMENT_SECONDS,
    1000,
  );

  await act(async () => {
    pending[0](true);
    await Promise.resolve();
  });
  expect(engine.seekTo).toHaveBeenCalledTimes(2);
  expect(engine.seekTo).toHaveBeenLastCalledWith(safe);
  await act(async () => {
    pending[1](true);
    await Promise.resolve();
  });
  expect(result.current.snapshot.phase).toBe("playing");
  expect(result.current.seeking).toBe(false);
});

test("an ordinary seek supersedes a queued Go live before it commits", async () => {
  const { result, engine } = mountLiveSeekable();
  let resolveFirst!: (moved: boolean) => void;
  engine.seekTo.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (resolveFirst = resolve)),
  );
  act(() => result.current.seekBy(10));
  act(() => result.current.flushSeek());
  act(() => result.current.goLive());
  act(() => result.current.seekTo(50));
  act(() => result.current.flushSeek());

  await act(async () => {
    resolveFirst(true);
    await Promise.resolve();
  });
  /* The newest word wins: the queued Go live was replaced by the ordinary target, so the
     second engine call is 50 and there is no third call back to the edge. */
  expect(engine.seekTo).toHaveBeenCalledTimes(2);
  expect(engine.seekTo).toHaveBeenLastCalledWith(50);
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(result.current.seeking).toBe(false);
});

test("Go live overrides a seek still inside its debounce before any native call", async () => {
  const { result, engine } = mountLiveSeekable();
  let resolveSeek!: (moved: boolean) => void;
  engine.seekTo.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (resolveSeek = resolve)),
  );

  /* The ordinary seek is only queued: its settle timer has not fired and the engine has
     heard nothing yet. */
  act(() => result.current.seekBy(10));
  expect(engine.seekTo).not.toHaveBeenCalled();
  expect(result.current.seeking).toBe(false);
  expect(result.current.quickSeek?.deltaSeconds).toBe(10);

  /* Go live replaces the pending target outright and commits at once, so exactly one
     native call goes out and it is the safe live target, never the obsolete seek. */
  act(() => result.current.goLive());
  const safe = safeLiveTarget(
    { startSeconds: 0, endSeconds: 1000 },
    DEFAULT_SEGMENT_SECONDS,
    1000,
  );
  expect(engine.seekTo).toHaveBeenCalledExactlyOnceWith(safe);

  /* The replaced debounce is dead: letting its full settle period pass delivers
     nothing more. */
  await act(async () => vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS));
  expect(engine.seekTo).toHaveBeenCalledOnce();

  await act(async () => {
    resolveSeek(true);
    await Promise.resolve();
  });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(result.current.seeking).toBe(false);
  expect(result.current.snapshot.phase).toBe("playing");
});

test("a failed Go live retunes the same target and resets the seek state", async () => {
  const { result, engine } = mountLiveSeekable();
  let resolveSeek!: (moved: boolean) => void;
  engine.seekTo.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (resolveSeek = resolve)),
  );
  const url = result.current.snapshot.target?.url;
  act(() => result.current.goLive());
  await act(async () => {
    resolveSeek(false);
    await Promise.resolve();
  });

  expect(engine.play).toHaveBeenCalledTimes(1);
  expect(engine.play.mock.calls[0][0]).toMatchObject({ url });
  expect(result.current.seeking).toBe(false);
  expect(result.current.snapshot.phase).toBe("connecting");
  expect(result.current.snapshot.target?.id).toBe(live.id);
});
