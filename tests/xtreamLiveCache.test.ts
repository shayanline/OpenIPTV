import { afterEach, describe, expect, test, vi } from "vitest";
import type { XtreamSource } from "../src/services/playlistUrl";
import { authenticateXtream, loadXtreamLive } from "../src/services/xtream";
import { decodeXtreamLiveCache, encodeXtreamLiveCache } from "../src/services/xtreamLiveCache";
import type { Channel } from "../src/types";

const source: XtreamSource = {
  kind: "xtream",
  server: "http://api.example:8080/portal",
  username: "viewer name",
  password: "p&ss/word",
  output: "m3u8",
};

const response = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });

const loadLive = async (streams: unknown[], advertised = true) => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const action = new URL(String(input)).searchParams.get("action");
    if (action === "get_live_streams") return response(streams);
    return response({
      user_info: { auth: 1, status: "Active" },
      ...(advertised
        ? { server_info: { url: "media.example", server_protocol: "http", port: "8081" } }
        : {}),
    });
  });
  const session = await authenticateXtream(source);
  return { session, channels: await loadXtreamLive(session, "playlist-1") };
};

const large = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    num: index + 1,
    name: `Channel ${index + 1}`,
    stream_id: index + 1,
    stream_icon: `http://logos.example/channels/${index + 1}.png`,
    category_id: String((index % 300) + 1),
  }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("compact Live launch cache", () => {
  test("a round trip rebuilds channels identical to the provider load", async () => {
    const { session, channels } = await loadLive([
      { stream_id: 1, num: 7, name: "News", stream_icon: "/logo.png", category_id: "4" },
      {
        stream_id: "2",
        name: "Direct",
        category_id: "5",
        tv_archive_duration: "3",
        direct_source: "https://direct.example/stream.m3u8",
      },
      { stream_id: 3, name: "Unnumbered", category_id: "" },
    ]);
    expect(session.fallbackStreamOrigin).toBeTruthy();

    const blob = await encodeXtreamLiveCache(channels, session.fallbackStreamOrigin);
    const restored = await decodeXtreamLiveCache(blob, source, "playlist-1");

    expect(restored).toEqual(channels);
  });

  test("an account without an advertised server rebuilds channels without a fallback", async () => {
    const { session, channels } = await loadLive([{ stream_id: 1, name: "News" }], false);
    expect(session.fallbackStreamOrigin).toBeUndefined();

    const restored = await decodeXtreamLiveCache(
      await encodeXtreamLiveCache(channels),
      source,
      "playlist-1",
    );

    expect(restored).toEqual(channels);
    expect(restored?.[0].fallbackUrl).toBeUndefined();
  });

  test("the cached entry stores no credentials and fits forty thousand channels in the catalogue budget", async () => {
    const { session, channels } = await loadLive(large(40_000));

    const blob = await encodeXtreamLiveCache(channels, session.fallbackStreamOrigin);
    const text = await blob.text();

    expect(blob.size).toBeLessThan(12 * 1024 * 1024);
    expect(blob.size * 3).toBeLessThan(JSON.stringify(channels).length);
    for (const secret of ["viewer%20name", "p%26ss%2Fword", "viewer name", "p&ss/word"]) {
      expect(text).not.toContain(secret);
    }
    const restored = await decodeXtreamLiveCache(blob, source, "playlist-1");
    expect(restored).toHaveLength(40_000);
    expect(restored?.[39_999]).toEqual(channels[39_999]);
  }, 30_000);

  test("a legacy string entry still loads with upgraded addresses", async () => {
    const legacy: Channel[] = [
      {
        id: "xtream:playlist-1:live:9",
        name: "Old",
        logo: "",
        group: "live:1",
        url: "http://old.example/live/viewer/old/9.ts",
        quality: "",
        number: 3,
        xtream: {
          playlistId: "playlist-1",
          streamId: "9",
          categoryKey: "live:1",
          archiveDays: 0,
          directSource: "",
        },
      },
    ];

    const restored = await decodeXtreamLiveCache(JSON.stringify(legacy), source, "playlist-1");

    expect(restored).toEqual([
      {
        ...legacy[0],
        url: "http://api.example:8080/portal/live/viewer%20name/p%26ss%2Fword/9.m3u8",
        fallbackUrl: "http://old.example/live/viewer/old/9.ts",
      },
    ]);
  });

  test.each([
    ["an unknown format", '{"format":3}\n["1","A","","1",1,0,""]\n'],
    ["a missing header", '["1","A","","1",1,0,""]\n'],
    ["a malformed record", '{"format":2}\n["1","A",\n'],
    ["a record of the wrong shape", '{"format":2}\n["1","A","","1",0,0,""]\n'],
    ["an empty stream id", '{"format":2}\n["","A","","1",1,0,""]\n'],
  ])("%s makes the entry unusable rather than partially loaded", async (_label, text) => {
    await expect(decodeXtreamLiveCache(new Blob([text]), source, "playlist-1")).resolves.toBeNull();
  });

  test.each([null, "not json", '{"not":"an array"}'])(
    "an unusable legacy entry answers null: %s",
    async (value) => {
      await expect(decodeXtreamLiveCache(value, source, "playlist-1")).resolves.toBeNull();
    },
  );

  test("a cancelled decode publishes nothing", async () => {
    const { session, channels } = await loadLive(large(20_000));
    const blob = await encodeXtreamLiveCache(channels, session.fallbackStreamOrigin);

    await expect(
      decodeXtreamLiveCache(blob, source, "playlist-1", () => true),
    ).resolves.toBeNull();
  }, 30_000);
});
