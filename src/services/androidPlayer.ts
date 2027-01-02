import type { ClearKeys } from "../types";
import { androidCommand, subscribeAndroid } from "./android";
import type { KodiPlayback } from "./kodi";
import type { Fit, PlaybackClock, PlaybackStats, PlayerEvent } from "./player";
import { normalizeBrowserTracks, type BrowserTrackSource } from "./playbackTracks";
import type {
  StreamQualityChoice,
  StreamQualityMode,
  StreamRendition,
} from "./playbackQuality";

let nextSession = 0;

/** Native state is pushed once a second, so getters never block the WebView thread. */
export class AndroidPlayer {
  private session = 0;
  private unsubscribe: (() => void) | null = null;
  private position: number | null = null;
  private duration: number | null = null;
  private finite = false;
  private range: Pick<
    PlaybackClock,
    "seekableStart" | "seekableEnd" | "engineLiveEdge" | "segmentSeconds"
  > | null = null;
  private stats: PlaybackStats = { engine: "Media3", switches: 0 };
  private trackRevision = 0;

  constructor(
    private emit: (event: PlayerEvent) => void,
    private onVideoSize: () => void = () => {},
  ) {}

  play(
    url: string,
    fit: Fit,
    mode: "live" | "finite",
    startSeconds: number,
    quality: StreamQualityChoice = "adaptive",
    defaultQuality: StreamQualityMode = "adaptive",
    clearKeys?: ClearKeys,
    inputstream?: KodiPlayback,
  ): void {
    this.session = ++nextSession;
    this.position = null;
    this.duration = null;
    this.finite = mode === "finite";
    this.range = null;
    this.trackRevision = 0;
    this.stats = { engine: "Media3", switches: 0 };
    this.unsubscribe ??= subscribeAndroid((message) => {
      if (message.session !== this.session) return;
      if (message.type === "state") {
        this.position = numeric(message.position);
        this.duration = numeric(message.duration);
        const start = numeric(message.seekableStart);
        const end = numeric(message.seekableEnd);
        this.range =
          start !== null && end !== null && end > start
            ? {
                seekableStart: start,
                seekableEnd: end,
                engineLiveEdge: numeric(message.engineLiveEdge),
                segmentSeconds: numeric(message.segmentSeconds),
              }
            : null;
        const stats = message.stats;
        if (stats && typeof stats === "object") {
          const previous = this.stats;
          this.stats = { ...(stats as PlaybackStats), engine: "Media3" };
          if (
            previous.width !== this.stats.width ||
            previous.height !== this.stats.height ||
            previous.pixelAspectRatio !== this.stats.pixelAspectRatio
          )
            this.onVideoSize();
        }
      } else if (message.type === "qualities" && Array.isArray(message.renditions)) {
        const renditions: StreamRendition[] = [];
        for (const value of message.renditions.slice(0, 512)) {
          if (!value || typeof value !== "object") continue;
          const rendition = value as Record<string, unknown>;
          const width = numeric(rendition.width);
          const height = numeric(rendition.height);
          const bitrate = numeric(rendition.bitrate);
          if (width === null || height === null || bitrate === null) continue;
          renditions.push({
            id: `android-${renditions.length}`,
            engineIndex: renditions.length,
            width,
            height,
            bitrate,
          });
        }
        this.emit({
          type: "qualities",
          renditions,
          loading: message.loading === true,
          reopening: message.loading === true,
          unavailable: message.unavailable === true,
        });
      } else if (
        message.type === "tracks" &&
        Number.isSafeInteger(message.revision) &&
        Number(message.revision) >= this.trackRevision &&
        Array.isArray(message.tracks)
      ) {
        this.trackRevision = Number(message.revision);
        const tracks: BrowserTrackSource[] = [];
        for (const value of message.tracks.slice(0, 512)) {
          if (!value || typeof value !== "object") continue;
          const track = value as Record<string, unknown>;
          if (
            (track.kind !== "audio" && track.kind !== "subtitle") ||
            !Number.isSafeInteger(track.engineIndex) ||
            Number(track.engineIndex) < 0
          )
            continue;
          tracks.push({
            kind: track.kind,
            engineIndex: Number(track.engineIndex),
            label: typeof track.label === "string" ? track.label : "",
            language: typeof track.language === "string" ? track.language : "",
            selected: track.selected === true,
            accessibility:
              track.accessibility === "sdh" || track.accessibility === "descriptions"
                ? track.accessibility
                : undefined,
          });
        }
        this.emit({ type: "tracks", tracks: normalizeBrowserTracks(tracks) });
      } else if (message.type === "cue" && typeof message.text === "string") {
        this.emit({ type: "subtitle", text: message.text, durationMs: 0 });
      } else if (message.type === "player") {
        if (message.event === "error" && typeof message.code === "string") {
          this.emit({ type: "error", code: message.code, warmKind: null });
        } else if (message.event === "buffering") {
          this.emit({ type: "buffering-start" });
        } else if (message.event === "playing" || message.event === "ended") {
          this.emit({ type: message.event });
        }
      }
    });
    androidCommand({
      action: "play",
      session: this.session,
      url,
      fit,
      mode,
      startSeconds,
      quality,
      defaultQuality,
      ...(clearKeys ? { clearKeys } : {}),
      ...(inputstream ? { inputstream } : {}),
    });
  }

  command(action: string, values: Record<string, unknown> = {}): void {
    androidCommand({ action, session: this.session, ...values });
  }

  selectTrack(kind: "audio" | "subtitle", index: number | null): boolean {
    if (!this.session || !this.trackRevision) return false;
    this.command("track", { kind, index, revision: this.trackRevision });
    return true;
  }

  stop(): void {
    if (this.session) this.command("stop");
    this.session = 0;
    this.position = null;
    this.duration = null;
    this.range = null;
    this.trackRevision = 0;
    this.stats = { engine: "Media3", switches: 0 };
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  getPosition(): number | null {
    return this.position;
  }

  isActive(): boolean {
    return this.session !== 0;
  }

  getDuration(): number | null {
    return this.duration;
  }

  getClock(): PlaybackClock {
    return {
      position: this.position,
      duration: this.duration,
      seekableStart:
        this.range?.seekableStart ?? (this.finite && this.duration !== null ? 0 : null),
      seekableEnd: this.range?.seekableEnd ?? (this.finite ? this.duration : null),
      engineLiveEdge: this.range?.engineLiveEdge ?? null,
      segmentSeconds: this.range?.segmentSeconds ?? null,
    };
  }

  seek(seconds: number): void {
    this.position = seconds;
    this.command("seek", { seconds });
  }

  getStats(): PlaybackStats {
    return this.stats;
  }
}

const numeric = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
