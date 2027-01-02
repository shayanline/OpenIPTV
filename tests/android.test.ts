import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  ANDROID_VISIBILITY_EVENT,
  hasNativePlayer,
  initializeAndroid,
  networkUrl,
  onAndroid,
} from "../src/services/android";
import { Player, type PlayerEvent, type PlayerOpenRequest } from "../src/services/player";
import { ExitDialog, exitApp } from "../src/components/ExitDialog";
import { platform, platformName } from "../src/services/tvPlatform";
import { authenticateXtream, buildXtreamLiveUrl } from "../src/services/xtream";
import { useChannels } from "../src/stores/channels";
import { TextInput } from "../src/components/TextInput";
import { KEY } from "../src/hooks/useRemote";

const bridge = {
  postMessage: vi.fn(),
  onmessage: undefined as ((event: { data: string }) => void) | undefined,
};
const players: Player[] = [];
const commands = () =>
  bridge.postMessage.mock.calls.map(
    ([message]) => JSON.parse(message) as Record<string, unknown>,
  );
const latestPlay = () =>
  commands()
    .filter((command) => command.action === "play")
    .pop()!;
const receive = (message: Record<string, unknown>) =>
  bridge.onmessage?.({ data: JSON.stringify(message) });
const makePlayer = (events: PlayerEvent[] = []) => {
  const player = new Player((event) => {
    if (event.type !== "tracks" && event.type !== "subtitle" && event.type !== "qualities")
      events.push(event);
  });
  players.push(player);
  return player;
};
const request = (
  url: string,
  mode: "live" | "finite" = "live",
  startSeconds = 0,
): PlayerOpenRequest => ({
  url,
  browserRepair: false,
  bufferSeconds: 6,
  segmentSeconds: 6,
  mode,
  startSeconds,
});

beforeEach(() => {
  vi.useFakeTimers();
  window.OpenIPTVAndroid = bridge;
  bridge.postMessage.mockClear();
});

afterEach(() => {
  cleanup();
  for (const player of players) player.stop();
  players.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.OpenIPTVAndroid;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

test("the Android host is detected without pretending to be Samsung", () => {
  expect(onAndroid()).toBe(true);
  expect(hasNativePlayer()).toBe(true);
  expect(platform()).toBe("android");
  expect(platformName()).toBe("Android TV");
  delete window.OpenIPTVAndroid;
  expect(onAndroid()).toBe(false);
  expect(networkUrl("http://provider.invalid/list.m3u")).toBe(
    "http://provider.invalid/list.m3u",
  );
});

test("native resource URLs preserve HTTP, query credentials and private network addresses", () => {
  const address = "http://192.168.1.20:8080/list.m3u?token=a%2Bb&name=News";
  const resource = new URL(networkUrl(address), window.location.href);
  expect(resource.origin).toBe(window.location.origin);
  expect(resource.pathname).toBe("/network");
  expect(resource.searchParams.get("url")).toBe(address);
  expect(networkUrl("./icon.svg")).toBe("./icon.svg");
  expect(networkUrl("blob:artwork")).toBe("blob:artwork");
});

test("Android exchanges quality choices and ignores rendition data from a previous session", () => {
  const player = makePlayer();
  player.play({
    ...request("http://provider.invalid/live.m3u8"),
    quality: "lowest",
    defaultQuality: "adaptive",
  });
  const first = latestPlay();
  expect(first).toMatchObject({ quality: "lowest", defaultQuality: "adaptive" });
  const renditions = [
    { engineIndex: 0, width: 640, height: 360, bitrate: 800_000 },
    { engineIndex: 1, width: 1920, height: 1080, bitrate: 3_000_000 },
  ];
  receive({ type: "qualities", session: first.session, renditions });
  expect(player.getQualityRenditions()).toHaveLength(2);
  expect(player.selectQuality("highest")).toBe(true);
  expect(
    commands()
      .filter((command) => command.action === "quality")
      .pop(),
  ).toMatchObject({
    session: first.session,
    quality: "highest",
    defaultQuality: "adaptive",
  });
  player.play(request("http://provider.invalid/next.m3u8"));
  receive({ type: "qualities", session: first.session, renditions });
  expect(player.getQualityRenditions()).toHaveLength(0);
});

test("Android plays without an HTML video element and ignores events from the previous tune", () => {
  const events: PlayerEvent[] = [];
  const player = makePlayer(events);
  player.play(request("http://provider.invalid/first.m3u8"));
  const first = latestPlay();
  player.play(request("http://provider.invalid/second.m3u8"));
  const second = latestPlay();

  receive({ type: "player", session: first.session, event: "error", code: "STALE" });
  receive({ type: "player", session: first.session, event: "playing" });
  expect(events).toEqual([]);
  receive({ type: "player", session: second.session, event: "playing" });
  expect(events).toEqual([{ type: "playing" }]);
  expect(player.getStats().engine).toBe("Media3");
  expect(document.querySelector("video") === null).toBe(true);

  player.stop();
  receive({ type: "player", session: second.session, event: "ended" });
  expect(events).toEqual([{ type: "playing" }]);
});

test("Android sends ClearKey data only in the protected stream's play command", () => {
  const player = makePlayer();
  const clearKeys = { ["01".repeat(16)]: "23".repeat(16) };
  const url = "https://provider.invalid/encrypted.mpd";
  player.play({ ...request(url), clearKeys });
  const protectedPlay = latestPlay();
  expect(protectedPlay).toMatchObject({ url, clearKeys });

  player.play(request("https://provider.invalid/clear.m3u8"));
  expect(latestPlay()).not.toHaveProperty("clearKeys");
  expect(commands().filter((command) => "clearKeys" in command)).toEqual([protectedPlay]);
});

test("Android keeps Kodi request credentials scoped to the selected play command", () => {
  const player = makePlayer();
  const inputstream = {
    mimeType: "application/dash+xml",
    manifestHeaders: { authorization: "Bearer synthetic-manifest" },
    drm: [{
      keySystem: "com.widevine.alpha" as const,
      licenseUrl: "https://provider.invalid/license",
      licenseHeaders: { authorization: "Bearer synthetic-license" },
    }],
  };
  player.play({ ...request("https://provider.invalid/live.mpd"), inputstream });
  expect(latestPlay()).toMatchObject({ inputstream });
  player.play(request("https://provider.invalid/clear.m3u8"));
  expect(latestPlay()).not.toHaveProperty("inputstream");
});

test("native finite playback reports a seekable clock and accepts the coordinated target", async () => {
  const player = makePlayer();
  player.play(request("http://provider.invalid/movie.mp4", "finite", 25));
  const session = latestPlay().session;
  expect(latestPlay()).toMatchObject({ mode: "finite", startSeconds: 25 });
  receive({
    type: "state",
    session,
    position: 95,
    duration: 100,
    stats: { width: 1920, height: 1080, switches: 2 },
  });
  expect(player.getPosition()).toBe(95);
  expect(player.getDuration()).toBe(100);
  expect(player.getClock()).toMatchObject({ seekableStart: 0, seekableEnd: 100 });
  expect(await player.seekTo(100)).toBe(true);
  expect(commands().pop()).toMatchObject({ action: "seek", seconds: 100, session });
  expect(player.getStats()).toMatchObject({ engine: "Media3", width: 1920, switches: 2 });
});

test("duplicate hide notifications preserve a viewer pause across Android resume", () => {
  const events: PlayerEvent[] = [];
  const player = makePlayer(events);
  player.play(request("http://provider.invalid/movie.mp4", "finite"));
  const session = latestPlay().session;
  receive({ type: "player", session, event: "playing" });
  player.pause();
  player.hide();
  player.hide();
  vi.advanceTimersByTime(60_000);
  player.show();
  vi.advanceTimersByTime(60_000);
  expect(events).toEqual([{ type: "playing" }]);
  expect(commands().filter((command) => command.action === "suspend")).toHaveLength(1);
  expect(commands().filter((command) => command.action === "restore")).toHaveLength(1);
  expect(commands().some((command) => command.action === "resume")).toBe(false);
});

test("returning to Android setup before a first tune does not start a playback timeout", () => {
  const events: PlayerEvent[] = [];
  const player = makePlayer(events);
  player.hide();
  player.show();
  vi.advanceTimersByTime(60_000);
  expect(events).toEqual([]);
  expect(commands().some((command) => command.action === "restore")).toBe(false);
});

test("native buffering reaches the shared recovery event model", () => {
  const events: PlayerEvent[] = [];
  const player = makePlayer(events);
  player.play(request("http://provider.invalid/live.m3u8"));
  receive({ type: "player", session: latestPlay().session, event: "buffering" });
  receive({ type: "player", session: latestPlay().session, event: "playing" });
  expect(events).toEqual([{ type: "buffering-start" }, { type: "playing" }]);
});

test("native seeks update the clock before the next native state update", async () => {
  const player = makePlayer();
  player.play(request("http://provider.invalid/movie.mp4", "finite"));
  receive({ type: "state", session: latestPlay().session, position: 30, duration: 100 });
  await player.seekTo(40);
  expect(player.getPosition()).toBe(40);
  await player.seekTo(50);
  expect(player.getPosition()).toBe(50);
  expect(
    commands()
      .filter((command) => command.action === "seek")
      .map((command) => command.seconds),
  ).toEqual([40, 50]);
});

test("Android playback failures keep the HTTP status for the existing error UI", () => {
  const events: PlayerEvent[] = [];
  const player = makePlayer(events);
  player.play(request("https://provider.invalid/live.m3u8"));
  receive({
    type: "player",
    session: latestPlay().session,
    event: "error",
    code: "ERROR_CODE_IO_BAD_HTTP_STATUS (http 403)",
  });
  vi.advanceTimersByTime(60_000);
  expect(events).toEqual([
    { type: "error", code: "ERROR_CODE_IO_BAD_HTTP_STATUS (http 403)", warmKind: null },
  ]);
});

test("native tracks enable shared selection and keep choices bound to their snapshot", () => {
  const events: PlayerEvent[] = [];
  const player = makePlayer(events);
  player.play(request("https://provider.invalid/live.m3u8"));
  const session = latestPlay().session;
  receive({
    type: "tracks",
    session,
    revision: 3,
    tracks: [
      { kind: "audio", engineIndex: 0, language: "en", label: "English", selected: true },
      { kind: "audio", engineIndex: 1, language: "fr", label: "French", selected: false },
      {
        kind: "subtitle",
        engineIndex: 2,
        language: "en",
        label: "Captions",
        selected: false,
        accessibility: "sdh",
      },
    ],
  });
  expect(player.getTracks()).toHaveLength(3);
  expect(player.getTracks()[2].accessibility).toBe("sdh");
  expect(player.selectTrack("audio", 1)).toBe(true);
  expect(commands().at(-1)).toMatchObject({
    action: "track",
    session,
    revision: 3,
    kind: "audio",
    index: 1,
  });
  expect(player.selectTrack("subtitle", 2)).toBe(true);
  expect(player.selectTrack("subtitle", null)).toBe(true);
  expect(commands().at(-1)).toMatchObject({ action: "track", kind: "subtitle", index: null });
  expect(player.selectTrack("audio", 99)).toBe(false);
  receive({ type: "tracks", session, revision: 2, tracks: [] });
  expect(player.getTracks()).toHaveLength(3);
  player.play(request("https://provider.invalid/another.m3u8"));
  receive({
    type: "tracks",
    session,
    revision: 4,
    tracks: [
      { kind: "audio", engineIndex: 0, language: "en", label: "Old stream", selected: true },
    ],
  });
  expect(player.getTracks()).toHaveLength(0);
});

test("native subtitle cues share the caption layer and ignore ended sessions", () => {
  const events: PlayerEvent[] = [];
  const player = new Player((event) => events.push(event));
  players.push(player);
  player.play(request("https://provider.invalid/movie.mp4", "finite"));
  const session = latestPlay().session;
  receive({ type: "cue", session, text: "A caption" });
  expect(events.at(-1)).toEqual({ type: "subtitle", text: "A caption", durationMs: 0 });
  receive({ type: "cue", session, text: "" });
  expect(events.at(-1)).toEqual({ type: "subtitle", text: "", durationMs: 0 });
  player.stop();
  events.length = 0;
  receive({ type: "cue", session, text: "Expired caption" });
  expect(events).toEqual([]);
});

test("Auto updates Media3 framing from dimensions and preserves finite video", () => {
  vi.stubGlobal("innerWidth", 1920);
  vi.stubGlobal("innerHeight", 1080);
  const player = makePlayer();
  player.play(request("https://provider.invalid/live.m3u8"));
  receive({
    type: "state",
    session: latestPlay().session,
    stats: { width: 720, height: 576, pixelAspectRatio: 16 / 15, switches: 0 },
  });
  expect(commands().at(-1)).toMatchObject({ action: "fit", fit: "stretch" });
  receive({
    type: "state",
    session: latestPlay().session,
    stats: { width: 1920, height: 1080, switches: 0 },
  });
  expect(commands().at(-1)).toMatchObject({ action: "fit", fit: "fit" });
  player.play(request("https://provider.invalid/movie.mp4", "finite"));
  receive({
    type: "state",
    session: latestPlay().session,
    stats: { width: 720, height: 576, switches: 0 },
  });
  expect(commands().at(-1)).toMatchObject({ action: "fit", fit: "fit" });
  player.setFit("fill");
  expect(commands().at(-1)).toMatchObject({ action: "fit", fit: "fill" });
});

test("Media3 state replaces resolution, HDR and audio metadata without retaining old fields", () => {
  const player = makePlayer();
  player.play(request("https://provider.invalid/live.m3u8"));
  const session = latestPlay().session;
  receive({
    type: "state",
    session,
    stats: {
      width: 640,
      height: 360,
      videoCodec: "avc1",
      audioCodec: "mp4a",
      dynamicRange: "SDR",
      dynamicRangeSource: "engine",
      switches: 0,
    },
  });
  expect(player.getStats()).toMatchObject({
    width: 640,
    dynamicRange: "SDR",
    audioCodec: "mp4a",
  });
  receive({
    type: "state",
    session,
    stats: {
      width: 3840,
      height: 2160,
      videoCodec: "hvc1",
      audioCodec: "ec-3",
      dynamicRange: "HDR10",
      dynamicRangeSource: "engine",
      switches: 1,
    },
  });
  expect(player.getStats()).toMatchObject({
    width: 3840,
    height: 2160,
    videoCodec: "hvc1",
    audioCodec: "ec-3",
    dynamicRange: "HDR10",
  });
  receive({ type: "state", session, stats: { width: 1920, height: 1080, switches: 2 } });
  expect(player.getStats()).toMatchObject({ width: 1920, height: 1080 });
  expect(player.getStats().dynamicRange).toBeUndefined();
  expect(player.getStats().audioCodec).toBeUndefined();
  player.play(request("https://provider.invalid/next.m3u8"));
  receive({ type: "state", session, stats: { width: 640, dynamicRange: "SDR" } });
  expect(player.getStats().width).toBeUndefined();
});

test("Media3 reports a Live window and accepts replacement seeks without losing it", async () => {
  const player = makePlayer();
  player.play(request("https://provider.invalid/live.m3u8"));
  const session = latestPlay().session;
  receive({
    type: "state",
    session,
    position: 540,
    duration: 600,
    seekableStart: 0,
    seekableEnd: 600,
    engineLiveEdge: 600,
    segmentSeconds: 6,
  });
  expect(player.getClock()).toMatchObject({
    seekableStart: 0,
    seekableEnd: 600,
    segmentSeconds: 6,
  });
  expect(await player.seekTo(300)).toBe(true);
  receive({ type: "player", session, event: "buffering" });
  expect(await player.seekTo(360)).toBe(true);
  expect(
    commands()
      .filter((command) => command.action === "seek")
      .map((command) => command.seconds),
  ).toEqual([300, 360]);
  player.play(request("https://provider.invalid/another.m3u8"));
  expect(player.getClock().seekableEnd).toBeNull();
});

test("Android retains remote navigation on input focus and owns text only while editing", () => {
  initializeAndroid();
  const onEditingComplete = vi.fn();
  render(createElement(TextInput, { defaultValue: "Draft", onEditingComplete }));
  const input = screen.getByRole("textbox") as HTMLInputElement;
  const editing = () =>
    commands()
      .filter((command) => command.action === "editing")
      .pop()?.value;
  act(() => input.focus());
  expect(input.readOnly).toBe(true);
  expect(editing()).toBe(false);
  act(() => receive({ type: "key", action: "keydown", code: KEY.ENTER }));
  expect(input.readOnly).toBe(false);
  expect(editing()).toBe(true);
  act(() => receive({ type: "key", action: "keydown", code: KEY.IME_DONE }));
  expect(input.readOnly).toBe(true);
  expect(editing()).toBe(false);
  expect(onEditingComplete).toHaveBeenCalledExactlyOnceWith("Draft");
  act(() => receive({ type: "key", action: "keydown", code: KEY.IME_DONE }));
  expect(onEditingComplete).toHaveBeenCalledOnce();
});

test("native key repeats reach the focused control and lifecycle changes reach the tuner", () => {
  initializeAndroid();
  const button = document.createElement("button");
  document.body.appendChild(button);
  button.focus();
  const keys: { code: number; repeat: boolean }[] = [];
  button.addEventListener("keydown", (event) =>
    keys.push({ code: event.keyCode, repeat: event.repeat }),
  );
  const hidden = vi.fn();
  window.addEventListener(ANDROID_VISIBILITY_EVENT, hidden);
  receive({ type: "key", action: "keydown", code: 40, repeat: true });
  receive({ type: "visibility", hidden: true });
  expect(keys).toEqual([{ code: 40, repeat: true }]);
  expect(hidden).toHaveBeenCalledOnce();
  window.removeEventListener(ANDROID_VISIBILITY_EVENT, hidden);
});

test("exit uses the Android activity rather than a browser close", () => {
  const close = vi.spyOn(window, "close").mockImplementation(() => {});
  exitApp();
  expect(commands().pop()).toEqual({ action: "exit" });
  expect(close).not.toHaveBeenCalled();
});

test("the Android remote activates the exit confirmation and releases playback first", () => {
  initializeAndroid();
  const release = vi.fn();
  const cancel = vi.fn();
  render(createElement(ExitDialog, { onConfirm: release, onCancel: cancel }));
  const confirm = screen.getByRole("button", { name: "Exit app" });
  confirm.focus();
  bridge.postMessage.mockClear();
  receive({ type: "key", action: "keydown", code: 13 });
  receive({ type: "key", action: "keyup", code: 13 });
  expect(release).toHaveBeenCalledOnce();
  expect(commands()).toEqual([{ action: "exit" }]);
  expect(cancel).not.toHaveBeenCalled();
});

test("Xtream requests and playback keep a provider's HTTP origin on Android", async () => {
  vi.stubGlobal("window", {
    OpenIPTVAndroid: bridge,
    location: {
      protocol: "https:",
      origin: "https://appassets.androidplatform.net",
      href: "https://appassets.androidplatform.net/assets/web/index.html",
    },
  });
  const fetcher = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        user_info: { auth: 1, status: "Active" },
        server_info: { server_protocol: "http", url: "provider.invalid", port: "8080" },
      }),
    ),
  );
  vi.stubGlobal("fetch", fetcher);
  const session = await authenticateXtream({
    kind: "xtream",
    server: "http://provider.invalid:8080",
    username: "viewer",
    password: "example-password",
    output: "m3u8",
  });
  const request = new URL(fetcher.mock.calls[0][0], window.location.href);
  expect(request.pathname).toBe("/network");
  expect(new URL(request.searchParams.get("url")!).protocol).toBe("http:");
  expect(buildXtreamLiveUrl(session, "42")).toBe(
    "http://provider.invalid:8080/live/viewer/example-password/42.m3u8",
  );
});

test("M3U validation uses Android networking without upgrading an HTTP provider", async () => {
  vi.stubGlobal("window", {
    OpenIPTVAndroid: bridge,
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    location: {
      protocol: "https:",
      origin: "https://appassets.androidplatform.net",
      href: "https://appassets.androidplatform.net/assets/web/index.html",
    },
  });
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response("#EXTM3U\n#EXTINF:-1,Example\nhttp://provider.invalid/live.ts"),
    );
  vi.stubGlobal("fetch", fetcher);
  const result = await useChannels.getState().validatePlaylist("Android", {
    kind: "m3u",
    url: "http://provider.invalid/playlist.m3u",
  });
  expect(result).toEqual({ count: 1, error: "" });
  const request = new URL(fetcher.mock.calls[0][0], window.location.href);
  expect(request.pathname).toBe("/network");
  expect(request.searchParams.get("url")).toBe("http://provider.invalid/playlist.m3u");
});
