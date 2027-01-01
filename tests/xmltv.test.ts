import { gzipSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vitest";
import { readXmltvIndex } from "../src/services/xmltv";
import type { XmltvChannel } from "../src/types";

// UTF-8 XMLTV compressed with xz -9 (CRC64), with a comment spanning output buffers.
const xzGuide = Uint8Array.from(
  atob(
    "/Td6WFoAAATm1rRGAgAhARwAAAAQz1jM4hFwAWRdAB4Py4cR2M5mkQ+DHsr9ezPUf+m32igxdiVmIE0qCW1q9ylwODDnzB1WDdLXkic8Gld2Bf6RX9F21JqBzTIzvZ+Ao+AqlPfNvxHa+hHh+O8pRGCf0qxq/ts/G/J2HDpJxDhofCkz/KI36+dATbldyd95jQmVnHnfyemNBnLfqf/XJPDCIcFw83OX2tDAsslnlncUGcYIiGmzyIHtuZ5nvnfUskSzssGalC2UQ98MPT4dXayHdwD1TKSZ7olDDw1y0/y43K0M9t9veR/e/9CmUV/FMK1V+3ZlFCeDKE2kapHLx4faa4XEyKXRKAq+gjDBLJS/TjvQHqd4KFafVxjqXfiLoV0fkgdsTPqEgO2XZvpX+T/z/Dbfh2NFOymInCMVi2YfansB8TkpgjWYatjCRB2et/ZH2m7eRkIWKTCXhlJjwdY76PMcY8mU1z55KzTCw2ZpSO+Xg/efNMqCBZ87Ux2UAS4aAD0UXAJs5BDsAAGAA/GiCAARyLq2scRn+wIAAAAABFla",
  ),
  (byte) => byte.charCodeAt(0),
);

const address = "https://provider.example/guide?format=unknown";
const fallback = "https://provider.example/fallback";
const now = Date.parse("2026-10-02T12:00:00Z") / 1000;
const plainGuide = `<tv>
  <programme channel="News" start="20261002120000" stop="20261002130000">
    <title>Headlines</title>
  </programme>
</tv>`;
const channel = (
  id: string,
  names: string[] = [],
  shiftSeconds = 0,
  key = id,
): XmltvChannel => ({ id, key, names, shiftSeconds });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("reads a streamed XZ guide by its bytes, matching exact IDs and time offsets", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(xzGuide.subarray(0, 1));
          controller.enqueue(xzGuide.subarray(1, 126));
          controller.enqueue(xzGuide.subarray(126));
          controller.close();
        },
      });
      return new Response(body, { headers: { "Content-Type": "application/octet-stream" } });
    }),
  );

  const { index } = await readXmltvIndex({
    urls: [address],
    channels: [channel("News & Sport")],
    now,
    feedTimeoutMs: 20_000,
  });

  expect([...index.keys()]).toEqual(["News & Sport"]);
  const items = index.get("News & Sport");
  expect(items?.map(({ title }) => title)).toEqual(["Notícias & Desporto", "Next on air"]);
  expect(items?.[0]).toMatchObject({
    description: "Live <updates>",
    startTimestamp: now - 1800,
    stopTimestamp: now + 1800,
    archived: false,
  });
});

test("an invalid XZ feed does not discard a usable feed from the same playlist", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      url === address
        ? new Response(xzGuide.slice(0, -8))
        : new Response(plainGuide),
    ),
  );
  const request = {
    urls: [address, fallback],
    channels: [channel("News")],
    now,
    feedTimeoutMs: 20_000,
  };
  const result = await readXmltvIndex(request);
  expect(result.index.get("News")?.[0].title).toBe("Headlines");
  expect(result.failedFeeds).toBe(true);
  await expect(readXmltvIndex({ ...request, urls: [address] })).rejects.toThrow();
});

test("a stalled feed body times out without blocking the next advertised feed", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init: RequestInit) =>
      url === address
        ? new Response(
            new ReadableStream<Uint8Array>({
              start(stream) {
                init.signal?.addEventListener("abort", () => stream.error(new Error("Aborted")));
              },
            }),
          )
        : new Response(plainGuide),
    ),
  );
  const pending = readXmltvIndex({
    urls: [address, fallback],
    channels: [channel("News")],
    now,
    feedTimeoutMs: 50,
  });
  await vi.advanceTimersByTimeAsync(50);
  expect((await pending).index.get("News")?.[0].title).toBe("Headlines");
});

test("streams gzip by its signature even when its header spans network chunks", async () => {
  const compressed = gzipSync(plainGuide);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(compressed.subarray(0, 1));
            stream.enqueue(compressed.subarray(1, 9));
            stream.enqueue(compressed.subarray(9));
            stream.close();
          },
        }),
      ),
    ),
  );
  const result = await readXmltvIndex({
    urls: [address],
    channels: [channel("News")],
    now,
    feedTimeoutMs: 20_000,
  });
  expect(result.index.get("News")?.[0].title).toBe("Headlines");
  expect(result.failedFeeds).toBe(false);
});

test.each(["truncated", "corrupted"])(
  "rejects a %s gzip feed without losing fallback data",
  async (kind) => {
    let compressed = gzipSync(plainGuide);
    if (kind === "truncated") compressed = compressed.subarray(0, -8);
    else compressed[compressed.length - 8] ^= 0xff;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => new Response(url === address ? compressed : plainGuide)),
    );
    const request = {
      urls: [address, fallback],
      channels: [channel("News")],
      now,
      feedTimeoutMs: 20_000,
    };
    const result = await readXmltvIndex(request);
    expect(result.index.get("News")?.[0].title).toBe("Headlines");
    expect(result.failedFeeds).toBe(true);
    await expect(readXmltvIndex({ ...request, urls: [address] })).rejects.toThrow();
  },
);

test("matches exact IDs before guide names and display names, including underscore aliases", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(`<tv>
  <channel id="named"><display-name>News Channel</display-name></channel>
  <channel id="exact"><display-name>Another name</display-name></channel>
  <programme channel="named" start="20261002120000" stop="20261002130000"><title>Named match</title></programme>
  <programme channel="exact" start="20261002120000" stop="20261002130000"><title>Exact match</title></programme>
</tv>`),
    ),
  );
  const result = await readXmltvIndex({
    urls: [address],
    channels: [
      channel("exact", ["News_Channel"]),
      channel("", ["News_Channel"], 0, "guide-name"),
      channel("missing", ["Unknown name", "News Channel"], 0, "display-name"),
    ],
    now,
    feedTimeoutMs: 20_000,
  });
  expect(result.index.get("exact")?.[0].title).toBe("Exact match");
  expect(result.index.get("guide-name")?.[0].title).toBe("Named match");
  expect(result.index.get("display-name")?.[0].title).toBe("Named match");
});

test("an exact ID in a later feed takes precedence over an earlier name fallback", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      new Response(`<tv>
  <channel id="${url === address ? "named" : "News"}"><display-name>News Channel</display-name></channel>
  <programme channel="${url === address ? "named" : "News"}" start="20261002120000" stop="20261002130000"><title>${url === address ? "Named" : "Exact"}</title></programme>
</tv>`),
    ),
  );
  const result = await readXmltvIndex({
    urls: [address, fallback],
    channels: [channel("News", ["News Channel"])],
    now,
    feedTimeoutMs: 20_000,
  });
  expect(result.index.get("News")?.[0].title).toBe("Exact");
});

test("applies channel shifts before filtering current and upcoming programmes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(`<tv>
  <programme channel="News" start="20261002080000" stop="20261002090000"><title>Earlier broadcast</title></programme>
  <programme channel="News" start="20261002160000" stop="20261002170000"><title>Later broadcast</title></programme>
</tv>`),
    ),
  );
  const result = await readXmltvIndex({
    urls: [address],
    channels: [
      channel("News", [], 4 * 3600, "east"),
      channel("News", [], -4 * 3600, "west"),
    ],
    now,
    feedTimeoutMs: 20_000,
  });
  expect(result.index.get("east")?.[0]).toMatchObject({
    title: "Earlier broadcast",
    startTimestamp: now,
    stopTimestamp: now + 3600,
  });
  expect(result.index.get("west")?.[0]).toMatchObject({
    title: "Later broadcast",
    startTimestamp: now,
    stopTimestamp: now + 3600,
  });
});

test("the shared index stays bounded while prioritising the requested channel", async () => {
  const ids = Array.from({ length: 1025 }, (_, index) => `channel-${index}`);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(`<tv>${ids
        .map(
          (id) =>
            `<programme channel="${id}" start="20261002120000" stop="20261002130000"><title>${id}</title></programme>`,
        )
        .join("")}</tv>`),
    ),
  );
  const result = await readXmltvIndex({
    urls: [address],
    channels: ids.map((id) => channel(id)),
    preferredKeys: [ids[1024]],
    now,
    feedTimeoutMs: 20_000,
  });
  expect(result.index.size).toBe(1024);
  expect(result.index.get(ids[1024])?.[0].title).toBe(ids[1024]);
  expect(result.omitted.has(ids[0])).toBe(true);
});
