import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { publishGooglePlay } from "../scripts/google-play.mjs";

type Release = {
  name?: string;
  versionCodes: string[];
  status: string;
  releaseNotes?: { language: string; text: string }[];
  inAppUpdatePriority?: number;
  userFraction?: number;
};
type Track = { track: string; releases: Release[] };
type Call = { method: string; url: URL; body: unknown };

const bytes = Buffer.from("signed Play bundle fixture");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const env = {
  GOOGLE_PLAY_ACCESS_TOKEN: "test-token",
  GOOGLE_PLAY_TARGET: "closed",
  GOOGLE_PLAY_SOURCE: "closed",
  GOOGLE_PLAY_VERSION_CODE: "42",
};
const release = (code = "42"): Release => ({
  name: "2.2.0",
  versionCodes: [code],
  status: "completed",
  releaseNotes: [{ language: "en-GB", text: "Playback improvements." }],
  inAppUpdatePriority: 2,
});
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "openiptv-google-play-"));
  const directory = join(root, "build/android-play");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "OpenIPTV-google-play.aab"), bytes);
  writeFileSync(
    join(directory, "OpenIPTV-google-play.json"),
    JSON.stringify({
      applicationId: "googleplay.shayanline.openiptv",
      distribution: "play",
      artifact: "OpenIPTV-google-play.aab",
      version: "2.2.0",
      versionCode: 42,
      sha256,
    }),
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function playApi({
  tracks = [
    { track: "alpha", releases: [release("41")] },
    { track: "beta", releases: [] },
    { track: "production", releases: [] },
  ] as Track[],
  bundles = [] as { versionCode: number; sha256: string }[],
  uploaded = { versionCode: 42, sha256 },
  commitError = "",
} = {}) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, url, body });
    const response = (value: unknown, status = 200) => ({
      ok: status < 400,
      status,
      statusText: status === 200 ? "OK" : "Conflict",
      json: async () => value,
    });
    if (method === "POST" && url.pathname.endsWith("/edits")) return response({ id: "edit-1" });
    if (method === "GET" && url.pathname.endsWith("/tracks")) return response({ tracks });
    if (method === "GET" && url.pathname.endsWith("/bundles")) return response({ bundles });
    if (method === "POST" && url.pathname.includes("/upload/")) return response(uploaded);
    if (method === "PUT" && url.pathname.includes("/tracks/")) return response(body);
    if (method === "POST" && url.pathname.endsWith(":commit")) {
      return commitError
        ? response({ error: { message: commitError } }, 409)
        : response({ id: "edit-1" });
    }
    if (method === "DELETE") return response(undefined, 204);
    throw new Error(`Unexpected Play request: ${method} ${url.pathname}`);
  });
  return { fetchImpl, calls };
}

test.each([
  ["closed", "alpha"],
  ["open", "beta"],
])(
  "a signed bundle is submitted to %s testing after its identity and checksum are checked",
  async (target, track) => {
    const api = playApi();
    await expect(
      publishGooglePlay("upload", {
        env: { ...env, GOOGLE_PLAY_TARGET: target },
        root,
        fetchImpl: api.fetchImpl,
      }),
    ).resolves.toEqual({ track, versionCode: "42", unchanged: false });
    const upload = api.calls.find((call) => call.url.pathname.includes("/upload/"));
    expect(upload?.body).toEqual(bytes);
    expect(upload?.url.searchParams.get("uploadType")).toBe("media");
    expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
      track,
      releases: [{ name: "2.2.0", versionCodes: ["42"], status: "completed" }],
    });
    const commit = api.calls.find((call) => call.url.pathname.endsWith(":commit"));
    expect(commit?.url.searchParams.get("changesNotSentForReview")).toBe("false");
    expect(commit?.url.searchParams.get("changesInReviewBehavior")).toBe("ERROR_IF_IN_REVIEW");
    expect(api.calls.some((call) => call.method === "DELETE")).toBe(false);
  },
);

test.each([
  { GOOGLE_PLAY_TARGET: "production" },
  { GOOGLE_PLAY_CLOSED_TRACK: "production" },
  { GOOGLE_PLAY_CLOSED_TRACK: "tv:production" },
  { GOOGLE_PLAY_TARGET: "open", GOOGLE_PLAY_OPEN_TRACK: "tv:production" },
])(
  "automatic uploads cannot reach production through input or track mapping: %j",
  async (override) => {
    const api = playApi();
    await expect(
      publishGooglePlay("upload", {
        env: { ...env, ...override },
        root,
        fetchImpl: api.fetchImpl,
      }),
    ).rejects.toThrow(/target of closed or open|cannot point to production/);
    expect(api.fetchImpl).not.toHaveBeenCalled();
  },
);

test.each([
  { applicationId: "apk.shayanline.openiptv" },
  { distribution: "direct" },
  { sha256: "wrong-checksum" },
  { versionCode: 0 },
])(
  "incorrect release metadata stops an upload before any API mutation: %j",
  async (override) => {
    const metadataPath = join(root, "build/android-play/OpenIPTV-google-play.json");
    writeFileSync(
      metadataPath,
      JSON.stringify({
        ...JSON.parse(readFileSync(metadataPath, "utf8")),
        ...override,
      }),
    );
    const api = playApi();
    await expect(
      publishGooglePlay("upload", {
        env,
        root,
        fetchImpl: api.fetchImpl,
      }),
    ).rejects.toThrow();
    expect(api.fetchImpl).not.toHaveBeenCalled();
  },
);

test.each([false, true])(
  "retrying an existing bundle does not upload its version code again (assigned: %s)",
  async (assigned) => {
    const api = playApi({
      bundles: [{ versionCode: 42, sha256 }],
      tracks: [{ track: "alpha", releases: assigned ? [release()] : [] }],
    });
    await expect(
      publishGooglePlay("upload", {
        env,
        root,
        fetchImpl: api.fetchImpl,
      }),
    ).resolves.toEqual({ track: "alpha", versionCode: "42", unchanged: assigned });
    expect(api.calls.some((call) => call.url.pathname.includes("/upload/"))).toBe(false);
    expect(api.calls.some((call) => call.method === "PUT")).toBe(!assigned);
    expect(api.calls.some((call) => call.method === "DELETE")).toBe(assigned);
  },
);

test("a version code cannot silently refer to different bundle bytes", async () => {
  const api = playApi({ bundles: [{ versionCode: 42, sha256: "another-bundle" }] });
  await expect(
    publishGooglePlay("upload", {
      env,
      root,
      fetchImpl: api.fetchImpl,
    }),
  ).rejects.toThrow(/different bundle checksum/);
  expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  expect(api.calls.at(-1)?.method).toBe("DELETE");
});

test.each([
  ["closed", "open", "tv:alpha", "tv:beta"],
  ["closed", "production", "tv:alpha", "tv:production"],
  ["open", "production", "tv:beta", "tv:production"],
])(
  "manual promotion from %s to %s reuses the exact version and its release notes",
  async (source, target, sourceId, targetId) => {
    const api = playApi({
      tracks: [
        { track: sourceId, releases: [release()] },
        { track: targetId, releases: [] },
      ],
    });
    await expect(
      publishGooglePlay("promote", {
        env: {
          ...env,
          GOOGLE_PLAY_SOURCE: source,
          GOOGLE_PLAY_TARGET: target,
          GOOGLE_PLAY_CLOSED_TRACK: "tv:alpha",
          GOOGLE_PLAY_OPEN_TRACK: "tv:beta",
          GOOGLE_PLAY_PRODUCTION_TRACK: "tv:production",
        },
        root: join(root, "no-build-required"),
        fetchImpl: api.fetchImpl,
      }),
    ).resolves.toEqual({ track: targetId, versionCode: "42", unchanged: false });
    const update = api.calls.find((call) => call.method === "PUT");
    expect(update?.url.pathname.endsWith(encodeURIComponent(targetId))).toBe(true);
    expect(update?.body).toEqual({ track: targetId, releases: [release()] });
    expect(api.calls.some((call) => call.url.pathname.endsWith("/bundles"))).toBe(false);
  },
);

test.each([
  { origin: [], destination: [], message: /not a released version/ },
  {
    origin: [{ ...release(), status: "draft" }],
    destination: [],
    message: /not a released version/,
  },
  {
    origin: [release()],
    destination: [release("43")],
    message: /already contains a newer version/,
  },
])(
  "promotion refuses an absent or draft source and a downgrade: %j",
  async ({ origin, destination, message }) => {
    const api = playApi({
      tracks: [
        { track: "alpha", releases: origin },
        { track: "production", releases: destination },
      ],
    });
    await expect(
      publishGooglePlay("promote", {
        env: { ...env, GOOGLE_PLAY_TARGET: "production" },
        fetchImpl: api.fetchImpl,
      }),
    ).rejects.toThrow(message);
    expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
    expect(api.calls.at(-1)?.method).toBe("DELETE");
  },
);

test("a missing configured track reports the available IDs without creating a track", async () => {
  const api = playApi({ tracks: [{ track: "tv:custom-test", releases: [] }] });
  await expect(
    publishGooglePlay("upload", {
      env,
      root,
      fetchImpl: api.fetchImpl,
    }),
  ).rejects.toThrow(/Available tracks: tv:custom-test/);
  expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  expect(api.calls.at(-1)?.method).toBe("DELETE");
});

test("a rejected commit abandons its edit and redacts the access token from the API error", async () => {
  const api = playApi({ commitError: "A review is already in progress. test-token" });
  const error = await publishGooglePlay("upload", {
    env,
    root,
    fetchImpl: api.fetchImpl,
  }).catch((failure: Error) => failure);
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toContain("A review is already in progress.");
  expect(error.message).toContain("[redacted]");
  expect(error.message).not.toContain(env.GOOGLE_PLAY_ACCESS_TOKEN);
  expect(api.calls.at(-1)?.method).toBe("DELETE");
});

test("an unexpected uploaded bundle cannot be assigned to a track", async () => {
  const api = playApi({ uploaded: { versionCode: 43, sha256 } });
  await expect(
    publishGooglePlay("upload", {
      env,
      root,
      fetchImpl: api.fetchImpl,
    }),
  ).rejects.toThrow(/uploaded bundle does not match/);
  expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  expect(api.calls.at(-1)?.method).toBe("DELETE");
});

test.each(["2.2.0", "", "0", "2100000001", "42; production"])(
  "an invalid promotion version code cannot reach the API: %s",
  async (code) => {
    const api = playApi();
    await expect(
      publishGooglePlay("promote", {
        env: { ...env, GOOGLE_PLAY_TARGET: "production", GOOGLE_PLAY_VERSION_CODE: code },
        fetchImpl: api.fetchImpl,
      }),
    ).rejects.toThrow(/positive Play version code/);
    expect(api.fetchImpl).not.toHaveBeenCalled();
  },
);
