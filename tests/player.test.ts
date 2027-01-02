import { afterEach, beforeEach, expect, test, vi } from "vitest";
import assert from "node:assert/strict";
import { loadDashLibrary } from "../src/services/dashLoader";
import {
  Player,
  onTizen,
  type PlayerEvent,
  type PlayerOpenRequest,
} from "../src/services/player";
import { SEEK_TIMEOUT_MS } from "../src/services/playbackRange";
import { resetMp4SubtitleCache } from "../src/services/mp4SubtitleFeed";
import type { Mp4TextSample, Mp4TextTrack } from "../src/services/mp4TextTracks";

interface FakeHlsConfig {
  pLoader?: unknown;
  startLevel?: number;
  testBandwidth?: boolean;
  abrEwmaDefaultEstimate?: number;
  autoStartLoad?: boolean;
}

interface FakeHlsInstance {
  config: FakeHlsConfig;
  source: string;
  startPositions: number[];
  mediaRecoveries: number;
  audioTrack: number;
  audioTracks: Array<{ name: string; lang: string; default: boolean }>;
  subtitleTrack: number;
  currentLevel: number;
  startLevel: number;
  nextLevel: number;
  loadLevel: number;
  autoLevelEnabled: boolean;
  bandwidthEstimate: number;
  levels: Array<{
    width?: number;
    height?: number;
    bitrate?: number;
    videoCodec?: string;
    videoRange?: string;
    attrs?: Record<string, string>;
  }>;
  emit(event: string, data: unknown): void;
  destroy(): void;
}

type HlsHandler = (event: string, data: unknown) => void;

const hlsMock = vi.hoisted(() => ({
  supported: false,
  instance: null as FakeHlsInstance | null,
}));

const matroskaMock = vi.hoisted(() => ({ fetch: vi.fn() }));
const mp4Mock = vi.hoisted(() => ({ tracks: vi.fn(), samples: vi.fn() }));

vi.mock("../src/services/matroskaTracks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/matroskaTracks")>()),
  fetchMatroskaTracks: matroskaMock.fetch,
}));

vi.mock("../src/services/dashLoader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/dashLoader")>()),
  loadDashLibrary: vi.fn(),
}));

vi.mock("../src/services/mp4TextTracks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/mp4TextTracks")>()),
  fetchMp4TextTracks: mp4Mock.tracks,
  fetchMp4TextSamples: mp4Mock.samples,
}));

vi.mock("hls.js", () => {
  class FakeHls {
    static isSupported = () => hlsMock.supported;
    static DefaultConfig = { loader: vi.fn() };
    static Events = {
      ERROR: "error",
      LEVEL_SWITCHED: "levelSwitch",
      LEVELS_UPDATED: "levelsUpdated",
      FRAG_BUFFERED: "fragBuffered",
      BUFFER_CODECS: "bufferCodecs",
      MANIFEST_PARSED: "manifestParsed",
      LEVEL_LOADED: "levelLoaded",
      AUDIO_TRACKS_UPDATED: "audioTracksUpdated",
      AUDIO_TRACK_SWITCHED: "audioTrackSwitched",
      SUBTITLE_TRACKS_UPDATED: "subtitleTracksUpdated",
      SUBTITLE_TRACK_SWITCH: "subtitleTrackSwitch",
    };
    static ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" };
    currentLevel = 2;
    startLevel = -1;
    nextLevel = -1;
    loadLevel = -1;
    get autoLevelEnabled() {
      return this.loadLevel < 0;
    }
    bandwidthEstimate = 6_200_000;
    audioTrack = 0;
    subtitleTrack = -1;
    audioTracks = [{ name: "English", lang: "en", default: true }];
    subtitleTracks = [{ name: "English SDH", lang: "en", default: false }];
    levels = [
      { width: 640, height: 360, bitrate: 800_000 },
      { width: 1280, height: 720, bitrate: 2_500_000 },
      {
        width: 1920,
        height: 1080,
        bitrate: 4_500_000,
        frameRate: 50,
        videoRange: "PQ",
        videoCodec: "hvc1.2.4.L150.B0",
        audioCodec: "mp4a.40.2",
        attrs: {
          CODECS: "hvc1.2.4.L150.B0,mp4a.40.2",
          "SUPPLEMENTAL-CODECS": "hvc1.2.4.L150.B0/cdm4",
        },
      },
    ];
    handlers = new Map<string, HlsHandler>();
    source = "";
    startPositions: number[] = [];
    mediaRecoveries = 0;
    constructor(readonly config: FakeHlsConfig) {
      hlsMock.instance = this;
    }
    on(event: string, handler: HlsHandler) {
      this.handlers.set(event, handler);
    }
    emit(event: string, data: unknown) {
      this.handlers.get(event)?.(event, data);
    }
    loadSource(url: string) {
      this.source = url;
    }
    attachMedia() {}
    startLoad(position: number) {
      this.startPositions.push(position);
    }
    recoverMediaError() {
      this.mediaRecoveries += 1;
    }
    destroy() {}
  }
  return { default: FakeHls };
});

/**
 * The player, which is the riskiest thing in the application and had no tests at all.
 *
 * It drives two engines that agree about nothing, and almost all of its interesting
 * behaviour is about call ordering and engine state: which AVPlay calls are legal in which
 * state, which failures are worth reporting, and which ones the app caused itself. How long
 * a channel may take to start and how long a still picture is allowed are the recovery
 * coordinator's questions, covered in playbackRecovery.test.ts.
 *
 * The AVPlay path is the one covered here, because it is the one that runs on a television
 * and the one whose call ordering is load bearing: several of its calls are legal in only
 * one state, so getting the sequence wrong means the channel silently never starts.
 */

/** A stand in for webapis.avplay that records what it was asked to do, and in what order. */
function fakeAVPlay(prebufferState: "IDLE" | "READY" = "IDLE") {
  const calls: string[] = [];
  const streamingReads: string[] = [];
  let state = "NONE";
  let currentTime = 0;
  let duration = 120_000;
  let prebuffered = false;
  let suspendedState: string | null = null;
  const av = {
    listener: null as null | Record<string, (...args: unknown[]) => void>,
    prepared: null as null | { ok: () => void; fail: (e: unknown) => void },
    playTimeEvents: true,
    calls,
    streamingReads,
    open: (url: string) => {
      calls.push(`open:${url}`);
      state = "IDLE";
      prebuffered = false;
      suspendedState = null;
    },
    close: () => {
      calls.push("close");
      state = "NONE";
      suspendedState = null;
    },
    stop: () => {
      calls.push("stop");
      state = "IDLE";
      suspendedState = null;
    },
    play: () => {
      calls.push("play");
      state = "PLAYING";
      if (av.playTimeEvents) av.listener?.oncurrentplaytime?.(currentTime);
    },
    pause: () => {
      calls.push("pause");
      state = "PAUSED";
    },
    getState: () => state,
    getCurrentTime: () => currentTime,
    getDuration: () => duration,
    seekTo: (ms: number, ok: () => void, _fail: (e: unknown) => void) => {
      calls.push(`seekTo:${ms}`);
      currentTime = ms;
      ok();
    },
    jumpForward: (ms: number, ok: () => void, _fail: (e: unknown) => void) => {
      calls.push(`jumpForward:${ms}`);
      currentTime = Math.min(duration, currentTime + ms);
      ok();
    },
    jumpBackward: (ms: number, ok: () => void, _fail: (e: unknown) => void) => {
      calls.push(`jumpBackward:${ms}`);
      currentTime = Math.max(0, currentTime - ms);
      ok();
    },
    getCurrentStreamInfo: () => [
      {
        index: 0,
        type: "VIDEO",
        extra_info: JSON.stringify({
          Width: 1920,
          Height: 1080,
          FourCC: "H264",
          Bit_rate: 4_500_000,
          Frame_rate: 50,
          Transfer_characteristics: 16,
        }),
      },
      {
        index: 1,
        type: "AUDIO",
        extra_info: JSON.stringify({ FourCC: "AAC", Bit_rate: 192_000 }),
      },
    ],
    getTotalTrackInfo: () => [
      {
        index: 1,
        type: "AUDIO" as const,
        extra_info: JSON.stringify({ language: "en", label: "English", selected: true }),
      },
      {
        index: 3,
        type: "TEXT" as const,
        extra_info: JSON.stringify({ language: "en", label: "English SDH" }),
      },
    ],
    setSelectTrack: (type: string, index: number) =>
      calls.push(`setSelectTrack:${type}:${index}`),
    setSilentSubtitle: (silent: boolean) => calls.push(`setSilentSubtitle:${silent}`),
    getStreamingProperty: (key: string) => {
      streamingReads.push(key);
      return (
        (
          {
            GET_LIVE_DURATION: "10000|70000",
            CURRENT_BANDWIDTH: "6200000",
            AVAILABLE_BITRATE: "1500000|3000000|4500000",
            CURRENT_LEVEL: "3",
            BUFFER_AHEAD: "5.5",
            FRAME_RATE: "49.9",
            TOTAL_FRAMES: "100",
            DROPPED_FRAMES: "2",
          } as Record<string, string>
        )[key] ?? ""
      );
    },
    getVideoSeamlessInfo: () => ({ scan_type: 1, rotation_degree: 0 }),
    setDisplayRect: () => calls.push("setDisplayRect"),
    setDisplayMethod: (m: string) => calls.push(`setDisplayMethod:${m}`),
    // The value as well as the key, since what is asked for matters as much as when.
    setStreamingProperty: (k: string, v: string) => {
      calls.push(`setStreamingProperty:${k}=${v}`);
      if (k === "PREBUFFER_MODE") prebuffered = true;
    },
    setTimeoutForBuffering: (s: number) => calls.push(`setTimeoutForBuffering:${s}`),
    setBufferingParam: (option: string, unit: string, amount: number) =>
      calls.push(`setBufferingParam:${option},${unit},${amount}`),
    suspend: () => {
      calls.push("suspend");
      suspendedState = state;
      state = "NONE";
    },
    restore: () => {
      calls.push("restore");
      if (suspendedState !== null) {
        state = suspendedState;
        suspendedState = null;
      }
    },
    setListener: (l: Record<string, (...args: unknown[]) => void>) => {
      av.listener = l;
    },
    prepareAsync: (ok: () => void, fail: (e: unknown) => void) => {
      calls.push("prepareAsync");
      av.prepared = {
        ok: () => {
          state = prebuffered ? prebufferState : "READY";
          ok();
        },
        fail,
      };
    },
    advance: (by: number) => {
      currentTime += by;
    },
    setTime: (t: number) => {
      currentTime = t;
    },
    setDuration: (ms: number) => {
      duration = ms;
    },
    setState: (next: string) => {
      state = next;
    },
  };
  return av;
}

let av: ReturnType<typeof fakeAVPlay>;
let events: PlayerEvent[];
let player: Player;
let tvMuted = false;

const codes = () => events.filter((e) => e.type === "error").map((e) => e.code);
const videoTrack = (info: Record<string, unknown>, index = 0) => ({
  index,
  type: "VIDEO" as const,
  extra_info: JSON.stringify(info),
});
const NATIVE_QUALITY_MANIFEST = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=608607,RESOLUTION=1047x576
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1891207,RESOLUTION=1280x720
medium.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3057207,RESOLUTION=1920x1080
high.m3u8
`;
const liveRequest = (
  url = "http://example.invalid/a.m3u8",
  overrides: Partial<PlayerOpenRequest> = {},
): PlayerOpenRequest => ({
  url,
  browserRepair: false,
  bufferSeconds: 6,
  segmentSeconds: 3,
  mode: "live",
  startSeconds: 0,
  ...overrides,
});
const finiteRequest = (
  url = "http://example.invalid/movie/1.mp4",
  overrides: Partial<PlayerOpenRequest> = {},
): PlayerOpenRequest => ({ ...liveRequest(url), mode: "finite", ...overrides });

const MP4_TEXT_SAMPLES: Mp4TextSample[] = [
  { startMs: 1000, endMs: 3000, offset: 100, size: 8 },
  { startMs: 5000, endMs: 6000, offset: 100_000, size: 8 },
];
const MP4_TEXT_TRACKS: Mp4TextTrack[] = [
  { ordinal: 0, language: "eng", samples: MP4_TEXT_SAMPLES },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(loadDashLibrary).mockReset();
  resetMp4SubtitleCache();
  matroskaMock.fetch.mockReset().mockResolvedValue([]);
  mp4Mock.tracks.mockReset().mockResolvedValue([]);
  mp4Mock.samples.mockReset().mockResolvedValue(new Map());
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
  hlsMock.supported = false;
  hlsMock.instance = null;
  av = fakeAVPlay();
  (window as unknown as { webapis: unknown }).webapis = { avplay: av };
  tvMuted = false;
  (window as unknown as { tizen: unknown }).tizen = {
    tvaudiocontrol: {
      isMute: () => tvMuted,
      setMute: (mute: boolean) => {
        tvMuted = mute;
      },
    },
  };
  events = [];
  player = new Player((e) => events.push(e));
});

afterEach(() => {
  player.stop();
  resetMp4SubtitleCache();
  vi.useRealTimers();
  delete (window as unknown as { webapis?: unknown }).webapis;
  delete (window as unknown as { tizen?: unknown }).tizen;
  vi.unstubAllGlobals();
  document.getElementById("avplay-surface")?.remove();
  document.querySelectorAll('meta[name="openiptv-platform"]').forEach((meta) => {
    meta.remove();
  });
});

function selectTVTarget(target: string) {
  delete window.webapis;
  const marker = document.createElement("meta");
  marker.name = "openiptv-platform";
  marker.content = target;
  document.head.append(marker);
  hlsMock.supported = true;
  const video = document.createElement("video");
  vi.spyOn(video, "canPlayType").mockReturnValue("probably");
  vi.spyOn(video, "load").mockImplementation(() => {});
  vi.spyOn(video, "play").mockResolvedValue(undefined);
  player.attach(video);
  return video;
}

const DASH_URL = "https://example.invalid/dash";
const CLEAR_KEYS = { ["01".repeat(16)]: "23".repeat(16) };
const DASH_ERRORS = {
  Code: {
    NO_RECOGNIZED_KEY_SYSTEMS: 6000,
    REQUESTED_KEY_SYSTEM_CONFIG_UNAVAILABLE: 6001,
    MISSING_EME_SUPPORT: 6020,
    CONTENT_UNSUPPORTED_BY_BROWSER: 4032,
    BAD_HTTP_STATUS: 1001,
  },
  Category: { DRM: 6, NETWORK: 1, MANIFEST: 4 },
  Severity: { CRITICAL: 2 },
};

class FakeDash extends EventTarget {
  video: HTMLVideoElement | null = null;
  attach = vi.fn(async (video: HTMLVideoElement) => {
    this.video = video;
    Object.assign(video, {
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
      load: vi.fn(),
    });
  });
  load = vi.fn<(url: string, start: number | null, mime: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  destroy = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  configure = vi.fn();
  registerRequestFilter =
    vi.fn<(filter: (type: number, request: { uris: string[] }) => void) => void>();
  getNetworkingEngine = () => ({ registerRequestFilter: this.registerRequestFilter });
  isLive = () => true;
  seekRange = () => ({ start: 10, end: 100 });
  getStats = () => ({ maxSegmentDuration: 4, estimatedBandwidth: 6_000_000 });
  getVariantTracks = () => [
    { id: 1, videoId: 1, active: true, videoCodec: "avc1.42E01E", bandwidth: 800_000 },
  ];
  getVideoTracks = () => [
    { active: true, width: 640, height: 360, bandwidth: 800_000 },
    { active: false, width: 1280, height: 720, bandwidth: 2_500_000 },
  ];
  getAudioTracks = () => [{ label: "English", language: "en", active: true }];
  getTextTracks = () => [{ label: "Deutsch", language: "de", active: false }];
  selectAudioTrack = vi.fn();
  selectTextTrack = vi.fn();
  selectVideoTrack = vi.fn();
}

function mockDash(supported = true) {
  const host = document.createElement("div");
  player = new Player((e) => events.push(e), { pictureHost: () => host });
  vi.stubGlobal("MediaSource", supported ? { isTypeSupported: () => true } : undefined);
  const sessions: FakeDash[] = [];
  class Session extends FakeDash {
    static isBrowserSupported = () => true;
    constructor() {
      super();
      sessions.push(this);
    }
  }
  const library = {
    Player: Session,
    polyfill: { installAll: vi.fn() },
    net: { NetworkingEngine: { RequestType: { LICENSE: 2, SERVER_CERTIFICATE: 5 } } },
    util: { Error: DASH_ERRORS },
  } as unknown as Awaited<ReturnType<typeof loadDashLibrary>>;
  vi.mocked(loadDashLibrary).mockResolvedValue(library);
  return { host, sessions, library };
}

test.each(["Tizen", "browser", "webos"])(
  "inline ClearKey uses local DASH playback on %s",
  async (platform) => {
    const { host, sessions } = mockDash();
    if (platform === "Tizen") {
      player.play(liveRequest());
      av.prepared?.ok();
    } else if (platform === "webos") {
      host.append(selectTVTarget(platform));
    } else {
      delete window.webapis;
    }
    expect(loadDashLibrary).not.toHaveBeenCalled();

    player.play(liveRequest(DASH_URL, { clearKeys: CLEAR_KEYS }));
    await vi.advanceTimersByTimeAsync(0);
    expect(sessions).toHaveLength(1);
    const [dash] = sessions;
    const video = dash.video!;
    expect(video.parentElement === host).toBe(true);
    expect(video.play).toHaveBeenCalledOnce();
    expect(dash.configure).toHaveBeenCalledWith(
      expect.objectContaining({ drm: { clearKeys: CLEAR_KEYS, logLicenseExchange: false } }),
    );
    expect(dash.load).toHaveBeenCalledWith(DASH_URL, null, "application/dash+xml");
    const [[filter]] = dash.registerRequestFilter.mock.calls;
    expect(() => filter(2, { uris: ["data:application/json;base64,e30="] })).not.toThrow();
    expect(() => filter(2, { uris: ["https://example.invalid/license"] })).toThrow();
    expect(() => filter(5, { uris: ["https://example.invalid/certificate"] })).toThrow();
    expect(av.calls).not.toContain(`open:${DASH_URL}`);
    expect(av.calls.includes("close")).toBe(platform === "Tizen");
    expect(hlsMock.instance).toBeNull();
    expect(codes()).toEqual([]);
    expect(player.getStats()).toMatchObject({ engine: "DASH", videoCodec: "avc1.42E01E" });
    expect(player.getClock()).toMatchObject({
      seekableStart: 10,
      seekableEnd: 100,
      engineLiveEdge: 100,
      segmentSeconds: 4,
    });
    await expect(player.seekTo(18)).resolves.toBe(true);
    expect(video.currentTime).toBe(18);
    expect(player.pause()).toBe(true);
    expect(video.pause).toHaveBeenCalledOnce();
    expect(player.selectQuality("highest")).toBe(true);
    expect(dash.selectVideoTrack).toHaveBeenCalledWith(dash.getVideoTracks()[1], true);
    expect(player.selectTrack("subtitle", 0)).toBe(true);
    expect(player.selectTrack("subtitle", null)).toBe(true);
    expect(dash.selectTextTrack).toHaveBeenLastCalledWith(null);
  },
);

test("ClearKey reports unsupported playback without opening either decoder when MSE is missing", async () => {
  const { host, sessions } = mockDash(false);
  player.play(liveRequest(DASH_URL, { clearKeys: CLEAR_KEYS }));
  await vi.advanceTimersByTimeAsync(0);
  expect(codes()).toEqual(["ERROR_CODE_DRM_SCHEME_UNSUPPORTED"]);
  expect(sessions).toHaveLength(0);
  expect(host.childElementCount).toBe(0);
  expect(av.calls.some((call) => call.startsWith("open:"))).toBe(false);
});

test("DASH refreshes audio and quality choices when the available audio tracks change", async () => {
  const { sessions } = mockDash();
  player.play(liveRequest(DASH_URL, { clearKeys: CLEAR_KEYS }));
  await vi.advanceTimersByTimeAsync(0);
  const [dash] = sessions;
  const audio = [
    { label: "English", language: "en", active: false },
    { label: "Deutsch", language: "de", active: true },
  ];
  vi.spyOn(dash, "getAudioTracks").mockReturnValue(audio);
  vi.spyOn(dash, "getVideoTracks").mockReturnValue([
    { active: true, width: 1920, height: 1080, bandwidth: 4_500_000 },
  ]);

  dash.dispatchEvent(new Event("audiotrackschanged"));

  expect(player.getTracks().filter((track) => track.kind === "audio")).toEqual([
    expect.objectContaining({ language: "en", selected: false, engineIndex: 0 }),
    expect.objectContaining({ language: "de", selected: true, engineIndex: 1 }),
  ]);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "qualities",
      renditions: [expect.objectContaining({ height: 1080, bitrate: 4_500_000 })],
    }),
  );
  expect(player.selectTrack("audio", 1)).toBe(true);
  expect(dash.selectAudioTrack).toHaveBeenCalledWith(audio[1]);
});

test("explicit rotated keys override stale copies in parsed Kodi metadata without mutating the entry", async () => {
  const kid = "01".repeat(16);
  const original = { [kid]: "23".repeat(16) };
  const rotated = { [kid]: "34".repeat(16) };
  const inputstream = { drm: [{ keySystem: "org.w3.clearkey" as const, clearKeys: original }] };
  const { sessions } = mockDash();
  player.play(liveRequest(DASH_URL, { clearKeys: rotated, inputstream }));
  await vi.advanceTimersByTimeAsync(0);
  const [dash] = sessions;
  expect(dash.configure).toHaveBeenCalledWith(expect.objectContaining({
    drm: expect.objectContaining({ clearKeys: rotated }),
  }));
  expect(inputstream.drm[0].clearKeys).toBe(original);
});

test("tuning away before the DASH script resolves cannot start the stale stream", async () => {
  const { library, sessions } = mockDash();
  let resolve!: (value: typeof library) => void;
  vi.mocked(loadDashLibrary).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  player.play(liveRequest(DASH_URL, { clearKeys: CLEAR_KEYS }));
  player.play(liveRequest());
  resolve(library);
  await vi.advanceTimersByTimeAsync(0);
  expect(sessions).toHaveLength(0);
  expect(av.calls).toContain(`open:${liveRequest().url}`);
});

test("returning to AVPlay removes the protected picture and awaits DASH teardown", async () => {
  const { host, sessions } = mockDash();
  player.play(finiteRequest(DASH_URL, { clearKeys: CLEAR_KEYS, startSeconds: 16 }));
  await vi.advanceTimersByTimeAsync(0);
  const [dash] = sessions;
  expect(dash.load).toHaveBeenCalledWith(DASH_URL, 16, "application/dash+xml");
  let release!: () => void;
  dash.destroy.mockReturnValueOnce(
    new Promise((done) => {
      release = done;
    }),
  );
  player.play(liveRequest());
  dash.dispatchEvent(new CustomEvent("error", { detail: { severity: 2, code: 6001 } }));
  expect(host.childElementCount).toBe(0);
  expect(dash.destroy).toHaveBeenCalledOnce();
  expect(av.calls).not.toContain(`open:${liveRequest().url}`);
  expect(codes()).toEqual([]);
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(av.calls).toContain(`open:${liveRequest().url}`);
});

test("tuning ClearKey waits for the native seek before releasing the decoder", async () => {
  const { sessions } = mockDash();
  player.play(liveRequest());
  av.prepared?.ok();
  let complete = () => {};
  av.seekTo = (_ms, ok) => {
    complete = ok;
  };
  const seek = player.seekTo(45);
  player.play(liveRequest(DASH_URL, { clearKeys: CLEAR_KEYS }));
  expect(av.calls).not.toContain("close");
  expect(loadDashLibrary).not.toHaveBeenCalled();
  complete();
  await expect(seek).resolves.toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(av.calls).toContain("close");
  expect(sessions[0].load).toHaveBeenCalled();
});

test("DASH key system failures end the session without publishing provider details", async () => {
  const { host, sessions } = mockDash();
  player.play(liveRequest(DASH_URL, { clearKeys: CLEAR_KEYS }));
  await vi.advanceTimersByTimeAsync(0);
  const [dash] = sessions;
  dash.dispatchEvent(
    new CustomEvent("error", {
      detail: {
        severity: DASH_ERRORS.Severity.CRITICAL,
        category: DASH_ERRORS.Category.DRM,
        code: DASH_ERRORS.Code.REQUESTED_KEY_SYSTEM_CONFIG_UNAVAILABLE,
        data: [DASH_URL, CLEAR_KEYS],
      },
    }),
  );
  expect(codes()).toEqual(["ERROR_CODE_DRM_SCHEME_UNSUPPORTED"]);
  expect(JSON.stringify(events)).not.toContain(DASH_URL);
  expect(JSON.stringify(events)).not.toContain(CLEAR_KEYS["01".repeat(16)]);
  expect(host.childElementCount).toBe(0);
  expect(dash.destroy).toHaveBeenCalledOnce();
});

test.each(["webos", "titan", "vidaa", "vizio"])(
  "%s prefers native HLS without constructing hls.js when MSE is available",
  async (target) => {
    const video = selectTVTarget(target);
    player.play(liveRequest("https://example.invalid/live.m3u8"));
    await vi.advanceTimersByTimeAsync(0);
    expect(video.src).toBe("https://example.invalid/live.m3u8");
    expect(video.play).toHaveBeenCalledOnce();
    expect(hlsMock.instance).toBeNull();
    player.detach();
  },
);

test("LG falls back to hls.js when native HLS is unavailable", async () => {
  const video = selectTVTarget("webos");
  vi.mocked(video.canPlayType).mockReturnValue("");
  player.play(liveRequest("https://example.invalid/live.m3u8"));
  await vi.advanceTimersByTimeAsync(0);
  expect(hlsMock.instance?.source).toBe("https://example.invalid/live.m3u8");
  player.detach();
});

test("Vega keeps hls.js when native HLS is also reported", async () => {
  selectTVTarget("vega");
  player.play(liveRequest("https://example.invalid/live.m3u8"));
  await vi.advanceTimersByTimeAsync(0);
  expect(hlsMock.instance?.source).toBe("https://example.invalid/live.m3u8");
  player.detach();
});

test("compatibility repair retains hls.js on a TV with native HLS", async () => {
  selectTVTarget("titan");
  player.play(liveRequest("https://example.invalid/live.m3u8", { browserRepair: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(hlsMock.instance?.source).toBe("https://example.invalid/live.m3u8");
  expect(hlsMock.instance?.config.pLoader).toBeTypeOf("function");
  player.detach();
});

test("native TV HLS starts finite playback at its saved position", () => {
  const video = selectTVTarget("webos");
  player.play(finiteRequest("https://example.invalid/film.m3u8", { startSeconds: 25 }));
  expect(video.currentTime).toBe(25);
  expect(video.play).toHaveBeenCalledOnce();
  player.detach();
});

test("native TV HLS retains the existing opaque playback retry after a CORS error", () => {
  const video = selectTVTarget("webos");
  player.play(liveRequest("https://example.invalid/live.m3u8"));
  expect(video.crossOrigin).toBe("anonymous");
  video.dispatchEvent(new Event("error"));
  expect(video.hasAttribute("crossorigin")).toBe(false);
  expect(video.play).toHaveBeenCalledTimes(2);
  expect(codes()).toEqual([]);
  player.detach();
});

test("an earlier lazy HLS attempt cannot replace a newer native TV tune", async () => {
  const video = selectTVTarget("webos");
  player.play(liveRequest("https://example.invalid/previous.m3u8", { browserRepair: true }));
  player.play(liveRequest("https://example.invalid/current.m3u8"));
  await vi.advanceTimersByTimeAsync(0);
  expect(video.src).toBe("https://example.invalid/current.m3u8");
  expect(hlsMock.instance).toBeNull();
  player.detach();
});

test("the TV path is taken when AVPlay is present", () => {
  assert.equal(onTizen(), true);
});

test("starting a channel calls AVPlay in the order its states require", () => {
  player.play(liveRequest());

  // setBufferingParam is legal in IDLE only, which is after open and before prepare.
  // Called any later it throws and the channel never starts, so the order is the behaviour.
  const order = av.calls;
  const at = (needle: string) => order.findIndex((c) => c.startsWith(needle));
  assert.ok(at("open:") >= 0, "never opened");
  assert.ok(at("setBufferingParam") > at("open:"), "configured before open");
  assert.ok(at("prepareAsync") > at("setBufferingParam"), "configured after prepare");
  assert.equal(order.filter((c) => c === "play").length, 0, "played before it was ready");
});

test("the status the server sent reaches the explanation, not just the engine's own name", () => {
  player.play(liveRequest());
  // Two facts, in the order the TV sends them: the status through onevent, the failure through
  // onerror. Joined, because CONNECTION_FAILED alone cannot tell a refusal from a dead host.
  av.listener?.onevent?.("PLAYER_MSG_HTTP_ERROR_CODE", "403");
  av.listener?.onerror?.("PLAYER_ERROR_CONNECTION_FAILED");

  const fault = events.find((e) => e.type === "error");
  assert.equal(fault?.type, "error");
  assert.match(fault.code, /PLAYER_ERROR_CONNECTION_FAILED/, "the engine's name is kept");
  assert.match(fault.code, /http 403/, "and the status is carried with it");
});

test("a failure with a message keeps both, and only reports once", () => {
  player.play(liveRequest());
  av.listener?.onerrormsg?.("PLAYER_ERROR_NOT_SUPPORTED_FILE", "codec not supported");
  // The same failure arriving twice is one failure: onerror and onerrormsg describe one event,
  // and the first explanation is the one that survives.
  av.listener?.onerror?.("PLAYER_ERROR_NOT_SUPPORTED_FILE");

  const faults = events.filter((e) => e.type === "error");
  assert.equal(faults.length, 1, "reported twice");
  assert.match(faults[0].code, /codec not supported/);
});

test("buffering progress is passed on without inventing progress for a start", () => {
  player.play(liveRequest());
  av.listener?.onbufferingstart?.();
  av.listener?.onbufferingprogress?.(42);

  expect(events).toContainEqual({ type: "buffering-progress", percent: 42 });
  expect(events.filter((event) => event.type === "buffering-start")).not.toHaveLength(0);
});

test("AVPlay statistics normalize current engine values without using playlist labels", () => {
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats()).toEqual({
    engine: "AVPlay",
    width: 1920,
    height: 1080,
    dynamicRange: "PQ",
    dynamicRangeSource: "engine",
    scan: "progressive",
    videoCodec: "H264",
    audioCodec: "AAC",
    bitrate: 4_500_000,
    bandwidth: 6_200_000,
    bufferSeconds: 5.5,
    frameRate: 49.9,
    droppedFrames: 2,
    totalFrames: 100,
    level: 3,
    levels: 3,
    switches: 0,
  });
});

test("AVPlay statistics stay available when newer optional firmware APIs are absent", () => {
  delete (av as Partial<typeof av>).getVideoSeamlessInfo;
  delete (av as Partial<typeof av>).getStreamingProperty;
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats()).toEqual({
    engine: "AVPlay",
    width: 1920,
    height: 1080,
    dynamicRange: "PQ",
    dynamicRangeSource: "engine",
    videoCodec: "H264",
    audioCodec: "AAC",
    bitrate: 4_500_000,
    frameRate: 50,
    switches: 0,
  });
});

test("AVPlay preserves an explicit HDR format reported by the firmware", () => {
  av.getCurrentStreamInfo = () => [
    {
      index: 0,
      type: "VIDEO",
      extra_info: JSON.stringify({ Hdr_type: "HDR10+" }),
    },
  ];
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBe("HDR10+");
});

test("AVPlay uses richer total track HDR metadata when current info omits it", () => {
  av.getCurrentStreamInfo = () => [
    {
      index: 0,
      type: "VIDEO",
      extra_info: JSON.stringify({ Width: 1920, Height: 1080 }),
    },
  ];
  av.getTotalTrackInfo = () => [
    {
      index: 0,
      type: "VIDEO" as const,
      extra_info: JSON.stringify({ Hdr_type: "Dolby Vision" }),
    },
  ];
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBe("Dolby Vision");
  expect(player.getStats().dynamicRange).toBe("Dolby Vision");
});

test("AVPlay does not treat undocumented streaming properties as HDR evidence", () => {
  av.getCurrentStreamInfo = () => [];
  av.getTotalTrackInfo = () => [];
  av.getStreamingProperty = (key: string) => {
    av.streamingReads.push(key);
    return key === "GET_STREAM_INFO" ? JSON.stringify({ hdrType: "HLG" }) : "";
  };
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBeUndefined();
  expect(av.streamingReads).not.toContain("GET_STREAM_INFO");
  expect(av.streamingReads).not.toContain("PROPERTY_STREAMING_STATUS");
  expect(av.streamingReads).not.toContain("PROPERTY_STREAMING_TYPE");
  expect(av.streamingReads).not.toContain("PROPERTY_VR360_INFO");
});

test("AVPlay uses an unambiguous PQ rendition declaration without claiming engine support", async () => {
  vi.mocked(fetch).mockResolvedValue(
    new Response(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,VIDEO-RANGE=SDR,CODECS="hvc1.2.4.L120.B0,mp4a.40.2"
sdr.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4700000,AVERAGE-BANDWIDTH=4400000,RESOLUTION=1920x1080,VIDEO-RANGE=PQ,CODECS="hvc1.2.4.L150.B0,mp4a.40.2",SUPPLEMENTAL-CODECS="hvc1.2.4.L150.B0/cdm4"
hdr.m3u8`),
  );
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBe("PQ");
  await vi.advanceTimersByTimeAsync(0);
  expect(player.getStats().dynamicRange).toBe("HDR10+");
  expect(player.getStats().dynamicRangeSource).toBe("manifest");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each([
  [{ Hdr_type: "HDR10" }, "HDR10"],
  [{ Hdr_format: "HDR10+" }, "HDR10+"],
  [{ Dynamic_range: "Dolby Vision" }, "Dolby Vision"],
  [{ Transfer_characteristics: "16" }, "PQ"],
  [{ Transfer_characteristics: 18 }, "HLG"],
  [{ Transfer_function: "smpte2084" }, "PQ"],
  [{ Color_transfer: "arib-std-b67" }, "HLG"],
  [{ Transfer_characteristics: 1 }, "SDR"],
  [{ Colour_primaries: "bt2020", FourCC: "HEVC" }, undefined],
  [{ Hdr_type: 16 }, undefined],
  [{ Hdr_type: "not HDR10" }, undefined],
  [{ Hdr_type: { hdrFormat: "HDR10+" } }, undefined],
] as const)(
  "AVPlay interprets only explicit format and transfer metadata: %j",
  (info, expected) => {
    av.getCurrentStreamInfo = () => [videoTrack(info)];
    player.play(liveRequest());
    av.prepared?.ok();

    expect(player.getStats().dynamicRange).toBe(expected);
  },
);

test("AVPlay matches total video information to the active index rather than the first track", () => {
  av.getCurrentStreamInfo = () => [videoTrack({ Width: 1920, Height: 1080 }, 2)];
  av.getTotalTrackInfo = () => [
    videoTrack({ Hdr_type: "HDR10+" }, 0),
    videoTrack({ Hdr_type: "HLG" }, 2),
  ];
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBe("HLG");
});

test("AVPlay rejects total video metadata that contradicts the current dimensions", () => {
  av.getCurrentStreamInfo = () => [videoTrack({ Width: 1280, Height: 720 })];
  av.getTotalTrackInfo = () => [videoTrack({ Width: 1920, Height: 1080, Hdr_type: "HDR10+" })];
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBeUndefined();
});

test("AVPlay rejects an enhancement whose total track transfer function contradicts PQ", () => {
  av.getTotalTrackInfo = () => [
    videoTrack({ Hdr_type: "HDR10+", Transfer_characteristics: 18 }),
  ];
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBe("PQ");
});

test("AVPlay does not retain a previous range when active metadata changes or disappears", () => {
  let info: Record<string, unknown> = { Hdr_type: "HDR10+" };
  av.getCurrentStreamInfo = () => [videoTrack(info)];
  player.play(liveRequest());
  av.prepared?.ok();

  expect(player.getStats().dynamicRange).toBe("HDR10+");
  info = { Transfer_characteristics: 16 };
  expect(player.getStats().dynamicRange).toBe("PQ");
  info = { Transfer_characteristics: 1 };
  expect(player.getStats().dynamicRange).toBe("SDR");
  info = {};
  expect(player.getStats().dynamicRange).toBeUndefined();
});

test.each([
  ["HLG", 'CODECS="hvc1.2.4.L150.B0",VIDEO-RANGE=HLG', "HLG"],
  ["PQ", 'CODECS="hvc1.2.4.L150.B0",VIDEO-RANGE=PQ', "PQ"],
  ["SDR", 'CODECS="hvc1.2.4.L150.B0",VIDEO-RANGE=SDR', "SDR"],
  ["Main 10 alone", 'CODECS="hvc1.2.20000000.H150.B0"', undefined],
  ["an invalid video range", "VIDEO-RANGE=HDR10", undefined],
  ["unsupported CODECS brand", 'CODECS="av01.0.05M.10.0.112/cdm4"', undefined],
  ["HDR10+", 'VIDEO-RANGE=PQ,SUPPLEMENTAL-CODECS="av01.0.05M.10.0.112/cdm4/other"', "HDR10+"],
  ["Dolby Vision", 'VIDEO-RANGE=PQ,CODECS="dvh1.05.06,ec-3"', "Dolby Vision"],
  ["Dolby Vision AV1", 'VIDEO-RANGE=PQ,CODECS="dva1.10.09"', "Dolby Vision"],
  [
    "Dolby Vision with an HDR10+ compatible layer",
    'VIDEO-RANGE=PQ,CODECS="dvh1.08.06",SUPPLEMENTAL-CODECS="hvc1.2.4.L150.B0/cdm4"',
    "Dolby Vision",
  ],
  [
    "Dolby Vision HLG compatibility",
    'VIDEO-RANGE=HLG,CODECS="hvc1.2.4.L153.B0",SUPPLEMENTAL-CODECS="dvh1.08.07/db4h"',
    "Dolby Vision",
  ],
] as const)(
  "AVPlay can show a manifest declaration for %s without firmware HDR metadata",
  async (_name, attributes, expected) => {
    av.getCurrentStreamInfo = () => [videoTrack({ Width: 1920, Height: 1080 })];
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,${attributes}\nvideo.m3u8`,
      ),
    );
    player.play(liveRequest());
    av.prepared?.ok();

    expect(player.getStats().dynamicRange).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(player.getStats().dynamicRange).toBe(expected);
    expect(player.getStats().dynamicRangeSource).toBe(expected ? "manifest" : undefined);
  },
);

test.each([
  ["a different PQ enhancement", "1920x1080", "VIDEO-RANGE=PQ", "PQ"],
  ["a missing declaration", "1920x1080", 'CODECS="hvc1.2.4.L150.B0"', "PQ"],
  ["a missing resolution", "", "VIDEO-RANGE=PQ", "PQ"],
  ["no matching resolution", "3840x2160", "VIDEO-RANGE=PQ", "PQ"],
] as const)(
  "AVPlay leaves ambiguous manifest information unknown with %s",
  async (_name, resolution, attributes, expected) => {
    const size = resolution ? `RESOLUTION=${resolution},` : "";
    const firstSize = resolution === "3840x2160" ? resolution : "1920x1080";
    vi.mocked(fetch).mockResolvedValue(
      new Response(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=${firstSize},VIDEO-RANGE=PQ,SUPPLEMENTAL-CODECS="hvc1.2.4.L150.B0/cdm4"
plus.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=9000000,${size}${attributes}
other.m3u8`),
    );
    player.play(liveRequest());
    av.prepared?.ok();

    player.getStats();
    await vi.advanceTimersByTimeAsync(0);
    expect(player.getStats().dynamicRange).toBe(expected);
    expect(player.getStats().dynamicRangeSource).toBe("engine");
  },
);

test("AVPlay reevaluates retained manifest declarations after a rendition change", async () => {
  let width = 1920;
  av.getCurrentStreamInfo = () => [
    videoTrack({ Width: width, Height: width === 1920 ? 1080 : 2160 }),
  ];
  vi.mocked(fetch).mockResolvedValue(
    new Response(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,VIDEO-RANGE=SDR
sdr.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160,VIDEO-RANGE=HLG
hlg.m3u8`),
  );
  player.play(liveRequest());
  av.prepared?.ok();

  player.getStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(player.getStats().dynamicRange).toBe("SDR");
  width = 3840;
  expect(player.getStats().dynamicRange).toBe("HLG");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("AVPlay cannot select an advertised HDR alternative when firmware gives no range", async () => {
  av.getCurrentStreamInfo = () => [videoTrack({ Width: 1920, Height: 1080 })];
  vi.mocked(fetch).mockResolvedValue(
    new Response(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,VIDEO-RANGE=SDR
sdr.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,VIDEO-RANGE=PQ,SUPPLEMENTAL-CODECS="hvc1.2.4.L150.B0/cdm4"
plus.m3u8`),
  );
  player.play(liveRequest());
  av.prepared?.ok();
  player.getStats();
  await vi.advanceTimersByTimeAsync(0);

  expect(player.getStats().dynamicRange).toBeUndefined();
  expect(player.getStats().dynamicRangeSource).toBeUndefined();
});

test.each([
  ["an invalid header", "not an HLS manifest"],
  ["a media playlist", "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsegment.ts"],
  ["a missing variant URI", "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,VIDEO-RANGE=HLG"],
  ["an oversized body", `#EXTM3U\n${"x".repeat(512 * 1024)}`],
])("manifest metadata with %s cannot replace the engine report", async (_name, text) => {
  vi.mocked(fetch).mockResolvedValue(new Response(text));
  player.play(liveRequest());
  av.prepared?.ok();
  player.getStats();
  await vi.advanceTimersByTimeAsync(0);

  expect(player.getStats().dynamicRange).toBe("PQ");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("a failed HDR manifest request leaves playback and the engine report intact", async () => {
  vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
  player.play(liveRequest());
  av.prepared?.ok();
  player.getStats();
  await vi.advanceTimersByTimeAsync(0);

  expect(player.getStats().dynamicRange).toBe("PQ");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(codes()).toEqual([]);
});

test("AVPlay prioritises explicit firmware metadata over the manifest", async () => {
  vi.mocked(fetch).mockResolvedValue(
    new Response(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4500000,VIDEO-RANGE=PQ,SUPPLEMENTAL-CODECS="hvc1.2.4.L150.B0/cdm4"
plus.m3u8`),
  );
  player.play(liveRequest());
  av.prepared?.ok();
  player.getStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(player.getStats().dynamicRange).toBe("HDR10+");

  av.getCurrentStreamInfo = () => [videoTrack({ Hdr_type: "SDR" })];
  expect(player.getStats()).toMatchObject({
    dynamicRange: "SDR",
    dynamicRangeSource: "engine",
  });
});

test("HDR manifest inspection waits for diagnostics and does not run while AVPlay is idle", () => {
  player.play(liveRequest());
  expect(fetch).not.toHaveBeenCalled();
  expect(player.getStats().dynamicRange).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();

  av.prepared?.ok();
  expect(fetch).not.toHaveBeenCalled();
  player.getStats();
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("HDR manifest inspection stops on timeout without retrying every sample", async () => {
  vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));
  player.play(liveRequest());
  av.prepared?.ok();
  player.getStats();
  const options = vi.mocked(fetch).mock.calls[0][1];
  expect(options?.signal?.aborted).toBe(false);

  await vi.advanceTimersByTimeAsync(5000);
  expect(options?.signal?.aborted).toBe(true);
  expect(player.getStats().dynamicRange).toBe("PQ");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("HDR manifest results cannot cross playback ownership after a stop", async () => {
  let finish: ((response: Response) => void) | undefined;
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  player.play(liveRequest());
  av.prepared?.ok();
  player.getStats();
  const options = vi.mocked(fetch).mock.calls[0][1];
  player.stop();
  expect(options?.signal?.aborted).toBe(true);
  player.play(liveRequest("http://example.invalid/b.m3u8"));
  av.prepared?.ok();
  finish?.(
    new Response(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4500000,VIDEO-RANGE=PQ,SUPPLEMENTAL-CODECS="hvc1.2.4.L150.B0/cdm4"
old.m3u8`),
  );
  await vi.advanceTimersByTimeAsync(0);

  expect(player.getStats().dynamicRange).toBe("PQ");
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("AVPlay counts actual adaptive bitrate changes rather than the initial selection", () => {
  player.play(liveRequest());
  av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "1500000");
  av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "1500000");
  av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "4500000");

  assert.equal(player.getStats().switches, 1);
});

test.each([undefined, 1])(
  "AVPlay updates stale adaptive dimensions with transfer metadata %s",
  async (transfer) => {
    av.getCurrentStreamInfo = () => [
      videoTrack({
        Width: 1047,
        Height: 576,
        Bit_rate: 608607,
        Transfer_characteristics: transfer,
      }),
    ];
    const property = av.getStreamingProperty;
    av.getStreamingProperty = (key) => {
      if (key === "AVAILABLE_BITRATE") return "608607:1891207:3057207";
      if (key === "CURRENT_LEVEL") throw new Error("TypeMismatchError");
      return property(key);
    };
    vi.mocked(fetch).mockImplementation(async () => new Response(NATIVE_QUALITY_MANIFEST));
    player.play(liveRequest());
    av.prepared?.ok();
    av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "BITRATE:608607");
    expect(player.getStats()).toMatchObject({ width: 1047, height: 576, bitrate: 608607 });
    await vi.advanceTimersByTimeAsync(0);

    av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "BITRATE:3057207");
    expect(player.getStats()).toMatchObject({
      width: 1920,
      height: 1080,
      bitrate: 3057207,
      level: 3,
      levels: 3,
      switches: 1,
    });
    av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "BITRATE:1891207");
    av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "BITRATE:unknown");
    expect(player.getStats()).toMatchObject({
      width: 1280,
      height: 720,
      bitrate: 1891207,
      switches: 2,
    });

    const previous = av.listener;
    player.play(liveRequest("http://example.invalid/another.m3u8"));
    av.prepared?.ok();
    previous?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "BITRATE:3057207");
    expect(player.getStats()).toMatchObject({
      width: 1047,
      height: 576,
      bitrate: 608607,
      switches: 0,
    });
  },
);

test.each(["1920x1080", null])(
  "AVPlay rejects ambiguous bitrate dimensions when another offer declares %s",
  async (resolution) => {
    av.getCurrentStreamInfo = () => [
      videoTrack({ Width: 1047, Height: 576, Bit_rate: 608607 }),
    ];
    vi.mocked(fetch).mockResolvedValue(
      new Response(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1891207,RESOLUTION=1280x720
first.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1891207${resolution ? `,RESOLUTION=${resolution}` : ""}
second.m3u8
`),
    );
    player.play(liveRequest());
    av.prepared?.ok();
    av.listener?.onevent?.("PLAYER_MSG_BITRATE_CHANGE", "BITRATE:1891207");
    player.getStats();
    await vi.advanceTimersByTimeAsync(0);
    expect(player.getStats()).toMatchObject({
      width: 1047,
      height: 576,
      bitrate: 1891207,
    });
  },
);

test("browser statistics use the media element and tolerate older frame counters", () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  const browser = new Player(() => {});
  const video = document.createElement("video");
  let total = 0;
  Object.defineProperties(video, {
    videoWidth: { configurable: true, value: 1280 },
    videoHeight: { configurable: true, value: 720 },
    currentTime: { configurable: true, value: 10 },
    buffered: {
      configurable: true,
      value: { length: 1, start: () => 0, end: () => 15.5 },
    },
    getVideoPlaybackQuality: {
      configurable: true,
      value: () => ({ totalVideoFrames: total, droppedVideoFrames: 0 }),
    },
  });
  browser.attach(video);

  expect(browser.getStats()).toMatchObject({
    engine: "Native HLS",
    width: 1280,
    height: 720,
    bufferSeconds: 5.5,
    droppedFrames: 0,
    totalFrames: 0,
  });

  vi.advanceTimersByTime(1000);
  total = 50;
  assert.equal(browser.getStats().frameRate, 50);
  browser.stop();
});

test.each(["live", "finite"] as const)(
  "hls.js starts %s playback automatically without a separate bandwidth probe",
  async (mode) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const browser = new Player(() => {});
    browser.attach(document.createElement("video"));
    browser.play(liveRequest("http://example.invalid/adaptive.m3u8", { mode }));
    await vi.advanceTimersByTimeAsync(0);

    expect(hlsMock.instance?.config.testBandwidth).toBe(false);
    expect(hlsMock.instance?.config.startLevel).toBeUndefined();
    expect(hlsMock.instance?.config.abrEwmaDefaultEstimate).toBe(5_000_000);
    browser.play(liveRequest("http://example.invalid/next.m3u8", { mode }));
    await vi.advanceTimersByTimeAsync(0);
    expect(hlsMock.instance?.config.abrEwmaDefaultEstimate).toBe(5_000_000);
    browser.stop();
  },
);

test.each([900_000, 12_000_000])(
  "hls.js reuses its latest measured bandwidth of %i bits per second",
  async (estimate) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const browser = new Player(() => {});
    browser.attach(document.createElement("video"));
    browser.play(liveRequest());
    await vi.advanceTimersByTimeAsync(0);
    const first = hlsMock.instance;
    assert.ok(first);
    first.emit("fragBuffered", {
      id: "main",
      frag: { sn: 1 },
      stats: { loaded: 100_000 },
    });

    browser.play(liveRequest("http://example.invalid/second.m3u8"));
    await vi.advanceTimersByTimeAsync(0);
    const second = hlsMock.instance;
    assert.ok(second);
    expect(second.config.abrEwmaDefaultEstimate).toBe(6_200_000);
    second.bandwidthEstimate = estimate;
    second.emit("fragBuffered", {
      id: "main",
      frag: { sn: 1 },
      stats: { loaded: 100_000 },
    });

    browser.play(liveRequest("http://example.invalid/third.m3u8"));
    await vi.advanceTimersByTimeAsync(0);
    expect(hlsMock.instance?.config.abrEwmaDefaultEstimate).toBe(estimate);
    browser.stop();
  },
);

test.each([
  ["http://another.invalid/next.m3u8", 0],
  ["http://example.invalid/next.m3u8", 120_000],
] as const)(
  "hls.js ignores inapplicable bandwidth history for %s after %i ms",
  async (url, age) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const browser = new Player(() => {});
    browser.attach(document.createElement("video"));
    browser.play(liveRequest());
    await vi.advanceTimersByTimeAsync(0);
    hlsMock.instance?.emit("fragBuffered", {
      id: "main",
      frag: { sn: 1 },
      stats: { loaded: 100_000 },
    });

    vi.setSystemTime(Date.now() + age);
    browser.play(liveRequest(url));
    await vi.advanceTimersByTimeAsync(0);
    expect(hlsMock.instance?.config.abrEwmaDefaultEstimate).toBe(5_000_000);
    browser.stop();
  },
);

test.each([
  ["audio", 1, 100_000, 6_200_000],
  ["main", "initSegment", 100_000, 6_200_000],
  ["main", 1, 0, 6_200_000],
  ["main", 1, 100_000, NaN],
] as const)(
  "hls.js ignores unmeasured bandwidth from %s fragment %s with %i bytes and estimate %s",
  async (id, sn, loaded, estimate) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const browser = new Player(() => {});
    browser.attach(document.createElement("video"));
    browser.play(liveRequest());
    await vi.advanceTimersByTimeAsync(0);
    const hls = hlsMock.instance;
    assert.ok(hls);
    hls.bandwidthEstimate = estimate;
    hls.emit("fragBuffered", { id, frag: { sn }, stats: { loaded } });

    browser.play(liveRequest("http://example.invalid/next.m3u8"));
    await vi.advanceTimersByTimeAsync(0);
    expect(hlsMock.instance?.config.abrEwmaDefaultEstimate).toBe(5_000_000);
    browser.stop();
  },
);

test("late hls.js fragments cannot seed a later playback attempt", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browser = new Player(() => {});
  browser.attach(document.createElement("video"));
  browser.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);
  const previous = hlsMock.instance;
  assert.ok(previous);
  browser.play(liveRequest("http://example.invalid/second.m3u8"));
  await vi.advanceTimersByTimeAsync(0);
  previous.emit("fragBuffered", {
    id: "main",
    frag: { sn: 1 },
    stats: { loaded: 100_000 },
  });

  browser.play(liveRequest("http://example.invalid/third.m3u8"));
  await vi.advanceTimersByTimeAsync(0);
  expect(hlsMock.instance?.config.abrEwmaDefaultEstimate).toBe(5_000_000);
  browser.stop();
});

test("hls.js statistics report the rendition in use and count level changes", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browser = new Player(() => {});
  const video = document.createElement("video");
  browser.attach(video);
  browser.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);

  const hls = hlsMock.instance;
  assert.ok(hls, "hls.js was not created");
  hls.emit("manifestParsed", {});
  expect(browser.getTracks().map((track) => track.kind)).toEqual(["audio", "subtitle"]);
  expect(browser.selectTrack("subtitle", 0)).toBe(true);
  expect(hls.subtitleTrack).toBe(0);
  hls.emit("levelSwitch", { level: 0 });
  hls.emit("levelSwitch", { level: 2 });

  expect(browser.getStats()).toMatchObject({
    engine: "hls.js",
    width: 1920,
    height: 1080,
    dynamicRange: "HDR10+",
    dynamicRangeSource: "manifest",
    videoCodec: "hvc1.2.4.L150.B0",
    audioCodec: "mp4a.40.2",
    bitrate: 4_500_000,
    bandwidth: 6_200_000,
    frameRate: 50,
    level: 3,
    levels: 3,
    switches: 1,
  });
  browser.stop();
});

test.each([
  ["PQ", { CODECS: "hvc1.2.20000000.H150.B0" }, "PQ"],
  ["HLG", { CODECS: "hvc1.2.4.L150.B0" }, "HLG"],
  ["SDR", { CODECS: "hvc1.2.4.L150.B0" }, "SDR"],
  ["PQ", { CODECS: "dvh1.05.06" }, "Dolby Vision"],
  ["PQ", { CODECS: "dva1.10.09" }, "Dolby Vision"],
] as const)(
  "hls.js exposes the selected level declaration for %s",
  async (range, attrs, expected) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const browser = new Player(() => {});
    browser.attach(document.createElement("video"));
    browser.play(liveRequest());
    await vi.advanceTimersByTimeAsync(0);
    const hls = hlsMock.instance;
    assert.ok(hls);
    hls.levels[2].videoRange = range;
    hls.levels[2].attrs = attrs;

    expect(browser.getStats()).toMatchObject({
      dynamicRange: expected,
      dynamicRangeSource: "manifest",
    });
    hls.currentLevel = 0;
    expect(browser.getStats().dynamicRange).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    browser.stop();
  },
);

test.each(["live", "finite"] as const)(
  "AVPlay keeps native adaptive quality selection for %s playback",
  (mode) => {
    player.play(liveRequest("http://example.invalid/adaptive.m3u8", { mode }));

    const adaptive = av.calls.find((call) =>
      call.startsWith("setStreamingProperty:ADAPTIVE_INFO"),
    );
    expect(adaptive).toContain("STARTBITRATE=2500000");
    expect(adaptive).not.toContain("BITRATES=");
  },
);

test.each([
  ["highest", 2],
  ["lowest", 0],
] as const)(
  "hls.js applies %s before the first media download and can return to Adaptive",
  async (quality, index) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const browser = new Player(() => {});
    browser.attach(document.createElement("video"));
    browser.play(liveRequest(undefined, { quality }));
    await vi.advanceTimersByTimeAsync(0);
    const hls = hlsMock.instance;
    assert.ok(hls);
    expect(hls.config.autoStartLoad).toBe(false);
    expect(hls.startPositions).toHaveLength(0);
    hls.emit("manifestParsed", {});
    expect(hls.startLevel).toBe(index);
    expect(hls.startPositions).toHaveLength(1);
    expect(browser.selectQuality("adaptive")).toBe(true);
    expect(hls.nextLevel).toBe(-1);
    browser.stop();
  },
);

test("a missing saved HLS resolution uses the Settings policy", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browser = new Player(() => {});
  browser.attach(document.createElement("video"));
  browser.play(
    liveRequest(undefined, {
      quality: { mode: "fixed", width: 3840, height: 2160, bitrate: 12_000_000 },
      defaultQuality: "lowest",
    }),
  );
  await vi.advanceTimersByTimeAsync(0);
  const hls = hlsMock.instance;
  assert.ok(hls);
  hls.emit("manifestParsed", {});
  expect(hls.startLevel).toBe(0);
  browser.stop();
});

test.each([
  { label: "Adaptive settings", choice: "adaptive" as const, level: -1 },
  {
    label: "a higher offered resolution",
    choice: { mode: "fixed", width: 1920, height: 1080, bitrate: 4_500_000 } as const,
    level: 2,
  },
])(
  "$label prepares independently of the currently buffered low quality",
  async ({ choice, level }) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const original = document.createElement("video");
    original.id = "quality-source";
    Object.defineProperty(original, "readyState", { configurable: true, value: 3 });
    document.body.appendChild(original);
    const replaced = vi.fn((replacement: Player) => {
      player = replacement;
    });
    player = new Player((event) => events.push(event), { replaced });
    player.attach(original);
    try {
      player.play(
        liveRequest(undefined, {
          quality: { mode: "fixed", width: 640, height: 360, bitrate: 800_000 },
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      const current = hlsMock.instance!;
      current.emit("manifestParsed", {});
      current.currentLevel = 0;
      const stopped = vi.spyOn(current, "destroy");
      expect(player.selectQuality(choice)).toBe(true);
      await vi.advanceTimersByTimeAsync(50);
      const next = hlsMock.instance!;
      expect(next).not.toBe(current);
      expect(current.loadLevel).toBe(0);
      expect(stopped).not.toHaveBeenCalled();
      expect(replaced).not.toHaveBeenCalled();
      next.emit("manifestParsed", {});
      expect(next.startLevel).toBe(level);
      expect(next.startPositions).toHaveLength(1);
      const prepared = document.querySelector<HTMLVideoElement>("video:not(#quality-source)")!;
      Object.defineProperty(prepared, "readyState", { configurable: true, value: 3 });
      prepared.dispatchEvent(new Event("canplay"));
      await vi.advanceTimersByTimeAsync(0);
      expect(replaced).toHaveBeenCalledOnce();
      expect(stopped).toHaveBeenCalledOnce();
      expect(prepared.style.visibility).toBe("");
    } finally {
      player.stop();
      player.detach();
      original.remove();
      play.mockRestore();
      pause.mockRestore();
      load.mockRestore();
    }
  },
);

test.each(["IDLE", "READY"] as const)(
  "AVPlay activates a %s prebuffer without stopping the current channel before it is ready",
  async (state) => {
    const prepared = fakeAVPlay(state);
    const created = vi.fn(() => prepared);
    (window as unknown as { webapis: unknown }).webapis = {
      avplay: av,
      avplaystore: { getPlayer: created },
    };
    const replaced = vi.fn((replacement: Player) => {
      player = replacement;
    });
    player = new Player((event) => events.push(event), { replaced });
    player.play(liveRequest());
    av.prepared!.ok();
    const stops = av.calls.filter((call) => call === "stop").length;
    events.length = 0;
    expect(player.selectQuality("highest")).toBe(true);
    expect(events).toContainEqual({ type: "buffering-start", reason: "quality" });
    expect(created).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(created).toHaveBeenCalledOnce();
    expect(
      prepared.calls.some((call) => call.startsWith("setStreamingProperty:PREBUFFER_MODE=")),
    ).toBe(true);
    expect(av.calls.filter((call) => call === "stop")).toHaveLength(stops);
    expect(replaced).not.toHaveBeenCalled();
    prepared.prepared!.ok();
    player.setFit("fit");
    await vi.advanceTimersByTimeAsync(40);
    expect(prepared.calls.filter((call) => call === "play")).toHaveLength(1);
    expect(av.calls.filter((call) => call === "stop")).toHaveLength(stops);
    expect(replaced).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(replaced).toHaveBeenCalledOnce();
    expect(prepared.calls.filter((call) => call === "play")).toHaveLength(1);
    expect(av.calls.filter((call) => call === "stop")).toHaveLength(stops + 1);
    expect(prepared.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
      "setDisplayMethod:PLAYER_DISPLAY_MODE_LETTER_BOX",
    );
  },
);

test("ordinary IDLE playback cannot resume before preparation completes", () => {
  player.play(liveRequest());
  expect(player.resumePlayback()).toBe(false);
  expect(av.calls).not.toContain("play");
});

test("repeated native quality changes acquire fresh handles after closing old players", async () => {
  const prepared = [fakeAVPlay(), fakeAVPlay(), fakeAVPlay()];
  const created = vi
    .fn()
    .mockReturnValueOnce(prepared[0])
    .mockReturnValueOnce(prepared[1])
    .mockReturnValueOnce(prepared[2]);
  (window as unknown as { webapis: unknown }).webapis = {
    avplay: av,
    avplaystore: { getPlayer: created },
  };
  const replaced = vi.fn((replacement: Player) => {
    player = replacement;
  });
  player = new Player((event) => events.push(event), { replaced });
  player.play(liveRequest());
  av.prepared!.ok();

  const choices = ["highest", "lowest", "adaptive"] as const;
  for (const [index, choice] of choices.entries()) {
    const previous = index === 0 ? av : prepared[index - 1];
    expect(player.selectQuality(choice)).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(created).toHaveBeenCalledTimes(index + 1);
    expect(previous.getState()).toBe("PLAYING");
    expect(prepared[index].calls).not.toContain("play");

    prepared[index].prepared!.ok();
    await vi.advanceTimersByTimeAsync(100);
    expect(replaced).toHaveBeenCalledTimes(index + 1);
    expect(prepared[index].getState()).toBe("PLAYING");
    expect(previous.getState()).toBe("NONE");
  }
});

test("a failed prebuffer activation leaves the original picture playing", async () => {
  const prepared = fakeAVPlay();
  prepared.play = () => {
    throw new Error("PLAYER_ERROR_INVALID_OPERATION");
  };
  (window as unknown as { webapis: unknown }).webapis = {
    avplay: av,
    avplaystore: { getPlayer: () => prepared },
  };
  const replaced = vi.fn();
  player = new Player((event) => events.push(event), { replaced });
  player.play(liveRequest());
  av.prepared!.ok();
  const stops = av.calls.filter((call) => call === "stop").length;

  expect(player.selectQuality("highest")).toBe(true);
  await vi.advanceTimersByTimeAsync(50);
  prepared.prepared!.ok();
  await vi.advanceTimersByTimeAsync(50);

  expect(av.getState()).toBe("PLAYING");
  expect(av.calls.filter((call) => call === "stop")).toHaveLength(stops);
  expect(prepared.calls).toContain("close");
  expect(replaced).not.toHaveBeenCalled();
  expect(events.filter((event) => event.type === "qualities").pop()).toMatchObject({
    unavailable: true,
    loading: false,
  });
});

test("a failed native quality replacement leaves the original decoder playing", async () => {
  const prepared = fakeAVPlay();
  (window as unknown as { webapis: unknown }).webapis = {
    avplay: av,
    avplaystore: { getPlayer: () => prepared },
  };
  const replaced = vi.fn();
  player = new Player((event) => events.push(event), { replaced });
  player.play(liveRequest());
  av.prepared?.ok();
  const stops = av.calls.filter((call) => call === "stop").length;
  events.length = 0;

  expect(player.selectQuality("highest")).toBe(true);
  await vi.advanceTimersByTimeAsync(50);
  expect(events).toContainEqual({ type: "buffering-start", reason: "quality" });
  prepared.prepared?.fail({ name: "PLAYER_ERROR_CONNECTION_FAILED" });
  await vi.advanceTimersByTimeAsync(0);

  expect(av.getState()).toBe("PLAYING");
  expect(av.calls.filter((call) => call === "stop")).toHaveLength(stops);
  expect(prepared.calls).toContain("close");
  expect(replaced).not.toHaveBeenCalled();
  expect(events).toContainEqual({ type: "buffering-complete" });
  expect(events.filter((event) => event.type === "qualities").pop()).toMatchObject({
    unavailable: true,
    loading: false,
  });
});

test.each([
  { name: "during preparation", advanceAfterReady: null },
  { name: "before activation", advanceAfterReady: 0 },
  { name: "after activation", advanceAfterReady: 40 },
])("cancelling quality $name preserves the original picture", async ({ advanceAfterReady }) => {
  const prepared = fakeAVPlay();
  (window as unknown as { webapis: unknown }).webapis = {
    avplay: av,
    avplaystore: { getPlayer: () => prepared },
  };
  const replaced = vi.fn();
  player = new Player((event) => events.push(event), { replaced });
  player.play(liveRequest());
  av.prepared?.ok();
  events.length = 0;

  expect(player.selectQuality("highest")).toBe(true);
  await vi.advanceTimersByTimeAsync(50);
  expect(events).toContainEqual({ type: "buffering-start", reason: "quality" });
  if (advanceAfterReady !== null) {
    prepared.prepared?.ok();
    await vi.advanceTimersByTimeAsync(advanceAfterReady);
  }
  expect(player.selectQuality("adaptive")).toBe(true);
  if (advanceAfterReady === null) prepared.prepared?.ok();
  await vi.advanceTimersByTimeAsync(100);

  expect(events).toContainEqual({ type: "buffering-complete" });
  expect(av.getState()).toBe("PLAYING");
  expect(av.calls.filter((call) => call === "play")).toHaveLength(1);
  expect(replaced).not.toHaveBeenCalled();
  expect(events.filter((event) => event.type === "qualities").pop()).toMatchObject({
    loading: false,
    unavailable: false,
  });
});

test("cancelling queued quality feedback does not allocate another decoder", async () => {
  const created = vi.fn(() => fakeAVPlay());
  (window as unknown as { webapis: unknown }).webapis = {
    avplay: av,
    avplaystore: { getPlayer: created },
  };
  player = new Player((event) => events.push(event), { replaced: vi.fn() });
  player.play(liveRequest());
  av.prepared?.ok();
  events.length = 0;
  expect(player.selectQuality("highest")).toBe(true);
  expect(player.selectQuality("adaptive")).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(created).not.toHaveBeenCalled();
  expect(events).toContainEqual({ type: "buffering-complete" });
  expect(events.filter((event) => event.type === "qualities").pop()).toMatchObject({
    loading: false,
  });
  expect(av.getState()).toBe("PLAYING");
});

test.each(["99999999", ""])(
  "AVPlay discovers real manifest alternatives when the native bitrate list is %s",
  async (available) => {
    const property = av.getStreamingProperty;
    av.getStreamingProperty = (key) =>
      key === "AVAILABLE_BITRATE" ? available : property(key);
    vi.mocked(fetch).mockResolvedValue(new Response(NATIVE_QUALITY_MANIFEST));

    player.play(liveRequest());
    av.prepared?.ok();
    expect(av.getState()).toBe("PLAYING");
    events.length = 0;
    await vi.advanceTimersByTimeAsync(0);

    expect(fetch).toHaveBeenCalledOnce();
    expect(events.some((event) => event.type === "buffering-start")).toBe(false);
    expect(
      player.getQualityRenditions().map(({ width, height, bitrate }) => ({
        width,
        height,
        bitrate,
      })),
    ).toEqual([
      { width: 1047, height: 576, bitrate: 608607 },
      { width: 1280, height: 720, bitrate: 1891207 },
      { width: 1920, height: 1080, bitrate: 3057207 },
    ]);
    expect(player.getStats().levels).toBe(3);
    expect(
      player.selectQuality({
        mode: "fixed",
        width: 1280,
        height: 720,
        bitrate: 1891207,
      }),
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(av.calls.some((call) => call.includes("BITRATES=1891207~1891207"))).toBe(true);
    expect(av.calls.some((call) => call.includes("BITRATES=99999999~99999999"))).toBe(false);
  },
);

test("native HLS discovers offered resolutions before the quality picker is opened", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  selectTVTarget("webos");
  vi.stubGlobal("MediaSource", { isTypeSupported: () => true });
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(
        "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x184\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080\nhigh.m3u8\n",
        { status: 200, headers: { "Content-Type": "application/vnd.apple.mpegurl" } },
      ),
    );
  vi.stubGlobal("fetch", fetch);
  const video = document.createElement("video");
  video.canPlayType = () => "probably";
  video.play = vi.fn().mockResolvedValue(undefined);
  video.pause = vi.fn();
  video.load = vi.fn();
  player = new Player((event) => events.push(event));
  player.attach(video);
  player.play({ ...liveRequest(), url: "https://example.test/channel.m3u8" });
  video.dispatchEvent(new Event("loadedmetadata"));
  video.dispatchEvent(new Event("loadedmetadata"));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledOnce();
  expect(player.getQualityRenditions().map((rendition) => rendition.height)).toEqual([
    184, 1080,
  ]);
  expect(hlsMock.instance).toBeNull();
  player.detach();
});

test("AVPlay locks Highest before its first picture after reading available bitrates", () => {
  player.play(liveRequest(undefined, { quality: "highest" }));
  av.prepared?.ok();
  expect(av.calls.filter((call) => call === "prepareAsync")).toHaveLength(2);
  expect(av.calls).not.toContain("play");
  expect(av.calls.some((call) => call.includes("BITRATES=4500000~4500000"))).toBe(true);
  av.prepared?.ok();
  expect(av.calls).toContain("play");
});

test("an AVPlay quality change preserves position and rejects the previous decoder's callbacks", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.setTime(42_000);
  const previous = av.listener;
  expect(player.selectQuality("highest")).toBe(true);
  await vi.advanceTimersByTimeAsync(50);
  expect(player.getClock().position).toBe(42);
  const before = events.length;
  previous?.onstreamcompleted?.();
  previous?.onerror?.("late decoder failure");
  expect(events).toHaveLength(before);
  av.prepared?.ok();
  expect(av.calls.some((call) => call.startsWith("seekTo:42000"))).toBe(true);
  expect(av.calls.some((call) => call.includes("BITRATES=4500000~4500000"))).toBe(true);
});

test("the picture is only reported once the engine says it is ready", () => {
  player.play(liveRequest());
  expect(events.map((e) => e.type)).toContain("buffering-start");

  av.prepared?.ok();
  expect(events.map((e) => e.type)).toContain("playing");
  assert.ok(av.calls.includes("play"));
});

test("the hardware surface is created once and never replaced", () => {
  player.play(liveRequest());
  player.play(liveRequest("http://example.invalid/b.m3u8"));
  // webapis.avplay is a singleton with nothing tying it to an element, so a second object
  // element would send the video to the wrong one.
  assert.equal(document.querySelectorAll("#avplay-surface").length, 1);
});

test("only the first explanation of a failure is kept", () => {
  player.play(liveRequest());
  av.prepared?.fail({ name: "PLAYER_ERROR_CONNECTION_FAILED" });
  av.listener?.onerror?.("PLAYER_ERROR_NOT_SUPPORTED_FILE");

  // One broken stream produces several errors and the later ones are consequences. The
  // cause is worth more to the viewer than the symptom.
  assert.deepEqual(codes(), ["PLAYER_ERROR_CONNECTION_FAILED"]);
});

test("stopping clears the timers, so nothing is reported afterwards", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  player.stop();
  vi.advanceTimersByTime(120_000);
  assert.deepEqual(codes(), []);
});

test("changing channel goes through stop rather than close", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  av.calls.length = 0;

  player.play(liveRequest("http://example.invalid/b.m3u8"));
  // close destroys the instance and the whole pipeline has to be rebuilt, which is the
  // wrong thing to do to a television while somebody is holding the channel key down.
  assert.ok(av.calls.includes("stop"));
  assert.ok(!av.calls.includes("close"));
});

test("the aspect setting reaches the engine and survives a channel change", () => {
  player.setFit("fill");
  assert.ok(av.calls.some((c) => c === "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN"));

  av.calls.length = 0;
  player.play(liveRequest());
  // A fresh AVPlay instance starts on its own default, so the choice has to be reapplied.
  assert.ok(av.calls.some((c) => c === "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN"));
});

test("Auto uses uncropped fullscreen for narrower AVPlay Live video and letterbox for finite video", () => {
  av.getCurrentStreamInfo = () => [
    {
      index: 0,
      type: "VIDEO",
      extra_info: JSON.stringify({ Width: 720, Height: 576 }),
    },
  ];
  player.play(liveRequest());
  av.prepared?.ok();
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN",
  );
  player.play({ ...liveRequest(), mode: "finite" });
  av.prepared?.ok();
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_LETTER_BOX",
  );
});

test("Auto fills an initial 4:3 Live picture whose dimensions arrive only after Play", () => {
  av.getCurrentStreamInfo = () =>
    av.getState() === "PLAYING" ? [videoTrack({ Width: 640, Height: 480 })] : [];
  player.play(liveRequest());
  av.prepared?.ok();
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN",
  );

  av.listener?.onevent?.("PLAYER_MSG_RESOLUTION_CHANGED", "1920x1080");
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN",
  );
});

test("Auto explicitly sizes the 576p picture and restores the plane for manual fit", () => {
  const display = vi.spyOn(av, "setDisplayRect");
  av.getCurrentStreamInfo = () => [videoTrack({ Width: 1047, Height: 576 })];
  player.play(liveRequest());
  av.prepared?.ok();
  expect(display).toHaveBeenLastCalledWith(0, 12, 1920, 1056);
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN",
  );
  player.setFit("fit");
  expect(display).toHaveBeenLastCalledWith(0, 0, 1920, 1080);
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_LETTER_BOX",
  );
});

test("Auto frames the first buffered 4:3 picture without waiting for audio discovery", () => {
  let ready = false;
  av.getCurrentStreamInfo = () => (ready ? [videoTrack({ Width: 640, Height: 480 })] : []);
  player.play(liveRequest());
  av.prepared?.ok();
  ready = true;
  av.listener?.onbufferingcomplete?.();
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN",
  );

  player.setFit("fit");
  av.listener?.onevent?.("PLAYER_MSG_RESOLUTION_CHANGED", "640x480");
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_LETTER_BOX",
  );
});

test("Auto refreshes browser framing when intrinsic video dimensions change", () => {
  delete window.webapis;
  const video = document.createElement("video");
  let width = 640;
  Object.defineProperties(video, {
    videoWidth: { get: () => width },
    videoHeight: { value: 480 },
    clientWidth: { value: 1920 },
    clientHeight: { value: 1080 },
  });
  player.attach(video);
  try {
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.style.objectFit).toBe("fill");
    width = 1280;
    video.dispatchEvent(new Event("resize"));
    expect(video.style.objectFit).toBe("contain");
    player.setFit("fit");
    width = 640;
    video.dispatchEvent(new Event("resize"));
    expect(video.style.objectFit).toBe("contain");
  } finally {
    player.detach();
  }
});

test("AVPlay quality events refresh framing, tracks and active formats without reopening", () => {
  let wide = false;
  av.getCurrentStreamInfo = () => [
    {
      index: 0,
      type: "VIDEO",
      extra_info: JSON.stringify({
        Width: wide ? 1920 : 720,
        Height: wide ? 1080 : 576,
        FourCC: wide ? "HEVC" : "H264",
        Transfer_characteristics: wide ? 16 : 1,
      }),
    },
    { index: 1, type: "AUDIO", extra_info: JSON.stringify({ FourCC: wide ? "EAC3" : "AAC" }) },
  ];
  av.getTotalTrackInfo = () => [
    { index: 1, type: "AUDIO", extra_info: '{"language":"en","label":"English"}' },
    {
      index: 3,
      type: "TEXT",
      extra_info: JSON.stringify({
        language: wide ? "fr" : "en",
        label: wide ? "French" : "English SDH",
      }),
    },
  ];
  player.play(liveRequest());
  av.prepared?.ok();
  vi.advanceTimersByTime(1000);
  expect(player.getStats()).toMatchObject({ width: 720, height: 576, dynamicRange: "SDR" });
  expect(player.selectTrack("subtitle", 3)).toBe(true);
  const before = av.calls.filter((call) => /^(open:|stop|close)/.test(call));
  wide = true;
  av.listener?.onevent?.("PLAYER_MSG_RESOLUTION_CHANGED", "1920x1080");
  vi.advanceTimersByTime(1000);
  expect(player.getStats()).toMatchObject({
    width: 1920,
    height: 1080,
    videoCodec: "HEVC",
    audioCodec: "EAC3",
    dynamicRange: "PQ",
  });
  expect(player.getTracks().find((track) => track.kind === "subtitle")).toMatchObject({
    label: "French",
    selected: true,
  });
  expect(av.calls.filter((call) => call.startsWith("setDisplayMethod:")).pop()).toBe(
    "setDisplayMethod:PLAYER_DISPLAY_MODE_FULL_SCREEN",
  );
  expect(av.calls.filter((call) => /^(open:|stop|close)/.test(call))).toEqual(before);
  expect(player.selectTrack("subtitle", null)).toBe(true);
  av.listener?.onevent?.("PLAYER_SPARSE_TRACK_DETECT", "");
  vi.advanceTimersByTime(1000);
  expect(player.getTracks().some((track) => track.kind === "subtitle" && track.selected)).toBe(
    false,
  );
});

test.each(["1920x1080", '{"Width":1920,"Height":1080}'])(
  "AVPlay resolution events update stale stream dimensions from %s",
  (payload) => {
    let width = 640;
    let height = 360;
    av.getCurrentStreamInfo = () => [videoTrack({ Width: width, Height: height })];
    player.play(liveRequest());
    av.prepared?.ok();
    expect(player.getStats()).toMatchObject({ width: 640, height: 360 });

    const previous = av.listener;
    av.listener?.onevent?.("PLAYER_MSG_RESOLUTION_CHANGED", payload);
    expect(player.getStats()).toMatchObject({ width: 1920, height: 1080 });
    vi.advanceTimersByTime(1000);
    expect(player.getStats()).toMatchObject({ width: 1920, height: 1080 });

    width = 1920;
    height = 1080;
    expect(player.getStats()).toMatchObject({ width, height });
    width = 1280;
    height = 720;
    expect(player.getStats()).toMatchObject({ width, height });

    av.listener?.onevent?.("PLAYER_MSG_RESOLUTION_CHANGED", "3840x2160");
    player.play(liveRequest("http://example.invalid/another.m3u8"));
    av.prepared?.ok();
    previous?.onevent?.("PLAYER_MSG_RESOLUTION_CHANGED", "3840x2160");
    expect(player.getStats()).toMatchObject({ width, height });
  },
);

test.each([
  "",
  "unknown",
  "0x1080",
  "-1920x1080",
  '{"width":1920}',
  '{"width":1.5,"height":1080}',
])("an unsupported resolution event payload %s falls back to stream information", (payload) => {
  av.getCurrentStreamInfo = () => [videoTrack({ Width: 1280, Height: 720 })];
  player.play(liveRequest());
  av.prepared?.ok();
  av.listener?.onevent?.("PLAYER_MSG_RESOLUTION_CHANGED", payload);
  expect(player.getStats()).toMatchObject({ width: 1280, height: 720 });
});

test("AVPlay keeps discovering late subtitle names after audio is already available", () => {
  let named = false;
  av.getTotalTrackInfo = () => [
    { index: 1, type: "AUDIO", extra_info: '{"language":"en","label":"English"}' },
    {
      index: 3,
      type: "TEXT",
      extra_info: named ? '{"track_lang":"fr","track_name":"French"}' : "{}",
    },
  ];
  player.play(liveRequest());
  av.prepared?.ok();
  vi.advanceTimersByTime(1000);
  expect(player.getTracks().find((track) => track.kind === "subtitle")?.label).toBe(
    "Subtitle 1",
  );
  named = true;
  vi.advanceTimersByTime(1000);
  expect(player.getTracks().find((track) => track.kind === "subtitle")?.label).toBe("French");
});

const forcedMetadata = () => [
  {
    number: 4,
    type: "TEXT" as const,
    name: "Forced",
    language: "fre",
    forced: true,
  },
];

test("late Matroska names preserve saved track identities without restarting paused playback", async () => {
  let finish!: (value: ReturnType<typeof forcedMetadata>) => void;
  matroskaMock.fetch.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  av.getTotalTrackInfo = () => [{ index: 3, type: "TEXT", extra_info: "{}" }];
  player.play(finiteRequest("http://example.invalid/movie.mkv"));
  av.prepared?.ok();
  const identity = player.getTracks()[0].identity;
  expect(player.pause()).toBe(true);
  const calls = [...av.calls];
  finish(forcedMetadata());
  await Promise.resolve();
  expect(player.getTracks()[0]).toMatchObject({
    label: "Forced",
    language: "fre",
    identity,
    engineIndex: 3,
  });
  expect(av.calls).toEqual(calls);
});

test("replacing a Movie aborts its metadata request and ignores a late header", async () => {
  let finish!: (value: ReturnType<typeof forcedMetadata>) => void;
  matroskaMock.fetch.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const total = vi
    .spyOn(av, "getTotalTrackInfo")
    .mockReturnValue([{ index: 3, type: "TEXT", extra_info: "{}" }]);
  player.play(finiteRequest("http://example.invalid/old.mkv"));
  av.prepared?.ok();
  const signal = matroskaMock.fetch.mock.calls[0][1] as AbortSignal;
  player.play(finiteRequest("http://example.invalid/new.mp4"));
  av.prepared?.ok();
  expect(signal.aborted).toBe(true);
  const reads = total.mock.calls.length;
  finish(forcedMetadata());
  await Promise.resolve();
  expect(total).toHaveBeenCalledTimes(reads);
  expect(player.getTracks()[0].label).toBe("Subtitle 1");
});

test.each([
  { kind: "audio" as const, index: 1 },
  { kind: "subtitle" as const, index: 3 },
  { kind: "subtitle" as const, index: null },
])("a disabled track gate prevents $kind decoder mutations", ({ kind, index }) => {
  let decoding = true;
  const pause = av.pause;
  av.pause = () => {
    decoding = false;
    return pause();
  };
  const select = av.setSelectTrack;
  av.setSelectTrack = (type, target) => {
    decoding = true;
    return select(type, target);
  };
  player.play(finiteRequest());
  av.prepared?.ok();
  expect(player.pause()).toBe(true);
  player.setTrackChangesAllowed(false);
  const calls = [...av.calls];
  expect(player.selectTrack(kind, index)).toBe(false);
  expect(av.calls).toEqual(calls);
  expect(decoding).toBe(false);
  player.setTrackChangesAllowed(true);
  expect(player.resumePlayback()).toBe(true);
  expect(player.selectTrack(kind, index)).toBe(true);
});

test("paused track policy also blocks automatic audio fallback", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.getCurrentStreamInfo = () => [];
  const select = vi.spyOn(av, "setSelectTrack");
  player.setTrackChangesAllowed(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(select).not.toHaveBeenCalled();
});

test("one unsupported AVPlay metric does not suppress the remaining current measurements", () => {
  const property = av.getStreamingProperty;
  av.getStreamingProperty = (key) => {
    if (key === "CURRENT_LEVEL") throw new Error("NotSupportedError");
    return property(key);
  };
  player.play(liveRequest());
  av.prepared?.ok();
  expect(player.getStats()).toMatchObject({
    width: 1920,
    height: 1080,
    bufferSeconds: 5.5,
    frameRate: 49.9,
    totalFrames: 100,
    droppedFrames: 2,
  });
});

test("browser metadata follows adaptive video and audio codecs while rejecting old sessions", async () => {
  delete window.webapis;
  hlsMock.supported = true;
  const video = document.createElement("video");
  let width = 640;
  let height = 360;
  Object.defineProperties(video, {
    videoWidth: { get: () => width },
    videoHeight: { get: () => height },
  });
  player.attach(video);
  player.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);
  const hls = hlsMock.instance!;
  hls.currentLevel = 0;
  hls.emit("bufferCodecs", { video: { codec: "avc1.42e01e" }, audio: { codec: "mp4a.40.2" } });
  expect(player.getStats()).toMatchObject({
    width: 640,
    height: 360,
    videoCodec: "avc1.42e01e",
    audioCodec: "mp4a.40.2",
  });
  width = 1920;
  height = 1080;
  hls.currentLevel = 2;
  hls.emit("levelSwitch", { level: 2 });
  hls.emit("bufferCodecs", { video: { codec: "hvc1.2.4.L150.B0" }, audio: { codec: "ec-3" } });
  hls.audioTracks = [
    { name: "English", lang: "en", default: false },
    { name: "French", lang: "fr", default: false },
  ];
  hls.audioTrack = 1;
  hls.emit("audioTrackSwitched", {});
  expect(player.getStats()).toMatchObject({
    width: 1920,
    height: 1080,
    videoCodec: "hvc1.2.4.L150.B0",
    audioCodec: "ec-3",
    dynamicRange: "HDR10+",
  });
  expect(
    player.getTracks().find((track) => track.kind === "audio" && track.selected)?.language,
  ).toBe("fr");
  player.play(liveRequest("http://example.invalid/another.m3u8"));
  await vi.advanceTimersByTimeAsync(0);
  expect(player.getStats().audioCodec).toBe("mp4a.40.2");
  hls.emit("bufferCodecs", { audio: { codec: "ac-3" } });
  expect(player.getStats().audioCodec).toBe("mp4a.40.2");
});

test("muting audio leaves AVPlay running and restores the prior TV mute state", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  av.calls.length = 0;

  player.setMuted(true);
  assert.equal(tvMuted, true);
  assert.equal(av.getState(), "PLAYING");
  assert.ok(!av.calls.includes("stop"), "muting restarted or stopped playback");

  player.setMuted(false);
  assert.equal(tvMuted, false);
  assert.equal(av.getState(), "PLAYING");
});

test.each(["PLAYING", "PAUSED"] as const)(
  "returning from Home restores a Live session suspended from %s through NONE",
  (state) => {
    player.play(liveRequest());
    av.prepared?.ok();
    if (state === "PAUSED") player.pause();
    av.calls.length = 0;

    player.hide();
    expect(av.getState()).toBe("NONE");
    player.show();

    expect(av.calls).toEqual(["suspend", "restore"]);
    expect(av.getState()).toBe(state);
  },
);

test.each(["stopped", "failed"] as const)(
  "returning does not restore a %s suspended session",
  (ending) => {
    player.play(liveRequest());
    av.prepared?.ok();
    player.hide();
    if (ending === "stopped") player.stop();
    else av.listener?.onerror?.("PLAYER_ERROR_CONNECTION_FAILED");
    av.calls.length = 0;

    player.show();

    expect(av.calls).not.toContain("restore");
    expect(av.getState()).toBe("NONE");
  },
);

test("resuming rejoins the broadcast instead of continuing from the hole", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  player.pause();
  av.calls.length = 0;

  player.play(liveRequest());
  // Live television has moved on and there is no seek bar to catch up with, so a pause is a
  // hole rather than a bookmark.
  assert.ok(av.calls.some((c) => c.startsWith("open:")));
});

test("a stream that ends is reported, and only once", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  av.listener?.onstreamcompleted?.();
  expect(events.filter((e) => e.type === "ended")).toHaveLength(1);
});

test("an abort the app caused itself is not reported as a fault", async () => {
  /*
   * The browser path, because that is where play() returns a promise at all.
   *
   * Tuning away, retrying and pausing all interrupt the element's pending play(), which then
   * rejects with AbortError. That rejection is this application's own doing and never news:
   * reporting it replaces a real explanation, or invents a fault where there was none.
   */
  delete (window as unknown as { webapis?: unknown }).webapis;
  const seen: PlayerEvent[] = [];
  const browser = new Player((e) => seen.push(e));

  const video = document.createElement("video");
  // Safari's route, so the test is about play() rather than about hls.js.
  video.canPlayType = () => "probably";
  let refuse: (e: unknown) => void = () => {};
  let asked = 0;
  video.play = () =>
    new Promise<void>((_, reject) => {
      asked += 1;
      refuse = reject;
    });
  browser.attach(video);

  browser.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(asked, 1, "the element was never asked to play, so nothing is being tested");
  const aborted = refuse;

  browser.play(liveRequest()); // the retune, which tears the first attempt down
  aborted(new DOMException("interrupted by a new load request", "AbortError"));
  await vi.advanceTimersByTimeAsync(0);

  assert.deepEqual(
    seen.filter((e) => e.type === "error").map((e) => e.code),
    [],
  );
  browser.stop();
});

test("how much to buffer before starting is asked for while the player will still accept it", () => {
  /*
   * Both of these are IDLE only, so after open and before prepareAsync or they throw and the
   * channel never starts. Six seconds leaves room for a five second segment while staying below
   * the ten seconds Samsung ships.
   */
  player.play(liveRequest());
  av.prepared?.ok();

  const asked = av.calls.indexOf(
    "setBufferingParam:PLAYER_BUFFER_FOR_PLAY,PLAYER_BUFFER_SIZE_IN_SECOND,6",
  );
  assert.ok(asked !== -1, `never asked: ${av.calls.join(" ")}`);
  assert.ok(
    av.calls.findIndex((c) => c.startsWith("open")) < asked,
    "asked before the stream was open",
  );
  assert.ok(
    asked < av.calls.indexOf("prepareAsync"),
    "asked once it was too late to be accepted",
  );
});

test("a longer diagnosed segment can raise the initial buffer", () => {
  player.play(liveRequest(undefined, { bufferSeconds: 11 }));
  av.prepared?.ok();

  assert.ok(
    av.calls.includes(
      "setBufferingParam:PLAYER_BUFFER_FOR_PLAY,PLAYER_BUFFER_SIZE_IN_SECOND,11",
    ),
    "the diagnosed buffer was not passed to AVPlay",
  );
});

test("firmware without the optional calls does not stop a channel starting", () => {
  // Older sets lack setTimeoutForBuffering, setBufferingParam and setDisplayMethod. An app that
  // assumes them throws on open and plays nothing at all.
  const bare = fakeAVPlay() as Partial<ReturnType<typeof fakeAVPlay>>;
  delete bare.setTimeoutForBuffering;
  delete bare.setBufferingParam;
  delete bare.setDisplayMethod;
  delete bare.suspend;
  (window as unknown as { webapis: unknown }).webapis = { avplay: bare };

  const events2: PlayerEvent[] = [];
  const p = new Player((e) => events2.push(e));
  assert.doesNotThrow(() => p.play(liveRequest()));
  assert.deepEqual(
    events2.filter((e) => e.type === "error"),
    [],
  );
  p.stop();
});

test("finite AVPlay reports position and duration in seconds", () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.setTime(12_500);
  av.setDuration(90_000);

  assert.equal(player.getPosition(), 12.5);
  assert.equal(player.getDuration(), 90);
});

test("AVPlay configures a saved finite position in IDLE before preparation", async () => {
  const states: string[] = [];
  const seek = av.seekTo;
  av.seekTo = (milliseconds, ok, fail) => {
    states.push(av.getState());
    seek(milliseconds, ok, fail);
  };
  player.play(finiteRequest(undefined, { startSeconds: 35 }));
  expect(states).toEqual(["IDLE"]);
  const position = av.calls.indexOf("seekTo:35000");
  expect(position).toBeLessThan(av.calls.indexOf("prepareAsync"));

  av.prepared?.ok();
  await vi.advanceTimersByTimeAsync(0);
  expect(states).toEqual(["IDLE"]);
  expect(position).toBeLessThan(av.calls.indexOf("play"));
  expect(player.getPosition()).toBe(35);
});

test("finite AVPlay never starts from zero when the requested position is unsupported", () => {
  delete (av as Partial<typeof av>).seekTo;
  player.play(finiteRequest(undefined, { startSeconds: 35 }));

  expect(av.calls).not.toContain("prepareAsync");
  expect(codes()).toEqual(["SEEK_UNSUPPORTED"]);
  av.prepared?.ok();
  assert.equal(player.getResumeLimitation(), "SEEK_UNSUPPORTED");
  expect(av.calls).not.toContain("play");
});

test("finite AVPlay never starts from zero when the requested position is rejected", async () => {
  av.seekTo = (_ms: number, _ok: () => void, fail: (error: unknown) => void) => {
    av.calls.push("seekTo:rejected");
    fail({ name: "InvalidStateError" });
  };
  player.play(finiteRequest(undefined, { startSeconds: 35 }));

  expect(av.calls).not.toContain("prepareAsync");
  expect(codes()).toEqual(["SEEK_FAILED"]);
  av.prepared?.ok();
  await vi.advanceTimersByTimeAsync(200);
  assert.match(player.getResumeLimitation() ?? "", /SEEK_FAILED/);
  expect(av.calls).not.toContain("play");
});

test("finite AVPlay acknowledges IDLE positioning before preparing and ignores late success after failure", () => {
  let succeed = () => {};
  let reject = (_error: unknown) => {};
  av.seekTo = (_milliseconds, ok, fail) => {
    succeed = ok;
    reject = fail;
  };
  player.play(finiteRequest(undefined, { startSeconds: 35 }));
  expect(av.calls).not.toContain("prepareAsync");
  reject({ name: "InvalidValuesError" });
  succeed();
  expect(codes()).toEqual(["SEEK_FAILED"]);
  expect(av.calls).not.toContain("prepareAsync");
  expect(av.calls).not.toContain("play");
});

test("finite AVPlay seeks reuse the decoder and complete only after the destination clock", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.playTimeEvents = false;
  const close = vi.spyOn(av, "close");
  const states: string[] = [];
  const seek = av.seekTo;
  av.seekTo = (milliseconds, ok, fail) => {
    states.push(av.getState());
    seek(milliseconds, ok, fail);
  };

  let completed = false;
  const moved = player.seekTo(90).then((success) => {
    completed = true;
    return success;
  });
  expect(states).toEqual(["IDLE"]);
  expect(close).not.toHaveBeenCalled();
  av.prepared?.ok();
  await Promise.resolve();
  expect(completed).toBe(false);
  expect(player.canPause()).toBe(false);
  av.listener?.oncurrentplaytime?.(90_000);
  expect(await moved).toBe(true);
  expect(player.canPause()).toBe(true);
  expect(player.getPosition()).toBe(90);
  expect(close).not.toHaveBeenCalled();
});

test.each(["positioning", "preparation", "clock"] as const)(
  "a finite seek timeout during %s ignores late readiness",
  async (stage) => {
    player.play(finiteRequest());
    av.prepared?.ok();
    av.calls.length = 0;
    events.length = 0;
    let positioned = () => {};
    if (stage === "positioning") {
      av.seekTo = (_milliseconds, ok) => {
        positioned = ok;
      };
    }
    av.playTimeEvents = false;
    const pending = player.seekTo(45);
    const prepared = av.prepared;
    const listener = av.listener;
    if (stage === "clock") prepared?.ok();
    const plays = av.calls.filter((call) => call === "play").length;

    await vi.advanceTimersByTimeAsync(SEEK_TIMEOUT_MS);
    await expect(pending).resolves.toBe(false);
    expect(codes()).toEqual(["SEEK_FAILED"]);
    positioned();
    prepared?.ok();
    listener?.oncurrentplaytime?.(45_000);
    await vi.advanceTimersByTimeAsync(0);

    expect(av.calls.filter((call) => call === "play")).toHaveLength(plays);
    expect(events.some((event) => event.type === "playing")).toBe(false);
    await expect(pending).resolves.toBe(false);
  },
);

test("a finite clock callback cannot complete a seek requested by its readiness listener", async () => {
  let replace = false;
  let replacement: Promise<boolean> | undefined;
  player = new Player((event) => {
    events.push(event);
    if (event.type === "playing" && replace) {
      replace = false;
      replacement = player.seekTo(75);
    }
  });
  player.play(finiteRequest());
  av.prepared?.ok();
  av.playTimeEvents = false;
  const first = player.seekTo(45);
  av.prepared?.ok();
  replace = true;
  av.listener?.oncurrentplaytime?.(45_000);
  await expect(first).resolves.toBe(false);
  expect(replacement).toBeDefined();
  let completed = false;
  void replacement!.then(() => {
    completed = true;
  });
  await Promise.resolve();
  expect(completed).toBe(false);

  av.prepared?.ok();
  av.listener?.oncurrentplaytime?.(75_000);
  await expect(replacement).resolves.toBe(true);
  expect(player.getPosition()).toBe(75);
});

test("finite AVPlay seeks forward and backward by ten seconds with clamping", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.setTime(115_000);

  const forward = player.seekTo(120);
  av.prepared?.ok();
  assert.equal(await forward, true);
  assert.equal(player.getPosition(), 119.999);
  const backward = player.seekTo(110);
  av.prepared?.ok();
  assert.equal(await backward, true);
  assert.equal(player.getPosition(), 110);
});

test("unsupported finite AVPlay seeking reports failure without starting a new picture", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.setTime(20_000);
  delete (av as Partial<typeof av>).seekTo;
  av.calls.length = 0;

  assert.equal(await player.seekTo(30), false);
  expect(codes()).toEqual(["SEEK_UNSUPPORTED"]);
  expect(av.calls).not.toContain("prepareAsync");
  expect(av.calls).not.toContain("play");
  expect(av.getState()).toBe("IDLE");
});

test("rejected finite AVPlay seeking stops before preparation instead of playing at zero", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.calls.length = 0;
  av.seekTo = (_ms: number, _ok: () => void, fail: (error: unknown) => void) => {
    av.calls.push("seekTo:rejected");
    av.setTime(0);
    fail({ name: "InvalidStateError" });
  };

  const pending = player.seekTo(30);
  await vi.advanceTimersByTimeAsync(200);
  assert.equal(await pending, false);
  expect(codes()).toEqual(["SEEK_FAILED"]);
  expect(av.calls).not.toContain("prepareAsync");
  expect(av.calls).not.toContain("play");
  expect(av.getState()).toBe("IDLE");
});

test("finite pause resumes in place while live resume opens the live edge", () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  player.pause();
  av.calls.length = 0;
  player.resumePlayback();
  assert.deepEqual(av.calls, ["play"]);

  player.play(liveRequest("http://example.invalid/live.m3u8"));
  assert.ok(av.calls.some((call) => call.startsWith("open:http://example.invalid/live.m3u8")));
});

test("browser finite MP4 uses native video and exposes media timing", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browserEvents: PlayerEvent[] = [];
  const browser = new Player((event) => browserEvents.push(event));
  const video = document.createElement("video");
  video.play = vi.fn().mockResolvedValue(undefined);
  Object.defineProperties(video, {
    currentTime: { configurable: true, writable: true, value: 0 },
    duration: { configurable: true, value: 95 },
  });
  browser.attach(video);
  browser.play(finiteRequest(undefined, { startSeconds: 15 }));
  await vi.advanceTimersByTimeAsync(0);

  assert.equal(hlsMock.instance, null);
  assert.match(video.src, /movie\/1\.mp4$/);
  assert.equal(browser.getPosition(), 15);
  assert.equal(browser.getDuration(), 95);
  assert.equal(await browser.seekTo(95), true);
  assert.equal(browser.getPosition(), 95);
  browser.stop();
});

test("native subtitle cues emit their text, duration and empty clearing", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  const browserEvents: PlayerEvent[] = [];
  const browser = new Player((event) => browserEvents.push(event));
  const video = document.createElement("video");
  video.play = vi.fn().mockResolvedValue(undefined);
  let cueListener = () => {};
  const track = {
    label: "English",
    language: "en",
    mode: "showing",
    activeCues: [{ startTime: 2, endTime: 5, text: "Caption" }],
    addEventListener: (_type: string, listener: () => void) => {
      cueListener = listener;
    },
    removeEventListener: () => {},
  };
  Object.defineProperty(video, "textTracks", { configurable: true, value: [track] });
  browser.attach(video);
  browser.play(finiteRequest());
  // Track lists and cue listeners exist only once the browser has read the metadata.
  video.dispatchEvent(new Event("loadedmetadata"));
  cueListener();
  expect(browserEvents).toContainEqual({ type: "subtitle", text: "Caption", durationMs: 3000 });

  track.activeCues = [];
  cueListener();
  expect(browserEvents).toContainEqual({ type: "subtitle", text: "", durationMs: 0 });
  browser.stop();
});

test("browser finite HLS still uses hls.js", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browser = new Player(() => {});
  const video = document.createElement("video");
  browser.attach(video);
  browser.play(finiteRequest("http://example.invalid/catchup/1.m3u8"));
  await vi.advanceTimersByTimeAsync(0);

  assert.equal(hlsMock.instance?.source, "http://example.invalid/catchup/1.m3u8");
  browser.stop();
});

test.each(["live", "finite"] as const)(
  "HLS HTTP refusals preserve their status for %s playback",
  async (mode) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    hlsMock.supported = true;
    const browserEvents: PlayerEvent[] = [];
    const browser = new Player((event) => browserEvents.push(event));
    const video = document.createElement("video");
    browser.attach(video);
    browser.play(
      mode === "finite" ? finiteRequest("http://example.invalid/movie/1.m3u8") : liveRequest(),
    );
    await vi.advanceTimersByTimeAsync(0);
    const hls = hlsMock.instance;
    assert.ok(hls);
    hls.emit("error", {
      fatal: true,
      type: "networkError",
      details: "manifestLoadError",
      response: { code: 401 },
    });
    video.dispatchEvent(new Event("error"));

    expect(browserEvents.filter((event) => event.type === "error")).toEqual([
      { type: "error", code: "manifestLoadError (http 401)", warmKind: "network" },
    ]);
    browser.stop();
  },
);

test.each(["live", "finite"] as const)(
  "a native %s media error does not claim an unsupported format",
  (mode) => {
    delete (window as unknown as { webapis?: unknown }).webapis;
    const browserEvents: PlayerEvent[] = [];
    const browser = new Player((event) => browserEvents.push(event));
    const video = document.createElement("video");
    video.canPlayType = vi.fn().mockReturnValue("probably");
    video.play = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(video, "error", { value: { code: 4 } });
    browser.attach(video);
    browser.play(mode === "finite" ? finiteRequest() : liveRequest());
    video.dispatchEvent(new Event("error"));
    if (mode === "finite") {
      expect(browserEvents.filter((event) => event.type === "error")).toEqual([]);
      expect(video.getAttribute("crossorigin")).toBeNull();
      video.dispatchEvent(new Event("error"));
    }

    expect(browserEvents.filter((event) => event.type === "error")).toEqual([
      {
        type: "error",
        code: mode === "finite" ? "FINITE_SOURCE_UNAVAILABLE" : "NOT_SUPPORTED",
        warmKind: null,
      },
    ]);
    browser.stop();
  },
);

test("native CORS fallback preserves playback and ignores the first attempt's late rejection", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  const events: PlayerEvent[] = [];
  const browser = new Player((event) => events.push(event));
  const video = document.createElement("video");
  let rejectFirst!: (error: unknown) => void;
  video.play = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFirst = reject;
        }),
    )
    .mockResolvedValue(undefined);
  Object.defineProperty(video, "error", { configurable: true, value: { code: 4 } });
  browser.attach(video);
  browser.play(finiteRequest());
  expect(video.crossOrigin).toBe("anonymous");
  video.dispatchEvent(new Event("error"));
  expect(video.getAttribute("crossorigin")).toBeNull();
  expect(video.play).toHaveBeenCalledTimes(2);
  rejectFirst({ name: "NotSupportedError" });
  await vi.advanceTimersByTimeAsync(0);
  expect(events.filter((event) => event.type === "error")).toEqual([]);
  browser.stop();
});

test("browser finite unsupported containers report the media element failure", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  const browserEvents: PlayerEvent[] = [];
  const browser = new Player((event) => browserEvents.push(event));
  const video = document.createElement("video");
  video.play = vi.fn().mockRejectedValue({ name: "NotSupportedError" });
  browser.attach(video);
  browser.play(finiteRequest("http://example.invalid/movie/1.mkv"));
  await vi.advanceTimersByTimeAsync(0);

  assert.deepEqual(
    browserEvents.filter((event) => event.type === "error").map((event) => event.code),
    ["NotSupportedError"],
  );
  browser.stop();
});

test("AVPlay never reads the Live range while IDLE or connecting", () => {
  player.play(liveRequest());
  player.getClock();
  expect(av.streamingReads).not.toContain("GET_LIVE_DURATION");
});

test.each(["READY", "PLAYING", "PAUSED"])("AVPlay reads the Live range in %s", (state) => {
  player.play(liveRequest());
  av.setState(state);
  expect(player.getClock()).toMatchObject({ seekableStart: 10, seekableEnd: 70 });
  expect(av.streamingReads).toContain("GET_LIVE_DURATION");
});

test("browser clock exposes finite seekable ranges", () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  const browser = new Player(() => {});
  const video = document.createElement("video");
  Object.defineProperties(video, {
    currentTime: { configurable: true, value: 25 },
    duration: { configurable: true, value: 90 },
    seekable: {
      configurable: true,
      value: {
        length: 2,
        start: (index: number) => (index ? 20 : 0),
        end: (index: number) => (index ? 80 : 10),
      },
    },
  });
  browser.attach(video);

  expect(browser.getClock()).toMatchObject({
    position: 25,
    duration: 90,
    seekableStart: 0,
    seekableEnd: 80,
  });
  browser.stop();
});

test("hls.js clock exposes its live edge and longest manifest segment", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browser = new Player(() => {});
  const video = document.createElement("video");
  video.play = vi.fn().mockResolvedValue(undefined);
  browser.attach(video);
  browser.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);
  hlsMock.instance?.emit("levelLoaded", {
    details: { edge: 120, fragments: [{ duration: 4 }, { duration: 6 }] },
  });

  expect(browser.getClock()).toMatchObject({ engineLiveEdge: 120, segmentSeconds: 6 });
  browser.stop();
});

test("pause support follows legal AVPlay states and a rejection does not tear playback down", () => {
  player.play(liveRequest());
  expect(player.canPause()).toBe(false);
  av.prepared?.ok();
  av.pause = () => {
    throw new Error("rejected");
  };

  expect(player.pause()).toBe(false);
  expect(av.calls).not.toContain("stop");
});

test("reapplying Pause stops decoding even when AVPlay's PAUSED state is stale", () => {
  let decoding = true;
  const pause = av.pause;
  av.pause = () => {
    decoding = false;
    return pause();
  };
  player.play(liveRequest());
  av.prepared?.ok();
  expect(player.pause()).toBe(true);
  decoding = true;
  expect(av.getState()).toBe("PAUSED");
  expect(player.pause()).toBe(true);
  expect(decoding).toBe(false);
  expect(av.calls.filter((call) => call === "pause")).toHaveLength(2);
});

test("an absolute AVPlay seek resolves from delayed callbacks", async () => {
  let complete = () => {};
  av.seekTo = (milliseconds: number, ok: () => void) => {
    av.calls.push(`seekTo:${milliseconds}`);
    complete = ok;
  };
  player.play(liveRequest());
  av.prepared?.ok();
  const pending = player.seekTo(45);
  complete();

  await expect(pending).resolves.toBe(true);
  expect(av.calls).toContain("seekTo:45000");
});

test("an absolute AVPlay seek resolves false when the engine never calls back", async () => {
  av.seekTo = () => {};
  player.play(liveRequest());
  av.prepared?.ok();
  const pending = player.seekTo(45);
  await vi.advanceTimersByTimeAsync(SEEK_TIMEOUT_MS);

  await expect(pending).resolves.toBe(false);
});

test.each([true, false])(
  "a slow native seek serves cached reads and coalesces playing intent: %s",
  async (playing) => {
    player.play(liveRequest());
    av.prepared?.ok();
    player.pause();
    const before = player.getClock();
    const stats = player.getStats();
    let complete = () => {};
    av.seekTo = (_milliseconds, ok) => {
      complete = ok;
    };
    const queries = [
      vi.spyOn(av, "getState"),
      vi.spyOn(av, "getCurrentTime"),
      vi.spyOn(av, "getDuration"),
      vi.spyOn(av, "getStreamingProperty"),
      vi.spyOn(av, "getCurrentStreamInfo"),
      vi.spyOn(av, "getTotalTrackInfo"),
    ];
    const seek = player.seekTo(45);
    const counts = queries.map((query) => query.mock.calls.length);
    const calls = av.calls.slice();
    player.resumePlayback();
    player.resumePlayback();
    if (!playing) player.pause();
    player.setFit("fill");
    player.selectTrack("audio", 1);
    player.hide();
    player.show();
    await vi.advanceTimersByTimeAsync(6000);
    expect(player.getClock()).toEqual(before);
    expect(player.getPosition()).toBe(before.position);
    expect(player.getDuration()).toBe(before.duration);
    expect(player.getStats()).toEqual(stats);
    expect(player.canPause()).toBe(true);
    expect(queries.map((query) => query.mock.calls.length)).toEqual(counts);
    expect(av.calls).toEqual(calls);
    complete();
    await expect(seek).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(av.calls.filter((call) => call === "play")).toHaveLength(playing ? 2 : 1);
    expect(av.getState()).toBe(playing ? "PLAYING" : "PAUSED");
  },
);

test("a seek timeout cannot release the native API fence or start overlapping seeks", async () => {
  player.play(liveRequest());
  av.prepared?.ok();
  player.pause();
  const callbacks: Array<() => void> = [];
  const nativeSeek = vi.fn((_milliseconds: number, ok: () => void) => callbacks.push(ok));
  av.seekTo = nativeSeek;
  const first = player.seekTo(45);
  await vi.advanceTimersByTimeAsync(SEEK_TIMEOUT_MS);
  await expect(first).resolves.toBe(false);
  player.resumePlayback();
  const second = player.seekTo(90);
  expect(nativeSeek).toHaveBeenCalledTimes(1);
  expect(av.calls.filter((call) => call === "play")).toHaveLength(1);
  callbacks[0]();
  await vi.advanceTimersByTimeAsync(0);
  expect(nativeSeek).toHaveBeenCalledTimes(2);
  expect(av.calls.filter((call) => call === "play")).toHaveLength(1);
  callbacks[1]();
  await expect(second).resolves.toBe(true);
  player.resumePlayback();
  await vi.advanceTimersByTimeAsync(0);
  expect(av.calls.filter((call) => call === "play")).toHaveLength(2);
  expect(av.calls.filter((call) => call.startsWith("open:"))).toHaveLength(1);
});

test.each(["stop", "replace"] as const)(
  "%s waits for a native seek callback and discards superseded opens",
  async (action) => {
    player.play(liveRequest());
    av.prepared?.ok();
    player.pause();
    let complete = () => {};
    av.seekTo = (_milliseconds, ok) => {
      complete = ok;
    };
    const seek = player.seekTo(45);
    const calls = av.calls.slice();
    if (action === "stop") {
      player.stop();
    } else {
      player.play(finiteRequest("http://example.invalid/superseded.mp4"));
      player.play(finiteRequest("http://example.invalid/newest.mp4"));
    }
    expect(av.calls).toEqual(calls);
    expect(player.getClock().position).toBeNull();
    complete();
    await expect(seek).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    if (action === "stop") {
      expect(av.calls.at(-1)).toBe("close");
    } else {
      expect(av.calls).toContain("open:http://example.invalid/newest.mp4");
      expect(av.calls).not.toContain("open:http://example.invalid/superseded.mp4");
      av.prepared?.ok();
      expect(av.calls.filter((call) => call === "play")).toHaveLength(2);
    }
  },
);

test("seeking during initial positioning prepares only the latest target", async () => {
  const callbacks: Array<() => void> = [];
  const seek = av.seekTo;
  av.seekTo = (milliseconds, ok, fail) => {
    callbacks.push(() => seek(milliseconds, ok, fail));
  };
  player.play(finiteRequest(undefined, { startSeconds: 35 }));
  expect(av.calls).not.toContain("prepareAsync");
  const newer = player.seekTo(75);
  expect(callbacks).toHaveLength(2);
  callbacks[0]();
  await vi.advanceTimersByTimeAsync(0);
  expect(av.calls).not.toContain("prepareAsync");
  expect(av.calls).not.toContain("play");
  callbacks[1]();
  expect(av.calls.filter((call) => call === "prepareAsync")).toHaveLength(1);
  expect(av.calls).not.toContain("play");
  av.prepared?.ok();
  await expect(newer).resolves.toBe(true);
  player.resumePlayback();
  await vi.advanceTimersByTimeAsync(0);
  expect(av.calls.filter((call) => call === "play")).toHaveLength(1);
  expect(player.getPosition()).toBe(75);
});

test("AVPlay waits for IDLE positioning and the first picture before reading tracks", async () => {
  let complete = () => {};
  const seek = av.seekTo;
  av.seekTo = (milliseconds, ok, fail) => {
    complete = () => seek(milliseconds, ok, fail);
  };
  av.playTimeEvents = false;
  const tracks = vi.spyOn(av, "getTotalTrackInfo");
  player.play(finiteRequest(undefined, { startSeconds: 35 }));
  expect(av.calls).not.toContain("prepareAsync");
  expect(av.calls).not.toContain("play");
  expect(tracks).not.toHaveBeenCalled();
  complete();
  expect(av.calls).toContain("prepareAsync");
  expect(av.calls).not.toContain("play");
  av.prepared?.ok();
  await vi.advanceTimersByTimeAsync(0);
  expect(av.calls).toContain("play");
  expect(tracks).not.toHaveBeenCalled();
  av.listener?.onbufferingcomplete?.();
  await vi.advanceTimersByTimeAsync(1000);
  expect(tracks).not.toHaveBeenCalled();
  av.listener?.oncurrentplaytime?.(35_000);
  expect(tracks).toHaveBeenCalled();
});

test("finite AVPlay playback waits for the native clock before accepting Pause", async () => {
  av.playTimeEvents = false;
  player.play(finiteRequest(undefined, { startSeconds: 35 }));
  av.prepared?.ok();
  await vi.advanceTimersByTimeAsync(0);
  expect(events.some((event) => event.type === "playing")).toBe(false);
  expect(player.pause()).toBe(false);
  expect(av.calls).not.toContain("pause");

  av.listener?.oncurrentplaytime?.(35000);
  expect(events.filter((event) => event.type === "playing")).toHaveLength(1);
  expect(player.pause()).toBe(true);
  av.listener?.oncurrentplaytime?.(35000);
  expect(events.filter((event) => event.type === "playing")).toHaveLength(1);
});

test.each(["rejected", "unsupported"] as const)(
  "a %s finite resume seek cannot start playback at zero",
  async (result) => {
    if (result === "unsupported") delete (av as Partial<typeof av>).seekTo;
    else {
      av.seekTo = (_milliseconds, _ok, fail) => {
        window.setTimeout(() => fail({ name: "InvalidValuesError" }), 0);
      };
    }
    player.play(finiteRequest(undefined, { startSeconds: 35 }));
    av.prepared?.ok();
    await vi.advanceTimersByTimeAsync(0);
    expect(av.calls).not.toContain("play");
    expect(events).toContainEqual({
      type: "error",
      code: result === "unsupported" ? "SEEK_UNSUPPORTED" : "SEEK_FAILED",
      warmKind: null,
    });
    expect(events.some((event) => event.type === "playing")).toBe(false);
  },
);

test("an AVPlay seek rejection never retries an operation the SDK may still own", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  let attempts = 0;
  av.seekTo = (_milliseconds, ok, fail) => {
    if (++attempts === 1) fail({ name: "InvalidStateError" });
    else ok();
  };
  const pending = player.seekTo(45);
  expect(attempts).toBe(1);
  await vi.advanceTimersByTimeAsync(200);
  await expect(pending).resolves.toBe(false);
  expect(attempts).toBe(1);
});

test.each(["UnknownError", "InvalidValuesError"])(
  "a synchronous %s wins over late finite positioning success without playing at zero",
  async (name) => {
    player.play(finiteRequest());
    av.prepared?.ok();
    av.calls.length = 0;
    const pause = vi.spyOn(av, "pause");
    let complete = () => {};
    const seek = vi.fn((_milliseconds, ok, fail) => {
      complete = ok;
      av.setTime(0);
      fail({ name });
    });
    av.seekTo = seek;
    let settled = false;
    const pending = player.seekTo(45).then((moved) => {
      settled = true;
      return moved;
    });
    player.pause();
    await vi.advanceTimersByTimeAsync(1000);
    expect(seek).toHaveBeenCalledOnce();
    expect(settled).toBe(true);
    await expect(pending).resolves.toBe(false);
    expect(pause).not.toHaveBeenCalled();
    expect(codes()).toEqual(["SEEK_FAILED"]);
    expect(av.calls).not.toContain("prepareAsync");
    complete();
    await expect(pending).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(pause).not.toHaveBeenCalled();
    expect(seek).toHaveBeenCalledOnce();
    expect(av.calls).not.toContain("prepareAsync");
    expect(av.calls).not.toContain("play");
  },
);

test("an asynchronous seek failure does not start an automatic second native seek", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  av.calls.length = 0;
  let fail = () => {};
  const seek = vi.fn((_milliseconds, _ok, error) => {
    fail = () => error({ name: "UnknownError" });
  });
  av.seekTo = seek;
  const pending = player.seekTo(45);
  fail();
  await expect(pending).resolves.toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(seek).toHaveBeenCalledOnce();
  expect(codes()).toEqual(["SEEK_FAILED"]);
  expect(av.calls).not.toContain("prepareAsync");
  expect(av.calls).not.toContain("play");
});

test("a pending full decoder release survives a newer retained open", async () => {
  player.play(liveRequest());
  av.prepared?.ok();
  let complete = () => {};
  av.seekTo = (_milliseconds, ok) => {
    complete = ok;
  };
  const pending = player.seekTo(45);
  player.stop();
  player.play(finiteRequest("http://example.invalid/reopened.mp4"));
  expect(av.calls).not.toContain("close");
  complete();
  await expect(pending).resolves.toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(av.calls.indexOf("close")).toBeGreaterThanOrEqual(0);
  expect(av.calls.indexOf("close")).toBeLessThan(
    av.calls.indexOf("open:http://example.invalid/reopened.mp4"),
  );
});

test("an AVPlay seek retry never runs against a replacement target", async () => {
  player.play(liveRequest());
  av.prepared?.ok();
  let attempts = 0;
  av.seekTo = (_milliseconds, _ok, fail) => {
    attempts += 1;
    fail({ name: "InvalidStateError" });
  };
  const pending = player.seekTo(45);
  player.play(finiteRequest("http://example.invalid/another.mp4"));
  await vi.advanceTimersByTimeAsync(200);
  await expect(pending).resolves.toBe(false);
  expect(attempts).toBe(1);
});

test("AVPlay seeking clamps below the finite duration and never retries unsupported content", async () => {
  player.play(finiteRequest());
  av.prepared?.ok();
  const pending = player.seekTo(120);
  av.prepared?.ok();
  await expect(pending).resolves.toBe(true);
  expect(av.calls).toContain("seekTo:119999");
  const seek = vi.fn((_milliseconds, _ok, fail) => fail({ name: "NotSupportedError" }));
  av.seekTo = seek;
  await expect(player.seekTo(45)).resolves.toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(seek).toHaveBeenCalledOnce();
});

test.each([
  ["network", "startPositions"],
  ["media", "mediaRecoveries"],
] as const)("hls.js supports warm %s recovery", async (kind, field) => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browserEvents: PlayerEvent[] = [];
  const browser = new Player((event) => browserEvents.push(event));
  const video = document.createElement("video");
  Object.defineProperty(video, "currentTime", { configurable: true, value: 30 });
  browser.attach(video);
  browser.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);
  hlsMock.instance?.emit("error", {
    fatal: true,
    type: kind === "network" ? "networkError" : "mediaError",
    details: `${kind} failed`,
  });

  expect(browserEvents).toContainEqual({
    type: "error",
    code: `${kind} failed`,
    warmKind: kind,
  });
  expect(browser.warmRecover(kind)).toBe(true);
  if (field === "startPositions") expect(hlsMock.instance?.startPositions).toEqual([30]);
  else expect(hlsMock.instance?.mediaRecoveries).toBe(1);
  browser.stop();
});

test.each([
  ["READY", true],
  ["PAUSED", true],
  ["PLAYING", false],
  ["IDLE", false],
] as const)("AVPlay warm recovery from %s returns %s", (state, expected) => {
  player.play(liveRequest());
  av.setState(state);
  av.calls.length = 0;

  expect(player.warmRecover(null)).toBe(expected);
  expect(av.calls.includes("play")).toBe(expected);
});

test("AVPlay track selection obeys legal states and subtitle Off clears the cue", () => {
  player.play(liveRequest());
  expect(player.selectTrack("audio", 1)).toBe(false);
  av.prepared?.ok();
  expect(player.getTracks()).toHaveLength(2);
  expect(player.selectTrack("audio", 1)).toBe(true);
  expect(av.calls).toContain("setSelectTrack:AUDIO:1");

  av.listener?.onsubtitlechange?.(1500, "Caption");
  expect(events).toContainEqual({ type: "subtitle", text: "Caption", durationMs: 1500 });
  expect(player.selectTrack("subtitle", null)).toBe(true);
  expect(av.calls).toContain("setSilentSubtitle:true");
  expect(events).toContainEqual({ type: "subtitle", text: "", durationMs: 0 });
});

test("native MP4 cues remain available while loading and after fallback failure", async () => {
  let completeIndex!: (tracks: Mp4TextTrack[]) => void;
  mp4Mock.tracks.mockReturnValue(new Promise<Mp4TextTrack[]>((resolve) => {
    completeIndex = resolve;
  }));
  mp4Mock.samples.mockResolvedValueOnce(new Map([[MP4_TEXT_SAMPLES[0], "Fallback caption"]]));
  av.setTime(1200);
  player.play(finiteRequest());
  av.prepared?.ok();
  expect(player.selectTrack("subtitle", 3)).toBe(true);
  const lifecycle = av.calls.filter((call) => /^(open:|stop$|close$)/.test(call));

  av.listener?.onsubtitlechange?.(1500, "Native while loading");
  expect(events).toContainEqual({
    type: "subtitle", text: "Native while loading", durationMs: 1500,
  });
  completeIndex(MP4_TEXT_TRACKS);
  await vi.advanceTimersByTimeAsync(0);
  expect(events).toContainEqual({ type: "subtitle", text: "Fallback caption", durationMs: 0 });

  av.listener?.onsubtitlechange?.(1500, "Duplicate native cue");
  expect(events.some((event) =>
    event.type === "subtitle" && event.text === "Duplicate native cue"
  )).toBe(false);

  const beforeFailure = events.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(events.slice(beforeFailure).filter((event) => event.type === "subtitle")).toEqual([
    { type: "subtitle", text: "", durationMs: 0 },
  ]);
  av.listener?.onsubtitlechange?.(1500, "Native after failure");
  expect(events).toContainEqual({
    type: "subtitle", text: "Native after failure", durationMs: 1500,
  });
  expect(mp4Mock.tracks).toHaveBeenCalledOnce();
  expect(av.calls.filter((call) => /^(open:|stop$|close$)/.test(call))).toEqual(lifecycle);
});

test("a reported MP4 subtitle selection starts the fallback without selecting or reopening", async () => {
  mp4Mock.tracks.mockResolvedValue(MP4_TEXT_TRACKS);
  mp4Mock.samples.mockResolvedValue(new Map(
    MP4_TEXT_SAMPLES.map((sample) => [sample, "Automatic fallback caption"]),
  ));
  av.getTotalTrackInfo = () => [
    { index: 1, type: "AUDIO", extra_info: '{"language":"en","selected":true}' },
    { index: 3, type: "TEXT", extra_info: '{"language":"en","selected":true}' },
  ];
  av.setTime(1200);
  player.play(finiteRequest());
  av.prepared?.ok();
  await vi.advanceTimersByTimeAsync(0);

  expect(events).toContainEqual({
    type: "subtitle", text: "Automatic fallback caption", durationMs: 0,
  });
  expect(mp4Mock.tracks).toHaveBeenCalledOnce();
  expect(av.calls).not.toContain("setSelectTrack:TEXT:3");
  expect(av.calls.filter((call) => /^(open:|stop$|close$)/.test(call))).toEqual([
    "open:http://example.invalid/movie/1.mp4",
  ]);
});

test("subtitle Off and source teardown abort pending reads and ignore late MP4 cues", async () => {
  const reads: Array<{ signal: AbortSignal; finish: () => void }> = [];
  mp4Mock.tracks.mockResolvedValue(MP4_TEXT_TRACKS);
  mp4Mock.samples.mockImplementation((
    _url: string,
    samples: readonly Mp4TextSample[],
    signal: AbortSignal,
  ) => new Promise<Map<Mp4TextSample, string>>((resolve) => {
    reads.push({
      signal,
      finish: () => resolve(new Map(samples.map((sample) => [sample, "Late fallback caption"]))),
    });
  }));
  av.setTime(1200);
  player.play(finiteRequest());
  av.prepared?.ok();
  expect(player.selectTrack("subtitle", 3)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(reads).toHaveLength(1);
  expect(reads[0].signal.aborted).toBe(false);

  expect(player.selectTrack("subtitle", null)).toBe(true);
  expect(reads[0].signal.aborted).toBe(true);
  reads[0].finish();
  await vi.advanceTimersByTimeAsync(0);

  expect(player.selectTrack("subtitle", 3)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(reads).toHaveLength(2);
  player.play(liveRequest());
  expect(reads[1].signal.aborted).toBe(true);
  reads[1].finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(events.some((event) =>
    event.type === "subtitle" && event.text === "Late fallback caption"
  )).toBe(false);
});

test.each([
  { name: "Live MP4", request: liveRequest("http://example.invalid/live.mp4") },
  { name: "Matroska", request: finiteRequest("http://example.invalid/movie.mkv") },
  { name: "HLS", request: finiteRequest("http://example.invalid/movie.m3u8") },
])("$name keeps native subtitles without probing MP4 text", ({ request }) => {
  player.play(request);
  av.prepared?.ok();
  expect(player.selectTrack("subtitle", 3)).toBe(true);
  av.listener?.onsubtitlechange?.(1500, "Native caption");
  expect(events).toContainEqual({ type: "subtitle", text: "Native caption", durationMs: 1500 });
  expect(mp4Mock.tracks).not.toHaveBeenCalled();
  expect(mp4Mock.samples).not.toHaveBeenCalled();
});

test("AVPlay selection updates the cached track flags instead of rereading stale flags", () => {
  av.getTotalTrackInfo = () => [
    { index: 1, type: "AUDIO", extra_info: '{"language":"en","selected":true}' },
    { index: 2, type: "AUDIO", extra_info: '{"language":"fa","selected":false}' },
  ];
  player.play(liveRequest());
  av.prepared?.ok();
  const reread = vi.spyOn(av, "getTotalTrackInfo");
  expect(player.selectTrack("audio", 2)).toBe(true);
  expect(
    player
      .getTracks()
      .filter((track) => track.selected)
      .map((track) => track.engineIndex),
  ).toEqual([2]);
  expect(reread).not.toHaveBeenCalled();
  expect(av.calls.filter((call) => call === "setSelectTrack:AUDIO:2")).toHaveLength(1);
});

test("a compatibility handover stops AVPlay without closing its decoder", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  av.calls.length = 0;
  player.stop(false);
  expect(av.calls).toContain("stop");
  expect(av.calls).not.toContain("close");
});

test("callbacks from a torn down target are ignored", () => {
  player.play(liveRequest("http://example.invalid/first.m3u8"));
  const oldPrepared = av.prepared;
  const oldListener = av.listener;
  player.play(liveRequest("http://example.invalid/second.m3u8"));
  events.length = 0;

  oldPrepared?.ok();
  oldListener?.onerror?.("OLD_ERROR");
  expect(events).toEqual([]);
});

test("holding a pending picture prevents AVPlay from starting before the next tune", () => {
  player.play(liveRequest("http://example.invalid/first.m3u8"));
  player.holdPreparation();
  av.prepared?.ok();
  expect(av.calls.filter((call) => call === "play")).toHaveLength(0);
  expect(events.some((event) => event.type === "playing")).toBe(false);
  player.play(liveRequest("http://example.invalid/second.m3u8"));
  av.prepared?.ok();
  expect(av.calls.filter((call) => call === "play")).toHaveLength(1);
});

test("late native audio is discovered and selected without reopening video", async () => {
  const audio = {
    index: 1,
    type: "AUDIO" as const,
    extra_info: JSON.stringify({ language: "en", label: "English" }),
  };
  const total = vi.spyOn(av, "getTotalTrackInfo").mockReturnValue([]);
  vi.spyOn(av, "getCurrentStreamInfo").mockReturnValue([]);
  player.play(liveRequest());
  av.prepared?.ok();
  expect(player.getTracks().filter((track) => track.kind === "audio")).toHaveLength(0);
  total.mockReturnValue([audio]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(player.getTracks().filter((track) => track.kind === "audio")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(16000);
  expect(av.calls.filter((call) => call === "setSelectTrack:AUDIO:1")).toHaveLength(1);
  expect(av.calls.filter((call) => call.startsWith("open:"))).toHaveLength(1);
  expect(av.calls.filter((call) => call === "play")).toHaveLength(1);
});

test("a synchronous native Play failure cannot be replaced by a successful playback event", () => {
  vi.spyOn(av, "play").mockImplementation(() => {
    av.listener?.onerror?.("PLAYER_ERROR_NOT_SUPPORTED_FILE");
  });
  player.play(liveRequest());
  av.prepared?.ok();
  expect(events.some((event) => event.type === "error")).toBe(true);
  expect(events.some((event) => event.type === "playing")).toBe(false);
});

test("a full release closes the decoder even when native Stop fails", () => {
  player.play(liveRequest());
  vi.spyOn(av, "stop").mockImplementationOnce(() => {
    throw new DOMException("Invalid state", "InvalidStateError");
  });
  player.stop();
  expect(av.calls).toContain("close");
});

test("audio discovery preserves an active audio selection and stops when playback stops", async () => {
  player.play(liveRequest());
  av.prepared?.ok();
  await vi.advanceTimersByTimeAsync(1000);
  expect(av.calls.some((call) => call.startsWith("setSelectTrack:AUDIO:"))).toBe(false);
  const total = vi.spyOn(av, "getTotalTrackInfo");
  player.stop();
  const calls = total.mock.calls.length;
  await vi.advanceTimersByTimeAsync(16000);
  expect(total.mock.calls).toHaveLength(calls);
});

test.each([false, true])(
  "audio tracks arriving after 45 seconds are discovered when native audio is active: %s",
  async (active) => {
    const total = vi.spyOn(av, "getTotalTrackInfo").mockReturnValue([]);
    if (!active) vi.spyOn(av, "getCurrentStreamInfo").mockReturnValue([]);
    player.play(liveRequest());
    av.prepared?.ok();
    await vi.advanceTimersByTimeAsync(45000);
    total.mockReturnValue([
      {
        index: 1,
        type: "AUDIO",
        extra_info: JSON.stringify({ language: "en", label: "English" }),
      },
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(player.getTracks().filter((track) => track.kind === "audio")).toHaveLength(1);
    expect(av.calls.filter((call) => call === "setSelectTrack:AUDIO:1")).toHaveLength(
      active ? 0 : 1,
    );
    expect(av.calls.filter((call) => call.startsWith("open:"))).toHaveLength(1);
  },
);

test("a transient native audio selection failure can retry without reopening video", async () => {
  vi.spyOn(av, "getCurrentStreamInfo").mockReturnValue([]);
  const select = vi.spyOn(av, "setSelectTrack").mockImplementationOnce(() => {
    throw new DOMException("Audio is not ready", "InvalidStateError");
  });
  player.play(liveRequest());
  av.prepared?.ok();
  await vi.advanceTimersByTimeAsync(17000);
  expect(select).toHaveBeenCalledTimes(2);
  expect(av.calls.filter((call) => call.startsWith("open:"))).toHaveLength(1);
});

test("late audio discovery resumes after the viewer pauses and resumes playback", async () => {
  const total = vi.spyOn(av, "getTotalTrackInfo").mockReturnValue([]);
  vi.spyOn(av, "getCurrentStreamInfo").mockReturnValue([]);
  player.play(liveRequest());
  av.prepared?.ok();
  expect(player.pause()).toBe(true);
  await vi.advanceTimersByTimeAsync(45000);
  total.mockReturnValue([
    {
      index: 1,
      type: "AUDIO",
      extra_info: JSON.stringify({ language: "en", label: "English" }),
    },
  ]);
  expect(player.resumePlayback()).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(player.getTracks().filter((track) => track.kind === "audio")).toHaveLength(1);
  expect(av.calls.filter((call) => call === "setSelectTrack:AUDIO:1")).toHaveLength(1);
  expect(av.calls.filter((call) => call.startsWith("open:"))).toHaveLength(1);
});

test("native tracks are reported at loadedmetadata rather than the same tick", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  const browserEvents: PlayerEvent[] = [];
  const browser = new Player((event) => browserEvents.push(event));
  const video = document.createElement("video");
  video.play = vi.fn().mockResolvedValue(undefined);
  const track = {
    label: "English",
    language: "en",
    mode: "showing",
    activeCues: [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const textTracks = Object.assign(new EventTarget(), { 0: track, length: 1 });
  const audioTracks = Object.assign(new EventTarget(), { length: 0 });
  Object.defineProperty(video, "textTracks", { configurable: true, value: textTracks });
  Object.defineProperty(video, "audioTracks", { configurable: true, value: audioTracks });
  browser.attach(video);

  browser.play(finiteRequest());
  // The list is only valid once the browser has read the metadata, so before that event
  // the only tracks reported are the empty set teardown publishes.
  assert.deepEqual(browser.getTracks(), []);
  expect(browser.getStats().engine).toBe("Native video");

  video.dispatchEvent(new Event("loadedmetadata"));
  assert.deepEqual(
    browser.getTracks().map((entry) => entry.kind),
    ["subtitle"],
  );
  Object.assign(audioTracks, {
    0: { label: "French", language: "fr", enabled: true },
    length: 1,
  });
  audioTracks.dispatchEvent(new Event("addtrack"));
  expect(browser.getTracks().map((entry) => entry.kind)).toEqual(["audio", "subtitle"]);
  const replacedAudio = Object.assign(new EventTarget(), {
    0: { label: "German", language: "de", enabled: true },
    length: 1,
  });
  Object.defineProperty(video, "audioTracks", { configurable: true, value: replacedAudio });
  video.dispatchEvent(new Event("loadeddata"));
  expect(browser.getTracks().find((entry) => entry.kind === "audio")?.language).toBe("de");
  replacedAudio[0].enabled = false;
  replacedAudio.dispatchEvent(new Event("change"));
  expect(browser.getTracks().find((entry) => entry.kind === "audio")?.selected).toBe(false);
  track.mode = "disabled";
  textTracks.dispatchEvent(new Event("change"));
  expect(browser.getTracks().find((entry) => entry.kind === "subtitle")?.selected).toBe(false);
  browser.stop();
  replacedAudio.dispatchEvent(new Event("addtrack"));
  video.dispatchEvent(new Event("canplay"));
  expect(browser.getTracks()).toEqual([]);
});

test("hls.js publishes audio tracks that become available after manifest parsing", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browserEvents: PlayerEvent[] = [];
  const browser = new Player((event) => browserEvents.push(event));
  const video = document.createElement("video");
  video.play = vi.fn().mockResolvedValue(undefined);
  browser.attach(video);
  browser.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);
  const hls = hlsMock.instance!;
  hls.audioTracks = [];
  hls.emit("manifestParsed", {});
  expect(browser.getTracks().filter((track) => track.kind === "audio")).toEqual([]);

  hls.audioTracks.push({ name: "Deutsch", lang: "de", default: true });
  hls.emit("audioTracksUpdated", {});
  expect(
    browser
      .getTracks()
      .filter((track) => track.kind === "audio")
      .map((track) => track.label),
  ).toEqual(["Deutsch"]);
  expect(
    browserEvents.some(
      (event) =>
        event.type === "tracks" && event.tracks.some((track) => track.kind === "audio"),
    ),
  ).toBe(true);

  browser.stop();
  browserEvents.length = 0;
  hls.emit("audioTracksUpdated", {});
  expect(browserEvents).toEqual([]);
});

test("hls.js subtitle cues reach the app when the TextTrack appears after manifest parse", async () => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  hlsMock.supported = true;
  const browserEvents: PlayerEvent[] = [];
  const browser = new Player((event) => browserEvents.push(event));
  const video = document.createElement("video");
  video.play = vi.fn().mockResolvedValue(undefined);
  browser.attach(video);
  browser.play(liveRequest());
  await vi.advanceTimersByTimeAsync(0);
  hlsMock.instance?.emit("manifestParsed", {});

  // hls.js creates the TextTrack when the subtitle track is enabled, not at parse time.
  const track = new EventTarget() as EventTarget & {
    label: string;
    language: string;
    mode: string;
    activeCues: TextTrackCue[];
  };
  track.label = "English";
  track.language = "en";
  track.mode = "hidden";
  track.activeCues = [{ startTime: 1, endTime: 4, text: "Late caption" } as TextTrackCue];
  const list = new EventTarget() as EventTarget & { length: number; 0: unknown };
  list.length = 1;
  list[0] = track;
  Object.defineProperty(video, "textTracks", { configurable: true, value: list });
  hlsMock.instance?.emit("subtitleTracksUpdated", {});

  track.dispatchEvent(new Event("cuechange"));
  expect(browserEvents).toContainEqual({
    type: "subtitle",
    text: "Late caption",
    durationMs: 3000,
  });
  browser.stop();
});

test("subtitle silence follows the choice across an audio selection and a channel change", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  // Opening reapplies the choice: a fresh channel with subtitles on is never silent.
  expect(av.calls).toContain("setSilentSubtitle:false");

  player.selectTrack("subtitle", null);
  player.selectTrack("audio", 1);
  // Selecting an audio track must not unsilence the subtitles the viewer turned off.
  expect(av.calls.filter((c) => c === "setSilentSubtitle:true")).not.toHaveLength(0);
  assert.equal(
    av.calls.filter((c) => c.startsWith("setSilentSubtitle")).pop(),
    "setSilentSubtitle:true",
  );

  av.calls.length = 0;
  player.play(liveRequest("http://example.invalid/b.m3u8"));
  av.prepared?.ok();
  // The next channel starts with subtitles on, so the engine must be unsilenced again.
  assert.equal(
    av.calls.filter((c) => c.startsWith("setSilentSubtitle")).pop(),
    "setSilentSubtitle:false",
  );
});

test("a warm AVPlay recovery announces buffering like the hls.js path", () => {
  player.play(liveRequest());
  av.prepared?.ok();
  av.setState("PAUSED");
  events.length = 0;

  player.warmRecover("network");
  expect(events.map((event) => event.type)).toContain("buffering-start");
});
