import type { MediaTrack } from "../types";
import { avPlaySubtitleOrdinal, type AVPlayStreamInfo } from "./playbackTracks";
import { canonicalLanguageCode } from "./languageNames";

const MAX_HEADER_BYTES = 256 * 1024;
const HEADER_TIMEOUT_MS = 5000;

export interface MatroskaTrack {
  number: number;
  type: AVPlayStreamInfo["type"];
  name: string;
  language: string;
  forced: boolean;
  accessibility?: MediaTrack["accessibility"];
}

interface Element {
  id: number;
  start: number;
  end: number;
  unknown: boolean;
}

const elementAt = (bytes: Uint8Array, offset: number): Element | null => {
  let width = 1;
  let mask = 128;
  while (width <= 4 && !(bytes[offset] & mask)) {
    width += 1;
    mask >>= 1;
  }
  if (width > 4 || offset + width >= bytes.length) return null;
  let id = 0;
  for (let index = 0; index < width; index += 1) id = id * 256 + bytes[offset + index];
  offset += width;
  width = 1;
  mask = 128;
  while (width <= 8 && !(bytes[offset] & mask)) {
    width += 1;
    mask >>= 1;
  }
  if (width > 8 || offset + width > bytes.length) return null;
  let size = bytes[offset] & (mask - 1);
  let unknown = size === mask - 1;
  for (let index = 1; index < width; index += 1) {
    const byte = bytes[offset + index];
    size = size * 256 + byte;
    unknown = unknown && byte === 255;
  }
  if (!unknown && !Number.isSafeInteger(size)) return null;
  const start = offset + width;
  const end = unknown ? Infinity : start + size;
  return Number.isSafeInteger(start) && (unknown || Number.isSafeInteger(end))
    ? { id, start, end, unknown }
    : null;
};

const integer = (bytes: Uint8Array, element: Element): number | undefined => {
  if (element.end - element.start > 8) return undefined;
  let value = 0;
  for (let index = element.start; index < element.end; index += 1) {
    value = value * 256 + bytes[index];
  }
  return Number.isSafeInteger(value) ? value : undefined;
};

const text = (bytes: Uint8Array, element: Element, limit: number): string =>
  element.end - element.start <= limit
    ? new TextDecoder().decode(bytes.subarray(element.start, element.end)).replace(/\0+$/, "").trim()
    : "";

const trackEntry = (bytes: Uint8Array, entry: Element): MatroskaTrack | null => {
  let number: number | undefined;
  let type: MatroskaTrack["type"] | undefined;
  let name = "";
  let language = "";
  let ietfLanguage = "";
  let forced = false;
  let accessibility: MediaTrack["accessibility"];
  for (let offset = entry.start; offset < entry.end;) {
    const field = elementAt(bytes, offset);
    if (!field || field.unknown || field.end > entry.end) return null;
    switch (field.id) {
      case 0xd7:
        number = integer(bytes, field);
        break;
      case 0x83: {
        const value = integer(bytes, field);
        type = value === 1 ? "VIDEO" : value === 2 ? "AUDIO" : value === 17 ? "TEXT" : undefined;
        break;
      }
      case 0x536e:
        name = text(bytes, field, 1024);
        break;
      case 0x22b59c:
        language = text(bytes, field, 256);
        break;
      case 0x22b59d:
        ietfLanguage = text(bytes, field, 256);
        break;
      case 0x55aa:
        forced = integer(bytes, field) === 1;
        break;
      case 0x55ab:
        if (integer(bytes, field) === 1) accessibility = "sdh";
        break;
      case 0x55ac:
        if (integer(bytes, field) === 1) accessibility = "descriptions";
        break;
    }
    offset = field.end;
  }
  return number && type
    ? { number, type, name, language: ietfLanguage || language, forced, accessibility }
    : null;
};

/** Only complete Tracks elements are usable, since a partial list cannot be matched safely. */
export function parseMatroskaTracks(bytes: Uint8Array): MatroskaTrack[] {
  const header = elementAt(bytes, 0);
  if (header?.id !== 0x1a45dfa3 || header.unknown || header.end > bytes.length) return [];
  let segment: Element | null = null;
  for (let offset = header.end; offset < bytes.length;) {
    const element = elementAt(bytes, offset);
    if (!element) return [];
    if (element.id === 0x18538067) {
      segment = element;
      break;
    }
    if (element.unknown || element.end > bytes.length) return [];
    offset = element.end;
  }
  if (!segment) return [];
  const end = Math.min(segment.end, bytes.length);
  for (let offset = segment.start; offset < end;) {
    const element = elementAt(bytes, offset);
    if (!element || element.unknown || element.end > end) return [];
    if (element.id === 0x1654ae6b) {
      const tracks: MatroskaTrack[] = [];
      const numbers = new Set<number>();
      for (let cursor = element.start; cursor < element.end;) {
        const entry = elementAt(bytes, cursor);
        if (!entry || entry.unknown || entry.end > element.end) return [];
        if (entry.id === 0xae) {
          const track = trackEntry(bytes, entry);
          if (!track || numbers.has(track.number)) return [];
          numbers.add(track.number);
          tracks.push(track);
        }
        cursor = entry.end;
      }
      return tracks;
    }
    offset = element.end;
  }
  return [];
}

export async function fetchMatroskaTracks(
  url: string,
  signal: AbortSignal,
): Promise<MatroskaTrack[]> {
  if (signal.aborted) return [];
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = window.setTimeout(abort, HEADER_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=0-${MAX_HEADER_BYTES - 1}` },
      credentials: "omit",
      signal: controller.signal,
    });
    if (!response.ok || !response.body) return [];
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (length < MAX_HEADER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, MAX_HEADER_BYTES - length);
      chunks.push(chunk);
      length += chunk.length;
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return controller.signal.aborted ? [] : parseMatroskaTracks(bytes);
  } catch {
    return [];
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    void reader?.cancel().catch(() => {});
    controller.abort();
  }
}

export function supplementMatroskaTracks(
  tracks: MediaTrack[],
  native: readonly AVPlayStreamInfo[],
  metadata: readonly MatroskaTrack[],
): MediaTrack[] {
  const subtitles = metadata.filter((track) => track.type === "TEXT");
  const nativeSubtitles = native.filter((track) => track.type === "TEXT");
  if (
    !subtitles.length ||
    subtitles.length !== nativeSubtitles.length ||
    new Set(nativeSubtitles.map((track) => track.index)).size !== nativeSubtitles.length
  ) return tracks;
  const matches = new Map<number, MatroskaTrack>();
  const ordinals = new Set<number>();
  for (const item of nativeSubtitles) {
    // AVPlay global indices and Matroska TrackNumber use separate namespaces.
    // TEXT.track_num is the ordinal within the container's subtitle tracks.
    const ordinal = avPlaySubtitleOrdinal(item.extra_info) ??
      (subtitles.length === 1 ? 0 : undefined);
    if (ordinal === undefined || ordinal >= subtitles.length || ordinals.has(ordinal)) {
      return tracks;
    }
    ordinals.add(ordinal);
    const info = subtitles[ordinal];
    const reported = tracks.find((track) =>
      track.kind === "subtitle" && track.engineIndex === item.index);
    const nativeLanguage = canonicalLanguageCode(reported?.language || "");
    const containerLanguage = canonicalLanguageCode(info.language);
    if (nativeLanguage && containerLanguage && nativeLanguage !== containerLanguage) {
      return tracks;
    }
    matches.set(item.index, info);
  }
  return tracks.map((track) => {
    if (track.kind !== "subtitle") return track;
    const info = matches.get(track.engineIndex);
    if (!info) return track;
    const generic = /^(Audio|Subtitle) \d+$/.test(track.label);
    return {
      ...track,
      language: track.language || info.language,
      label: generic ? info.name || (info.forced ? "Forced" : track.label) : track.label,
      accessibility: track.accessibility || info.accessibility,
    };
  });
}
