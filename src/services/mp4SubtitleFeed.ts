import {
  fetchMp4TextSamples,
  fetchMp4TextTracks,
  mp4TextSampleAt,
  type Mp4TextSample,
  type Mp4TextTrack,
} from "./mp4TextTracks";

/*
 * Supplies an MP4 file's embedded text subtitles when the television's player lists the track
 * but never reports its cues (see mp4TextTracks.ts for the measurement). The feed follows the
 * player's clock, so pausing, seeking and resuming need no events of their own: each tick asks
 * which line belongs at the current position and emits it once.
 */

const TICK_MS = 250;
/** Lines are fetched ahead of the clock so a line is already decoded when its time comes. */
const LOOKAHEAD_MS = 120_000;
/*
 * Lines are read a few at a time, nearest first. In an interleaved file each line sits between
 * video data, so every line is its own ranged read; one long batch made a seek wait for all of
 * it (20 to 30 seconds measured on a UA85CU8000) before the line at the new position was read.
 */
const BATCH_SAMPLES = 4;
/** After this many failed reads in a row the feed stops, rather than keep asking a server that refuses. */
const MAX_FAILURES = 3;

/** One file's index is kept, so reselecting a track or seeking does not read the header again. */
let cache: { url: string; tracks: Mp4TextTrack[] } | null = null;
/** The read in progress for a file, shared so opening and selecting never fetch the header twice. */
let pending: { url: string; tracks: Promise<Mp4TextTrack[]>; controller: AbortController } | null =
  null;

function indexOf(url: string): Promise<Mp4TextTrack[]> {
  if (cache?.url === url) return Promise.resolve(cache.tracks);
  if (pending?.url === url) return pending.tracks;
  pending?.controller.abort();
  const controller = new AbortController();
  const tracks = fetchMp4TextTracks(url, controller.signal).then((found) => {
    if (found.length) cache = { url, tracks: found };
    if (pending?.tracks === tracks) pending = null;
    return found;
  });
  pending = { url, tracks, controller };
  return tracks;
}

/**
 * Read a file's subtitle index ahead of the viewer choosing a track. Finding the index can take
 * several ranged reads when it sits after the media data, which the viewer otherwise waits
 * through after picking a subtitle. Called only for files whose player reports a text track.
 */
export function preloadMp4Subtitles(url: string): void {
  void indexOf(url);
}

/** Abandon a preload for a file that is no longer playing. */
export function cancelMp4SubtitlePreload(url: string): void {
  if (pending?.url !== url) return;
  pending.controller.abort();
  pending = null;
}

export class Mp4SubtitleFeed {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setInterval> | undefined;
  private samples: readonly Mp4TextSample[] = [];
  private readonly texts = new Map<Mp4TextSample, string>();
  private batch: { controller: AbortController; first: number; last: number } | null = null;
  private failures = 0;
  private shown = -1;
  private stopped = false;
  private ownsOutput = false;

  constructor(
    private readonly url: string,
    /** Position of the selected track among the file's text tracks. */
    private readonly ordinal: number,
    /** Current playback position in milliseconds, or null while the player cannot say. */
    private readonly clock: () => number | null,
    private readonly emit: (text: string, durationMs: number) => void,
  ) {}

  get active(): boolean {
    return this.ownsOutput && !this.stopped;
  }

  start(): void {
    void this.load();
  }

  stop(): void {
    if (this.stopped) return;
    const clear = this.ownsOutput && this.shown !== -1;
    this.stopped = true;
    this.ownsOutput = false;
    this.shown = -1;
    this.controller.abort();
    this.batch?.controller.abort();
    this.batch = null;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    if (clear) this.emit("", 0);
  }

  private async load(): Promise<void> {
    const tracks = await indexOf(this.url);
    if (this.stopped) return;
    const track = tracks.find((candidate) => candidate.ordinal === this.ordinal);
    if (!track?.samples.length) {
      this.stop();
      return;
    }
    this.samples = track.samples;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  private tick(): void {
    if (this.stopped) return;
    const now = this.clock();
    if (now === null) return;
    this.prefetch(now);
    const index = mp4TextSampleAt(this.samples, now);
    if (index === this.shown) return;
    const text = index < 0 ? undefined : this.texts.get(this.samples[index]);
    if (text === undefined) {
      if (this.shown !== -1) {
        this.shown = -1;
        if (this.ownsOutput) this.emit("", 0);
      }
      return;
    }
    this.shown = index;
    if (text) this.ownsOutput = true;
    // The playback clock owns expiry, so a paused or buffering picture keeps its current cue.
    if (this.ownsOutput) this.emit(text, 0);
  }

  private prefetch(now: number): void {
    if (this.batch) {
      // A seek leaves the batch reading lines nobody is waiting for; drop it so the lines at the
      // new position are read next instead of after it.
      const stale = this.batch.last < now || this.batch.first > now + LOOKAHEAD_MS;
      if (!stale) return;
      this.batch.controller.abort();
      this.batch = null;
    }
    const wanted: Mp4TextSample[] = [];
    // The first sample that has not ended yet; samples are in time order.
    let low = 0;
    let high = this.samples.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.samples[middle].endMs <= now) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < this.samples.length; index += 1) {
      const sample = this.samples[index];
      if (sample.startMs > now + LOOKAHEAD_MS || wanted.length >= BATCH_SAMPLES) break;
      if (!this.texts.has(sample)) wanted.push(sample);
    }
    if (!wanted.length) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.controller.signal.addEventListener("abort", abort, { once: true });
    const batch = {
      controller,
      first: wanted[0].startMs,
      last: wanted[wanted.length - 1].endMs,
    };
    this.batch = batch;
    void fetchMp4TextSamples(this.url, wanted, controller.signal).then((texts) => {
      this.controller.signal.removeEventListener("abort", abort);
      // Lines that did arrive are kept even when the batch was dropped by a seek.
      for (const [sample, text] of texts) this.texts.set(sample, text);
      if (this.batch !== batch) return;
      this.batch = null;
      if (this.stopped) return;
      if (!texts.size) {
        this.failures += 1;
        if (this.failures >= MAX_FAILURES) this.stop();
        return;
      }
      this.failures = 0;
      this.tick();
    });
  }
}

/** Test seam: forget the cached index. */
export function resetMp4SubtitleCache(): void {
  cache = null;
  pending?.controller.abort();
  pending = null;
}
