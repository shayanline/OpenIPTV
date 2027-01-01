import { Inflate } from "pako";
import { SaxesParser } from "saxes";
import type { XmltvChannel } from "../types";
import {
  create_context,
  destroy_context,
  get_next_output,
  memory,
  supply_input,
} from "./xz-decoder.mjs";
import type { XtreamProgramme } from "./xtream";

const MAX_FEED_BYTES = 64 * 1024 * 1024;
const MAX_CHANNELS = 1024;
const MAX_PROGRAMMES = 20;
const LOOKAHEAD_SECONDS = 2 * 24 * 60 * 60;
const TEXT_LIMIT = { title: 256, description: 1024 };

type Programme = Required<XtreamProgramme>;
export type XmltvIndex = Map<string, Programme[]>;
export type XmltvResult = {
  index: XmltvIndex;
  omitted: Set<string>;
  failedFeeds: boolean;
};
export type XmltvRequest = {
  urls: readonly string[];
  channels: readonly XmltvChannel[];
  preferredKeys?: readonly string[];
  now: number;
  feedTimeoutMs: number;
};

type FeedIndex = Omit<XmltvResult, "failedFeeds"> & { ranks: Map<string, number> };
type RankedChannel = { channel: XmltvChannel; rank: number };

const emptyIndex = (): FeedIndex => ({
  index: new Map(),
  omitted: new Set(),
  ranks: new Map(),
});

function reserveChannel(feed: FeedIndex, key: string, preferred: ReadonlySet<string>) {
  if (feed.index.has(key)) return true;
  if (feed.index.size >= MAX_CHANNELS && preferred.has(key)) {
    for (const held of feed.index.keys()) {
      if (preferred.has(held)) continue;
      feed.index.delete(held);
      feed.omitted.add(held);
      break;
    }
  }
  if (feed.index.size >= MAX_CHANNELS) {
    feed.omitted.add(key);
    return false;
  }
  feed.omitted.delete(key);
  return true;
}

function timestamp(value: string): number | undefined {
  if (value.length > 32) return undefined;
  const match =
    /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?(?:\s*(?:Z|([+-])(\d\d):?(\d\d)))?$/.exec(
      value.trim(),
    );
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second = "00", sign, zh = "0", zm = "0"] = match;
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  if (date.getUTCDate() !== Number(day) || Number(zh) > 23 || Number(zm) > 59) return undefined;
  const offset = (Number(zh) * 60 + Number(zm)) * (sign === "-" ? -1 : 1);
  return date.getTime() / 1000 - offset * 60;
}

const matchingName = (value: string) => value.trim().toLowerCase().replace(/[ _]+/g, " ");

function xmltvParser(
  channels: readonly XmltvChannel[],
  now: number,
  feed: FeedIndex,
  preferred: ReadonlySet<string>,
) {
  const parser = new SaxesParser();
  const byId = new Map<string, RankedChannel[]>();
  const byName = new Map<string, RankedChannel[]>();
  const aliases = new Map<string, RankedChannel[]>();
  const bindings = new Map<string, { id: string; rank: number }>();
  for (const channel of channels) {
    if (channel.id) {
      const exact = byId.get(channel.id) ?? [];
      exact.push({ channel, rank: 0 });
      byId.set(channel.id, exact);
    }
    channel.names.forEach((name, index) => {
      const key = matchingName(name);
      if (!key) return;
      const named = byName.get(key) ?? [];
      named.push({ channel, rank: index + 1 });
      byName.set(key, named);
    });
  }
  const bind = (id: string, matches: readonly RankedChannel[]) => {
    for (const { channel, rank } of matches) {
      const held = bindings.get(channel.key);
      if (held && held.rank <= rank) continue;
      bindings.set(channel.key, { id, rank });
      feed.ranks.set(channel.key, rank);
      feed.index.delete(channel.key);
      feed.omitted.delete(channel.key);
    }
  };
  const matchesFor = (id: string) => [...(byId.get(id) ?? []), ...(aliases.get(id) ?? [])];
  let depth = 0;
  let attributeCount = 0;
  let definition: { id: string; names: Set<string> } | undefined;
  let displayName: string | undefined;
  let programme: { channel: string; matches: RankedChannel[]; item: Programme } | undefined;
  let field: keyof typeof TEXT_LIMIT | undefined;
  parser.on("opentagstart", () => {
    attributeCount = 0;
  });
  parser.on("attribute", () => {
    attributeCount += 1;
    if (attributeCount > 64) throw new Error("Too many XMLTV attributes");
  });
  parser.on("opentag", ({ name, attributes }) => {
    depth += 1;
    if (depth > 32) throw new Error("XMLTV document is nested too deeply");
    if (depth === 1 && name !== "tv") throw new Error("Invalid XMLTV document");
    if (depth === 2 && name === "channel") {
      definition = { id: attributes.id ?? "", names: new Set() };
      bind(definition.id, matchesFor(definition.id));
    }
    if (depth === 3 && name === "display-name" && definition) displayName = "";
    if (depth === 2 && name === "programme") {
      const matches = matchesFor(attributes.channel ?? "");
      if (!matches.length) return;
      bind(attributes.channel, matches);
      const start = attributes.start ?? "";
      const end = attributes.stop ?? "";
      const startTimestamp = timestamp(start);
      const stopTimestamp = timestamp(end);
      if (
        startTimestamp === undefined ||
        stopTimestamp === undefined ||
        stopTimestamp <= startTimestamp
      )
        return;
      programme = {
        channel: attributes.channel,
        matches,
        item: {
          id: String(startTimestamp),
          title: "",
          description: "",
          start,
          end,
          startTimestamp,
          stopTimestamp,
          archived: false,
        },
      };
    }
    if (depth !== 3 || !programme) return;
    if (name === "title" && !programme.item.title) field = "title";
    if (name === "desc" && !programme.item.description) field = "description";
  });
  const append = (text: string) => {
    if (displayName !== undefined) displayName += text.slice(0, 512 - displayName.length);
    if (!programme || !field) return;
    programme.item[field] += text.slice(0, TEXT_LIMIT[field] - programme.item[field].length);
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (depth === 3) {
      field = undefined;
      if (definition && displayName !== undefined) {
        const key = matchingName(displayName);
        if (byName.has(key)) definition.names.add(key);
        displayName = undefined;
      }
    }
    if (depth === 2 && definition) {
      const { id, names } = definition;
      definition = undefined;
      const matches: RankedChannel[] = [];
      for (const name of names) matches.push(...(byName.get(name) ?? []));
      bind(id, matches);
      const active = matches.filter(({ channel, rank }) => {
        const binding = bindings.get(channel.key);
        return binding?.id === id && binding.rank === rank;
      });
      if (active.length) aliases.set(id, active);
    }
    if (depth === 2 && programme) {
      const { channel: id, matches, item } = programme;
      programme = undefined;
      item.title = item.title.trim();
      item.description = item.description.trim();
      if (item.title) {
        for (const { channel, rank } of matches) {
          const binding = bindings.get(channel.key);
          if (binding?.id !== id || binding.rank !== rank) continue;
          const startTimestamp = item.startTimestamp + channel.shiftSeconds;
          const stopTimestamp = item.stopTimestamp + channel.shiftSeconds;
          if (
            stopTimestamp <= Math.max(startTimestamp, now) ||
            startTimestamp >= now + LOOKAHEAD_SECONDS ||
            !reserveChannel(feed, channel.key, preferred)
          )
            continue;
          const items = feed.index.get(channel.key) ?? [];
          const programmeId = String(startTimestamp);
          if (items.some((held) => held.id === programmeId)) continue;
          items.push({ ...item, id: programmeId, startTimestamp, stopTimestamp });
          items.sort((left, right) => left.startTimestamp - right.startTimestamp);
          if (items.length > MAX_PROGRAMMES) items.pop();
          feed.index.set(channel.key, items);
        }
      }
    }
    depth -= 1;
  });
  return parser;
}

function xzDecoder(write: (bytes: Uint8Array) => void) {
  const context = create_context();
  // xz-decompress's context starts with the buffer size and an xz_buf of 32-bit words.
  const [size, input] = new Uint32Array(memory.buffer, context, 2);
  const run = (length: number) => {
    supply_input(context, length);
    for (;;) {
      const status = get_next_output(context);
      if (status > 1) throw new Error("Invalid or unsupported XZ guide");
      // The decoder can grow its dictionary and replace the underlying buffer.
      const view = new Uint32Array(memory.buffer, context, 6);
      const outputLength = view[5];
      if (outputLength) {
        write(new Uint8Array(memory.buffer, view[4], outputLength));
        view[5] = 0;
      }
      if (status === 1) return true;
      if (view[2] === length && outputLength < size) return false;
    }
  };
  return {
    write(bytes: Uint8Array) {
      for (let offset = 0; offset < bytes.length; offset += size) {
        const part = bytes.subarray(offset, offset + size);
        new Uint8Array(memory.buffer, input, part.length).set(part);
        run(part.length);
      }
    },
    finish() {
      if (!run(0)) throw new Error("Incomplete XZ guide");
    },
    close: () => destroy_context(context),
  };
}

function gzipDecoder(write: (bytes: Uint8Array) => void) {
  const create = () => {
    const decoder = new Inflate({ windowBits: 31, chunkSize: 65_536 });
    decoder.onData = write;
    return decoder;
  };
  let decoder = create();
  return {
    write(bytes: Uint8Array) {
      if (decoder.ended) decoder = create();
      if (!decoder.push(bytes)) throw new Error("Invalid GZIP guide");
    },
    finish() {
      if (!decoder.ended) decoder.push(new Uint8Array(), true);
      if (!decoder.ended || decoder.err) throw new Error("Incomplete GZIP guide");
    },
  };
}

async function readFeed(
  url: string,
  channels: readonly XmltvChannel[],
  now: number,
  signal: AbortSignal,
  preferred: ReadonlySet<string>,
) {
  const response = await fetch(url, { credentials: "omit", signal });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Guide response has no body");
  const feed = emptyIndex();
  const parser = xmltvParser(channels, now, feed, preferred);
  const text = new TextDecoder("utf-8", { fatal: true });
  let received = 0;
  let decoded = 0;
  const write = (part: Uint8Array) => {
    decoded += part.length;
    if (decoded > MAX_FEED_BYTES) throw new Error("Guide is too large");
    parser.write(text.decode(part, { stream: true }));
  };
  let xz: ReturnType<typeof xzDecoder> | undefined;
  let gzip: ReturnType<typeof gzipDecoder> | undefined;
  try {
    if (!response.ok) throw new Error("Guide request failed");
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      if (received === 0) {
        // Neither compression signature can begin UTF-8 XML. Each decoder validates its header.
        if (value[0] === 0xfd) xz = xzDecoder(write);
        if (value[0] === 0x1f) gzip = gzipDecoder(write);
      }
      received += value.length;
      if (received > MAX_FEED_BYTES) throw new Error("Guide is too large");
      if (xz) xz.write(value);
      else if (gzip) gzip.write(value);
      else write(value);
    }
    xz?.finish();
    gzip?.finish();
    parser.write(text.decode()).close();
    return feed;
  } finally {
    xz?.close();
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readXmltvIndex({
  urls,
  channels,
  preferredKeys = [],
  now,
  feedTimeoutMs,
}: XmltvRequest): Promise<XmltvResult> {
  const preferred = new Set(preferredKeys.slice(0, MAX_CHANNELS));
  const result = emptyIndex();
  let loaded = false;
  let failedFeeds = false;
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), feedTimeoutMs);
    try {
      const feed = await readFeed(url, channels, now, controller.signal, preferred);
      loaded = true;
      for (const key of feed.omitted) result.omitted.add(key);
      for (const [id, items] of feed.index) {
        const rank = feed.ranks.get(id) ?? 0;
        if (result.index.has(id) && (result.ranks.get(id) ?? 0) <= rank) continue;
        if (!reserveChannel(result, id, preferred)) continue;
        result.index.set(id, items);
        result.ranks.set(id, rank);
      }
    } catch {
      failedFeeds = true;
      // One advertised feed can fail while the other channels still have a working guide.
    } finally {
      clearTimeout(timer);
    }
  }
  if (!loaded) throw new Error("Playlist guide is unavailable");
  for (const key of result.index.keys()) result.omitted.delete(key);
  return { index: result.index, omitted: result.omitted, failedFeeds };
}
