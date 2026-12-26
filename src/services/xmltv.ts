/**
 * XMLTV, read as it arrives.
 *
 * A provider's guide covers every channel it knows and runs to a hundred megabytes of text,
 * of which a playlist wants a fraction. Building a document out of it would need several
 * times that in memory, on a television. So this scans for the two elements that matter,
 * keeps the programmes the playlist can use, and holds no more text than one element.
 */
export interface WantedChannel {
  /** Whatever the caller wants the answer filed under. */
  key: string;
  id: string;
  /** Names to go by when no file has the id, best first. */
  names: string[];
  archiveDays: number;
  /** What the playlist adds to this guide's times, at the least and at the most. */
  shiftSeconds: [number, number];
}

/** start, stop, title, description, repeated. Flat, because there are tens of thousands. */
export type ProgrammeRow = [number, number, string, string];

/** The present in a file's own time, which is a span where the playlist shifts a guide. */
export type Present = [from: number, to: number];

/**
 * Takes a channel's programmes off the reader's hands, with the text all of them together may
 * come to. It is called again for a channel whose programmes are not all in one place.
 */
export type KeepRows = (
  id: string,
  rows: ProgrammeRow[],
  share: number,
  present: Present,
) => void;

const TITLE_LENGTH = 160;
const DESCRIPTION_LENGTH = 280;
/**
 * How much text a whole guide may come to, shared out between its channels by the days each
 * is wanted for. First come, first served would leave the end of a long playlist without any
 * programmes at all, and an even split would cut recordings short to give channels without
 * them room they cannot use. How small it packs depends on the language, from a fifth to nearly
 * a half, so the builder measures the result and has the last word.
 */
const GUIDE_BYTES = 64 * 1024 * 1024;
/** No channel needs more, however few there are. */
const CHANNEL_BYTES = 256 * 1024;
/** What may wait in memory from a file that does not keep its channels together. */
const WAITING_BYTES = 4 * 1024 * 1024;
/** No element is longer. A file that never closes one would otherwise be collected whole. */
const ELEMENT_LENGTH = 1024 * 1024;
/** How much of an element is looked at, which is many times what is kept of it. */
const BODY_LENGTH = 16 * 1024;
/** Roughly the numbers and punctuation of one stored row. */
const ROW_BYTES = 32;
const AHEAD_SECONDS = 2 * 86400;
const BEHIND_SECONDS = 4 * 3600;

const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

function decode(text: string): string {
  if (text.indexOf("&") === -1) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES.get(name) ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

const OPENINGS = {
  title: /<title(?:\s[^<>]*)?>/g,
  desc: /<desc(?:\s[^<>]*)?>/g,
  "display-name": /<display-name(?:\s[^<>]*)?>/g,
};
const ATTRIBUTES = {
  id: /\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  channel: /\schannel\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  start: /\sstart\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  stop: /\sstop\s*=\s*(?:"([^"]*)"|'([^']*)')/,
};

/**
 * A copy that owns its characters.
 *
 * An engine makes a slice by pointing into the string it came from, so one kept title would
 * hold the whole piece of the file it was cut out of, and the titles together all of it.
 */
const own = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * What the next element of that name holds, and where it ends. In two steps, since a pattern
 * for the whole element starts over at every opening tag of a file that closes none.
 */
function elementIn(text: string, name: keyof typeof OPENINGS, from = 0) {
  const opening = OPENINGS[name];
  opening.lastIndex = from;
  const match = opening.exec(text);
  if (!match) return null;
  const start = match.index + match[0].length;
  const end = text.indexOf(`</${name}>`, start);
  return end === -1 ? null : { inner: text.slice(start, end), end };
}

function plain(markup = ""): string {
  // One pass, because what a CDATA block holds is already plain and must not be decoded again.
  return markup
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>|<[^<>]*>|&[^;\s&<]{1,12};/g, (part, data?: string) =>
      data !== undefined ? data : part[0] === "&" ? decode(part) : "",
    )
    .replace(/\s+/g, " ")
    .trim();
}

function attribute(tag: string, name: keyof typeof ATTRIBUTES): string {
  const match = ATTRIBUTES[name].exec(tag);
  return match ? decode(match[1] ?? match[2]).trim() : "";
}

/** "20261225013000 +0300". The specification reads a time without a zone as UTC. */
export function xmltvTime(value: string): number | null {
  const match =
    /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?\s*(?:([+-])(\d{2}):?(\d{2})|Z|UTC|GMT)?$/i.exec(
      value.trim(),
    );
  if (!match) return null;
  const utc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4] || 0),
    Number(match[5] || 0),
    Number(match[6] || 0),
  );
  const offset = match[7] ? (Number(match[8]) * 60 + Number(match[9])) * 60 : 0;
  return utc / 1000 - (match[7] === "-" ? -offset : offset);
}

export const guideName = (name: string) =>
  name
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .trim();

/** Near enough to UTF-8 for a budget: Cyrillic takes two bytes, and CJK takes three. */
function bytesOf(text: string): number {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7ff) bytes += 2;
    else if (code > 0x7f) bytes += 1;
  }
  return bytes;
}

const rowBytes = (row: ProgrammeRow) => ROW_BYTES + bytesOf(row[2]) + bytesOf(row[3]);

export const textBytes = (rows: readonly ProgrammeRow[]) =>
  rows.reduce((sum, row) => sum + rowBytes(row), 0);

/**
 * Bring a channel within its share. Descriptions go before any programme, and of either the
 * ones furthest from now go first, since what is on now is what the list opens at.
 */
export function fit(rows: ProgrammeRow[], share: number, [from, to]: Present): ProgrammeRow[] {
  let total = textBytes(rows);
  if (total <= share) return rows;
  // By its end for one that is over, so that a long one still on is as near as can be.
  const distance = ([start, stop]: ProgrammeRow) =>
    Math.max(start - to, from - Math.max(start, stop), 0);
  rows.sort((left, right) => distance(right) - distance(left));
  for (const row of rows) {
    if (total <= share) break;
    total -= bytesOf(row[3]);
    row[3] = "";
  }
  let first = 0;
  while (first < rows.length - 1 && total > share) total -= rowBytes(rows[first++]);
  return first ? rows.slice(first) : rows;
}

/** In order, without repeats, and with an end for a programme the file gives none. */
export function tidyRows(rows: ProgrammeRow[]): ProgrammeRow[] {
  const sorted = [...rows].sort((left, right) => left[0] - right[0]);
  const kept = sorted.filter((row, index) => !index || row[0] !== sorted[index - 1][0]);
  return kept.map((row, index) =>
    row[1] > row[0] ? row : [row[0], kept[index + 1]?.[0] ?? row[0] + 3600, row[2], row[3]],
  );
}

interface Window {
  oldest: number;
  newest: number;
  present: Present;
}

export class XmltvReader {
  private buffer = "";
  private readonly byName = new Map<string, WantedChannel[]>();
  /** XMLTV channels worth keeping, by id, and the span of time each is wanted for. */
  private readonly windows = new Map<string, Window>();
  /** Every id the files name, since one without programmes is still that channel's own. */
  private readonly named = new Set<string>();
  /** Who else a channel might be, by name, in the order found and with the name's rank. */
  private readonly candidates = new Map<string, { id: string; rank: number }[]>();
  private readonly finished = new Set<string>();
  /** Channels with programmes. */
  private readonly covered = new Set<string>();
  /** Programmes not handed over yet. */
  private readonly open = new Map<string, ProgrammeRow[]>();
  private waiting = 0;
  private days = 0;
  /** Within a comment, where what looks like a programme is none. */
  private commented = false;
  /** Whether this file's end has been seen. One cut short looks no different otherwise. */
  closed = false;
  /** Every programme in the files, wanted or not, which tells a guide from an error page. */
  programmesSeen = 0;

  constructor(
    private readonly wanted: readonly WantedChannel[],
    private readonly now: number,
    private readonly keep: KeepRows,
  ) {
    for (const channel of wanted) {
      const id = channel.id.trim().toLowerCase();
      if (id) this.widen(id, channel);
      for (const name of channel.names) {
        const key = guideName(name);
        if (!key) continue;
        const held = this.byName.get(key);
        if (held) held.push(channel);
        else this.byName.set(key, [channel]);
      }
    }
  }

  private widen(id: string, channel: WantedChannel) {
    const [least, most] = channel.shiftSeconds;
    const oldest = this.now - Math.max(channel.archiveDays * 86400, BEHIND_SECONDS) - most;
    const newest = this.now + AHEAD_SECONDS - least;
    const [from, to] = [this.now - most, this.now - least];
    const held = this.windows.get(id);
    this.windows.set(id, {
      oldest: Math.min(held?.oldest ?? oldest, oldest),
      newest: Math.max(held?.newest ?? newest, newest),
      present: [Math.min(held?.present[0] ?? from, from), Math.max(held?.present[1] ?? to, to)],
    });
  }

  /** Before another file. A channel the earlier files covered keeps their programmes. */
  nextFile() {
    this.buffer = "";
    this.handOver();
    this.closed = false;
    this.commented = false;
    this.days = 0;
    for (const id of this.covered) this.finished.add(id);
    // A name leads to an id of its own file, and in the next that id may be another channel's.
    for (const [key, held] of this.candidates) {
      this.candidates.set(
        key,
        held.filter(({ id }) => this.covered.has(id)),
      );
    }
  }

  push(text: string) {
    this.buffer += text;
    let at = 0;
    for (;;) {
      if (this.commented) {
        const end = this.buffer.indexOf("-->", at);
        if (end === -1) {
          // Its end may be cut in two.
          at = Math.max(at, this.buffer.length - 2);
          break;
        }
        this.commented = false;
        at = end + 3;
      }
      const open = this.buffer.indexOf("<", at);
      if (open === -1) {
        at = this.buffer.length;
        break;
      }
      const head = this.buffer.substr(open, 12);
      const name = /^<(programme|channel)[\s>]/.exec(head)?.[1];
      if (head.startsWith("<!--")) {
        this.commented = true;
        at = open + 4;
        continue;
      }
      if (!name) {
        if (head.startsWith("</tv>")) this.closed = true;
        // Too little text to tell yet what this is, so it waits for the rest.
        else if (
          head.length < 12 &&
          ["<programme ", "<channel ", "</tv>", "<!--"].some((start) => start.startsWith(head))
        ) {
          at = open;
          break;
        }
        at = open + 1;
        continue;
      }
      const tagEnd = this.buffer.indexOf(">", open);
      if (tagEnd === -1) {
        at = open;
        break;
      }
      const empty = this.buffer[tagEnd - 1] === "/";
      const close = empty ? tagEnd : this.buffer.indexOf(`</${name}>`, tagEnd);
      if (close === -1) {
        at = open;
        break;
      }
      const tag = this.buffer.slice(open, tagEnd + 1);
      const body = empty
        ? ""
        : this.buffer.slice(tagEnd + 1, Math.min(close, tagEnd + 1 + BODY_LENGTH));
      if (name === "channel") this.channel(tag, body);
      else this.programme(tag, body);
      at = empty ? close + 1 : close + name.length + 3;
    }
    this.buffer = this.buffer.slice(at);
    if (this.buffer.length > ELEMENT_LENGTH) {
      // Let go of, so that what came before it can still be used.
      this.buffer = "";
      throw new Error("The guide is damaged");
    }
  }

  private channel(tag: string, body: string) {
    const id = own(attribute(tag, "id").toLowerCase());
    if (!id) return;
    this.named.add(id);
    // Ids are only unique within a file. This one already stands for a channel of an earlier
    // file, whose programmes a name found here must not lead to.
    if (this.finished.has(id)) return;
    let name = elementIn(body, "display-name");
    for (; name; name = elementIn(body, "display-name", name.end)) {
      const key = guideName(plain(name.inner));
      for (const channel of this.byName.get(key) ?? []) {
        const rank = channel.names.findIndex((candidate) => guideName(candidate) === key);
        const held = this.candidates.get(channel.key);
        if (held) held.push({ id, rank });
        else this.candidates.set(channel.key, [{ id, rank }]);
        this.widen(id, channel);
      }
    }
  }

  private programme(tag: string, body: string) {
    this.programmesSeen += 1;
    const id = attribute(tag, "channel").toLowerCase();
    const window = this.windows.get(id);
    if (!window || this.finished.has(id)) return;
    const start = xmltvTime(attribute(tag, "start"));
    if (start === null) return;
    const stop = xmltvTime(attribute(tag, "stop")) ?? 0;
    // Without an end it may still be on. The next one's start settles that, once it is read.
    if ((stop || start + 86400) < window.oldest || start > window.newest) return;
    const title = plain(elementIn(body, "title")?.inner).slice(0, TITLE_LENGTH);
    if (!title) return;
    const row = own<ProgrammeRow>([
      start,
      stop,
      title,
      plain(elementIn(body, "desc")?.inner).slice(0, DESCRIPTION_LENGTH),
    ]);
    const held = this.open.get(id);
    if (held) held.push(row);
    else {
      const mine = own(id);
      this.covered.add(mine);
      this.open.set(mine, [row]);
    }
    this.waiting += rowBytes(row);
    if (this.waiting > WAITING_BYTES) this.handOver();
  }

  private daysOf(window: Window) {
    return (window.newest - window.oldest) / 86400;
  }

  private shareOf(window: Window): number {
    if (!this.days) {
      // Settled at the first programme, when the list of channels has gone by.
      for (const [id, wanted] of this.windows) {
        if (!this.named.size || this.named.has(id)) this.days += this.daysOf(wanted);
      }
    }
    return Math.min(CHANNEL_BYTES, (GUIDE_BYTES / this.days) * this.daysOf(window));
  }

  /** Pass the programmes on and let go of them here. */
  private handOver() {
    for (const [id, rows] of this.open) {
      const window = this.windows.get(id);
      if (window) this.keep(id, rows, this.shareOf(window), window.present);
    }
    this.open.clear();
    this.waiting = 0;
  }

  /**
   * Which XMLTV channel each wanted one is, by the caller's key, once every file has been read.
   *
   * An id is what the playlist says and a name is a guess, so an id any file knows is final.
   * Among names the playlist's own guide name comes before the title on screen, and one with
   * programmes before one that only appears in a list.
   */
  finish(): Record<string, string> {
    this.handOver();
    const matches: Record<string, string> = Object.create(null);
    for (const channel of this.wanted) {
      const id = channel.id.trim().toLowerCase();
      if (id && (this.named.has(id) || this.covered.has(id))) {
        matches[channel.key] = id;
        continue;
      }
      let best: { id: string; rank: number } | undefined;
      for (const candidate of this.candidates.get(channel.key) ?? []) {
        if (!this.covered.has(candidate.id)) continue;
        if (!best || candidate.rank < best.rank) best = candidate;
      }
      if (best) matches[channel.key] = best.id;
    }
    return matches;
  }
}
