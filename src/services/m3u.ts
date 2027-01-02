import type { Channel, XmltvChannel } from "../types";
import { kodiPlayback, MAX_KODI_PROPERTIES } from "./kodi";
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
export const UNCATEGORISED = "Uncategorised";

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

export function parseM3U(text: string, playlistUrl?: string): Channel[] {
  const parser = m3uParser(playlistUrl);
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
  playlistUrl?: string,
): Promise<Channel[] | null> {
  const parser = m3uParser(playlistUrl);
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

function attributes(text: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTRS.lastIndex = 0;
  let match: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: This engine does not have matchAll.
  while ((match = ATTRS.exec(text)) !== null) {
    attrs[match[1].toLowerCase()] = match[3] ?? match[4] ?? "";
  }
  return attrs;
}

function guideUrls(attrs: Record<string, string>, playlistUrl?: string): string[] {
  const urls = new Set<string>();
  for (const key of ["url-tvg", "x-tvg-url"]) {
    for (const value of (attrs[key] ?? "").split(",")) {
      if (!value.trim()) continue;
      try {
        const url = new URL(value.trim(), playlistUrl);
        if (!/^https?:$/.test(url.protocol) || url.username || url.password) continue;
        url.hash = "";
        urls.add(url.href);
        if (urls.size === 4) return Array.from(urls);
      } catch {
        // Broken optional guide metadata does not invalidate the playlist.
      }
    }
  }
  return Array.from(urls);
}

function guideShift(value: string | undefined): number | undefined {
  if (!value || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return undefined;
  const seconds = Math.round(Number(value) * 3600);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

function m3uParser(playlistUrl?: string) {
  const channels: Channel[] = [];
  let pending:
    | (Partial<Channel> & {
        guideName: string;
        guideUrls: string[];
        guideShift: number;
        kodi: Record<string, string>;
        kodiBytes: number;
      })
    | null = null;
  let defaultGuideUrls: string[] = [];
  let defaultGuideShift = 0;
  let autoloadGuide = false;
  const guideSources = new Map<
    string,
    {
      playlistUrl?: string;
      urls: string[];
      channels: Map<string, XmltvChannel>;
      autoload: boolean;
    }
  >();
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

    if (!channels.length && !pending && /^#EXTM3U(?:\s|$)/i.test(line)) {
      const attrs = attributes(line);
      defaultGuideUrls = guideUrls(attrs, playlistUrl);
      defaultGuideShift = guideShift(attrs["tvg-shift"]) ?? 0;
      autoloadGuide = /^(?:1|true)$/i.test(attrs.m3uautoload ?? "");
      return;
    }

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

      const attrs = attributes(attrText);
      const channelGuideUrls = guideUrls(attrs, playlistUrl);
      pending = {
        kodi: Object.create(null) as Record<string, string>,
        kodiBytes: 0,
        id: attrs["tvg-id"] || "",
        name: attrs["tvg-name"] || title || "Unnamed",
        logo: attrs["tvg-logo"] || "",
        group: attrs["group-title"] || "",
        guideName: attrs["tvg-name"] || "",
        guideUrls: channelGuideUrls.length ? channelGuideUrls : defaultGuideUrls,
        guideShift: guideShift(attrs["tvg-shift"]) ?? defaultGuideShift,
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
    if (pending && line.startsWith("#KODIPROP:")) {
      const equal = line.indexOf("=", 10);
      if (equal < 0) return;
      const property = line.slice(10, equal).trim();
      const name = property.startsWith("inputstream.adaptive.")
        ? property.slice("inputstream.adaptive.".length)
        : property;
      if (!property.startsWith("inputstream.adaptive.") &&
        !["inputstream", "inputstreamaddon", "mimetype"].includes(property)) return;
      const value = line.slice(equal + 1);
      const bytes = pending.kodiBytes - (pending.kodi[name]?.length ?? 0) + value.length;
      if (value.length > 65_536 || bytes > 131_072 ||
        Object.keys(pending.kodi).length >= MAX_KODI_PROPERTIES)
        pending.kodi.property_limit = "";
      else {
        pending.kodi[name] = value;
        pending.kodiBytes = bytes;
      }
      return;
    }
    // Any other directive, and any tag someone forgot the '#' on, is not a url.
    if (line.startsWith("#") || KNOWN_TAG.test(line)) return;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) return;

    if (pending) {
      const name = pending.name || "Unnamed";
      const categoryKey = pending.group || group || UNCATEGORISED;
      const tvgId = pending.id || "";
      const baseFingerprint = sourceFingerprint(tvgId, name, categoryKey, line);
      const occurrence = (fingerprints.get(baseFingerprint) ?? 0) + 1;
      fingerprints.set(baseFingerprint, occurrence);
      const nextNumber = previousNumber + 1;
      const number =
        pending.number ?? (Number.isSafeInteger(nextNumber) ? nextNumber : channels.length + 1);
      const inputstream = kodiPlayback(pending.kodi);
      const clearKeys = inputstream?.drm?.length === 1 ? inputstream.drm[0].clearKeys : undefined;
      let xmltv: Channel["xmltv"];
      if (pending.guideUrls.length) {
        const sourceKey = JSON.stringify(pending.guideUrls);
        let source = guideSources.get(sourceKey);
        if (!source) {
          source = {
            playlistUrl,
            urls: pending.guideUrls,
            channels: new Map(),
            autoload: autoloadGuide,
          };
          guideSources.set(sourceKey, source);
        }
        const key = JSON.stringify([
          tvgId ? "id" : "name",
          tvgId || pending.guideName || name,
          pending.guideShift,
        ]);
        const held = source.channels.get(key);
        source.channels.set(key, {
          key,
          id: tvgId,
          names: Array.from(
            new Set([pending.guideName, ...(held?.names ?? []), name].filter(Boolean)),
          ).slice(0, 8),
          shiftSeconds: pending.guideShift,
        });
        xmltv = { id: tvgId, key, source };
      }
      channels.push({
        id: unique(tvgId || `url:${line}`),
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
        ...(inputstream ? { inputstream } : {}),
        quality: pending.quality || "",
        number,
        ...(xmltv ? { xmltv } : {}),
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
