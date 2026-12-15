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

beforeEach(() => {
  localStorage.clear();
  useSettings.setState({ updateMode: "notify" });
  useUpdates.setState({
    status: "unknown",
    latest: null,
    notes: [],
    checkedAt: undefined,
    prompt: false,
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

test("Google Play only learns about the version marked live there", () => {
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
  const state = useUpdates.getState();
  expect(state.status).toBe("available");
  expect(state.latest).toBe(NEWER);
  expect(state.prompt).toBe(true);
  expect(JSON.parse(localStorage.getItem("openiptv.updates") ?? "{}").version).toBe(NEWER);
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

test("the Android host names its edition and Play uses the Play version", async () => {
  const bridge: {
    postMessage: (message: string) => void;
    onmessage?: (event: { data: string }) => void;
  } = {
    postMessage: vi.fn(),
  };
  (window as unknown as { OpenIPTVAndroid: typeof bridge }).OpenIPTVAndroid = bridge;
  initializeAndroid();
  bridge.onmessage?.({ data: JSON.stringify({ type: "host", distribution: "play" }) });
  expect(currentUpdateChannel()).toBe("play");
  respond(manifest({ googlePlay: null }));
  await useUpdates.getState().check("startup");
  expect(useUpdates.getState()).toMatchObject({ status: "current", prompt: false });
});
