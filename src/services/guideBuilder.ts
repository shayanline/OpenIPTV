import { deflateSync, Gunzip, inflateSync } from "fflate";
import {
  fit,
  type Present,
  type ProgrammeRow,
  textBytes,
  tidyRows,
  type WantedChannel,
  XmltvReader,
} from "./xmltv";

/**
 * Guide files as bytes, in any of the shapes providers serve them, to programmes in buckets.
 *
 * It runs in a worker where there is one and on the main thread where there is not, so it
 * touches neither the network nor the disk.
 */
export const GUIDE_BUCKETS = 64;
/** A guide this long is not one, and reading on would only hold the connection open. */
const MAX_UNPACKED_BYTES = 800 * 1024 * 1024;
/** Enough of a file to tell what it is, and which encoding it names, also once it is packed. */
const HEAD_BYTES = 1024;
/** Unpacked a little at a time, so that a small piece cannot turn into a huge one at once. */
const UNPACK_BYTES = 16 * 1024;
/**
 * What a guide may come to on disk. Less than there is for guides, which would otherwise drop
 * the first bucket to take the last.
 */
export const PACKED_BYTES = 22 * 1024 * 1024;

export interface BuiltGuide {
  matches: Record<string, string>;
  /** Every programme in the files, wanted or not, which tells a guide from an error page. */
  seen: number;
  /** Packed programmes, several channels to a bucket, which rowsFrom takes apart again. */
  buckets: Uint8Array[];
}

export function guideHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export const guideBucket = (id: string) => guideHash(id) % GUIDE_BUCKETS;

/**
 * A bucket is a list of what it holds and where, then the pieces themselves. Each is packed on
 * its own, so that opening a channel unpacks that channel and nothing beside it.
 */
type Contents = Record<string, [offset: number, length: number]>;

function bucketOf(channels: readonly [string, Uint8Array][]): Uint8Array {
  // The ids are the file's, and one may be called what every plain object already has.
  const contents: Contents = Object.create(null);
  let size = 0;
  for (const [id, piece] of channels) {
    contents[id] = [size, piece.length];
    size += piece.length;
  }
  const list = new TextEncoder().encode(JSON.stringify(contents));
  const bucket = new Uint8Array(4 + list.length + size);
  new DataView(bucket.buffer).setUint32(0, list.length);
  bucket.set(list, 4);
  for (const [id, piece] of channels) bucket.set(piece, 4 + list.length + contents[id][0]);
  return bucket;
}

const pack = (rows: ProgrammeRow[]) =>
  // A low level gets most of it for a fraction of the time.
  deflateSync(new TextEncoder().encode(JSON.stringify(rows)), { level: 3 });

const unpack = (piece: Uint8Array) =>
  JSON.parse(new TextDecoder().decode(inflateSync(piece))) as ProgrammeRow[];

/** One channel's programmes out of its bucket, in order. Throws on a bucket that is damaged. */
export function rowsFrom(bucket: Uint8Array, id: string): ProgrammeRow[] {
  const length = new DataView(bucket.buffer, bucket.byteOffset).getUint32(0);
  const contents = JSON.parse(
    new TextDecoder().decode(bucket.subarray(4, 4 + length)),
  ) as Contents;
  if (!Object.prototype.hasOwnProperty.call(contents, id)) return [];
  const [offset, size] = contents[id];
  const at = 4 + length + offset;
  return tidyRows(unpack(bucket.subarray(at, at + size)));
}

interface KeptChannel {
  pieces: Uint8Array[];
  /** How much text is in them, and how much there may be. */
  text: number;
  share: number;
  present: Present;
}

export class GuideBuilder {
  private readonly reader: XmltvReader;
  private gunzip: Gunzip | null = null;
  private decoder: TextDecoder | null = null;
  private unpacked = 0;
  private padded = false;
  /** Programmes in the files before this one. */
  private seen = 0;
  /** The first bytes of a file, held until there are enough to tell what it is, and then null. */
  private head: Uint8Array | null = new Uint8Array(0);

  private readonly kept = new Map<string, KeptChannel>();

  constructor(wanted: readonly WantedChannel[], now: number) {
    this.reader = new XmltvReader(wanted, now, (...kept) => this.add(...kept));
  }

  /** Packed as it comes, since a thousand channels are more than a television has to spare. */
  private add(id: string, rows: ProgrammeRow[], share: number, present: Present) {
    let held = this.kept.get(id);
    if (!held) {
      held = { pieces: [], text: 0, share, present };
      this.kept.set(id, held);
    }
    // What has to go depends on all of a channel's programmes, so they are looked at together.
    // Not at every piece, because a file sorted by time brings a channel in dozens of them.
    const text = held.text + textBytes(rows);
    if (text > share * (held.pieces.length ? 2 : 1)) {
      this.repack(held, share, rows);
      return;
    }
    held.pieces.push(pack(rows));
    held.text = text;
  }

  push(bytes: Uint8Array) {
    if (!this.head) {
      this.unpack(bytes);
      return;
    }
    const joined = new Uint8Array(this.head.length + bytes.length);
    joined.set(this.head);
    joined.set(bytes, this.head.length);
    this.head = joined;
    if (joined.length >= HEAD_BYTES) this.start(joined);
  }

  private start(head: Uint8Array) {
    this.head = null;
    if (head[0] === 0xfd && head[1] === 0x37 && head[2] === 0x7a) {
      throw new Error("XZ guides are not supported");
    }
    if (head[0] === 0x50 && head[1] === 0x4b) throw new Error("ZIP guides are not supported");
    if (head[0] === 0x1f && head[1] === 0x8b) {
      this.gunzip = new Gunzip((chunk) => this.read(chunk));
    }
    this.unpack(head);
  }

  private unpack(bytes: Uint8Array) {
    if (!this.gunzip) {
      this.read(bytes);
      return;
    }
    for (let at = 0; at < bytes.length && !this.padded; at += UNPACK_BYTES) {
      try {
        this.gunzip.push(bytes.subarray(at, at + UNPACK_BYTES));
      } catch (error) {
        // Some files are padded after their end, which gzip itself passes over too.
        if (!this.reader.closed) throw error;
        this.padded = true;
      }
    }
  }

  private read(bytes: Uint8Array) {
    if (!bytes.length) return;
    this.unpacked += bytes.length;
    if (this.unpacked > MAX_UNPACKED_BYTES) throw new Error("The guide is too large");
    if (!this.decoder) this.decoder = decoderFor(bytes);
    this.reader.push(this.decoder.decode(bytes, { stream: true }));
  }

  /** Whether the file came in to its end, and with something in it. */
  endFile(): boolean {
    try {
      if (this.head?.length) this.start(this.head);
      if (this.decoder) this.reader.push(this.decoder.decode());
      return this.reader.closed && this.reader.programmesSeen > this.seen;
    } finally {
      // Also after a file that is not a guide, or the next one would be read as part of it.
      this.gunzip = null;
      this.decoder = null;
      this.unpacked = 0;
      this.padded = false;
      this.seen = this.reader.programmesSeen;
      this.head = new Uint8Array(0);
      this.reader.nextFile();
    }
  }

  /** Pack a channel again as one piece, with no more text than this, and say how much it is. */
  private repack(held: KeptChannel, share: number, rows: ProgrammeRow[] = []): number {
    if (!rows.length && held.pieces.length === 1 && held.text <= share)
      return held.pieces[0].length;
    for (const piece of held.pieces) {
      for (const row of unpack(piece)) rows.push(row);
    }
    const fitting = fit(rows, share, held.present);
    held.pieces = [pack(fitting)];
    held.text = textBytes(fitting);
    return held.pieces[0].length;
  }

  finish(): BuiltGuide {
    const matches = this.reader.finish();
    const used = new Set(Object.values(matches));
    // The index names every channel, and so do the buckets between them.
    const room = PACKED_BYTES - 2 * new TextEncoder().encode(JSON.stringify(matches)).length;
    let total = 0;
    for (const [id, held] of this.kept) {
      if (!used.has(id)) this.kept.delete(id);
      // Many small pieces take twice the room of one.
      else total += this.repack(held, held.share);
    }
    // Where it packs badly every share shrinks alike, and who is well within theirs loses
    // nothing. Seldom more than once or twice around.
    const channels = [...this.kept.values()];
    for (let round = 0; total > room && round < 5; round++) {
      const textWithin = (part: number) =>
        channels.reduce((sum, { text, share }) => sum + Math.min(text, share * part), 0);
      const wanted = textWithin(1) * (room / total) * 0.97;
      let part = 0;
      for (let step = 0.5; step > 1e-6; step /= 2) {
        if (textWithin(part + step) <= wanted) part += step;
      }
      total = 0;
      for (const held of channels) total += this.repack(held, held.share * part);
    }
    const buckets = Array.from({ length: GUIDE_BUCKETS }, (): [string, Uint8Array][] => []);
    for (const [id, { pieces }] of this.kept) buckets[guideBucket(id)].push([id, pieces[0]]);
    return { matches, seen: this.reader.programmesSeen, buckets: buckets.map(bucketOf) };
  }
}

export type GuideRequest =
  | { kind: "start"; wanted: WantedChannel[]; now: number }
  | { kind: "push"; bytes: Uint8Array }
  | { kind: "endFile" }
  | { kind: "finish" };

/** The builder behind messages, so that a worker and the main thread do the same work. */
export function createGuideProcessor() {
  let builder: GuideBuilder | null = null;
  return (request: GuideRequest): BuiltGuide | boolean | undefined => {
    if (request.kind === "start") {
      builder = new GuideBuilder(request.wanted, request.now);
      return undefined;
    }
    if (!builder) throw new Error("No guide has been started");
    if (request.kind === "push") builder.push(request.bytes);
    else if (request.kind === "endFile") return builder.endFile();
    else {
      const built = builder.finish();
      builder = null;
      return built;
    }
    return undefined;
  };
}

function decoderFor(bytes: Uint8Array): TextDecoder {
  const head = String.fromCharCode(...bytes.subarray(0, HEAD_BYTES));
  const named = /^[^<]*<\?xml[^>]*encoding\s*=\s*["']([\w-]+)["']/i.exec(head);
  try {
    return new TextDecoder(named ? named[1] : "utf-8");
  } catch {
    return new TextDecoder("utf-8");
  }
}
