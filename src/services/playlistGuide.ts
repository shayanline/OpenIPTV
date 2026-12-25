import type { Channel, ChannelEpg } from "../types";
import * as disk from "./disk";
import GuideWorker from "./guide-worker?worker";
import {
  type BuiltGuide,
  createGuideProcessor,
  guideBucket,
  guideHash,
  type GuideRequest,
  rowsFrom,
} from "./guideBuilder";
import { whenIdle } from "./idle";
import { requestUrl } from "./requestUrl";
import { blobBytes, blobText } from "./slices";
import type { XtreamProgramme } from "./xtream";
import { guideName, type WantedChannel } from "./xmltv";

/**
 * The programme guide an M3U playlist points at.
 *
 * The file is fetched whole, because XMLTV offers no other way, and kept as buckets of
 * channels on disk. Opening one channel then reads a sixty fourth of it, and a launch within
 * half a day reads nothing from the network at all.
 */
const VERSION = 3;
const FRESH_MS = 12 * 60 * 60 * 1000;
/** After a failure, how long until something that merely wants a guide may ask again. */
const RETRY_MS = 15 * 1000;
/** The same for refreshing a guide that is there, and for one the disk did not keep. */
const REFRESH_RETRY_MS = 20 * 60 * 1000;
/** How long a guide counts as fresh when one of its files did not come in whole. */
const PARTIAL_MS = 4 * 60 * 60 * 1000;
/** How old a whole guide may get before part of a newer one is the better of the two. */
const OUTDATED_MS = 36 * 60 * 60 * 1000;
const DOWNLOAD_MS = 10 * 60 * 1000;
/** How long an address may send nothing before the next one gets its turn. */
const SILENCE_MS = 2 * 60 * 1000;
/** And how much longer for working through what came in, before the worker is taken to hang. */
const FINISH_MS = 5 * 60 * 1000;

interface GuideIndex {
  version: number;
  at: number;
  signature: number;
  /** A file is missing from it, or came in short. */
  partial?: boolean;
  matches: Record<string, string>;
}

interface Guide {
  index: GuideIndex | null;
  /** Buckets not on disk yet, or that it would not take. */
  memory: Map<number, Uint8Array>;
  /** The latest write to disk, which may still be under way. */
  writing: Promise<unknown> | null;
  refreshing: { signature: number; done: Promise<void>; controller: AbortController } | null;
  /** When a refresh may start again, after one that did not bring a whole guide. */
  nextTry: number;
  /** The same for one only started because a bucket was gone from the disk. */
  nextRestore: number;
  /** How often everything asked of it until then was called off. */
  calledOff: number;
  failure: unknown;
}

interface GuideEngine {
  send(request: GuideRequest): Promise<unknown>;
  close(): void;
}

const guides = new Map<string, Promise<Guide>>();
/** When the viewer last asked for a playlist to be brought up to date, by its id. */
const outdated = new Map<string, number>();
const signatures = new WeakMap<readonly Channel[], number>();

const prefixOf = (playlistId: string) => `guide:${playlistId}:`;

/* The playlist is part of it, because what is kept is only what that playlist's channels use. */
const storageKey = (playlistId: string, { guideUrls }: ChannelEpg) =>
  prefixOf(playlistId) + guideHash(guideUrls.join("\n")).toString(16);

/* Joined by what no line of a playlist can contain, since names are full of everything else. */
const wantedKey = ({ tvgId, names }: ChannelEpg) =>
  [tvgId.trim(), ...names.map(guideName)].join("\n").toLowerCase();

function wantedFrom(channels: readonly Channel[]): WantedChannel[] {
  const wanted = new Map<string, WantedChannel>();
  for (const { epg } of channels) {
    if (!epg) continue;
    const key = wantedKey(epg);
    const held = wanted.get(key);
    const archiveDays = Math.max(held?.archiveDays ?? 0, epg.archive?.days ?? 0);
    const [least, most] = held?.shiftSeconds ?? [epg.shiftSeconds, epg.shiftSeconds];
    wanted.set(key, {
      key,
      id: epg.tvgId.trim(),
      names: [...epg.names],
      archiveDays,
      shiftSeconds: [Math.min(least, epg.shiftSeconds), Math.max(most, epg.shiftSeconds)],
    });
  }
  return [...wanted.values()];
}

/** Changes when the playlist asks for other channels, or for another span of one. */
function signatureOf(channels: readonly Channel[]): number {
  let signature = signatures.get(channels);
  if (signature === undefined) {
    const parts = new Set<string>();
    for (const { epg } of channels) {
      if (epg) parts.add(`${wantedKey(epg)}:${epg.archive?.days ?? 0}:${epg.shiftSeconds}`);
    }
    // Order is the viewer's to change and says nothing about which programmes are needed.
    signature = guideHash([...parts].sort().join("\n"));
    signatures.set(channels, signature);
  }
  return signature;
}

function openGuide(key: string): Promise<Guide> {
  let guide = guides.get(key);
  if (!guide) {
    guide = disk
      .read(`${key}:index`)
      .then(async (saved) => {
        if (!(saved instanceof Blob)) return null;
        const index = JSON.parse(await blobText(saved)) as GuideIndex;
        return index.version === VERSION && index.matches ? index : null;
      })
      .catch(() => null)
      .then((index) => ({
        index,
        memory: new Map(),
        writing: null,
        refreshing: null,
        nextTry: 0,
        nextRestore: 0,
        calledOff: 0,
        failure: null,
      }));
    guides.set(key, guide);
  }
  return guide;
}

function inlineEngine(): GuideEngine {
  const process = createGuideProcessor();
  return {
    async send(request) {
      // A breath between pieces, since here every one of them is on the interface's thread.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return process(request);
    },
    close() {},
  };
}

function workerEngine(): GuideEngine {
  const worker = new GuideWorker();
  let settle: { resolve(value: unknown): void; reject(error: unknown): void } | null = null;
  let closed = false;
  worker.onmessage = ({ data }: MessageEvent<{ result?: unknown; error?: string }>) => {
    const waiting = settle;
    settle = null;
    if (data.error) waiting?.reject(new Error(data.error));
    else waiting?.resolve(data.result);
  };
  worker.onerror = worker.onmessageerror = () => {
    settle?.reject(new Error("The guide worker stopped"));
    settle = null;
  };
  return {
    send: (request) =>
      new Promise((resolve, reject) => {
        if (closed) {
          reject(new Error("The guide worker is gone"));
          return;
        }
        settle = { resolve, reject };
        const own =
          request.kind === "push" &&
          request.bytes.byteLength === request.bytes.buffer.byteLength;
        worker.postMessage(request, own ? [request.bytes.buffer as ArrayBuffer] : []);
      }),
    close() {
      closed = true;
      worker.terminate();
      // It will not answer now, and whoever waits for it would wait for ever.
      settle?.reject(new Error("The guide worker was stopped"));
      settle = null;
    },
  };
}

/** The worker if this host runs one, which a widget on an old set is not certain to. */
async function engineFor(start: GuideRequest): Promise<GuideEngine> {
  let engine: GuideEngine | null = null;
  let timer = 0;
  try {
    engine = workerEngine();
    await Promise.race([
      engine.send(start),
      new Promise((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("No answer from the worker")), 5000);
      }),
    ]);
    return engine;
  } catch {
    engine?.close();
    const inline = inlineEngine();
    await inline.send(start);
    return inline;
  } finally {
    window.clearTimeout(timer);
  }
}

async function feed(engine: GuideEngine, url: string, signal: AbortSignal, silence: number) {
  const request = new AbortController();
  const stop = () => request.abort();
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop);
  /** Only the waiting counts, not what a slow television does with what came. */
  const answer = async <T>(waiting: Promise<T>): Promise<T> => {
    const silent = window.setTimeout(stop, silence);
    try {
      return await waiting;
    } finally {
      window.clearTimeout(silent);
    }
  };
  try {
    const response = await answer(
      fetch(requestUrl(url), { cache: "no-cache", signal: request.signal }),
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!response.body) return;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await answer(reader.read());
        if (done) return;
        await engine.send({ kind: "push", bytes: value });
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * Move a guide from memory to disk, a bucket at a time and in spare moments.
 *
 * The index goes last, so a launch never finds one that promises buckets still unwritten. A
 * bucket the disk refuses stays in memory, and then there is no index to find either.
 */
async function save(key: string, guide: Guide, index: GuideIndex) {
  const write = (name: string | number, content: BlobPart) => {
    const written = disk.write(`${key}:${name}`, new Blob([content]), "guide");
    guide.writing = written;
    return written;
  };
  for (const [bucket, content] of [...guide.memory]) {
    await new Promise<void>((resolve) => whenIdle(resolve, 2000));
    if (guide.index !== index) return;
    const written = await write(bucket, content as BlobPart);
    // What is in memory may be a newer guide's by now, which has not been written yet.
    if (guide.index !== index) return;
    if (written) guide.memory.delete(bucket);
  }
  if (!guide.memory.size) await write("index", JSON.stringify(index));
}

async function download(
  key: string,
  guide: Guide,
  channels: readonly Channel[],
  urls: readonly string[],
  controller: AbortController,
) {
  let engine: GuideEngine | null = null;
  // Running out of time ends the fetching only, and what came in until then is still used.
  const fetching = new AbortController();
  const stop = () => {
    fetching.abort();
    engine?.close();
  };
  const late = window.setTimeout(() => fetching.abort(), DOWNLOAD_MS);
  const stuck = window.setTimeout(stop, DOWNLOAD_MS + FINISH_MS);
  controller.signal.addEventListener("abort", stop);
  const stillWanted = () => {
    if (controller.signal.aborted) throw new Error("The guide was called off");
  };
  try {
    engine = await engineFor({
      kind: "start",
      wanted: wantedFrom(channels),
      now: Math.floor(Date.now() / 1000),
    });
    stillWanted();
    let failure: unknown = null;
    for (const url of urls) {
      try {
        // The last one keeps nobody waiting, so it may take all the time there is.
        const silence = url === urls[urls.length - 1] ? DOWNLOAD_MS : SILENCE_MS;
        await feed(engine, url, fetching.signal, silence);
      } catch (error) {
        failure = error ?? new Error("The guide could not be read");
      }
      stillWanted();
      // A few bytes that are no guide are only found out here, and cost no other file.
      const whole = await engine.send({ kind: "endFile" }).catch(() => false);
      if (!whole) failure = failure ?? new Error("The guide was cut short");
    }
    const built = (await engine.send({ kind: "finish" })) as BuiltGuide;
    stillWanted();
    if (!built.seen) throw failure ?? new Error("The guide holds no programmes");
    // Half a guide is better than none, and worse than yesterday's whole one.
    const held = guide.index;
    if (failure && held && !held.partial && Date.now() - held.at < OUTDATED_MS) {
      // It cost a whole download to find out, so the next look is not soon.
      guide.nextTry = Date.now() + PARTIAL_MS;
      throw failure;
    }

    const index: GuideIndex = {
      version: VERSION,
      at: Date.now(),
      ...(failure ? { partial: true } : {}),
      signature: signatureOf(channels),
      matches: built.matches,
    };
    // What the disk would not take is all in memory, and there is no room there for two.
    for (const opened of guides.values()) {
      void opened.then((other) => {
        if (other === guide || !other.memory.size) return;
        other.index = null;
        other.memory.clear();
      });
    }
    guide.index = index;
    guide.memory = new Map(built.buckets.map((content, bucket) => [bucket, content]));
    guide.nextTry = 0;
    void save(key, guide, index);
  } finally {
    window.clearTimeout(late);
    window.clearTimeout(stuck);
    controller.signal.removeEventListener("abort", stop);
    engine?.close();
  }
}

/** Fetch the guide for these channels, or join a fetch for the same ones already under way. */
async function refresh(
  key: string,
  guide: Guide,
  urls: readonly string[],
  channels: readonly Channel[],
  calledOff: number,
): Promise<void> {
  const signature = signatureOf(channels);
  while (guide.refreshing) {
    const { signature: asked, controller: running, done } = guide.refreshing;
    if (asked === signature && !running.signal.aborted) return done;
    // One for an earlier state of the playlist. Its answer would lack what changed since.
    guide.refreshing.controller.abort();
    await guide.refreshing.done.catch(() => {});
  }
  // While this was still reading what the disk holds, or waiting for the one before it.
  if (guide.calledOff !== calledOff) throw new Error("The guide was called off");
  // A playlist has one guide at a time, so any other still coming in is one it no longer names.
  for (const opened of guides.values()) {
    void opened.then((other) => {
      if (other !== guide) callOff(other);
    });
  }
  const controller = new AbortController();
  const done = download(key, guide, channels, urls, controller).then(
    () => {
      guide.failure = null;
      guide.refreshing = null;
    },
    (error) => {
      guide.refreshing = null;
      if (!controller.signal.aborted) {
        guide.failure = error;
        guide.nextTry = Math.max(
          guide.nextTry,
          Date.now() + (guide.index ? REFRESH_RETRY_MS : RETRY_MS),
        );
      }
      throw error;
    },
  );
  guide.refreshing = { signature, done, controller };
  return done;
}

async function rowsFor(key: string, guide: Guide, id: string) {
  const bucket = guideBucket(id);
  try {
    const held = guide.memory.get(bucket);
    if (held) return rowsFrom(held, id);
    const saved = await disk.read(`${key}:${bucket}`);
    return saved instanceof Blob ? rowsFrom(await blobBytes(saved), id) : null;
  } catch {
    return null;
  }
}

export interface PlaylistGuideRequest {
  playlistId: string;
  channel: Channel;
  /** Everything the playlist shows, since one download serves all of it. */
  channels: readonly Channel[];
  /** The viewer asked, so a recent failure is no reason to wait. */
  force?: boolean;
  /** A newer guide has arrived behind the one that was answered with. */
  onRefreshed?: () => void;
  /** Whether anybody still waits for the answer, which may be minutes after it was asked for. */
  isWanted?: () => boolean;
}

/** Every programme the guide holds for a channel, oldest first. */
export async function loadPlaylistGuide({
  playlistId,
  channel,
  channels,
  force = false,
  onRefreshed,
  isWanted = () => true,
}: PlaylistGuideRequest): Promise<XtreamProgramme[]> {
  const epg = channel.epg;
  if (!epg?.guideUrls.length) return [];
  const key = storageKey(playlistId, epg);
  const guide = await openGuide(key);
  const { calledOff } = guide;
  const wanted = wantedKey(epg);
  const mayTry = () => force || Date.now() >= guide.nextTry;

  const rows = async () => {
    const id = guide.index?.matches[wanted];
    return id === undefined ? [] : rowsFor(key, guide, id);
  };
  const changed = !guide.index || guide.index.signature !== signatureOf(channels);
  const freshFor = guide.index?.partial ? PARTIAL_MS : FRESH_MS;
  const at = guide.index?.at ?? 0;
  const stale =
    changed || Date.now() - at > freshFor || at < (outdated.get(playlistId) ?? 0);
  let held = await rows();
  const now = Date.now() / 1000;
  // A guide that stops before now, or does not know the channel, has nothing worth showing.
  const useful = !!held?.some((row) => row[1] + epg.shiftSeconds > now);
  // A missing bucket made room for something else, and only a new download brings it back.
  const lost = held === null;

  // And until then this is no longer the whole guide that half a one must not replace.
  if (lost && guide.index) guide.index.partial = true;

  if (lost && !stale) {
    // Asked for once. A bucket the disk keeps dropping must not cost a download per visit.
    if (!force && !guide.refreshing && Date.now() < guide.nextRestore) {
      throw new Error("The guide was not kept");
    }
    guide.nextRestore = Date.now() + REFRESH_RETRY_MS;
  }

  if (!useful && (stale || lost)) {
    if (mayTry()) {
      try {
        await refresh(key, guide, epg.guideUrls, channels, calledOff);
        // Unpacking every channel passed by during a download would hold up the interface.
        if (!isWanted()) return [];
        held = await rows();
      } catch (error) {
        if (!held?.length) throw error;
      }
    } else if (!held?.length && guide.failure) throw guide.failure;
  } else if (stale && mayTry()) {
    // What is held is still worth showing while a newer one arrives.
    refresh(key, guide, epg.guideUrls, channels, calledOff).then(onRefreshed, () => {});
  }

  return (held ?? []).map(([start, stop, title, description]) => ({
    id: `${start}`,
    title,
    description,
    start: "",
    end: "",
    startTimestamp: start + epg.shiftSeconds,
    stopTimestamp: stop + epg.shiftSeconds,
    archived: !!epg.archive,
  }));
}

function callOff(guide: Guide) {
  guide.calledOff += 1;
  guide.refreshing?.controller.abort();
}

/** Call off downloads nobody is waiting for any more. What is stored stays. */
export function cancelPlaylistGuides() {
  for (const opened of guides.values()) void opened.then(callOff);
}

/** Have the guide fetched again when it is next wanted, though it may still be fresh. */
export function expirePlaylistGuide(playlistId: string) {
  // Beside the guide's own age, which decides whether half a newer one may replace it.
  outdated.set(playlistId, Date.now());
  for (const [key, opened] of guides) {
    if (!key.startsWith(prefixOf(playlistId))) continue;
    void opened.then((guide) => {
      guide.nextTry = 0;
    });
  }
}

/** Forget a playlist's guide, or every guide, on disk and here. */
export async function forgetPlaylistGuides(playlistId?: string): Promise<void> {
  const prefix = playlistId === undefined ? "guide:" : prefixOf(playlistId);
  const writes: Promise<unknown>[] = [];
  for (const [key, opened] of [...guides]) {
    if (!key.startsWith(prefix)) continue;
    guides.delete(key);
    writes.push(
      opened.then((guide) => {
        callOff(guide);
        // Which also stops a save, since that only goes on for the index it began with.
        guide.index = null;
        return guide.writing;
      }),
    );
  }
  // One under way would otherwise arrive after everything was removed.
  await Promise.all(writes);
  await disk.forget((key) => key.startsWith(prefix));
}

/** Whether a cache entry is the guide of a playlist that is no longer there. */
export const isOrphanedGuide = (key: string, playlistIds: readonly string[]) =>
  key.startsWith("guide:") && !playlistIds.some((id) => key.startsWith(prefixOf(id)));
