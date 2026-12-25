import type { ChannelArchive } from "../types";

/**
 * Recordings announced by an M3U playlist, and the address each one plays from.
 *
 * Flussonic is a server that records its own streams, so the address of a recording is made
 * from the live address: https://flussonic.com/doc/fms/protocols/hls/ lists the forms. The
 * other modes are the convention other players established, where the playlist brings a
 * pattern of its own. None of it is a standard, so an unknown mode offers no recordings.
 */
const DEFAULT_DAYS = 5;
const MAX_DAYS = 30;

/** Live names a Flussonic server uses, which is all there is to go by when no mode is given. */
const FLUSSONIC_LIVE =
  /^https?:\/\/[^/?]+\/[^?]+\/(?:(?:index|mono|video\d*)(?:\.fmp4)?\.m3u8|mpegts)(?:\?.*)?$/i;

const MODES: Record<string, ChannelArchive["mode"]> = {
  flussonic: "flussonic",
  "flussonic-hls": "flussonic",
  "flussonic-ts": "flussonic",
  fs: "flussonic",
  default: "default",
  append: "append",
  shift: "shift",
};

export function channelArchive(
  entry: Record<string, string>,
  header: Record<string, string>,
  url: string,
): ChannelArchive | undefined {
  const named = (attrs: Record<string, string>) =>
    (attrs.catchup || attrs["catchup-type"] || "").trim().toLowerCase();
  const given =
    entry["catchup-days"] ||
    entry["tvg-rec"] ||
    entry.timeshift ||
    header["catchup-days"] ||
    "";
  const name = named(entry) || named(header);
  if (!name && !given) return undefined;
  if (name && !Object.prototype.hasOwnProperty.call(MODES, name)) return undefined;

  const days = given ? Math.floor(Number(given)) : DEFAULT_DAYS;
  if (!(days > 0)) return undefined;

  // A pattern belongs to the mode it was written for, so the header's only goes with its own.
  // One the header gives without a mode is for the entries whose mode cannot do without.
  const lent =
    !named(entry) ||
    named(entry) === named(header) ||
    (!named(header) && (name === "default" || name === "append"));
  const template = entry["catchup-source"] || (lent && header["catchup-source"]) || "";
  /*
   * Without a mode other players ask for `?utc=`. A server that does not know that ignores it
   * and answers with what is on now, which looks like an archive that plays the wrong thing.
   * So an address shaped like Flussonic's is asked the Flussonic way first, which any other
   * server refuses outright, and the usual way after that.
   */
  const guessed = !name && !template && FLUSSONIC_LIVE.test(url);
  const usual = !template ? "shift" : /^https?:/i.test(template) ? "default" : "append";
  const mode = name ? MODES[name] : guessed ? "flussonic" : usual;
  if ((mode === "default" || mode === "append") && !template) return undefined;
  return {
    mode,
    days: Math.min(days, MAX_DAYS),
    ...(guessed ? { guessed } : {}),
    // Flussonic's addresses follow from the live one, whatever pattern a playlist adds.
    ...(template && (mode === "default" || mode === "append") ? { template } : {}),
  };
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The placeholders for times that Kodi's IPTV Simple documents, which playlists are written for. */
function fill(template: string, start: number, stop: number, now: number): string {
  const moments: Record<string, number> = {
    utc: start,
    start,
    utcend: stop,
    end: stop,
    lutc: now,
    now,
    timestamp: now,
  };
  const spans: Record<string, number> = { duration: stop - start, offset: now - start };
  const parts = (seconds: number): Record<string, string> => {
    const date = new Date(seconds * 1000);
    return {
      Y: String(date.getFullYear()),
      m: pad(date.getMonth() + 1),
      d: pad(date.getDate()),
      H: pad(date.getHours()),
      M: pad(date.getMinutes()),
      S: pad(date.getSeconds()),
    };
  };
  return template.replace(/\$?\{([A-Za-z]+)(?::([^}]*))?\}/g, (whole, name: string, detail) => {
    if (name in spans) {
      const divider = detail === undefined ? 1 : Number(detail);
      return divider >= 1 ? String(Math.floor(spans[name] / divider)) : whole;
    }
    if (name in moments) {
      if (detail === undefined) return String(moments[name]);
      const date = parts(moments[name]);
      return String(detail).replace(/[YmdHMS]/g, (letter) => date[letter]);
    }
    const letter = parts(start)[name];
    return detail === undefined && letter !== undefined ? letter : whole;
  });
}

/**
 * Where a finished programme plays from.
 *
 * On Flussonic the first address names both ends, so the player gets a whole recording it can
 * seek in. The second names only the start. It plays without a timeline, and it is there for
 * the servers in front of Flussonic that let nothing else through.
 */
export function archiveUrls(
  liveUrl: string,
  archive: ChannelArchive,
  start: number,
  stop: number,
  now: number,
): { url: string; fallbackUrl?: string } | null {
  const joint = liveUrl.includes("?") ? "&" : "?";
  const shifted = `${liveUrl}${joint}utc=${start}&lutc=${now}`;
  if (archive.mode === "shift") return { url: shifted };
  if (archive.template) {
    const filled = fill(archive.template, start, stop, now);
    // Something in it is not known here, and asking for it by its name plays nothing.
    if (/\{[^}]*\}/.test(filled)) return null;
    if (/^https?:\/\//i.test(filled)) return { url: filled };
    if (archive.mode === "default") return null;
    // Written for the playlist as a whole, where only some addresses have a query of their own.
    return { url: liveUrl + filled.replace(/^[?&]/, joint) };
  }
  const match = /^(https?:\/\/[^/?]+\/[^?]+)\/([^/?]*)(\?.*)?$/i.exec(liveUrl);
  if (!match) return null;
  const [, stream, live, query = ""] = match;
  const list = /^(index|mono|video\d*)((?:\.fmp4)?\.m3u8)$/i.exec(live);
  const kind = list ? list[2] : ".m3u8";
  return {
    url: `${stream}/${list ? list[1] : "index"}-${start}-${stop - start}${kind}${query}`,
    fallbackUrl: archive.guessed
      ? shifted
      : `${stream}/timeshift_abs-${start}${live === "mpegts" ? ".ts" : kind}${query}`,
  };
}
