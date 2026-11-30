import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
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

const bridge = {
  postMessage: vi.fn(),
  onmessage: undefined as ((event: { data: string }) => void) | undefined,
};
const players: Player[] = [];
const commands = () =>
  bridge.postMessage.mock.calls.map(([message]) => JSON.parse(message) as Record<string, unknown>);
const latestPlay = () => commands().filter((command) => command.action === "play").pop()!;
const receive = (message: Record<string, unknown>) =>
  bridge.onmessage?.({ data: JSON.stringify(message) });
const makePlayer = (events: PlayerEvent[] = []) => {
  const player = new Player((event) => {
    if (event.type !== "tracks" && event.type !== "subtitle") events.push(event);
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
    new Response(JSON.stringify({
      user_info: { auth: 1, status: "Active" },
      server_info: { server_protocol: "http", url: "provider.invalid", port: "8080" },
    })),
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
  const fetcher = vi.fn().mockResolvedValue(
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
