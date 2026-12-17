import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { APP_VERSION } from "../src/meta";
import { initializeAndroid } from "../src/services/android";
import {
  channelVersion,
  checkDue,
  compareVersions,
  currentUpdateChannel,
  parseManifest,
  UPDATE_CHECK_INTERVAL,
} from "../src/services/updates";
import { useSettings } from "../src/stores/settings";
import { scheduleStartupUpdateCheck, useUpdateBadge, useUpdates } from "../src/stores/updates";

const [major, minor, patch] = APP_VERSION.split(".").map(Number);
const NEWER = `${major}.${minor}.${patch + 1}`;
const manifest = (overrides: Record<string, unknown> = {}) => ({
  schema: 1,
  version: NEWER,
  notes: ["A change people notice."],
  googlePlay: null,
  ...overrides,
});
const respond = (body: unknown, ok = true) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => body })),
  );
const onSamsung = () => {
  (window as unknown as { webapis?: unknown }).webapis = { avplay: {} };
};
const onAndroid = (distribution: "direct" | "play") => {
  const bridge = {
    postMessage: vi.fn(),
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
  };
  window.OpenIPTVAndroid = bridge;
  initializeAndroid();
  bridge.onmessage?.({ data: JSON.stringify({ type: "host", distribution }) });
  bridge.postMessage.mockClear();
  return bridge;
};

beforeEach(() => {
  localStorage.clear();
  useSettings.setState({ updateMode: "notify" });
  useUpdates.setState({
    status: "unknown",
    latest: null,
    notes: [],
    checkedAt: undefined,
    prompt: false,
    ignoredVersion: null,
  });
});

afterEach(() => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  delete (window as unknown as { OpenIPTVAndroid?: unknown }).OpenIPTVAndroid;
  vi.unstubAllGlobals();
});

test("versions compare numerically by part", () => {
  expect(compareVersions("2.10.0", "2.9.9")).toBe(1);
  expect(compareVersions("2.1.4", "2.1.4")).toBe(0);
  expect(compareVersions("1.99.99", "2.0.0")).toBe(-1);
});

test("the manifest is validated before anything trusts it", () => {
  expect(parseManifest({ ...manifest(), schema: 2 })).toBeNull();
  expect(parseManifest({ ...manifest(), version: "2.2" })).toBeNull();
  expect(parseManifest(["2.2.0"])).toBeNull();
  const parsed = parseManifest(
    manifest({ notes: [...Array(12)].map((_, index) => `Note ${index}`), googlePlay: "beta" }),
  );
  expect(parsed?.notes).toHaveLength(8);
  expect(parsed?.googlePlay).toBeNull();
});

test("legacy Play metadata stays separate from direct release versions", () => {
  const parsed = parseManifest(manifest({ googlePlay: "2.0.0" }));
  expect(parsed && channelVersion(parsed, "play")).toBe("2.0.0");
  expect(parsed && channelVersion(parsed, "samsung")).toBe(NEWER);
  expect(parsed && channelVersion(parsed, "direct")).toBe(NEWER);
});

test("the startup check is due once a day and after a clock moves backwards", () => {
  const now = 10 * UPDATE_CHECK_INTERVAL;
  expect(checkDue(undefined, now)).toBe(true);
  expect(checkDue(now - UPDATE_CHECK_INTERVAL + 1, now)).toBe(false);
  expect(checkDue(now - UPDATE_CHECK_INTERVAL, now)).toBe(true);
  expect(checkDue(now + 1, now)).toBe(true);
});

test("the browser demo has no update channel", () => {
  expect(currentUpdateChannel()).toBeNull();
});

test("a startup check that finds an update asks to show the message", async () => {
  onSamsung();
  respond(manifest());
  await useUpdates.getState().check("startup");
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://shayanline.github.io/OpenIPTV/update.json",
    expect.objectContaining({ cache: "no-store", credentials: "omit" }),
  );
  const state = useUpdates.getState();
  expect(state.status).toBe("available");
  expect(state.latest).toBe(NEWER);
  expect(state.prompt).toBe(true);
  expect(JSON.parse(localStorage.getItem("openiptv.updates") ?? "{}").version).toBe(NEWER);
});

test("ignoring an update persists only its version while preserving the Settings dot", async () => {
  onSamsung();
  respond(manifest());
  await useUpdates.getState().check("startup");
  useUpdates.getState().ignoreUpdate();
  expect(useUpdates.getState()).toMatchObject({
    latest: NEWER,
    ignoredVersion: NEWER,
    prompt: false,
    status: "available",
  });
  expect(JSON.parse(localStorage.getItem("openiptv.updates") ?? "{}")).toMatchObject({
    version: NEWER,
    ignoredVersion: NEWER,
  });
  const { result } = renderHook(() => useUpdateBadge());
  expect(result.current).toBe(true);
  useUpdates.getState().showPrompt();
  expect(useUpdates.getState().prompt).toBe(false);
  await useUpdates.getState().check("startup");
  expect(useUpdates.getState().prompt).toBe(false);
  await useUpdates.getState().check("manual");
  expect(useUpdates.getState().latest).toBe(NEWER);
  expect(useUpdates.getState().prompt).toBe(false);
});

test("a release newer than the ignored update shows the notification again", async () => {
  onSamsung();
  respond(manifest());
  await useUpdates.getState().check("startup");
  useUpdates.getState().ignoreUpdate();

  const next = `${major}.${minor}.${patch + 2}`;
  respond(manifest({ version: next }));
  await useUpdates.getState().check("startup");
  expect(useUpdates.getState()).toMatchObject({
    latest: next,
    ignoredVersion: NEWER,
    prompt: true,
  });
});

test("Later dismisses the prompt without permanently ignoring the release", async () => {
  onSamsung();
  respond(manifest());
  await useUpdates.getState().check("startup");
  useUpdates.getState().dismissPrompt();
  expect(useUpdates.getState().prompt).toBe(false);
  useUpdates.getState().showPrompt();
  expect(useUpdates.getState().prompt).toBe(true);
  expect(useUpdates.getState().ignoredVersion).toBeNull();
});

test("the dot only option and manual checks never open the message", async () => {
  onSamsung();
  respond(manifest());
  useSettings.setState({ updateMode: "badge" });
  await useUpdates.getState().check("startup");
  expect(useUpdates.getState().prompt).toBe(false);
  useSettings.setState({ updateMode: "notify" });
  await useUpdates.getState().check("manual");
  expect(useUpdates.getState().prompt).toBe(false);
  expect(useUpdates.getState().latest).toBe(NEWER);
});

test("an installed version at or above the release is up to date", async () => {
  onSamsung();
  respond(manifest({ version: APP_VERSION }));
  await useUpdates.getState().check("manual");
  expect(useUpdates.getState()).toMatchObject({ status: "current", latest: null });
});

test("a failed startup check stays silent and a failed manual check says so", async () => {
  onSamsung();
  respond({}, false);
  await useUpdates.getState().check("startup");
  expect(useUpdates.getState().status).toBe("unknown");
  expect(useUpdates.getState().checkedAt).toBeUndefined();
  await useUpdates.getState().check("manual");
  expect(useUpdates.getState().status).toBe("failed");
});

test("a later launch announces a known update without checking again", async () => {
  vi.useFakeTimers();
  try {
    onSamsung();
    useUpdates.setState({ status: "available", latest: NEWER, checkedAt: Date.now() });
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    scheduleStartupUpdateCheck(0);
    await vi.runAllTimersAsync();
    expect(fetcher).not.toHaveBeenCalled();
    expect(useUpdates.getState().prompt).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("the dot stays while an update is available and goes when checks are off", () => {
  useUpdates.setState({ status: "available", latest: NEWER });
  const { result, rerender } = renderHook(() => useUpdateBadge());
  expect(result.current).toBe(true);
  act(() => useSettings.setState({ updateMode: "badge" }));
  rerender();
  expect(result.current).toBe(true);
  act(() => useSettings.setState({ updateMode: "off" }));
  rerender();
  expect(result.current).toBe(false);
});

test("the Android Play check opens its store without fetching a release manifest", async () => {
  const bridge = onAndroid("play");
  expect(currentUpdateChannel()).toBe("play");
  respond(manifest({ googlePlay: NEWER }));
  await useUpdates.getState().check("manual");
  expect(fetch).not.toHaveBeenCalled();
  expect(bridge.postMessage).toHaveBeenCalledWith(JSON.stringify({ action: "store" }));
  expect(useUpdates.getState()).toMatchObject({
    status: "unknown",
    latest: null,
    checkedAt: undefined,
    prompt: false,
  });
});

test("Play startup clears cached release claims without fetching or opening the store", async () => {
  vi.useFakeTimers();
  try {
    const bridge = onAndroid("play");
    respond(manifest({ googlePlay: NEWER }));
    useUpdates.setState({
      status: "available",
      latest: NEWER,
      notes: ["A cached release."],
      checkedAt: Date.now(),
      prompt: true,
    });
    const { result } = renderHook(() => useUpdateBadge());
    expect(result.current).toBe(false);

    scheduleStartupUpdateCheck(0);
    await act(async () => vi.runAllTimersAsync());

    expect(fetch).not.toHaveBeenCalled();
    expect(bridge.postMessage).not.toHaveBeenCalled();
    expect(useUpdates.getState()).toMatchObject({
      status: "unknown",
      latest: null,
      notes: [],
      checkedAt: undefined,
      prompt: false,
    });
    expect(JSON.parse(localStorage.getItem("openiptv.updates") ?? "{}")).toEqual({});
  } finally {
    vi.useRealTimers();
  }
});

test("direct Android installations still check the GitHub release feed", async () => {
  const bridge = onAndroid("direct");
  respond(manifest());

  await useUpdates.getState().check("manual");

  expect(fetch).toHaveBeenCalledTimes(1);
  expect(bridge.postMessage).not.toHaveBeenCalled();
  expect(useUpdates.getState()).toMatchObject({ status: "available", latest: NEWER });
});

test("an ignored update stays ignored after the update store is reloaded", async () => {
  onSamsung();
  respond(manifest());
  await useUpdates.getState().check("startup");
  useUpdates.getState().ignoreUpdate();
  vi.resetModules();
  const { useUpdates: reloaded } = await import("../src/stores/updates");
  expect(reloaded.getState()).toMatchObject({ latest: NEWER, ignoredVersion: NEWER });
  reloaded.getState().showPrompt();
  expect(reloaded.getState().prompt).toBe(false);
});
