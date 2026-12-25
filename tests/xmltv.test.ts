import { afterEach, expect, test, vi } from "vitest";
import { readXmltvIndex } from "../src/services/xmltv";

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

  const index = await readXmltvIndex({
    urls: [address],
    channelIds: ["News & Sport"],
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
  const request = { urls: [address, fallback], channelIds: ["News"], now, feedTimeoutMs: 20_000 };
  expect((await readXmltvIndex(request)).get("News")?.[0].title).toBe("Headlines");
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
    channelIds: ["News"],
    now,
    feedTimeoutMs: 50,
  });
  await vi.advanceTimersByTimeAsync(50);
  expect((await pending).get("News")?.[0].title).toBe("Headlines");
});
