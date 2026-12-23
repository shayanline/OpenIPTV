import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Mp4SubtitleFeed, resetMp4SubtitleCache } from "../src/services/mp4SubtitleFeed";
import {
  decodeMp4TextSample,
  fetchMp4TextSamples,
  fetchMp4TextTracks,
  mp4TextSampleAt,
  parseMp4TextTracks,
} from "../src/services/mp4TextTracks";

const u32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const ascii = (value: string): number[] => [...value].map((char) => char.charCodeAt(0));
const box = (type: string, ...payload: number[][]): number[] => {
  const body = payload.flat();
  return [...u32(body.length + 8), ...ascii(type), ...body];
};
const full = (type: string, ...payload: number[][]): number[] => box(type, u32(0), ...payload);
const language = (code: string): number[] => {
  const packed = [...code].reduce((value, char) => (value << 5) | (char.charCodeAt(0) - 0x60), 0);
  return [(packed >> 8) & 255, packed & 255];
};
/** A tx3g sample: a two byte length, then the text. */
const cue = (text: string): number[] => {
  const bytes = [...new TextEncoder().encode(text)];
  return [(bytes.length >> 8) & 255, bytes.length & 255, ...bytes];
};

interface TrakOptions {
  handler?: string;
  format?: string;
  timescale?: number;
  lang?: string;
  /** (count, duration) runs. */
  times: Array<[number, number]>;
  /** (first chunk, samples per chunk) runs. */
  chunks: Array<[number, number]>;
  sizes: number[];
  offsets: number[];
  uniformSize?: number;
  sampleCount?: number;
  wideOffsets?: boolean;
  edits?: Array<[number, number]>;
}

const trak = (options: TrakOptions): number[] => {
  const {
    handler = "sbtl",
    format = "tx3g",
    timescale = 1000,
    lang = "eng",
    times,
    chunks,
    sizes,
    offsets,
    uniformSize = 0,
    sampleCount = sizes.length,
    wideOffsets = false,
    edits,
  } = options;
  return box(
    "trak",
    edits
      ? box(
          "edts",
          full(
            "elst",
            u32(edits.length),
            ...edits.map(([duration, mediaTime]) => [
              ...u32(duration),
              ...u32(mediaTime < 0 ? 0xffffffff : mediaTime),
              ...u32(0x00010000),
            ]),
          ),
        )
      : [],
    box(
      "mdia",
      full("mdhd", u32(0), u32(0), u32(timescale), u32(0), language(lang), [0, 0]),
      full("hdlr", u32(0), ascii(handler), u32(0), u32(0), u32(0), [0]),
      box(
        "minf",
        box(
          "stbl",
          full("stsd", u32(1), box(format, u32(0), u32(1))),
          full("stts", u32(times.length), ...times.map(([count, duration]) => [...u32(count), ...u32(duration)])),
          full("stsc", u32(chunks.length), ...chunks.map(([first, per]) => [...u32(first), ...u32(per), ...u32(1)])),
          full("stsz", u32(uniformSize), u32(sampleCount), ...(uniformSize ? [] : sizes.map(u32))),
          wideOffsets
            ? full("co64", u32(offsets.length), ...offsets.map((offset) => [...u32(0), ...u32(offset)]))
            : full("stco", u32(offsets.length), ...offsets.map(u32)),
        ),
      ),
    ),
  );
};

const moovPayload = (...traks: number[][]): Uint8Array =>
  new Uint8Array([...full("mvhd", u32(0), u32(0), u32(600), u32(0)), ...traks.flat()]);

test("text tracks are listed in file order with times, offsets and languages", () => {
  const video = trak({ handler: "vide", format: "avc1", times: [[1, 40]], chunks: [[1, 1]], sizes: [900], offsets: [48] });
  const english = trak({
    lang: "eng",
    // Three lines and the two byte gaps between them: only the lines are samples worth reading.
    times: [[1, 1000], [1, 2000], [1, 1500], [1, 14000], [1, 2500]],
    chunks: [[1, 2], [2, 3]],
    sizes: [2, 14, 2, 2, 20],
    offsets: [1000, 5000],
  });
  const french = trak({
    lang: "fra",
    timescale: 90000,
    times: [[1, 180000], [1, 270000]],
    chunks: [[1, 1]],
    sizes: [2, 15],
    offsets: [7000, 9000],
    wideOffsets: true,
  });
  const tracks = parseMp4TextTracks(moovPayload(video, english, french));
  expect(tracks.map(({ ordinal, language: code }) => [ordinal, code])).toEqual([[0, "eng"], [1, "fra"]]);
  expect(tracks[0].samples).toEqual([
    { startMs: 1000, endMs: 3000, offset: 1002, size: 14 },
    { startMs: 18500, endMs: 21000, offset: 5004, size: 20 },
  ]);
  expect(tracks[1].samples).toEqual([{ startMs: 2000, endMs: 5000, offset: 9000, size: 15 }]);
});

test("an edit list delays or advances the whole track", () => {
  const base = { times: [[1, 1000]] as Array<[number, number]>, chunks: [[1, 1]] as Array<[number, number]>, sizes: [12], offsets: [100] };
  // An empty edit of 1200/600 s, then the media from its start.
  const delayed = parseMp4TextTracks(moovPayload(trak({ ...base, edits: [[1200, -1], [600, 0]] })));
  expect(delayed[0].samples[0]).toMatchObject({ startMs: 2000, endMs: 3000 });
  // The presentation starts 500 ms into the media.
  const advanced = parseMp4TextTracks(moovPayload(trak({ ...base, edits: [[600, 500]] })));
  expect(advanced[0].samples[0]).toMatchObject({ startMs: -500, endMs: 500 });
});

test("an undetermined language is reported as none, and a malformed header as no tracks", () => {
  const track = trak({ lang: "und", times: [[1, 1000]], chunks: [[1, 1]], sizes: [12], offsets: [100] });
  const moov = moovPayload(track);
  expect(parseMp4TextTracks(moov)[0].language).toBe("");
  // A table that claims more samples than the header holds cannot supply a guessed list.
  const short = trak({ times: [[1, 1000]], chunks: [[1, 1]], sizes: [12], offsets: [] });
  expect(parseMp4TextTracks(moovPayload(short))[0].samples).toEqual([]);
  expect(parseMp4TextTracks(new Uint8Array([0, 0, 0, 0]))).toEqual([]);
});

test("a small uniform size table cannot expand billions of samples", () => {
  const track = trak({
    times: [[0xffffffff, 1000]],
    chunks: [[1, 0xffffffff]],
    sizes: [],
    uniformSize: 6,
    sampleCount: 0xffffffff,
    offsets: [100],
  });
  expect(parseMp4TextTracks(moovPayload(track))[0].samples).toEqual([]);
});

test("sample expansion shares its budget across text tracks", () => {
  const track = trak({
    times: [[60_000, 1000]],
    chunks: [[1, 60_000]],
    sizes: [],
    uniformSize: 6,
    sampleCount: 60_000,
    offsets: [100],
  });
  const tracks = parseMp4TextTracks(moovPayload(track, track));
  expect(tracks[0].samples).toHaveLength(60_000);
  expect(tracks[1].samples).toEqual([]);
});

test("malformed chunk runs and oversized samples leave the track unavailable", () => {
  const base = {
    times: [[2, 1000]] as Array<[number, number]>,
    sizes: [6, 6],
    offsets: [100, 200],
  };
  for (const chunks of [
    [[0, 1]],
    [[1, 0]],
    [[1, 1], [1, 1]],
  ] as Array<Array<[number, number]>>) {
    expect(parseMp4TextTracks(moovPayload(trak({ ...base, chunks })))[0].samples).toEqual([]);
  }
  const oversized = trak({
    ...base,
    chunks: [[1, 1]],
    uniformSize: 512 * 1024 + 1,
  });
  expect(parseMp4TextTracks(moovPayload(oversized))[0].samples).toEqual([]);
});

test("unsupported text formats keep their positions among subtitle tracks", () => {
  const base = {
    times: [[1, 1000]] as Array<[number, number]>,
    chunks: [[1, 1]] as Array<[number, number]>,
    sizes: [6],
    offsets: [100],
  };
  const tracks = parseMp4TextTracks(moovPayload(
    trak({ ...base, format: "stpp", lang: "fra" }),
    trak({ ...base, lang: "eng" }),
  ));
  expect(tracks).toHaveLength(1);
  expect(tracks[0]).toMatchObject({ ordinal: 1, language: "eng" });
});

test("a sample decodes as UTF-8 or marked UTF-16 and ignores trailing style boxes", () => {
  expect(decodeMp4TextSample(new Uint8Array(cue("Ünïcödé — नमस्ते")))).toBe("Ünïcödé — नमस्ते");
  expect(decodeMp4TextSample(new Uint8Array([...cue("One\r\nTwo"), ...box("styl", u32(0))]))).toBe("One\nTwo");
  expect(decodeMp4TextSample(new Uint8Array([0, 6, 0xfe, 0xff, 0, 72, 0, 105]))).toBe("Hi");
  expect(decodeMp4TextSample(new Uint8Array([0, 0]))).toBe("");
  // A length that runs past the sample is clamped rather than read out of bounds.
  expect(decodeMp4TextSample(new Uint8Array([0, 9, 72, 105]))).toBe("Hi");
});

test("the sample at a time is found, and gaps between lines are not a line", () => {
  const samples = [
    { startMs: 1000, endMs: 3000, offset: 0, size: 5 },
    { startMs: 4500, endMs: 6000, offset: 0, size: 5 },
  ];
  expect([0, 1000, 2999, 3000, 5000, 6000].map((time) => mp4TextSampleAt(samples, time))).toEqual([
    -1, 0, 0, -1, 1, -1,
  ]);
});

/** A server holding `file` that honours Range, recording every range asked of it. */
const serve = (file: Uint8Array, honourRange = true) => {
  const ranges: Array<[number, number]> = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const header = new Headers(init?.headers).get("Range") ?? "";
    const match = /bytes=(\d+)-(\d+)/.exec(header);
    if (!match || !honourRange) return new Response(file, { status: 200 });
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), file.length - 1);
    ranges.push([start, end]);
    return new Response(file.slice(start, end + 1), { status: 206 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return ranges;
};

const fileWith = (moovFirst: boolean): { file: Uint8Array; lines: string[] } => {
  const lines = ["Hello there.", "Second line"];
  const ftyp = box("ftyp", ascii("isom"), u32(0));
  const media = new Array<number>(200_000).fill(7);
  const build = (mediaStart: number): number[] => {
    const first = mediaStart + 8;
    const second = first + 100_000;
    return box(
      "moov",
      full("mvhd", u32(0), u32(0), u32(600), u32(0)),
      trak({
        times: [[1, 1000], [1, 2000], [1, 1500], [1, 1500]],
        chunks: [[1, 2], [2, 2]],
        sizes: [2, cue(lines[0]).length, 2, cue(lines[1]).length],
        offsets: [first - 2, second - 2],
      }),
    );
  };
  const moovLength = build(0).length;
  const mediaStart = ftyp.length + (moovFirst ? moovLength : 0);
  const moov = build(mediaStart);
  const mdat = box("mdat", media);
  // Each line sits where the sample tables say, after its two byte gap sample.
  cue(lines[0]).forEach((byte, index) => {
    mdat[8 + index] = byte;
  });
  cue(lines[1]).forEach((byte, index) => {
    mdat[8 + 100_000 + index] = byte;
  });
  const body = moovFirst ? [...ftyp, ...moov, ...mdat] : [...ftyp, ...mdat, ...moov];
  return { file: new Uint8Array(body), lines };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetMp4SubtitleCache();
});

test.each([[true], [false]])("the header is found by ranged reads (header first: %s)", async (moovFirst) => {
  const { file, lines } = fileWith(moovFirst);
  const ranges = serve(file);
  const tracks = await fetchMp4TextTracks("http://provider.test/a.mp4", new AbortController().signal);
  expect(tracks).toHaveLength(1);
  expect(tracks[0].samples.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [1000, 3000],
    [4500, 6000],
  ]);
  // The media data itself is never requested: only the probe and, at the end of the file, the header.
  expect(ranges.length).toBeLessThanOrEqual(2);
  expect(ranges.reduce((total, [start, end]) => total + end - start + 1, 0)).toBeLessThan(140_000);

  const texts = await fetchMp4TextSamples("http://provider.test/a.mp4", tracks[0].samples, new AbortController().signal);
  expect(tracks[0].samples.map((sample) => texts.get(sample))).toEqual(lines);
});

test("a server that ignores Range is not asked to send the film", async () => {
  const { file } = fileWith(false);
  serve(file, false);
  expect(await fetchMp4TextTracks("http://provider.test/a.mp4", new AbortController().signal)).toEqual([]);
  expect(fetch).toHaveBeenCalledOnce();
});

test.each([200, 403])("a rejected HTTP %s probe cancels its body and request", async (status) => {
  const cancel = vi.fn();
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    signal = init?.signal;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64));
      },
      cancel,
    }), { status });
  }));

  expect(await fetchMp4TextTracks("http://provider.test/a.mp4", new AbortController().signal)).toEqual([]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  expect(signal?.aborted).toBe(true);
});

test("a server ignoring a sample range has its response cancelled", async () => {
  const cancel = vi.fn();
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    signal = init?.signal;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64));
      },
      cancel,
    }), { status: 200 });
  }));
  const texts = await fetchMp4TextSamples(
    "http://provider.test/a.mp4",
    [{ startMs: 0, endMs: 1000, offset: 100, size: 6 }],
    new AbortController().signal,
  );
  expect(texts.size).toBe(0);
  expect(cancel).toHaveBeenCalledOnce();
  expect(signal?.aborted).toBe(true);
});

test("oversized or unsafe sample ranges never reach the network", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const texts = await fetchMp4TextSamples(
    "http://provider.test/a.mp4",
    [
      { startMs: 0, endMs: 1000, offset: 100, size: 512 * 1024 + 1 },
      { startMs: 0, endMs: 1000, offset: Number.MAX_SAFE_INTEGER, size: 6 },
    ],
    new AbortController().signal,
  );
  expect(texts.size).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});

test("neighbouring lines share one ranged read and distant lines do not", async () => {
  const file = new Uint8Array(300_000);
  const near = [
    { startMs: 0, endMs: 1, offset: 1000, size: 6 },
    { startMs: 2, endMs: 3, offset: 1200, size: 6 },
  ];
  const far = { startMs: 4, endMs: 5, offset: 250_000, size: 6 };
  for (const sample of [...near, far]) file.set(cue("Line"), sample.offset);
  const ranges = serve(file);
  const texts = await fetchMp4TextSamples("http://provider.test/a.mp4", [...near, far], new AbortController().signal);
  expect(ranges).toEqual([
    [1000, 1205],
    [250_000, 250_005],
  ]);
  expect([...texts.values()]).toEqual(["Line", "Line", "Line"]);
});

beforeEach(() => {
  resetMp4SubtitleCache();
});

test("the feed follows the player's clock through playback, a gap and a seek", async () => {
  const { file, lines } = fileWith(true);
  serve(file);
  vi.useFakeTimers();
  let now: number | null = 0;
  const emitted: Array<[string, number]> = [];
  const feed = new Mp4SubtitleFeed(
    "http://provider.test/feed.mp4",
    0,
    () => now,
    (text, durationMs) => emitted.push([text, durationMs]),
  );
  feed.start();
  await vi.advanceTimersByTimeAsync(600);
  expect(emitted).toEqual([]);
  expect(feed.active).toBe(false);

  now = 1200;
  await vi.advanceTimersByTimeAsync(300);
  expect(emitted).toEqual([[lines[0], 0]]);
  expect(feed.active).toBe(true);

  // Between lines the previous one is cleared once, not on every tick.
  now = 3500;
  await vi.advanceTimersByTimeAsync(800);
  expect(emitted.slice(1)).toEqual([["", 0]]);

  // A seek lands in the second line, then back into the first.
  now = 5000;
  await vi.advanceTimersByTimeAsync(300);
  now = 2000;
  await vi.advanceTimersByTimeAsync(300);
  expect(emitted.slice(2)).toEqual([
    [lines[1], 0],
    [lines[0], 0],
  ]);

  feed.stop();
  expect(feed.active).toBe(false);
  expect(emitted[emitted.length - 1]).toEqual(["", 0]);
  now = 5000;
  await vi.advanceTimersByTimeAsync(1000);
  expect(emitted).toHaveLength(5);
});

test("a cue expires on playback time rather than time spent paused or buffering", async () => {
  const { file, lines } = fileWith(true);
  serve(file);
  vi.useFakeTimers();
  let now: number | null = 1200;
  const emitted: Array<[string, number]> = [];
  const feed = new Mp4SubtitleFeed(
    "http://provider.test/paused.mp4",
    0,
    () => now,
    (text, durationMs) => emitted.push([text, durationMs]),
  );
  feed.start();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(emitted).toEqual([[lines[0], 0]]);
  expect(feed.active).toBe(true);

  now = null;
  await vi.advanceTimersByTimeAsync(10_000);
  now = 2000;
  await vi.advanceTimersByTimeAsync(1000);
  expect(emitted).toEqual([[lines[0], 0]]);

  now = 3000;
  await vi.advanceTimersByTimeAsync(300);
  expect(emitted).toEqual([[lines[0], 0], ["", 0]]);
  feed.stop();
});

test.each([false, true])("failed reads release output (seek to an uncached cue: %s)", async (seek) => {
  const { file, lines } = fileWith(true);
  serve(file);
  const serveRange = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const start = Number(/bytes=(\d+)-/.exec(new Headers(init?.headers).get("Range") ?? "")?.[1]);
    return start >= 100_000
      ? new Response("", { status: 503 })
      : serveRange(url, init);
  });
  vi.useFakeTimers();
  let now = 1200;
  const emitted: Array<[string, number]> = [];
  const feed = new Mp4SubtitleFeed(
    "http://provider.test/failing.mp4",
    0,
    () => now,
    (text, durationMs) => emitted.push([text, durationMs]),
  );
  feed.start();
  await vi.advanceTimersByTimeAsync(200);
  expect(feed.active).toBe(true);
  expect(emitted).toEqual([[lines[0], 0]]);

  if (seek) {
    now = 5000;
    await vi.advanceTimersByTimeAsync(100);
    expect(feed.active).toBe(true);
    expect(emitted).toEqual([[lines[0], 0], ["", 0]]);
  }
  await vi.advanceTimersByTimeAsync(1000);
  expect(feed.active).toBe(false);
  expect(emitted).toEqual([[lines[0], 0], ["", 0]]);
  const requests = vi.mocked(fetch).mock.calls.length;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetch).toHaveBeenCalledTimes(requests);
});

test("a file without the selected track, or a player with no clock, leaves output inactive", async () => {
  const { file } = fileWith(true);
  serve(file);
  vi.useFakeTimers();
  const emitted: string[] = [];
  const missing = new Mp4SubtitleFeed("http://provider.test/none.mp4", 3, () => 1200, (text) => emitted.push(text));
  missing.start();
  await vi.advanceTimersByTimeAsync(600);
  expect(emitted).toEqual([]);
  expect(missing.active).toBe(false);
  missing.stop();

  resetMp4SubtitleCache();
  const silent = new Mp4SubtitleFeed("http://provider.test/silent.mp4", 0, () => null, (text) => emitted.push(text));
  silent.start();
  await vi.advanceTimersByTimeAsync(1000);
  expect(emitted).toEqual([]);
  expect(silent.active).toBe(false);
  silent.stop();
});
