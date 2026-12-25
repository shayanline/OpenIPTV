import { describe, expect, test } from "vitest";
import { archiveUrls, channelArchive } from "../src/services/archive";
import { parseM3U } from "../src/services/m3u";

const START = 1766600000;
const STOP = START + 3600;
const NOW = START + 7200;
const urls = (live: string, archive: Parameters<typeof archiveUrls>[1]) =>
  archiveUrls(live, archive, START, STOP, NOW);
const flussonic = { mode: "flussonic", days: 5 } as const;

const LIVE = "http://tv.example/one/index.m3u8?token=t";

describe("which recordings a playlist announces", () => {
  test.each([
    [{ catchup: "flussonic", "catchup-days": "7" }, {}, LIVE, { mode: "flussonic", days: 7 }],
    [{ catchup: "fs" }, {}, LIVE, { mode: "flussonic", days: 5 }],
    [
      { "catchup-type": "Flussonic-TS" },
      { "catchup-days": "3" },
      LIVE,
      { mode: "flussonic", days: 3 },
    ],
    [{}, { catchup: "flussonic", "catchup-days": "4" }, LIVE, { mode: "flussonic", days: 4 }],
    [{ "tvg-rec": "3" }, {}, LIVE, { mode: "flussonic", days: 3, guessed: true }],
    [{}, { "catchup-days": "4" }, LIVE, { mode: "flussonic", days: 4, guessed: true }],
    // Its addresses follow from the live one, so a pattern beside it says nothing.
    [
      { catchup: "fs", "catchup-source": "?utc={utc}" },
      {},
      LIVE,
      { mode: "flussonic", days: 5 },
    ],
    [
      {},
      { catchup: "fs", "catchup-source": "?utc={utc}" },
      LIVE,
      { mode: "flussonic", days: 5 },
    ],
    [
      { timeshift: "3" },
      {},
      "http://tv.example/one/mpegts",
      { mode: "flussonic", days: 3, guessed: true },
    ],
    [{ "tvg-rec": "3" }, {}, "http://tv.example/play/77", { mode: "shift", days: 3 }],
    [{ catchup: "shift", timeshift: "2" }, {}, LIVE, { mode: "shift", days: 2 }],
    [
      { catchup: "flussonic", "catchup-days": "900" },
      {},
      LIVE,
      { mode: "flussonic", days: 30 },
    ],
  ])("%j with header %j", (entry, header, url, expected) => {
    expect(channelArchive(entry as never, header as never, url)).toEqual(expected);
  });

  test.each([
    [{}, {}],
    [{ "tvg-rec": "0" }, {}],
    [{ "tvg-rec": "0" }, { "catchup-days": "5" }],
    [{ "tvg-rec": "0" }, { catchup: "flussonic", "catchup-days": "5" }],
    [{ catchup: "none" }, { "catchup-days": "5" }],
    [{ catchup: "constructor" }, {}],
    [{ catchup: "default" }, {}],
    [{ catchup: "flussonic", "catchup-days": "soon" }, {}],
  ])("offers nothing for %j with header %j", (entry, header) => {
    expect(channelArchive(entry as never, header as never, LIVE)).toBeUndefined();
  });
});

describe("a pattern and the mode it belongs to", () => {
  const own = "http://dvr.example/77/{utc}.m3u8";
  test.each([
    [{ "catchup-days": "7", "catchup-source": own }, {}, { mode: "default", template: own }],
    [{ "tvg-rec": "7", "catchup-source": "?u={utc}" }, {}, { mode: "append" }],
    [{ catchup: "append" }, { catchup: "append", "catchup-source": "?h" }, { template: "?h" }],
  ])("%j under %j", (entry, header, expected) => {
    expect(
      channelArchive(entry as Record<string, string>, header as Record<string, string>, LIVE),
    ).toMatchObject(expected);
  });

  test("a header's pattern without a mode is for the entries that need one", () => {
    const header = { "catchup-source": "?utc={utc}" };
    expect(channelArchive({ catchup: "append" }, header, LIVE)).toEqual({
      mode: "append",
      days: 5,
      template: "?utc={utc}",
    });
    expect(channelArchive({ catchup: "flussonic" }, header, LIVE)).toEqual({
      mode: "flussonic",
      days: 5,
    });
  });

  test("a header's pattern is not put on an entry that names another mode", () => {
    expect(
      channelArchive(
        { catchup: "flussonic" },
        { catchup: "append", "catchup-source": "?h" },
        LIVE,
      ),
    ).toEqual({ mode: "flussonic", days: 5 });
  });
});

describe("where a recording plays from", () => {
  test.each([
    [
      "http://tv.example/one/index.m3u8?token=t",
      "one/index-1766600000-3600.m3u8?token=t",
      "one/timeshift_abs-1766600000.m3u8?token=t",
    ],
    [
      "http://tv.example/one/video.m3u8",
      "one/video-1766600000-3600.m3u8",
      "one/timeshift_abs-1766600000.m3u8",
    ],
    [
      "http://tv.example/a/b/mono.m3u8?t=1",
      "a/b/mono-1766600000-3600.m3u8?t=1",
      "a/b/timeshift_abs-1766600000.m3u8?t=1",
    ],
    [
      "http://tv.example/one/mpegts?token=t",
      "one/index-1766600000-3600.m3u8?token=t",
      "one/timeshift_abs-1766600000.ts?token=t",
    ],
  ])("Flussonic: %s", (live, url, fallbackUrl) => {
    expect(urls(live, flussonic)).toEqual({
      url: `http://tv.example/${url}`,
      fallbackUrl: `http://tv.example/${fallbackUrl}`,
    });
  });

  test("a slash in the token stays in the token, and fMP4 stays fMP4", () => {
    expect(urls("http://tv.example/one/index.fmp4.m3u8?token=a/b==&x=1", flussonic)).toEqual({
      url: "http://tv.example/one/index-1766600000-3600.fmp4.m3u8?token=a/b==&x=1",
      fallbackUrl: "http://tv.example/one/timeshift_abs-1766600000.fmp4.m3u8?token=a/b==&x=1",
    });
  });

  test("where the mode was only guessed, the usual form is what is tried next", () => {
    expect(
      urls("http://tv.example/one/index.m3u8?t=1", { ...flussonic, guessed: true }),
    ).toEqual({
      url: "http://tv.example/one/index-1766600000-3600.m3u8?t=1",
      fallbackUrl: "http://tv.example/one/index.m3u8?t=1&utc=1766600000&lutc=1766607200",
    });
  });

  test("an address that names no stream has no recording", () => {
    expect(urls("http://tv.example/index.m3u8", flussonic)).toBeNull();
  });

  test("the playlist's own pattern is filled in", () => {
    const template =
      "http://dvr.example/one/video-{utc}-{duration}.m3u8?a=${end}&b={duration:60}&c={lutc}";
    expect(urls("http://tv.example/one", { mode: "default", days: 5, template })?.url).toBe(
      "http://dvr.example/one/video-1766600000-3600.m3u8?a=1766603600&b=60&c=1766607200",
    );
    expect(
      urls("http://tv.example/one?t=1", {
        mode: "append",
        days: 5,
        template: "&start=${start}",
      })?.url,
    ).toBe("http://tv.example/one?t=1&start=1766600000");
    expect(
      urls("http://tv.example/one", { mode: "default", days: 5, template: "?x" }),
    ).toBeNull();
  });

  test.each([
    ["http://tv.example/one.m3u8?token=t", "?utc={utc}", "?token=t&utc=1766600000"],
    ["http://tv.example/one.m3u8", "&utc={utc}", "?utc=1766600000"],
    ["http://tv.example/one.m3u8?token=t", "&utc={utc}", "?token=t&utc=1766600000"],
    ["http://tv.example/one.m3u8", "?utc={utc}", "?utc=1766600000"],
  ])("%s with %s added keeps one query", (live, template, query) => {
    expect(urls(live, { mode: "append", days: 5, template })).toEqual({
      url: `http://tv.example/one.m3u8${query}`,
    });
  });

  test("a pattern with a placeholder nobody knows here offers nothing", () => {
    for (const template of ["?playseek=${(b)yyyyMMddHHmmss}", "?id={catchup-id}", "?x={odd}"]) {
      expect(urls("http://tv.example/one", { mode: "append", days: 5, template })).toBeNull();
    }
  });

  test("shift adds to the query the address has, or starts one", () => {
    const shift = { mode: "shift", days: 5 } as const;
    expect(urls("http://tv.example/1?t=1", shift)?.url).toBe(
      "http://tv.example/1?t=1&utc=1766600000&lutc=1766607200",
    );
    expect(urls("http://tv.example/1", shift)?.url).toBe(
      "http://tv.example/1?utc=1766600000&lutc=1766607200",
    );
  });
});

describe("the playlist's guide", () => {
  test("every channel learns the header's guide and its own recordings", () => {
    const [one, two] = parseM3U(
      [
        '\uFEFF#EXTM3U url-tvg="http://a.example/g.xml.gz, http://b.example/g.xml" x-tvg-url="http://a.example/g.xml.gz" tvg-shift="1"',
        '#EXTINF:-1 tvg-id="One" tvg-name="The One" catchup="flussonic" catchup-days="3",One HD',
        "http://tv.example/one/index.m3u8",
        '#EXTINF:-1 tvg-shift="-1.5",Two',
        "http://tv.example/two/index.m3u8",
      ].join("\n"),
    );
    expect(one.epg).toEqual({
      guideUrls: ["http://a.example/g.xml.gz", "http://b.example/g.xml"],
      tvgId: "One",
      names: ["The One", "One HD"],
      shiftSeconds: 3600,
      archive: { mode: "flussonic", days: 3 },
    });
    expect(two.epg?.shiftSeconds).toBe(-5400);
    expect(two.epg?.archive).toBeUndefined();
    expect(two.epg?.guideUrls).toBe(one.epg?.guideUrls);
  });

  test("a header without quotes, and an address with commas of its own", () => {
    const guide = (header: string, entry = "") =>
      parseM3U(
        `#EXTM3U ${header}\n#EXTINF:-1 ${entry},One\nhttp://tv.example/one/index.m3u8`,
      )[0];
    expect(guide("url-tvg=http://e.example/x.xml", "tvg-rec=3").epg).toMatchObject({
      guideUrls: ["http://e.example/x.xml"],
      archive: { days: 3 },
    });
    expect(guide('url-tvg="http://e.example/x?ids=1,2"').epg?.guideUrls).toEqual([
      "http://e.example/x?ids=1,2",
    ]);
    // Ids are what favourites key on, so reading more of them must not rename a channel.
    expect(guide("url-tvg=http://e.example/x.xml", "tvg-id=abc").id).toBe(
      "url:http://tv.example/one/index.m3u8",
    );
  });

  test("a playlist without a guide is left as it was", () => {
    const [one] = parseM3U(
      '#EXTM3U\n#EXTINF:-1 catchup="flussonic",One\nhttp://tv.example/one/index.m3u8',
    );
    expect(one).not.toHaveProperty("epg");
  });
});
