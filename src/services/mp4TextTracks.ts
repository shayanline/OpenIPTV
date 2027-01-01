/*
 * Embedded text subtitles in MP4 files, read without the television's player.
 *
 * Samsung AVPlay lists an MP4 timed text track (tx3g, also called mov_text) as a TEXT track and
 * accepts its selection, but on some firmware it never calls onsubtitlechange for it, so the
 * viewer picks a subtitle and sees nothing. Measured on a UA85CU8000 (Tizen 9.0): the track was
 * reported as `fourCC: "text/plain"`, setSelectTrack("TEXT", index) succeeded, and no cue arrived
 * during more than a minute of dialogue.
 *
 * The text is small and the file's own index says exactly where each line is, so the app can read
 * it directly: the movie header (moov) gives every sample's time, offset and size, and each sample
 * is a two byte length followed by the text. Only the header and the subtitle bytes are fetched,
 * never the video.
 */

export interface Mp4TextSample {
  /** Presentation start and end in milliseconds. */
  startMs: number;
  endMs: number;
  /** Absolute byte offset and size of the sample in the file. */
  offset: number;
  size: number;
}

export interface Mp4TextTrack {
  /** Position among the file's text tracks, which is how the player numbers its TEXT tracks. */
  ordinal: number;
  /** ISO 639-2 code from the media header, or "" when it is undetermined. */
  language: string;
  samples: Mp4TextSample[];
}

interface Box {
  type: string;
  /** Offset of the box's payload, after the size and type (and largesize). */
  start: number;
  /** Offset just past the box. */
  end: number;
}

const TEXT_HANDLERS = new Set(["text", "sbtl", "subt"]);
const TEXT_FORMATS = new Set(["tx3g", "text"]);

/** The header is fetched whole, so a file whose index is implausibly large is left alone. */
export const MAX_MOOV_BYTES = 24 * 1024 * 1024;
const PROBE_BYTES = 64 * 1024;
const MAX_TOP_LEVEL_HOPS = 12;
const INDEX_TIMEOUT_MS = 15_000;
const SAMPLE_TIMEOUT_MS = 8_000;
/** Samples closer together than this are fetched as one range rather than one request each. */
const COALESCE_GAP_BYTES = 32 * 1024;
const MAX_RANGE_BYTES = 512 * 1024;
/** Compressed tables share one budget before their samples are expanded on the TV. */
const MAX_TEXT_SAMPLES = 100_000;

const u32 = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>>
  0;

const u64 = (bytes: Uint8Array, offset: number): number =>
  u32(bytes, offset) * 2 ** 32 + u32(bytes, offset + 4);

const fourCC = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);

/**
 * Read the box header at `offset`. `limit` is where the enclosing box (or the buffer) ends, and
 * `base` is the absolute file offset of bytes[0], needed only for a size of 0 ("to the end").
 */
const boxAt = (bytes: Uint8Array, offset: number, limit: number): Box | null => {
  if (offset + 8 > limit) return null;
  let size = u32(bytes, offset);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    size = u64(bytes, offset + 8);
    header = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < header) return null;
  return { type: fourCC(bytes, offset + 4), start: offset + header, end: offset + size };
};

const children = (bytes: Uint8Array, start: number, end: number): Box[] => {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    const box = boxAt(bytes, offset, end);
    if (!box || box.end > end) break;
    boxes.push(box);
    offset = box.end;
  }
  return boxes;
};

const find = (bytes: Uint8Array, parent: Box, type: string): Box | undefined =>
  children(bytes, parent.start, parent.end).find((box) => box.type === type);

/** mdhd packs the language as three 5 bit letters offset from 0x60. */
const languageOf = (packed: number): string => {
  const letters = [(packed >> 10) & 31, (packed >> 5) & 31, packed & 31];
  if (letters.some((letter) => letter < 1 || letter > 26)) return "";
  const code = letters.map((letter) => String.fromCharCode(letter + 0x60)).join("");
  return code === "und" ? "" : code;
};

/**
 * Delay the edit list adds before the track's first sample, in milliseconds. Only the two
 * shapes muxers actually write are understood: leading empty edits (a start delay) and a first
 * media time (samples skipped at the start). Anything else leaves the track unshifted.
 */
const editShiftMs = (
  bytes: Uint8Array,
  trak: Box,
  movieTimescale: number,
  mediaTimescale: number,
): number => {
  const edts = find(bytes, trak, "edts");
  const elst = edts && find(bytes, edts, "elst");
  if (!elst || !movieTimescale || !mediaTimescale) return 0;
  const version = bytes[elst.start];
  const count = u32(bytes, elst.start + 4);
  const entry = version === 1 ? 20 : 12;
  let offset = elst.start + 8;
  let delay = 0;
  for (let index = 0; index < count && offset + entry <= elst.end; index += 1, offset += entry) {
    const duration = version === 1 ? u64(bytes, offset) : u32(bytes, offset);
    const mediaTime =
      version === 1
        ? u32(bytes, offset + 8) === 0xffffffff && u32(bytes, offset + 12) === 0xffffffff
          ? -1
          : u64(bytes, offset + 8)
        : u32(bytes, offset + 4) === 0xffffffff
          ? -1
          : u32(bytes, offset + 4);
    if (mediaTime === -1) {
      delay += (duration / movieTimescale) * 1000;
      continue;
    }
    return delay - (mediaTime / mediaTimescale) * 1000;
  }
  return delay;
};

const samplesOf = (
  bytes: Uint8Array,
  stbl: Box,
  timescale: number,
  shiftMs: number,
  budget: { remaining: number },
): Mp4TextSample[] => {
  const stts = find(bytes, stbl, "stts");
  const stsc = find(bytes, stbl, "stsc");
  const stsz = find(bytes, stbl, "stsz");
  const stco = find(bytes, stbl, "stco");
  const co64 = find(bytes, stbl, "co64");
  const chunks = stco ?? co64;
  if (!stts || !stsc || !stsz || !chunks || !timescale) return [];
  if (
    stsz.start + 12 > stsz.end ||
    stsc.start + 8 > stsc.end ||
    stts.start + 8 > stts.end ||
    chunks.start + 8 > chunks.end
  ) return [];

  const uniformSize = u32(bytes, stsz.start + 4);
  const sampleCount = u32(bytes, stsz.start + 8);
  if (!sampleCount || sampleCount > budget.remaining || uniformSize > MAX_RANGE_BYTES) return [];
  budget.remaining -= sampleCount;
  const sizeAt = (index: number): number =>
    uniformSize || u32(bytes, stsz.start + 12 + index * 4);
  if (!uniformSize && stsz.start + 12 + sampleCount * 4 > stsz.end) return [];

  const chunkCount = u32(bytes, chunks.start + 4);
  const chunkWidth = co64 && !stco ? 8 : 4;
  if (
    !chunkCount ||
    chunkCount > sampleCount ||
    chunks.start + 8 + chunkCount * chunkWidth > chunks.end
  ) return [];
  const chunkOffset = (index: number): number =>
    chunkWidth === 8
      ? u64(bytes, chunks.start + 8 + index * 8)
      : u32(bytes, chunks.start + 8 + index * 4);
  const runs = u32(bytes, stsc.start + 4);
  if (!runs || runs > chunkCount || stsc.start + 8 + runs * 12 > stsc.end) return [];
  const entries = u32(bytes, stts.start + 4);
  if (!entries || entries > sampleCount || stts.start + 8 + entries * 8 > stts.end) return [];

  // Sample offsets: stsc says how many samples each run of chunks holds, and samples in a chunk
  // are contiguous from the chunk's offset.
  const offsets = new Array<number>(sampleCount);
  let sample = 0;
  for (let run = 0; run < runs && sample < sampleCount; run += 1) {
    const at = stsc.start + 8 + run * 12;
    const firstChunk = u32(bytes, at);
    const perChunk = u32(bytes, at + 4);
    const nextFirst = run + 1 < runs ? u32(bytes, at + 12) : chunkCount + 1;
    if (
      firstChunk < 1 ||
      (run === 0 && firstChunk !== 1) ||
      !perChunk ||
      perChunk > sampleCount ||
      nextFirst <= firstChunk ||
      nextFirst > chunkCount + 1
    ) return [];
    for (let chunk = firstChunk; chunk < nextFirst && chunk <= chunkCount; chunk += 1) {
      let offset = chunkOffset(chunk - 1);
      if (!Number.isSafeInteger(offset)) return [];
      for (let inChunk = 0; inChunk < perChunk && sample < sampleCount; inChunk += 1) {
        const size = sizeAt(sample);
        if (size > MAX_RANGE_BYTES || !Number.isSafeInteger(offset + size)) return [];
        offsets[sample] = offset;
        offset += size;
        sample += 1;
      }
    }
  }
  if (sample < sampleCount) return [];

  // Sample times: stts is runs of (count, duration).
  const samples: Mp4TextSample[] = [];
  let time = 0;
  let index = 0;
  for (let entry = 0; entry < entries && index < sampleCount; entry += 1) {
    const count = u32(bytes, stts.start + 8 + entry * 8);
    const duration = u32(bytes, stts.start + 12 + entry * 8);
    if (!count || count > sampleCount - index) return [];
    for (let repeat = 0; repeat < count && index < sampleCount; repeat += 1) {
      const size = sizeAt(index);
      // A two byte sample is a zero length text: the gap between two lines, nothing to fetch.
      if (size > 2) {
        samples.push({
          startMs: (time / timescale) * 1000 + shiftMs,
          endMs: ((time + duration) / timescale) * 1000 + shiftMs,
          offset: offsets[index],
          size,
        });
      }
      time += duration;
      index += 1;
    }
  }
  return index === sampleCount ? samples : [];
};

/** Every text track in a complete `moov` box payload, in file order. */
export function parseMp4TextTracks(moov: Uint8Array): Mp4TextTrack[] {
  try {
    const root: Box = { type: "moov", start: 0, end: moov.length };
    const mvhd = find(moov, root, "mvhd");
    const movieTimescale = mvhd ? u32(moov, mvhd.start + (moov[mvhd.start] === 1 ? 20 : 12)) : 0;
    const tracks: Mp4TextTrack[] = [];
    const budget = { remaining: MAX_TEXT_SAMPLES };
    let ordinal = 0;
    for (const trak of children(moov, 0, moov.length)) {
      if (trak.type !== "trak") continue;
      const mdia = find(moov, trak, "mdia");
      const hdlr = mdia && find(moov, mdia, "hdlr");
      const mdhd = mdia && find(moov, mdia, "mdhd");
      const minf = mdia && find(moov, mdia, "minf");
      const stbl = minf && find(moov, minf, "stbl");
      const stsd = stbl && find(moov, stbl, "stsd");
      if (!hdlr || !TEXT_HANDLERS.has(fourCC(moov, hdlr.start + 8))) continue;
      const trackOrdinal = ordinal;
      ordinal += 1;
      if (!mdhd || !stbl || !stsd) continue;
      if (u32(moov, stsd.start + 4) < 1 || !TEXT_FORMATS.has(fourCC(moov, stsd.start + 12))) {
        continue;
      }
      const wide = moov[mdhd.start] === 1;
      const timescale = u32(moov, mdhd.start + (wide ? 20 : 12));
      const language = languageOf(
        (moov[mdhd.start + (wide ? 32 : 20)] << 8) | moov[mdhd.start + (wide ? 33 : 21)],
      );
      const shiftMs = editShiftMs(moov, trak, movieTimescale, timescale);
      tracks.push({
        ordinal: trackOrdinal,
        language,
        samples: samplesOf(moov, stbl, timescale, shiftMs, budget),
      });
    }
    return tracks;
  } catch {
    // A truncated or malformed header reads past its end; no subtitles is the honest answer.
    return [];
  }
}

/** The text of one tx3g sample: a two byte length, then UTF-8 (or UTF-16 with a byte order mark). */
export function decodeMp4TextSample(bytes: Uint8Array): string {
  if (bytes.length < 2) return "";
  const length = Math.min((bytes[0] << 8) | bytes[1], bytes.length - 2);
  if (length <= 0) return "";
  const body = bytes.subarray(2, 2 + length);
  const utf16 =
    length >= 2 && ((body[0] === 0xfe && body[1] === 0xff) || (body[0] === 0xff && body[1] === 0xfe));
  try {
    const text = new TextDecoder(
      utf16 ? (body[0] === 0xfe ? "utf-16be" : "utf-16le") : "utf-8",
    ).decode(utf16 ? body.subarray(2) : body);
    return text.replace(/\r\n?/g, "\n").trim();
  } catch {
    return "";
  }
}

async function readRange(
  url: string,
  start: number,
  length: number,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  if (
    signal.aborted ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > MAX_MOOV_BYTES ||
    !Number.isSafeInteger(start + length - 1)
  ) return null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${start + length - 1}` },
      credentials: "omit",
      signal,
    });
    if (!response.body) return null;
    reader = response.body.getReader();
    // Even the first probe must confirm Range support before the header or samples are requested.
    if (response.status !== 206) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < length) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, length - total);
      chunks.push(chunk);
      total += chunk.length;
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } catch {
    return null;
  } finally {
    void reader?.cancel().catch(() => {});
  }
}

const withDeadline = async <T>(
  signal: AbortSignal,
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
};

/**
 * Find and read the file's `moov` box, then list its text tracks. The header is either near the
 * start (a file prepared for streaming) or after the media data, so top level boxes are walked
 * by their sizes: each hop is one small ranged read, and only the header itself is read whole.
 */
export async function fetchMp4TextTracks(
  url: string,
  signal: AbortSignal,
): Promise<Mp4TextTrack[]> {
  return withDeadline(signal, INDEX_TIMEOUT_MS, async (deadline) => {
    let offset = 0;
    let window = await readRange(url, 0, PROBE_BYTES, deadline);
    let windowStart = 0;
    for (let hop = 0; hop < MAX_TOP_LEVEL_HOPS && window; hop += 1) {
      const at = offset - windowStart;
      if (at < 0 || at + 16 > window.length) {
        // Read a window rather than only the box header: a header box that fits arrives with it.
        window = await readRange(url, offset, PROBE_BYTES, deadline);
        windowStart = offset;
        continue;
      }
      let size = u32(window, at);
      let header = 8;
      if (size === 1) {
        size = u64(window, at + 8);
        header = 16;
      }
      if (!Number.isSafeInteger(size) || size < header) return [];
      const type = fourCC(window, at + 4);
      if (type === "moov") {
        const length = size - header;
        if (length <= 0 || length > MAX_MOOV_BYTES) return [];
        const start = offset + header;
        const inWindow = start - windowStart;
        const moov =
          inWindow + length <= window.length
            ? window.subarray(inWindow, inWindow + length)
            : await readRange(url, start, length, deadline);
        return moov && moov.length === length ? parseMp4TextTracks(moov) : [];
      }
      offset += size;
    }
    return [];
  });
}

/**
 * Fetch and decode the given samples, which must be in file order. Neighbouring samples share a
 * ranged read; a failed range leaves its samples absent rather than failing the others.
 */
export async function fetchMp4TextSamples(
  url: string,
  samples: readonly Mp4TextSample[],
  signal: AbortSignal,
): Promise<Map<Mp4TextSample, string>> {
  const texts = new Map<Mp4TextSample, string>();
  const ordered = [...samples].sort((a, b) => a.offset - b.offset);
  const groups: Mp4TextSample[][] = [];
  for (const sample of ordered) {
    if (
      !Number.isSafeInteger(sample.offset) ||
      sample.offset < 0 ||
      !Number.isSafeInteger(sample.size) ||
      sample.size <= 2 ||
      sample.size > MAX_RANGE_BYTES ||
      !Number.isSafeInteger(sample.offset + sample.size)
    ) continue;
    const group = groups[groups.length - 1];
    const first = group?.[0];
    const last = group?.[group.length - 1];
    if (
      group &&
      first &&
      last &&
      sample.offset - (last.offset + last.size) <= COALESCE_GAP_BYTES &&
      sample.offset + sample.size - first.offset <= MAX_RANGE_BYTES
    ) {
      group.push(sample);
    } else {
      groups.push([sample]);
    }
  }
  for (const group of groups) {
    if (signal.aborted) break;
    const first = group[0];
    const last = group[group.length - 1];
    const length = last.offset + last.size - first.offset;
    const bytes = await withDeadline(signal, SAMPLE_TIMEOUT_MS, (deadline) =>
      readRange(url, first.offset, length, deadline),
    );
    if (!bytes) continue;
    for (const sample of group) {
      const at = sample.offset - first.offset;
      if (at + sample.size > bytes.length) continue;
      texts.set(sample, decodeMp4TextSample(bytes.subarray(at, at + sample.size)));
    }
  }
  return texts;
}

/** Index of the sample shown at `timeMs`, or -1 between lines. Samples are in time order. */
export function mp4TextSampleAt(samples: readonly Mp4TextSample[], timeMs: number): number {
  let low = 0;
  let high = samples.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const sample = samples[middle];
    if (timeMs < sample.startMs) high = middle - 1;
    else if (timeMs >= sample.endMs) low = middle + 1;
    else return middle;
  }
  return -1;
}
