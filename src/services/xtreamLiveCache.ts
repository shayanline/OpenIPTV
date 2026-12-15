import type { Channel } from "../types";
import { blobText, createWorkSlicer } from "./slices";
import type { XtreamSource } from "./playlistUrl";
import {
  restoreXtreamLiveAddress,
  xtreamLiveChannel,
  xtreamLiveOrigin,
  type XtreamLiveFields,
} from "./xtream";

/**
 * The launch copy of an Xtream Live catalogue, kept as small as the facts allow.
 *
 * A normalized channel repeats the account credentials in two playback addresses and repeats
 * the playlist id in its own id, so roughly three quarters of it can be rebuilt from the saved
 * source. Only the provider facts are stored, one JSON array per line after a header line, as
 * a UTF-8 Blob, which the cache counts at one byte per ASCII character rather than two. That
 * keeps tens of thousands of channels inside the catalogue budget and keeps credentials out
 * of the cached record. Line framing lets decoding yield between records.
 *
 * Entries written as a JSON string of complete channels are still read, so an update does not
 * cost anyone a launch from the network.
 */
const FORMAT = 2;

type CachedLive = [string, string, string, string, number, number, string];

const fields = (channel: Channel): CachedLive | null => {
  const xtream = channel.xtream;
  if (!xtream?.streamId || !xtream.categoryKey.startsWith("live:")) return null;
  return [
    xtream.streamId,
    channel.name,
    channel.logo,
    xtream.categoryKey.slice(5),
    channel.number,
    xtream.archiveDays,
    xtream.directSource,
  ];
};

const record = (value: unknown): XtreamLiveFields | null => {
  if (!Array.isArray(value) || value.length !== 7) return null;
  const [streamId, name, logo, categoryId, number, archiveDays, directSource] = value;
  if (
    typeof streamId !== "string" ||
    !streamId ||
    typeof name !== "string" ||
    typeof logo !== "string" ||
    typeof categoryId !== "string" ||
    typeof directSource !== "string" ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    !Number.isSafeInteger(archiveDays) ||
    archiveDays < 0
  ) {
    return null;
  }
  return { streamId, name, logo, categoryId, number, archiveDays, directSource };
};

/** Encode Live channels for the launch cache, yielding between short slices of work. */
export async function encodeXtreamLiveCache(
  channels: readonly Channel[],
  fallbackStreamOrigin?: string,
): Promise<Blob> {
  const slicer = createWorkSlicer();
  const parts = [
    `${JSON.stringify({ format: FORMAT, ...(fallbackStreamOrigin ? { fallbackStreamOrigin } : {}) })}\n`,
  ];
  let lines: string[] = [];
  for (const channel of channels) {
    const value = fields(channel);
    if (value) lines.push(JSON.stringify(value));
    if (slicer.due()) {
      if (lines.length) parts.push(`${lines.join("\n")}\n`);
      lines = [];
      await slicer.pause();
    }
  }
  if (lines.length) parts.push(`${lines.join("\n")}\n`);
  return new Blob(parts, { type: "application/x-ndjson" });
}

/**
 * Rebuild Live channels from either cache format, or answer null when the entry is unusable.
 * `cancelled` is consulted between slices, and a cancelled decode also answers null, so a
 * caller must check its own ownership before treating null as a missing cache.
 */
export async function decodeXtreamLiveCache(
  value: Blob | string | null,
  source: XtreamSource,
  playlistId: string,
  cancelled: () => boolean = () => false,
): Promise<Channel[] | null> {
  if (value == null) return null;
  const slicer = createWorkSlicer();
  if (typeof value === "string") {
    let legacy: unknown;
    try {
      legacy = JSON.parse(value);
    } catch {
      return null;
    }
    if (!Array.isArray(legacy)) return null;
    const origin = xtreamLiveOrigin(source).streamOrigin;
    const restored: Channel[] = [];
    for (const channel of legacy as Channel[]) {
      if (!channel || typeof channel !== "object") return null;
      restored.push(restoreXtreamLiveAddress(source, channel, origin));
      if (slicer.due()) {
        await slicer.pause();
        if (cancelled()) return null;
      }
    }
    return restored;
  }
  let text: string;
  try {
    text = await blobText(value);
  } catch {
    return null;
  }
  if (cancelled()) return null;
  const lines = text.split("\n");
  let header: unknown;
  try {
    header = JSON.parse(lines[0]);
  } catch {
    return null;
  }
  if (!header || typeof header !== "object" || (header as { format?: unknown }).format !== FORMAT)
    return null;
  const fallback = (header as { fallbackStreamOrigin?: unknown }).fallbackStreamOrigin;
  const origin = xtreamLiveOrigin(source, typeof fallback === "string" ? fallback : undefined);
  const channels: Channel[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    let parsed: XtreamLiveFields | null;
    try {
      parsed = record(JSON.parse(line));
    } catch {
      return null;
    }
    if (!parsed) return null;
    channels.push(xtreamLiveChannel(origin, playlistId, parsed));
    if (slicer.due()) {
      await slicer.pause();
      if (cancelled()) return null;
    }
  }
  return cancelled() ? null : channels;
}
