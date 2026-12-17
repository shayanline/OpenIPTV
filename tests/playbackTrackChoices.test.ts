import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  clearPlaybackTrackChoices,
  flushPlaybackTrackChoices,
  playbackTrackChoices,
  rememberPlaybackQuality,
  rememberPlaybackTrackChoice,
} from "../src/services/playbackTrackChoices";
import type { PlaybackTarget } from "../src/types";

const target = (id: string, playlistId = "one"): PlaybackTarget => ({
  id,
  playlistId,
  kind: "movie",
  mode: "finite",
  name: id,
  group: "",
  logo: "",
  url: "http://example.invalid/movie/test-user/test-password/1.mp4",
});

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  clearPlaybackTrackChoices();
});

afterEach(() => {
  clearPlaybackTrackChoices();
  vi.useRealTimers();
});

test("track choices belong to the item, playlist and content kind", () => {
  const movie = target("film");
  rememberPlaybackTrackChoice(movie, "audio", { identity: "audio|fa|main|" });
  rememberPlaybackTrackChoice(movie, "subtitle", { identity: null });
  expect(playbackTrackChoices(movie)).toEqual({
    audio: { identity: "audio|fa|main|" },
    subtitle: { identity: null },
  });
  for (const other of [
    target("another"),
    target("film", "two"),
    { ...movie, kind: "episode" as const },
    { ...movie, kind: "live" as const, mode: "live" as const },
  ]) {
    expect(playbackTrackChoices(other)).toEqual({ audio: null, subtitle: null });
  }
});

test("accepted choices survive a reload without storing media credentials", async () => {
  const episode = { ...target("episode"), kind: "episode" as const };
  rememberPlaybackTrackChoice(episode, "subtitle", { identity: null, automatic: true });
  expect(localStorage.getItem("openiptv.playback-tracks")).toBeNull();
  flushPlaybackTrackChoices();
  const stored = localStorage.getItem("openiptv.playback-tracks") ?? "";
  expect(stored).not.toContain("test-user");
  expect(stored).not.toContain("test-password");
  vi.resetModules();
  const reloaded = await import("../src/services/playbackTrackChoices");
  expect(reloaded.playbackTrackChoices(episode).subtitle).toEqual({
    identity: null,
    automatic: true,
  });
});

test("removing a playlist keeps other choices and reset cancels pending writes", async () => {
  rememberPlaybackTrackChoice(target("film", "one"), "audio", { identity: "one" });
  rememberPlaybackTrackChoice(target("film", "two"), "audio", { identity: "two" });
  clearPlaybackTrackChoices("one");
  expect(playbackTrackChoices(target("film", "one")).audio).toBeNull();
  expect(playbackTrackChoices(target("film", "two")).audio?.identity).toBe("two");
  clearPlaybackTrackChoices();
  await vi.advanceTimersByTimeAsync(2000);
  expect(localStorage.getItem("openiptv.playback-tracks")).toBeNull();
});

test("the selected duplicate's unique id survives a reload independently for each kind", async () => {
  const movie = target("duplicates");
  rememberPlaybackTrackChoice(movie, "audio", {
    identity: "audio|en|english|",
    trackId: "audio|en|english||1",
  });
  rememberPlaybackTrackChoice(movie, "subtitle", {
    identity: "subtitle|en|english|",
    trackId: "subtitle|en|english||0",
  });
  flushPlaybackTrackChoices();
  vi.resetModules();
  const reloaded = await import("../src/services/playbackTrackChoices");
  expect(reloaded.playbackTrackChoices(movie)).toEqual({
    audio: { identity: "audio|en|english|", trackId: "audio|en|english||1" },
    subtitle: { identity: "subtitle|en|english|", trackId: "subtitle|en|english||0" },
  });
});

test("remembered choices remain bounded while recent items stay available", () => {
  for (let index = 0; index <= 200; index += 1) {
    rememberPlaybackTrackChoice(target(String(index)), "audio", { identity: "main" });
  }
  flushPlaybackTrackChoices();
  expect(JSON.parse(localStorage.getItem("openiptv.playback-tracks") ?? "[]")).toHaveLength(
    200,
  );
  expect(playbackTrackChoices(target("0")).audio).toBeNull();
  expect(playbackTrackChoices(target("200")).audio?.identity).toBe("main");
});

test("quality choices remain independent for each playlist and content kind", () => {
  const movie = target("shared-id");
  const quality = { mode: "fixed" as const, width: 1920, height: 1080, bitrate: 3_000_000 };
  rememberPlaybackQuality(movie, quality);
  quality.bitrate = 1;
  expect(playbackTrackChoices(movie).quality).toEqual({
    mode: "fixed",
    width: 1920,
    height: 1080,
    bitrate: 3_000_000,
  });
  for (const other of [
    target("another"),
    target("shared-id", "two"),
    { ...movie, kind: "live" as const, mode: "live" as const },
    { ...movie, kind: "episode" as const },
  ])
    expect(playbackTrackChoices(other).quality).toBeUndefined();
});

test("using Settings clears only quality while retaining audio and subtitle choices", () => {
  const movie = target("film");
  rememberPlaybackTrackChoice(movie, "audio", { identity: "audio|fa|main|" });
  rememberPlaybackTrackChoice(movie, "subtitle", { identity: null });
  rememberPlaybackQuality(movie, "highest");
  rememberPlaybackQuality(movie, null);
  expect(playbackTrackChoices(movie)).toEqual({
    audio: { identity: "audio|fa|main|" },
    subtitle: { identity: null },
  });
  rememberPlaybackQuality(target("quality-only"), "lowest");
  rememberPlaybackQuality(target("quality-only"), null);
  flushPlaybackTrackChoices();
  expect(JSON.parse(localStorage.getItem("openiptv.playback-tracks") ?? "[]")).toHaveLength(1);
});

test("saved quality survives a reload without retaining a media address", async () => {
  const movie = target("film");
  rememberPlaybackQuality(movie, {
    mode: "fixed",
    width: 1920,
    height: 1080,
    bitrate: 3_000_000,
  });
  flushPlaybackTrackChoices();
  const stored = localStorage.getItem("openiptv.playback-tracks") ?? "";
  expect(stored).not.toContain("example.invalid");
  expect(stored).not.toContain("test-password");
  vi.resetModules();
  const reloaded = await import("../src/services/playbackTrackChoices");
  expect(reloaded.playbackTrackChoices(movie).quality).toEqual({
    mode: "fixed",
    width: 1920,
    height: 1080,
    bitrate: 3_000_000,
  });
});
