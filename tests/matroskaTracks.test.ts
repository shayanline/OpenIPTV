import { afterEach, expect, test, vi } from "vitest";
import {
  fetchMatroskaTracks,
  parseMatroskaTracks,
  supplementMatroskaTracks,
} from "../src/services/matroskaTracks";
import { normalizeAvPlayTracks, type AVPlayStreamInfo } from "../src/services/playbackTracks";

const element = (id: number[], payload: number[]): number[] => {
  const length = payload.length;
  const size = length < 127 ? [128 | length] : [64 | (length >> 8), length & 255];
  return [...id, ...size, ...payload];
};
const string = (value: string): number[] => [...new TextEncoder().encode(value)];
const entry = (
  number: number,
  type: number,
  name = "",
  language = "",
  extra: number[] = [],
) => element([0xae], [
  ...element([0xd7], [number]),
  ...element([0x83], [type]),
  ...element([0x53, 0x6e], string(name)),
  ...element([0x22, 0xb5, 0x9c], string(language)),
  ...extra,
]);
const header = (tracks: number[]): Uint8Array => new Uint8Array([
  ...element([0x1a, 0x45, 0xdf, 0xa3], []),
  0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ...element([0x11, 0x4d, 0x9b, 0x74], []),
  ...element([0x16, 0x54, 0xae, 0x6b], tracks),
]);
const fixture = () => header([
  ...entry(1, 1),
  ...entry(2, 2, "Original", "eng"),
  ...entry(3, 17, "Forced", "fre"),
  ...entry(4, 17, "French", "fre", element([0x55, 0xab], [1])),
]);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("complete Matroska track metadata supplies names and languages omitted by AVPlay", () => {
  const tracks = parseMatroskaTracks(fixture());
  expect(tracks.map(({ number, type, name, language }) => ({ number, type, name, language }))).toEqual([
    { number: 1, type: "VIDEO", name: "", language: "" },
    { number: 2, type: "AUDIO", name: "Original", language: "eng" },
    { number: 3, type: "TEXT", name: "Forced", language: "fre" },
    { number: 4, type: "TEXT", name: "French", language: "fre" },
  ]);
  expect(tracks[3].accessibility).toBe("sdh");
});

test("IETF language metadata takes precedence and forced flags remain available", () => {
  const bytes = header(entry(1, 17, "", "fre", [
    ...element([0x22, 0xb5, 0x9d], string("fr-CA")),
    ...element([0x55, 0xaa], [1]),
  ]));
  expect(parseMatroskaTracks(bytes)[0]).toMatchObject({ language: "fr-CA", forced: true });
});

test("truncated, duplicate and invalid tracks cannot supply a guessed partial list", () => {
  const bytes = fixture();
  expect(parseMatroskaTracks(bytes.subarray(0, bytes.length - 1))).toEqual([]);
  expect(parseMatroskaTracks(header([...entry(1, 2), ...entry(1, 17)]))).toEqual([]);
  expect(parseMatroskaTracks(new Uint8Array([0, 0, 0, 0]))).toEqual([]);
});

test("supplementing names preserves engine indices, saved identities and selection", () => {
  const native: AVPlayStreamInfo[] = [
    { type: "AUDIO", index: 1, extra_info: { language: "eng" } },
    { type: "VIDEO", index: 0, extra_info: {} },
    { type: "TEXT", index: 2, extra_info: { selected: true, track_num: "0" } },
    { type: "TEXT", index: 3, extra_info: { track_num: 1 } },
  ];
  const original = normalizeAvPlayTracks(native);
  const result = supplementMatroskaTracks(original, native, parseMatroskaTracks(fixture()));
  expect(result[1]).toMatchObject({ label: "Forced", language: "fre", selected: true, engineIndex: 2 });
  expect(result[2]).toMatchObject({ label: "French", language: "fre", accessibility: "sdh" });
  expect(result.map(({ id, identity }) => ({ id, identity }))).toEqual(
    original.map(({ id, identity }) => ({ id, identity })),
  );
  expect(result[0]).toBe(original[0]);
  expect(supplementMatroskaTracks(original, native.slice(0, 3), parseMatroskaTracks(fixture()))).toBe(original);
  const mismatched = parseMatroskaTracks(fixture()).filter((track) => track.number !== 3);
  expect(supplementMatroskaTracks(original, native, mismatched)).toBe(original);
});

test("Samsung subtitle ordinals survive the actual container and native track reordering", () => {
  const bytes = header([
    ...entry(1, 2, "", "fr"),
    ...entry(2, 17, "Forced", "fr", element([0x55, 0xaa], [1])),
    ...entry(3, 17, "French", "fr"),
    ...entry(4, 1, "", "und"),
    ...entry(5, 2, "", "en"),
  ]);
  const native: AVPlayStreamInfo[] = [
    { type: "AUDIO", index: 1, extra_info: '{"language":"fre"}' },
    { type: "AUDIO", index: 2, extra_info: '{"language":"eng"}' },
    { type: "VIDEO", index: 0, extra_info: "{}" },
    { type: "TEXT", index: 3, extra_info: '{"track_num":"0","track_lang":""}' },
    { type: "TEXT", index: 4, extra_info: '{"track_num":"1","track_lang":""}' },
  ];
  const original = normalizeAvPlayTracks(native);
  const result = supplementMatroskaTracks(original, native, parseMatroskaTracks(bytes));
  expect(result.filter((track) => track.kind === "subtitle")).toMatchObject([
    { engineIndex: 3, label: "Forced", language: "fr" },
    { engineIndex: 4, label: "French", language: "fr" },
  ]);
  expect(result.map(({ id, identity, engineIndex }) => ({ id, identity, engineIndex })))
    .toEqual(original.map(({ id, identity, engineIndex }) => ({ id, identity, engineIndex })));
  expect(result[0]).toBe(original[0]);
  expect(result[1]).toBe(original[1]);
});

test.each([
  [{ track_num: "0" }, { track_num: "0" }],
  [{ track_num: "0" }, { track_num: "2" }],
  [{ track_num: "0" }, { track_num: "-1" }],
  [{}, {}],
])("ambiguous subtitle ordinals retain the native fallback labels", (first, second) => {
  const native: AVPlayStreamInfo[] = [
    { type: "TEXT", index: 3, extra_info: first },
    { type: "TEXT", index: 4, extra_info: second },
  ];
  const original = normalizeAvPlayTracks(native);
  const result = supplementMatroskaTracks(original, native, parseMatroskaTracks(fixture()));
  expect(result).toBe(original);
});

test("a conflicting reported language leaves the original subtitle metadata intact", () => {
  const native: AVPlayStreamInfo[] = [
    { type: "TEXT", index: 3, extra_info: { track_num: 0, track_lang: "eng" } },
    { type: "TEXT", index: 4, extra_info: { track_num: 1, track_lang: "fre" } },
  ];
  const original = normalizeAvPlayTracks(native);
  const result = supplementMatroskaTracks(original, native, parseMatroskaTracks(fixture()));
  expect(result).toBe(original);
});

test("a successful range request closes its reader after collecting the header", async () => {
  const cancel = vi.fn();
  const fetchMock = vi.fn(async () => ({
    ok: true,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(fixture());
        controller.close();
      },
      cancel,
    }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  const result = await fetchMatroskaTracks("https://example.invalid/movie.mkv", new AbortController().signal);
  expect(result).toHaveLength(4);
  expect(fetchMock).toHaveBeenCalledWith(
    "https://example.invalid/movie.mkv",
    expect.objectContaining({ headers: { Range: "bytes=0-262143" }, credentials: "omit" }),
  );
  expect(cancel).not.toHaveBeenCalled();
});

test("a server ignoring Range cannot keep an unbounded movie download open", async () => {
  let produced = 0;
  const cancel = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = new Uint8Array(65536);
        if (produced === 0) chunk.set(fixture());
        produced += 1;
        controller.enqueue(chunk);
      },
      cancel,
    }),
  })));
  expect(await fetchMatroskaTracks("https://example.invalid/movie.mkv", new AbortController().signal)).toHaveLength(4);
  expect(produced).toBeLessThan(10);
  expect(cancel).toHaveBeenCalledOnce();
});

test("replacement and timeout abort metadata requests without interrupting playback", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  vi.stubGlobal("fetch", vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => {
    const signal = options.signal!;
    signals.push(signal);
    signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  })));
  const replacement = new AbortController();
  const old = fetchMatroskaTracks("https://example.invalid/old.mkv", replacement.signal);
  replacement.abort();
  expect(await old).toEqual([]);
  expect(signals[0].aborted).toBe(true);
  const timeout = fetchMatroskaTracks("https://example.invalid/slow.mkv", new AbortController().signal);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await timeout).toEqual([]);
  expect(signals[1].aborted).toBe(true);
});
