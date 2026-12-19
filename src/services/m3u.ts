import type { Channel, ClearKeys } from "../types";
import { createWorkSlicer } from "./slices";

/**
 * Parse an extended M3U playlist.
 *
 * There is no standard for extended M3U, only a convention, so the parser is deliberately
 * tolerant of the ways real playlists bend it:
 *
 *  - the title runs to end of line and may itself contain commas, so only the first comma
 *    outside quoted attribute values separates attributes from the title
 *  - attribute values may be single or double quoted
 *  - #EXTGRP and player directives such as #EXTVLCOPT sit between the #EXTINF and the url
 *  - a tag written without its leading '#' should be ignored rather than read as a url
 *
 * Nothing here interprets the content of a name or a group. Whatever the playlist says is
 * what the viewer sees, in whatever language it was written in.
 */
const ATTRS = /([a-zA-Z0-9-]+)=("([^"]*)"|'([^']*)')/g;
const KNOWN_TAG = /^(EXT|#)/i;
const KODI_DRM = "#KODIPROP:inputstream.adaptive.drm=";
const KODI_DRM_LEGACY = "#KODIPROP:inputstream.adaptive.drm_legacy=";
const CLEARKEY_SYSTEM = "org.w3.clearkey";
const HEX_KEY = /^[0-9a-f]{32}$/i;
const MAX_DRM_PROPERTY_LENGTH = 16_384;
export const UNCATEGORISED = "Uncategorised";

function clearKeyMap(entries: [string, unknown][]): ClearKeys | undefined {
  if (!entries.length || entries.length > 64) return undefined;
  const keys: Record<string, string> = {};
  for (const [id, key] of entries) {
    if (!HEX_KEY.test(id) || typeof key !== "string" || !HEX_KEY.test(key)) return undefined;
    const kid = id.toLowerCase();
    const hex = key.toLowerCase();
    if (keys[kid] && keys[kid] !== hex) return undefined;
    keys[kid] = hex;
  }
  return keys;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function modernClearKeys(value: string): ClearKeys | undefined {
  if (value.length > MAX_DRM_PROPERTY_LENGTH) return undefined;
  try {
    const config = record(record(JSON.parse(value))?.[CLEARKEY_SYSTEM]);
    const keyids = record(record(config?.license)?.keyids);
    return keyids ? clearKeyMap(Object.entries(keyids)) : undefined;
  } catch {
    return undefined;
  }
}

function legacyClearKeys(value: string): ClearKeys | undefined {
  if (value.length > MAX_DRM_PROPERTY_LENGTH) return undefined;
  const [system, pairs] = value.split("|", 2);
  if (system.trim() !== CLEARKEY_SYSTEM || !pairs) return undefined;
  return clearKeyMap(
    pairs.split(",").map((pair) => {
      const parts = pair.split(":");
      return [parts[0].trim(), parts.length === 2 ? parts[1].trim() : undefined];
    }),
  );
}

function fnv1a(bytes: Uint8Array, seed: number) {
  let hash = seed >>> 0;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function sourceFingerprint(
  tvgId: string,
  name: string,
  group: string,
  url: string,
): string {
  const bytes = new TextEncoder().encode(`${tvgId}\0${name}\0${group}\0${url}`);
  return `${fnv1a(bytes, 0x811c9dc5)}${fnv1a(bytes, 0x9e3779b9)}`;
}

export function parseM3U(text: string): Channel[] {
  const parser = m3uParser();
  for (const raw of text.split(/\r?\n/)) parser.consume(raw);
  return parser.channels;
}

/**
 * The same parse, handing the main thread back between short slices of lines.
 *
 * A playlist of tens of thousands of entries takes long enough to parse on a television that
 * doing it in one piece would hold every key press behind it, including the one that switches
 * to another playlist. Answers null once `cancelled` reports that nobody wants the result.
 */
export async function parseM3UInSlices(
  text: string,
  cancelled: () => boolean = () => false,
): Promise<Channel[] | null> {
  const parser = m3uParser();
  const slicer = createWorkSlicer();
  for (const raw of text.split(/\r?\n/)) {
    parser.consume(raw);
    if (slicer.due()) {
      await slicer.pause();
      if (cancelled()) return null;
    }
  }
  return cancelled() ? null : parser.channels;
}

function m3uParser() {
  const channels: Channel[] = [];
  let pending: (Partial<Channel> & { legacyClearKeys?: ClearKeys }) | null = null;
  let group = "";
  let previousNumber = 0;
  /**
   * Every id handed out so far, because the whole application assumes they are unique.
   *
   * tvg-id is not an identifier, whatever its name suggests. It names the *channel* in an
   * electronic programme guide, so a playlist carrying BBC One at three bitrates gives all
   * three the same one, and plenty of playlists repeat it out of simple carelessness.
   *
   * Everything downstream looks a channel up by id: favourites are a list of them, the
   * playing marker compares against one, and channel up and down find their place with
   * findIndex. With duplicates, favouriting one channel favourites its twin, the marker
   * appears on two rows at once, and channel up from the second of the pair jumps back to
   * the one after the first, so a viewer walking down the list gets stuck in a loop of two.
   *
   * So the first claimant keeps the bare id and the rest are suffixed. The first is left
   * untouched on purpose: an id already saved in someone's favourites goes on meaning what
   * it meant before this was fixed.
   */
  const taken = new Set<string>();
  const nextSuffix = new Map<string, number>();
  const fingerprints = new Map<string, number>();
  const unique = (id: string) => {
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
    let n = nextSuffix.get(id) ?? 2;
    while (taken.has(`${id}#${n}`)) n += 1;
    nextSuffix.set(id, n + 1);
    const fresh = `${id}#${n}`;
    taken.add(fresh);
    return fresh;
  };

  const consume = (raw: string) => {
    const line = raw.trim();
    if (!line) return;

    if (line.startsWith("#EXTINF:")) {
      let comma = -1;
      let quote = "";
      for (let i = 8; i < line.length; i += 1) {
        const ch = line[i];
        if (quote) {
          if (ch === quote) quote = "";
        } else if ((ch === '"' || ch === "'") && line[i - 1] === "=") {
          quote = ch;
        } else if (ch === ",") {
          comma = i;
          break;
        }
      }
      const attrText = comma === -1 ? line : line.slice(0, comma);
      const title = comma === -1 ? "" : line.slice(comma + 1).trim();

      const attrs: Record<string, string> = {};
      ATTRS.lastIndex = 0;
      let m: RegExpExecArray | null;
      /* String.matchAll would read better and cannot be used: it is ES2020, and Chromium 69
         does not have it. The lib setting in tsconfig catches that, which is what it is for.
         biome-ignore lint/suspicious/noAssignInExpressions: the assignment is the loop
         condition, which is how RegExp.exec is iterated without matchAll. */
      while ((m = ATTRS.exec(attrText)) !== null) {
        attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? "";
      }
      pending = {
        id: attrs["tvg-id"] || "",
        name: attrs["tvg-name"] || title || "Unnamed",
        logo: attrs["tvg-logo"] || "",
        group: attrs["group-title"] || "",
        /*
         * A badge, so it is held to the length of a badge.
         *
         * There is no standard for this attribute and nothing stops a playlist putting a
         * sentence in it. Drawn unbounded beside a channel name, one playlist's idea of a
         * quality label pushed everything else off the row. Anything longer than a few
         * characters is not a quality, so it is not treated as one.
         */
        quality: (attrs["tvg-quality"] || "").trim().slice(0, 6),
      };
      const numberText = (attrs["tvg-chno"] || "").trim();
      const number = Number(numberText);
      if (/^\d+$/.test(numberText) && Number.isSafeInteger(number) && number > 0) {
        pending.number = number;
      }
      // Prefer the on screen title, since it is the bilingual one.
      if (title) pending.name = title;
      return;
    }

    if (line.startsWith("#EXTGRP:")) {
      group = line.slice(8).trim();
      return;
    }
    if (pending && line.startsWith(KODI_DRM)) {
      pending.clearKeys = modernClearKeys(line.slice(KODI_DRM.length)) ?? pending.clearKeys;
      return;
    }
    if (pending && line.startsWith(KODI_DRM_LEGACY)) {
      pending.legacyClearKeys =
        legacyClearKeys(line.slice(KODI_DRM_LEGACY.length)) ?? pending.legacyClearKeys;
      return;
    }
    // Any other directive, and any tag someone forgot the '#' on, is not a url.
    if (line.startsWith("#") || KNOWN_TAG.test(line)) return;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) return;

    if (pending) {
      const name = pending.name || "Unnamed";
      const categoryKey = pending.group || group || UNCATEGORISED;
      const baseFingerprint = sourceFingerprint(pending.id || "", name, categoryKey, line);
      const occurrence = (fingerprints.get(baseFingerprint) ?? 0) + 1;
      fingerprints.set(baseFingerprint, occurrence);
      const nextNumber = previousNumber + 1;
      const number =
        pending.number ?? (Number.isSafeInteger(nextNumber) ? nextNumber : channels.length + 1);
      const clearKeys = pending.clearKeys ?? pending.legacyClearKeys;
      channels.push({
        id: unique(pending.id || `url:${line}`),
        name,
        logo: pending.logo || "",
        group: categoryKey,
        categoryKey,
        sourceFingerprint:
          occurrence === 1
            ? baseFingerprint
            : `${baseFingerprint}${occurrence.toString(16).padStart(8, "0")}`,
        url: line,
        ...(clearKeys ? { clearKeys } : {}),
        quality: pending.quality || "",
        number,
      });
      previousNumber = number;
      pending = null;
    }
  };
  return { consume, channels };
}

/**
 * Group channels by their group-title, in the order the playlist introduces them.
 *
 * Grouping is on the exact string. Two spellings of a group stay two groups, because
 * deciding that they mean the same thing would mean guessing at a naming convention, and
 * every playlist has a different one.
 */
export function groupByCategory(channels: Channel[]) {
  const order: string[] = [];
  const map = new Map<string, Channel[]>();

  for (const c of channels) {
    const group = c.group || UNCATEGORISED;
    if (!map.has(group)) {
      map.set(group, []);
      order.push(group);
    }
    map.get(group)!.push(c);
  }

  return order.map((name) => ({ name, channels: map.get(name)! }));
}
