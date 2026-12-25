import { SaxesParser } from "saxes";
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
export type XmltvRequest = {
  urls: readonly string[];
  channelIds: string[];
  now: number;
  feedTimeoutMs: number;
};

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

function xmltvParser(channelIds: ReadonlySet<string>, now: number, index: XmltvIndex) {
  const parser = new SaxesParser();
  let depth = 0;
  let attributeCount = 0;
  let programme: { channel: string; item: Programme } | undefined;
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
    if (depth === 2 && name === "programme" && channelIds.has(attributes.channel)) {
      const start = attributes.start ?? "";
      const end = attributes.stop ?? "";
      const startTimestamp = timestamp(start);
      const stopTimestamp = timestamp(end);
      if (
        startTimestamp === undefined ||
        stopTimestamp === undefined ||
        stopTimestamp <= Math.max(startTimestamp, now) ||
        startTimestamp >= now + LOOKAHEAD_SECONDS
      )
        return;
      programme = {
        channel: attributes.channel,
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
    if (!programme || !field) return;
    programme.item[field] += text.slice(0, TEXT_LIMIT[field] - programme.item[field].length);
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (depth === 3) field = undefined;
    if (depth === 2 && programme) {
      const { channel, item } = programme;
      programme = undefined;
      item.title = item.title.trim();
      item.description = item.description.trim();
      if (item.title && (index.has(channel) || index.size < MAX_CHANNELS)) {
        const items = index.get(channel) ?? [];
        if (!items.some((held) => held.id === item.id)) {
          items.push(item);
          items.sort((left, right) => left.startTimestamp - right.startTimestamp);
          if (items.length > MAX_PROGRAMMES) items.pop();
          index.set(channel, items);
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

async function readFeed(
  url: string,
  channelIds: ReadonlySet<string>,
  now: number,
  signal: AbortSignal,
) {
  const response = await fetch(url, { credentials: "omit", signal });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Guide response has no body");
  const index: XmltvIndex = new Map();
  const parser = xmltvParser(channelIds, now, index);
  const text = new TextDecoder("utf-8", { fatal: true });
  let received = 0;
  let decoded = 0;
  const write = (part: Uint8Array) => {
    decoded += part.length;
    if (decoded > MAX_FEED_BYTES) throw new Error("Guide is too large");
    parser.write(text.decode(part, { stream: true }));
  };
  let xz: ReturnType<typeof xzDecoder> | undefined;
  try {
    if (!response.ok) throw new Error("Guide request failed");
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      // 0xfd starts XZ's magic bytes and cannot start UTF-8 XML. The decoder checks the header.
      if (received === 0 && value[0] === 0xfd) xz = xzDecoder(write);
      received += value.length;
      if (received > MAX_FEED_BYTES) throw new Error("Guide is too large");
      if (xz) xz.write(value);
      else write(value);
    }
    xz?.finish();
    parser.write(text.decode()).close();
    return index;
  } finally {
    xz?.close();
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readXmltvIndex({
  urls,
  channelIds,
  now,
  feedTimeoutMs,
}: XmltvRequest): Promise<XmltvIndex> {
  const wanted = new Set(channelIds);
  const index: XmltvIndex = new Map();
  let loaded = false;
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), feedTimeoutMs);
    try {
      const feed = await readFeed(url, wanted, now, controller.signal);
      loaded = true;
      for (const [id, items] of feed) {
        if (index.size < MAX_CHANNELS && !index.has(id)) index.set(id, items);
      }
    } catch {
      // One advertised feed can fail while the other channels still have a working guide.
    } finally {
      clearTimeout(timer);
    }
  }
  if (!loaded) throw new Error("Playlist guide is unavailable");
  return index;
}
