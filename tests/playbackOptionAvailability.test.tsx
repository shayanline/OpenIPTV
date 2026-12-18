import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { KEY } from "../src/hooks/useRemote";
import type { StreamRendition } from "../src/services/playbackQuality";
import type { MediaTrack } from "../src/types";
import { emitPlayback, mountApp, press, settle } from "./support/app";

const PLAYLIST = `#EXTM3U
#EXTINF:-1 group-title="News",First Channel
http://example.invalid/1.m3u8
`;
const LOW: StreamRendition = {
  id: "low",
  engineIndex: 0,
  width: 1280,
  height: 720,
  bitrate: 1891207,
};
const HIGH: StreamRendition = {
  id: "high",
  engineIndex: 1,
  width: 1920,
  height: 1080,
  bitrate: 3057207,
};
const ENGLISH_AUDIO: MediaTrack = {
  id: "audio-en",
  identity: "audio-en",
  engineIndex: 0,
  kind: "audio",
  label: "English",
  language: "en",
  selected: true,
};
const FRENCH_AUDIO: MediaTrack = {
  ...ENGLISH_AUDIO,
  id: "audio-fr",
  identity: "audio-fr",
  engineIndex: 1,
  label: "French",
  language: "fr",
  selected: false,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openDeck(renditions: StreamRendition[], playerTracks: MediaTrack[] = []) {
  await mountApp(PLAYLIST, { playerTracks });
  press(KEY.ENTER);
  await settle(0);
  emitPlayback({ type: "qualities", renditions, loading: false });
  press(KEY.RIGHT);
  await settle(0);
  return screen.getByRole<HTMLButtonElement>("button", { name: "Stream Quality" });
}

test.each([
  { name: "no renditions", renditions: [] },
  {
    name: "one placeholder bitrate",
    renditions: [{ ...LOW, width: 0, height: 0, bitrate: 99999999 }],
  },
  { name: "one resolution", renditions: [HIGH] },
  { name: "duplicate offers", renditions: [LOW, { ...LOW, id: "duplicate" }] },
  {
    name: "an unusable extra offer",
    renditions: [LOW, { ...HIGH, width: 0, height: 0, bitrate: 0 }],
  },
])("Quality cannot open a menu for $name", async ({ renditions }) => {
  const button = await openDeck(renditions);
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  await settle(0);
  expect(document.querySelector(".quality-picker")).toBeNull();
});

test("Quality opens for real alternatives and closes when those alternatives disappear", async () => {
  const button = await openDeck([LOW, HIGH]);
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await settle(0);
  expect(document.querySelector(".quality-picker")).toBeTruthy();
  expect(document.querySelector(".playback-drawer-subtitle")).toBeNull();
  const options = screen.getAllByRole("option");
  expect(options[0].textContent).toContain("Use Settings");
  expect(options.slice(1).map((option) => option.textContent)).toEqual(["1080p", "720p"]);

  emitPlayback({
    type: "qualities",
    renditions: [LOW, HIGH],
    loading: false,
    unavailable: true,
  });
  await settle(0);
  const message = screen.getByText("The selected quality could not be applied.");
  expect(document.querySelector(".quality-picker")?.contains(message)).toBe(false);

  emitPlayback({ type: "qualities", renditions: [HIGH], loading: false });
  await settle(500);
  expect(document.querySelector(".quality-picker")).toBeNull();
});

test("a quality switch shows immediate normal buffering while its drawer stays interactive", async () => {
  fireEvent.click(await openDeck([LOW, HIGH]));
  await settle(0);
  const focused = document.activeElement;

  emitPlayback({ type: "buffering-start", reason: "quality" });
  emitPlayback({ type: "qualities", renditions: [LOW, HIGH], loading: true });
  expect(document.querySelector(".top-strip.beside-drawer .recovery-status .spinner")).toBeTruthy();
  expect(document.querySelector(".quality-picker .spinner")).toBeNull();
  press(KEY.DOWN);
  expect(document.activeElement).not.toBe(focused);
  expect(document.querySelector(".quality-picker")).toBeTruthy();

  emitPlayback({ type: "qualities", renditions: [LOW, HIGH], loading: false });
  emitPlayback({ type: "playing" });
  expect(document.querySelector(".recovery-status")).toBeNull();
});

test.each([
  { name: "no audio tracks", tracks: [] },
  { name: "one audio track", tracks: [ENGLISH_AUDIO] },
])("Audio cannot open a menu with $name", async ({ tracks }) => {
  await openDeck([LOW, HIGH], tracks);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Audio" });
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  await settle(0);
  expect(document.querySelector(".track-picker")).toBeNull();
});

test("Audio opens for alternatives and closes when only one track remains", async () => {
  const tracks = [{ ...ENGLISH_AUDIO }, { ...FRENCH_AUDIO }];
  await openDeck([LOW, HIGH], tracks);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Audio" });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await settle(0);
  expect(screen.getByRole("listbox", { name: "Audio" })).toBeTruthy();

  tracks.pop();
  emitPlayback({ type: "tracks", tracks });
  await settle(500);
  expect(document.querySelector(".track-picker")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Audio" }).disabled).toBe(true);
});
