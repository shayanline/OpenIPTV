import type HlsType from "hls.js";
import type { ClearKeys, MediaTrack } from "../types";
import { onAndroid } from "./android";
import { AndroidPlayer } from "./androidPlayer";
import { createRepairingPlaylistLoader } from "./browserRepair";
import {
  configureClearKeyDash,
  dashErrorCode,
  loadDashLibrary,
  supportsClearKeyDash,
  type DashPlayer,
} from "./dashLoader";
import { loadHlsLibrary } from "./hlsLoader";
import type { KodiPlayback } from "./kodi";
import {
  chooseKodiDrm, configureKodiDash, KodiPlaybackError, validateKodiBrowserSource,
} from "./kodiDash";
import {
  cancelMp4SubtitlePreload,
  Mp4SubtitleFeed,
  preloadMp4Subtitles,
} from "./mp4SubtitleFeed";
import { PlaybackHandover } from "./playbackHandover";
import {
  availableNativeBitrates,
  DEFAULT_STARTUP_BANDWIDTH,
  DEFAULT_STARTUP_STREAM_BITRATE,
  renditionForQuality,
  sameStreamQuality,
  type StreamQualityChoice,
  type StreamQualityMode,
  type StreamRendition,
} from "./playbackQuality";
import {
  normalizeAvPlayTracks,
  normalizeBrowserTracks,
  type AVPlayStreamInfo,
} from "./playbackTracks";
import { parseAvPlayLiveRange, SEEK_TIMEOUT_MS } from "./playbackRange";
import { prefersNativeHls } from "./tvPlatform";
import {
  autoLiveVideoRect,
  pixelAspectRatio,
  resolveFit,
  type Fit,
  type ResolvedFit,
  type VideoShape,
} from "./playbackFit";
import {
  fetchMatroskaTracks,
  supplementMatroskaTracks,
  type MatroskaTrack,
} from "./matroskaTracks";

export type { Fit } from "./playbackFit";

/**
 * hls.js is fetched only when something is actually going to use it.
 *
 * It is around half a megabyte and it is the *browser* engine. On a television the picture
 * comes from webapis.avplay driving the hardware decoder, and this library is never called
 * at all, so a static import spent the parse and the heap of a software player on a set that
 * has a hardware one and 120 MB to live in.
 *
 * The classic bundle loads the library's separate script through hlsLoader. Other TV
 * candidates prefer native HLS when available, except when repair needs the HLS loader.
 */
const loadHls = loadHlsLibrary;
/** Finite sources whose embedded text subtitles the app can read itself (mp4TextTracks.ts). */
const MP4_SOURCE = /\.(mp4|m4v|mov)(?:$|[?#])/i;
const HLS_BANDWIDTH_MAX_AGE_MS = 120_000;
const qualityPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

/**
 * One play/stop interface over native TV players and browser video.
 *
 * On the TV, webapis.avplay drives the hardware decoder directly. That matters beyond
 * performance: it is markedly more tolerant of awkward manifests than the browser engine
 * in the same firmware, and live playlists in the wild are full of long sliding windows,
 * unusual sequence numbering and discontinuities that a software player gives up on.
 *
 * In a desktop browser there is no AVPlay, so hls.js drives a plain <video>. Safari plays
 * HLS natively and needs neither.
 *
 * Android TV uses Media3 through the host bridge and does not create a browser video element.
 */

interface AVPlayListener {
  onbufferingstart?: () => void;
  /** How full the buffer is, 0 to 100, which is the only honest thing to show while waiting. */
  onbufferingprogress?: (percent: number) => void;
  onbufferingcomplete?: () => void;
  oncurrentplaytime?: (milliseconds: number) => void;
  onstreamcompleted?: () => void;
  onerror?: (code: string) => void;
  /** The same failure with the engine's own sentence attached, where the firmware sends one. */
  onerrormsg?: (code: string, message: string) => void;
  /**
   * Everything else the player wants to say, of which one matters here.
   *
   * PLAYER_MSG_HTTP_ERROR_CODE carries the status the server actually returned. Without it a
   * refusal and a dead host are both PLAYER_ERROR_CONNECTION_FAILED, and the viewer is told
   * "the TV could not reach this channel's server" when the truth was a 403 and no amount of
   * waiting will help. Resolution and bitrate events also keep adaptive playback metadata
   * current when the firmware retains the initial stream dimensions.
   */
  onevent?: (id: string, data: string) => void;
  onsubtitlechange?: (duration: number, text: string) => void;
}

/** The states AVPlay moves through. Most calls are legal in only some of them. */
type AVPlayState = "NONE" | "IDLE" | "READY" | "PLAYING" | "PAUSED";

interface AVPlay {
  open(url: string): void;
  close(): void;
  setDisplayRect(x: number, y: number, w: number, h: number): void;
  setDisplayMethod?(mode: string): void;
  setListener(l: AVPlayListener): void;
  prepareAsync(ok: () => void, fail: (e: unknown) => void): void;
  play(): void;
  pause?(): void;
  stop(): void;
  getState(): AVPlayState;
  /** Only ever read, and only to tell a playing picture from a frozen one. */
  getCurrentTime?(): number;
  getDuration?(): number;
  seekTo?(milliseconds: number, success?: () => void, failure?: (error: unknown) => void): void;
  jumpForward?(
    milliseconds: number,
    success?: () => void,
    failure?: (error: unknown) => void,
  ): void;
  jumpBackward?(
    milliseconds: number,
    success?: () => void,
    failure?: (error: unknown) => void,
  ): void;
  getCurrentStreamInfo?(): AVPlayStreamInfo[];
  getTotalTrackInfo?(): AVPlayStreamInfo[];
  setSelectTrack?(type: "AUDIO" | "TEXT", index: number): void;
  setSilentSubtitle?(silent: boolean): void;
  getStreamingProperty?(key: string): string;
  getVideoSeamlessInfo?(): { scan_type: number; rotation_degree: number };
  setStreamingProperty?(key: string, value: string): void;
  /** IDLE only, like setStreamingProperty. Optional because the older sets may not have it. */
  setBufferingParam?(option: string, unit: string, amount: number): void;
  suspend?(): void;
  restore?(): void;
  setTimeoutForBuffering?(seconds: number): void;
}

interface TVAudioControl {
  setMute(mute: boolean): void;
  isMute(): boolean;
  setVolumeUp?(): void;
  setVolumeDown?(): void;
}

/**
 * How to fit a picture that is not the shape of the screen.
 *
 * Named after what the viewer sees rather than after either engine's vocabulary, since the
 * two disagree: the TV calls them display methods and a browser calls them object fits.
 */
const AVPLAY_MODE: Record<ResolvedFit, string> = {
  fit: "PLAYER_DISPLAY_MODE_LETTER_BOX",
  fill: "PLAYER_DISPLAY_MODE_FULL_SCREEN",
  // Preserve the existing metadata based Stretch mode. Auto explicitly chooses fullscreen
  // expansion when a narrower Live picture needs it.
  stretch: "PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO",
};

const OBJECT_FIT: Record<ResolvedFit, string> = {
  fit: "contain",
  fill: "cover",
  stretch: "fill",
};

declare global {
  interface Window {
    webapis?: {
      avplay?: AVPlay;
      avplaystore?: { getPlayer(): AVPlay };
      network?: {
        getIp?: () => string;
        isConnectedToGateway?: () => boolean;
        NetworkState?: {
          GATEWAY_CONNECTED: number;
          GATEWAY_DISCONNECTED: number;
        };
        addNetworkStateChangeListener?: (listener: (state: number) => void) => number;
        removeNetworkStateChangeListener?: (listenerId: number) => void;
      };
    };
    tizen?: { tvaudiocontrol?: TVAudioControl };
  }
}

interface NativePlayerLease {
  player: AVPlay;
  release(): void;
}

interface PlayerOptions {
  replaced?: (player: Player) => void;
  pictureHost?: () => HTMLElement | null;
  nativeLease?: NativePlayerLease;
  initialBitrate?: number;
  staging?: boolean;
}

const nativeQualityPlayers = new WeakMap<object, Set<AVPlay>>();

export interface PlayerOpenRequest {
  url: string;
  clearKeys?: ClearKeys;
  inputstream?: KodiPlayback;
  browserRepair: boolean;
  bufferSeconds: number;
  segmentSeconds: number;
  mode: "live" | "finite";
  startSeconds: number;
  quality?: StreamQualityChoice;
  defaultQuality?: StreamQualityMode;
}

export interface PlaybackClock {
  position: number | null;
  duration: number | null;
  seekableStart: number | null;
  seekableEnd: number | null;
  engineLiveEdge: number | null;
  segmentSeconds: number | null;
}

export type PlayerEvent =
  | { type: "buffering-start"; reason?: "quality" }
  | { type: "buffering-progress"; percent: number }
  | { type: "buffering-complete" }
  | { type: "playing" }
  | { type: "paused" }
  | { type: "ended" }
  | { type: "error"; code: string; warmKind: "network" | "media" | null }
  | { type: "tracks"; tracks: MediaTrack[] }
  | {
      type: "qualities";
      renditions: StreamRendition[];
      loading: boolean;
      unavailable?: boolean;
      reopening?: boolean;
    }
  | { type: "subtitle"; text: string; durationMs: number };

export type PlaybackDynamicRange =
  | "SDR"
  | "HDR"
  | "PQ"
  | "HLG"
  | "HDR10"
  | "HDR10+"
  | "Dolby Vision";

export interface PlaybackStats {
  engine: "AVPlay" | "hls.js" | "Native HLS" | "Native video" | "Media3" | "DASH";
  width?: number;
  height?: number;
  pixelAspectRatio?: number;
  dynamicRange?: PlaybackDynamicRange;
  dynamicRangeSource?: "engine" | "manifest";
  scan?: "progressive" | "interlaced";
  videoCodec?: string;
  audioCodec?: string;
  bitrate?: number;
  bandwidth?: number;
  bufferSeconds?: number;
  frameRate?: number;
  droppedFrames?: number;
  totalFrames?: number;
  level?: number;
  levels?: number;
  switches: number;
}

/*
 * Timeouts and frozen picture detection used to live here. They moved to
 * services/playbackRecovery, which is the one place recovery policy and its timers exist:
 * a startup limit, a rebuffer limit, frozen playhead sampling and the retry schedule. The
 * player reports what the engine does and leaves deciding what it means to the coordinator.
 */
export const onTizen = (): boolean => typeof window !== "undefined" && !!window.webapis?.avplay;

/** AVPlay throws objects carrying its own error name, hls.js and the DOM throw Errors. */
const codeOf = (e: unknown): string => {
  const o = e as { name?: string; message?: string } | null;
  return o?.name || o?.message || String(e);
};

const extensionOf = (address: string): string => {
  try {
    const name = new URL(address, window.location.href).pathname;
    return name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  } catch {
    return "";
  }
};

const originOf = (address: string): string => {
  try {
    const origin = new URL(address, window.location.href).origin;
    return origin === "null" ? "" : origin;
  } catch {
    return "";
  }
};

/**
 * The engine's fault with the server's status alongside it, where there is one.
 *
 * "http 403" rather than a bare number, so that a status can never be mistaken for part of the
 * engine's own name, and so the mapping in services/errors.ts can look for one without matching
 * any three digits that happen to appear in a message.
 */
const withStatus = (code: string, status: string): string =>
  status && !code.includes(status) ? `${code} (http ${status})` : code;

/**
 * The surface AVPlay draws into.
 *
 * A Samsung TV does not decode into the page. The picture goes onto a hardware plane
 * *underneath* the browser, and the page is punched through with a transparent hole so it
 * can be seen. Two things follow, and both were wrong here.
 *
 * The page must actually be transparent over the video, which is what the `tizen` class on
 * <html> arranges. An opaque background anywhere in the chain, and the set plays the
 * channel perfectly into a hole nobody can see through: sound, no picture.
 *
 * And the guide requires an <object type="application/avplayer"> for the plane to bind to.
 * It is created once, outside React, as the first child of the body so nothing in the app
 * paints beneath it, and it is never recreated: webapis.avplay is a singleton with no
 * handle tying it to an element, so a second object element sends the video to the wrong
 * one. Its size must be non-zero and must track setDisplayRect.
 */
const SURFACE_ID = "avplay-surface";

function ensureSurface(): void {
  if (document.getElementById(SURFACE_ID)) return;
  const el = document.createElement("object");
  el.id = SURFACE_ID;
  el.setAttribute("type", "application/avplayer");
  el.setAttribute(
    "style",
    "position:absolute;top:0;left:0;width:1920px;height:1080px;background:transparent;pointer-events:none;",
  );
  document.body.insertBefore(el, document.body.firstChild);
}

const finite = (value: unknown): number | undefined => {
  const number = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(number) && number > 0 ? number : undefined;
};

const nonNegative = (value: unknown): number | undefined => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
};

const streamInfo = (value: unknown): Record<string, unknown> => {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const normalized: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(parsed)) {
      normalized[key.toLowerCase().replace(/[^a-z0-9]/g, "")] = item;
    }
    return normalized;
  } catch {
    return {};
  }
};

const streamResolution = (value: string): { width: number; height: number } | null => {
  const info = streamInfo(value);
  const dimensions = /^(\d+)\s*[xX]\s*(\d+)$/.exec(value);
  const width = finite(info.width ?? dimensions?.[1]);
  const height = finite(info.height ?? dimensions?.[2]);
  return width && height && Number.isInteger(width) && Number.isInteger(height)
    ? { width, height }
    : null;
};

const dynamicRange = (...values: unknown[]): PlaybackDynamicRange | undefined => {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const name = value
      .toLowerCase()
      .replace(/\+/g, "plus")
      .replace(/[^a-z0-9]/g, "");
    if (name === "hdr10plus" || name === "smpte209440") return "HDR10+";
    if (name === "dolbyvision") return "Dolby Vision";
    if (name === "hlg" || name === "aribstdb67") return "HLG";
    if (name === "hdr10") return "HDR10";
    if (name === "pq" || name === "smpte2084" || name === "st2084") return "PQ";
    if (name === "hdr") return "HDR";
    if (name === "sdr" || name === "bt709") return "SDR";
  }
  return undefined;
};

const transferRange = (...values: unknown[]): PlaybackDynamicRange | undefined => {
  for (const value of values) {
    if (typeof value !== "number" && typeof value !== "string") continue;
    const code = Number(value);
    if (code === 16) return "PQ";
    if (code === 18) return "HLG";
    if ([1, 6, 13, 14, 15].includes(code)) return "SDR";
    const range = dynamicRange(value);
    if (range) return range;
  }
  return undefined;
};

const streamTransferRange = (
  video: Record<string, unknown>,
): PlaybackDynamicRange | undefined =>
  transferRange(
    video.videorange,
    video.transferfunction,
    video.transfercharacteristics,
    video.transfercharacteristic,
    video.colortransfer,
    video.colourtransfer,
  );

const streamDynamicRange = (video: Record<string, unknown>): PlaybackDynamicRange | undefined =>
  dynamicRange(video.hdrtype, video.hdrformat, video.dynamicrange) ??
  streamTransferRange(video);

const hlsVideoRange = (value: unknown): "SDR" | "PQ" | "HLG" | undefined =>
  value === "SDR" || value === "PQ" || value === "HLG" ? value : undefined;

const hlsDynamicRange = (
  videoRange: unknown,
  codecs: unknown,
  supplementalCodecs: unknown,
): PlaybackDynamicRange | undefined => {
  const range = hlsVideoRange(videoRange);
  const supplemental = String(supplementalCodecs ?? "");
  if (
    /(?:^|[\s,"])(?:dvh1|dvhe|dav1|dva1)\./i.test(`${String(codecs ?? "")},${supplemental}`)
  ) {
    return "Dolby Vision";
  }
  const hdr10plus = supplemental.split(",").some((codec) => {
    const [format, ...brands] = codec.trim().toLowerCase().split("/");
    return /^(hvc1|hev1|av01)\./.test(format) && brands.includes("cdm4");
  });
  if (hdr10plus && (!range || range === "PQ")) return "HDR10+";
  // PQ describes the transfer function, not the presence of HDR10 static metadata.
  return range;
};

interface HlsRange {
  range?: PlaybackDynamicRange;
  transfer?: PlaybackDynamicRange;
  width?: number;
  height?: number;
  bitrate?: number;
  averageBitrate?: number;
}

const HLS_ATTRIBUTE = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
const MANIFEST_METADATA_BYTES = 512 * 1024;

async function manifestMetadataText(response: Response): Promise<string> {
  const reader = response.body?.getReader?.();
  if (!reader) return response.text();
  const bytes = new Uint8Array(MANIFEST_METADATA_BYTES);
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > bytes.length) {
        await reader.cancel();
        throw new Error("MANIFEST_METADATA_TOO_LARGE");
      }
      bytes.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
    return new TextDecoder().decode(bytes.subarray(0, length));
  } finally {
    reader.releaseLock();
  }
}

const manifestRanges = (text: string): HlsRange[] => {
  if (!text.trimStart().startsWith("#EXTM3U")) return [];
  const variants: HlsRange[] = [];
  let pending: HlsRange | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith("#") && pending) {
      variants.push(pending);
      pending = undefined;
    }
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const attributes: Record<string, string> = {};
    HLS_ATTRIBUTE.lastIndex = 0;
    let match = HLS_ATTRIBUTE.exec(line);
    while (match) {
      attributes[match[1].toUpperCase()] = match[2].replace(/^"|"$/g, "");
      match = HLS_ATTRIBUTE.exec(line);
    }
    const resolution = attributes.RESOLUTION?.split(/[xX]/).map(Number) ?? [];
    pending = {
      range: hlsDynamicRange(
        attributes["VIDEO-RANGE"],
        attributes.CODECS,
        attributes["SUPPLEMENTAL-CODECS"],
      ),
      transfer: hlsVideoRange(attributes["VIDEO-RANGE"]),
      width: finite(resolution[0]),
      height: finite(resolution[1]),
      bitrate: finite(Number(attributes.BANDWIDTH)),
      averageBitrate: finite(Number(attributes["AVERAGE-BANDWIDTH"])),
    };
  }
  return variants;
};

const refinesRange = (
  reported: PlaybackDynamicRange | undefined,
  candidate: PlaybackDynamicRange,
): boolean =>
  !reported ||
  reported === candidate ||
  (reported === "HDR" && candidate !== "SDR") ||
  (reported === "PQ" &&
    (candidate === "HDR10" || candidate === "HDR10+" || candidate === "Dolby Vision"));

const manifestDynamicRange = (
  variants: HlsRange[],
  width?: number,
  height?: number,
  reported?: PlaybackDynamicRange,
): PlaybackDynamicRange | undefined => {
  // AVPlay bandwidth and rendition bandwidth need not agree, so proximity cannot select HDR.
  const candidates = variants.filter(
    (item) =>
      (!width || !item.width || item.width === width) &&
      (!height || !item.height || item.height === height) &&
      (!item.transfer || !reported || refinesRange(reported, item.transfer)),
  );
  const range = candidates[0]?.range;
  return range && candidates.every((item) => item.range === range) ? range : undefined;
};

export class Player {
  private android: AndroidPlayer | null = null;
  private androidHidden = false;
  private hls: InstanceType<typeof HlsType> | null = null;
  private hlsBandwidth: { origin: string; estimate: number; at: number } | null = null;
  private browserVideo: HTMLVideoElement | null = null;
  private dash: DashPlayer | null = null;
  private dashVideo: HTMLVideoElement | null = null;
  private dashReady = false;
  private dashClosing: Promise<void> | null = null;
  private gesture: (() => void) | null = null;
  /** Whether this attempt has already reported why it failed. */
  private failed = false;
  private fit: Fit = "auto";
  private sink: (e: PlayerEvent) => void;
  /** Whether the pause in force when the app went off screen was the viewer's own. */
  private pausedByViewer = false;
  /** Whether the viewer is holding the picture. */
  private held = false;
  private mode: "live" | "finite" = "live";
  private resumeLimitation = "";
  private muted = false;
  private muteBeforeSettings: boolean | null = null;
  private switches = 0;
  private lastBitrate = 0;
  private lastLevel = -1;
  private browserCodecs: { audio?: string; video?: string } = {};
  private frameSample: { total: number; at: number } | null = null;
  private generation = 0;
  private tracks: MediaTrack[] = [];
  private nativeTrackTimer: number | undefined;
  private triedUnselectedAudio = false;
  private segmentSeconds: number | null = null;
  private engineLiveEdge: number | null = null;
  private subtitlesEnabled = true;
  private textTrackCleanup: (() => void) | null = null;
  private metadataCleanup: (() => void) | null = null;
  private nativeTrackCleanup: (() => void) | null = null;
  private nativeCorsFallback: (() => void) | null = null;
  private nativeAttempt = 0;
  private nativeSeek: {
    generation: number;
    done: Promise<void>;
    canPause: boolean;
  } | null = null;
  private nativeDeferred = new Map<string, { generation: number; run: () => void }>();
  private trackChangesAllowed = true;
  private nativeClock: PlaybackClock | null = null;
  private nativeStats: PlaybackStats | null = null;
  private nativeResolution: { width: number; height: number } | null = null;
  private nativeDisplayRect = "";
  private nativeReleasePending = false;
  private sourceUrl = "";
  private openRequest: PlayerOpenRequest | null = null;
  private qualityChoice: StreamQualityChoice = "adaptive";
  private defaultQuality: StreamQualityMode = "adaptive";
  private qualityRenditions: StreamRendition[] = [];
  private qualityLoading = false;
  private qualityBuffering = false;
  private qualityUnavailable = false;
  private qualityClock: PlaybackClock | null = null;
  private qualityLiveOffset: number | null = null;
  private browserQualitySwitchable = false;
  private browserOpening = false;
  private avPlayPreparing = false;
  private avPlayStarting = false;
  private finiteSeek: {
    complete: (moved: boolean) => void;
    timer: number;
  } | null = null;
  private ownsVideo = false;
  private qualityNeedsHandover = false;
  private readonly handover = new PlaybackHandover(() => {
    this.qualityNeedsHandover = false;
    this.qualityLoading = false;
    this.qualityUnavailable = true;
    this.publishQualities();
  });
  private avPlayAttempt = 0;
  private nativeQualityBitrate = 0;
  private nativeQualityFrame = 0;
  private manifestVariants: HlsRange[] = [];
  private manifestProbe: AbortController | null = null;
  private manifestProbed = false;
  private manifestMetadata: Promise<void> | null = null;
  private trackMetadataProbe: AbortController | null = null;
  private trackMetadataProbed = false;
  private trackMetadataCache: { url: string; tracks: MatroskaTrack[] } | null = null;
  /** Reads an MP4's embedded text subtitles when AVPlay lists the track but reports no cues. */
  private mp4Subtitles: Mp4SubtitleFeed | null = null;

  constructor(
    emit: (e: PlayerEvent) => void,
    private readonly options: PlayerOptions = {},
  ) {
    this.sink = emit;
    if (onAndroid()) {
      this.android = new AndroidPlayer(
        (event) => {
          if (event.type === "error") this.fail(event.code);
          else if (event.type === "tracks") this.setTracks(event.tracks);
          else if (event.type === "qualities") {
            this.qualityRenditions = event.renditions;
            this.qualityLoading = event.loading;
            this.qualityUnavailable = event.unavailable ?? false;
            this.emit(event);
          } else this.emit(event);
        },
        () => this.setFit(this.fit),
      );
    }
  }

  private avplay(): AVPlay | undefined {
    return this.options.nativeLease ? this.options.nativeLease.player : window.webapis?.avplay;
  }

  private usesDash(): boolean {
    return !this.android && !!(this.openRequest?.clearKeys || this.openRequest?.inputstream);
  }

  private usesAVPlay(): boolean {
    return !this.android && !this.usesDash() && onTizen();
  }

  private get video(): HTMLVideoElement | null {
    return this.usesDash() ? this.dashVideo : this.browserVideo;
  }

  private emit(e: PlayerEvent) {
    if (e.type === "playing") {
      this.qualityClock = null;
      this.qualityLiveOffset = null;
    }
    this.sink(e);
  }

  /** Where the playhead is, in seconds, or null when neither engine will say. */
  getPosition(): number | null {
    if (this.android) return this.android.getPosition();
    if (this.qualityClock) return this.qualityClock.position;
    if (this.usesAVPlay()) {
      if (this.nativeSeek) return this.nativeClock?.position ?? null;
      try {
        const av = this.avplay();
        const state = av?.getState();
        if (!av || (state !== "READY" && state !== "PLAYING" && state !== "PAUSED"))
          return null;
        const ms = av.getCurrentTime?.();
        return typeof ms === "number" && Number.isFinite(ms) ? ms / 1000 : null;
      } catch {
        return null;
      }
    }
    const value = this.video?.currentTime;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  getResumeLimitation(): string | null {
    return this.resumeLimitation || null;
  }

  getDuration(): number | null {
    if (this.android) return this.android.getDuration();
    if (this.usesAVPlay()) {
      if (this.nativeSeek) return this.nativeClock?.duration ?? null;
      try {
        const av = this.avplay();
        const state = av?.getState();
        if (!av || (state !== "READY" && state !== "PLAYING" && state !== "PAUSED"))
          return null;
        const value = av.getDuration?.();
        return typeof value === "number" && Number.isFinite(value) ? value / 1000 : null;
      } catch {
        return null;
      }
    }
    const value = this.video?.duration;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  getClock(): PlaybackClock {
    if (this.qualityClock) return { ...this.qualityClock };
    if (this.android) return this.android.getClock();
    const native = this.usesAVPlay();
    if (native && this.nativeSeek) {
      return (
        this.nativeClock ?? {
          position: null,
          duration: null,
          seekableStart: null,
          seekableEnd: null,
          engineLiveEdge: this.engineLiveEdge,
          segmentSeconds: this.segmentSeconds,
        }
      );
    }
    const position = this.getPosition();
    const duration = this.getDuration();
    let seekableStart: number | null = null;
    let seekableEnd: number | null = null;
    if (native) {
      try {
        const av = this.avplay();
        const state = av?.getState();
        if (av && (state === "READY" || state === "PLAYING" || state === "PAUSED")) {
          if (this.mode === "live") {
            const range = parseAvPlayLiveRange(
              av.getStreamingProperty?.("GET_LIVE_DURATION") ?? "",
            );
            seekableStart = range?.startSeconds ?? null;
            seekableEnd = range?.endSeconds ?? null;
          } else if (duration !== null) {
            seekableStart = 0;
            seekableEnd = duration;
          }
        }
      } catch {}
    } else if (this.dashReady && this.dash) {
      const { start, end } = this.dash.seekRange();
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        seekableStart = start;
        seekableEnd = end;
      }
    } else if (this.video?.seekable.length) {
      const last = this.video.seekable.length - 1;
      seekableStart = this.video.seekable.start(0);
      seekableEnd = this.video.seekable.end(last);
    }
    const clock = {
      position,
      duration,
      seekableStart,
      seekableEnd,
      engineLiveEdge: this.dashReady && this.dash?.isLive() ? seekableEnd : this.engineLiveEdge,
      segmentSeconds: this.segmentSeconds,
    };
    if (native) this.nativeClock = clock;
    return clock;
  }

  /** The controller's intent wins over SDK state and already queued native switches. */
  setTrackChangesAllowed(allowed: boolean): void {
    this.trackChangesAllowed = allowed;
    if (!allowed) {
      this.nativeDeferred.delete("track:audio");
      this.nativeDeferred.delete("track:subtitle");
    }
  }

  canChangeTracks(): boolean {
    return (
      this.trackChangesAllowed &&
      (!this.usesDash() || this.dashReady) &&
      !this.nativeSeek &&
      !this.avPlayPreparing &&
      !this.avPlayStarting
    );
  }

  canPause(): boolean {
    if (this.android) return this.android.isActive();
    if (this.usesDash()) return this.dashReady;
    if (!this.usesAVPlay()) return !!this.video;
    if (this.avPlayStarting) return false;
    if (this.nativeSeek)
      return this.nativeSeek.generation === this.generation && this.nativeSeek.canPause;
    try {
      const state = this.avplay()?.getState();
      return state === "PLAYING" || state === "PAUSED";
    } catch {
      return false;
    }
  }

  /**
   * Report a failure, keeping the first explanation.
   *
   * One broken stream produces several errors in a row, and the later ones are the
   * consequences rather than the cause: a manifest that 404s leaves the element with no
   * source, and the NotSupportedError that follows would otherwise overwrite "could not
   * reach the server" with the far less useful "cannot decode this format".
   */
  private fail(code: string, warmKind: "network" | "media" | null = null) {
    if (this.failed) return;
    this.failed = true;
    if (this.usesDash()) {
      this.stopDash();
      this.qualityLoading = false;
      this.publishQualities();
    }
    this.finishFiniteSeek(false);
    this.emit({ type: "error", code, warmKind });
  }

  private finishFiniteSeek(moved: boolean): void {
    const pending = this.finiteSeek;
    this.finiteSeek = null;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pending.complete(moved);
  }

  /**
   * The element's own events are the truth about whether anything is on screen. The
   * promise returned by play() is not: it reports whether the call was permitted, which
   * is a different question and the source of a long standing false alarm.
   *
   * The listeners are remembered so they can be taken off again. Without that, a Player that
   * has been thrown away goes on reporting into a dead sink, and React's development mode
   * mounts everything twice, so every event arrived twice from the first frame onwards.
   */
  attach(video: HTMLVideoElement) {
    this.detach();
    this.browserVideo = video;
    video.muted = this.muted;
    this.listenToVideo(video, true);
    this.refreshFit();
  }

  detach() {
    const removed = this.browserVideo;
    if (!removed) return;
    this.listenToVideo(removed, false);
    this.browserVideo = null;
    if (this.ownsVideo) {
      this.ownsVideo = false;
      removed.remove();
    }
  }

  private listenToVideo(video: HTMLVideoElement, listen: boolean): void {
    const method = listen ? "addEventListener" : "removeEventListener";
    video[method]("playing", this.onPlaying);
    video[method]("pause", this.onPaused);
    video[method]("waiting", this.onWaiting);
    video[method]("ended", this.onEnded);
    video[method]("error", this.onMediaError);
    video[method]("loadedmetadata", this.onMetadata);
    video[method]("resize", this.onMetadataResize);
  }

  private onMetadataResize = (event: Event) => {
    if (event.currentTarget === this.video) this.refreshFit();
  };

  private onMetadata = (event: Event) => {
    if (event.currentTarget !== this.video) return;
    this.refreshFit();
    if (!this.hls && !this.usesAVPlay() && !this.usesDash()) this.requestQualities();
  };

  private onPlaying = (event: Event) => {
    if (event.currentTarget !== this.video) return;
    this.refreshFit();
    this.failed = false;
    this.nativeCorsFallback = null;
    this.emit({ type: "playing" });
  };
  private onPaused = (event: Event) => {
    if (event.currentTarget === this.video) this.emit({ type: "paused" });
  };
  private onWaiting = (event: Event) => {
    if (event.currentTarget === this.video) this.emit({ type: "buffering-start" });
  };
  private onEnded = (event: Event) => {
    if (event.currentTarget === this.video) this.emit({ type: "ended" });
  };
  // Native media errors cannot establish whether access failed or the format is unsupported.
  private onMediaError = (event: Event) => {
    if (event.currentTarget !== this.video || this.usesDash()) return;
    if (this.retryNativeWithoutCors()) return;
    this.fail(this.mode === "finite" ? "FINITE_SOURCE_UNAVAILABLE" : "NOT_SUPPORTED");
  };

  private retryNativeWithoutCors(): boolean {
    if (this.failed || !this.nativeCorsFallback || this.video?.readyState !== 0) return false;
    const code = this.video.error?.code;
    if (code !== undefined && code !== 2 && code !== 4) return false;
    const retry = this.nativeCorsFallback;
    this.nativeCorsFallback = null;
    retry();
    return true;
  }

  play(request: PlayerOpenRequest, seekComplete?: (moved: boolean) => void): void {
    const { url, browserRepair, bufferSeconds, segmentSeconds, mode, startSeconds } = request;
    /*
     * Wound down, not destroyed.
     *
     * playAVPlay below is careful to reach a new channel through stop rather than close,
     * because close throws the instance away and the whole pipeline has to be rebuilt, which
     * is the last thing a television needs while somebody holds the channel key down. That
     * care was undone one line up: this called the public stop(), which closes, so every
     * channel change rebuilt the pipeline anyway and the comment describing the intent was
     * the only place the intent survived.
     */
    this.teardown(!this.android && !!(request.clearKeys || request.inputstream));
    const generation = this.generation;
    if (seekComplete) {
      this.finiteSeek = {
        complete: seekComplete,
        timer: window.setTimeout(() => this.fail("SEEK_FAILED"), SEEK_TIMEOUT_MS),
      };
    }
    this.failed = false;
    this.androidHidden = false;
    this.held = false;
    this.mode = mode;
    this.resumeLimitation = "";
    this.segmentSeconds = segmentSeconds;
    this.engineLiveEdge = null;
    this.subtitlesEnabled = true;
    this.switches = 0;
    this.lastBitrate = 0;
    this.lastLevel = -1;
    this.frameSample = null;
    this.sourceUrl = url;
    this.openRequest = { ...request };
    this.qualityChoice = request.quality ?? "adaptive";
    this.defaultQuality = request.defaultQuality ?? "adaptive";
    this.qualityLoading = true;
    this.publishQualities();
    window.addEventListener("resize", this.refreshFit);

    // A hard bound on how long a channel may sit there doing nothing.
    /*
     * Neither engine can be relied on to give up. hls.js retries a failed manifest on its
     * own schedule and only reports a fatal error once its internal budget runs out, which
     * can take longer than anyone will wait, and Samsung's player is documented to hang
     * thirty seconds on a connection failure. Deciding when silence counts as failure is
     * the coordinator's job, so this method only starts the attempt.
     */
    const begin = () => {
      if (generation !== this.generation || this.failed) return;
      if (request.inputstream?.unsupported?.length) {
        this.fail("KODI_CONFIG_UNSUPPORTED");
        return;
      }
      if (this.android) {
        this.android.play(
          url,
          this.effectiveFit(),
          mode,
          startSeconds,
          this.qualityChoice,
          this.defaultQuality,
          request.clearKeys,
          request.inputstream,
        );
        this.android.command("mute", { muted: this.muted });
      } else if (request.clearKeys || request.inputstream) {
        if (!this.deferAVPlay("open", begin))
          void this.playDash(url, request.clearKeys, bufferSeconds, startSeconds, generation,
            request.inputstream);
      } else if (this.usesAVPlay()) {
        const bitrate = this.options.initialBitrate;
        this.options.initialBitrate = undefined;
        this.playAVPlay(url, bufferSeconds, startSeconds, generation, bitrate);
      } else void this.playBrowser(url, browserRepair, startSeconds, generation);
    };
    if (this.dashClosing) void this.dashClosing.then(begin);
    else begin();
  }

  /**
   * Ask the element to play, and interpret a refusal correctly.
   *
   * A browser blocks playback that no one asked for, and rejects with NotAllowedError.
   * That is not a broken stream: the media is loaded and will run the moment the viewer
   * touches anything. Reporting it as a failure put a dialog over a channel that was
   * about to start on its own. So the refusal arms a one shot retry on the next input
   * instead, and the viewer sees the ordinary loading state until then.
   */
  private tryPlay(video: HTMLVideoElement, generation = this.generation) {
    if (this.held || this.options.staging) return;
    const attempt = this.nativeAttempt;
    Promise.resolve(video.play()).catch((e: unknown) => {
      if (
        generation !== this.generation ||
        attempt !== this.nativeAttempt ||
        video !== this.video
      )
        return;
      const name = (e as { name?: string })?.name;
      /*
       * An abort is this application's own doing and never news.
       *
       * The promise rejects with AbortError when the request is interrupted by a later load
       * or a pause, which is what tuning away, retrying and pausing all do. Reported as a
       * fault it was worse than noise: play() clears `failed` for the new attempt, so the
       * abort from the attempt just torn down arrived first and won the rule that keeps the
       * first explanation. A channel on a host that never answers timed out, was retried,
       * and ended up telling the viewer "the stream stopped unexpectedly" with AbortError
       * underneath, having buried "the TV could not reach this channel's server".
       */
      if (name === "AbortError") return;
      if (name === "NotSupportedError" && this.retryNativeWithoutCors()) return;
      if (name !== "NotAllowedError") {
        this.fail(this.usesDash() ? "DASH_PLAYBACK_ERROR" : codeOf(e));
        return;
      }
      this.emit({ type: "buffering-start" });
      const retry = () => {
        this.ungate();
        if (generation !== this.generation) return;
        /*
         * Unless the key that woke us was the viewer pausing.
         *
         * This waits for any input at all, and "pause" is an input. So a browser that had
         * blocked autoplay would arm this, the viewer would press Space, the app would pause
         * the video and this would start it again in the same tick: the picture carried on and
         * the interface said Paused over the top of it. Anything that has been deliberately
         * held stays held.
         */
        if (this.held) return;
        void video.play();
      };
      this.gesture = retry;
      window.addEventListener("keydown", retry, { once: true });
      window.addEventListener("pointerdown", retry, { once: true });
    });
  }

  private ungate() {
    if (!this.gesture) return;
    window.removeEventListener("keydown", this.gesture);
    window.removeEventListener("pointerdown", this.gesture);
    this.gesture = null;
  }

  /**
   * Start a channel on the TV.
   *
   * The order is not a matter of taste. Every AVPlay call is legal in only some states,
   * and the awkward one is setStreamingProperty, which is IDLE only: after open, before
   * prepare. Called any later it throws and the channel never starts.
   *
   * Changing channel goes through stop rather than close. Both leave a state open can be
   * called from, but close destroys the instance and the pipeline has to be rebuilt, which
   * is exactly the wrong thing to do when someone is holding the channel key down.
   */
  private playAVPlay(
    url: string,
    bufferSeconds: number,
    startSeconds: number,
    generation: number,
    fixedBitrate?: number,
  ) {
    if (generation !== this.generation) return;
    if (
      this.deferAVPlay("open", () =>
        this.playAVPlay(url, bufferSeconds, startSeconds, generation, fixedBitrate),
      )
    )
      return;
    const av = this.avplay()!;
    const attempt = ++this.avPlayAttempt;
    const current = () =>
      generation === this.generation && attempt === this.avPlayAttempt && !this.failed;
    try {
      ensureSurface();

      const state = av.getState();
      if (state !== "NONE" && state !== "IDLE") av.stop(); // any state -> IDLE

      av.open(url); // NONE|IDLE -> IDLE
      this.triedUnselectedAudio = false;

      // The rect is always in a 1920x1080 space whatever the panel or the app resolution,
      // and letterbox keeps a channel of any aspect from being stretched to fill it.
      av.setDisplayRect(0, 0, 1920, 1080);
      this.nativeDisplayRect = "0,0,1920,1080";
      this.refreshFit();

      const quality = this.effectiveQuality();
      const initialBitrate =
        quality === "highest"
          ? "HIGHEST"
          : quality === "lowest"
            ? "LOWEST"
            : typeof quality === "object" && quality.bitrate > 0
              ? String(quality.bitrate)
              : String(DEFAULT_STARTUP_STREAM_BITRATE);
      this.nativeQualityBitrate = fixedBitrate ?? 0;
      av.setStreamingProperty?.(
        "ADAPTIVE_INFO",
        (fixedBitrate ? `BITRATES=${fixedBitrate}~${fixedBitrate}|` : "") +
          `STARTBITRATE=${fixedBitrate || initialBitrate}`,
      );
      if (this.options.staging)
        av.setStreamingProperty?.("PREBUFFER_MODE", String(Math.round(startSeconds * 1000)));

      /*
       * How much to have in hand before starting, which is not how much to keep afterwards.
       *
       * Samsung ships ten seconds here and advises against changing the defaults, which was
       * worth measuring rather than believing. On the set, one property changed at a time and
       * the same channel each time:
       *
       *   default, 10s   the picture started moving 2875ms after play()
       *   4 seconds       873ms
       *   6 seconds       one complete five second segment, with room for its boundary
       *   2 seconds       842ms
       *
       * Two thirds of a zap spent waiting, and the reason is worth stating because it explains
       * why it never looked this way on every channel. A live playlist hands the player a
       * window ending at the live edge, so the last few seconds of a ten second buffer can only
       * arrive as fast as real time produces them, and a viewer watches the percentage climb to
       * the high eighties and stop with the first frame already decoded underneath it. Channels
       * repaired by services/repair never showed it, because that manifest declares a twenty
       * second target duration and the player therefore starts a minute inside content it
       * already holds.
       *
       * The obvious worry is that a smaller buffer stutters later. It does not, because this
       * governs the initial fill and not what is kept in hand. Four seconds is too short for a
       * channel whose segments last five seconds, so six gives AVPlay one complete segment and
       * a little room at the boundary. The preflight can raise this for a channel with longer
       * segments, while the resume buffer is left alone.
       */
      try {
        av.setBufferingParam?.(
          "PLAYER_BUFFER_FOR_PLAY",
          "PLAYER_BUFFER_SIZE_IN_SECOND",
          bufferSeconds,
        );
      } catch {
        /* older firmware may not have it, and the default is only slower */
      }

      // How long to wait for a channel that is not coming. This only shortens the wait: the
      // player is documented to hang thirty seconds on a connection failure, and cutting that
      // to fifteen means AVPlay names the fault before the app's own watchdog gives up and
      // reports a bare timeout instead.
      try {
        av.setTimeoutForBuffering?.(15);
      } catch {
        /* older firmware may not have it */
      }

      /**
       * What the server said, kept until something fails and then spent on the explanation.
       *
       * AVPlay reports the HTTP status through onevent and the failure through onerror, in that
       * order and as two separate facts. Neither is much use alone: 403 with no failure is a
       * segment that will be retried, and PLAYER_ERROR_CONNECTION_FAILED with no status cannot
       * tell a refusal from a dead host. Joined, the viewer gets told the truth.
       */
      let status = "";
      const refreshAudio = () => {
        if (current()) this.queueAvPlayAudio(av, generation);
      };
      const waitForClock = this.mode === "finite" && !this.options.staging;

      av.setListener({
        oncurrentplaytime: () => {
          if (!current() || !this.avPlayStarting) return;
          this.avPlayStarting = false;
          if (this.held || this.failed) return;
          this.readAvPlayTracks(av);
          if (!current() || this.held) return;
          this.applySubtitleSilence(av);
          this.emit({ type: "playing" });
          if (!current()) return;
          this.finishFiniteSeek(true);
          refreshAudio();
        },
        onbufferingstart: () => current() && this.emit({ type: "buffering-start" }),
        onbufferingprogress: (percent) =>
          current() && this.emit({ type: "buffering-progress", percent }),
        onbufferingcomplete: () => {
          if (!current()) return;
          if (this.fit === "auto") this.refreshFit();
          this.emit({ type: "buffering-complete" });
          refreshAudio();
        },
        onstreamcompleted: () => current() && this.emit({ type: "ended" }),
        onsubtitlechange: (durationMs, text) => {
          /*
           * Once the fallback displays a decoded cue, AVPlay's own reports are ignored until
           * the feed stops. A failed or loading feed must leave native cues available. One
           * report is no evidence that more will follow: a UA85CU8000 (Tizen 9.0) sent a single
           * cue as an MP4 opened and then none for the rest of the episode.
           */
          if (this.mp4Subtitles?.active) return;
          if (!current() || !this.subtitlesEnabled) return;
          this.emit({
            type: "subtitle",
            text: String(text),
            durationMs: Number(durationMs) || 0,
          });
        },
        onevent: (id, data) => {
          if (!current()) return;
          const event = String(id);
          const value = String(data).trim();
          if (event === "PLAYER_MSG_HTTP_ERROR_CODE") status = value;
          if (/PLAYER_MSG_AVPLAY_PAUSED?$/.test(event)) this.emit({ type: "paused" });
          if (event === "PLAYER_MSG_RESOLUTION_CHANGED") {
            this.nativeResolution = streamResolution(value);
            if (this.fit === "auto") this.refreshFit();
          }
          if (event === "PLAYER_MSG_BITRATE_CHANGE") {
            const bitrate = Number(value.replace(/^BITRATE\s*:\s*/i, ""));
            if (Number.isFinite(bitrate) && bitrate > 0) {
              if (this.lastBitrate && this.lastBitrate !== bitrate) {
                this.switches += 1;
                this.nativeResolution = null;
              }
              this.lastBitrate = bitrate;
            }
          }
          if (
            event === "PLAYER_MSG_RESOLUTION_CHANGED" ||
            event === "PLAYER_MSG_BITRATE_CHANGE" ||
            event === "PLAYER_SPARSE_TRACK_DETECT"
          )
            this.queueAvPlayAudio(av, generation);
        },
        /*
         * onerrormsg where the firmware sends one, onerror otherwise, and never both: they
         * describe one failure, and `fail` keeps the first explanation on purpose, so whichever
         * arrives first is the one the viewer sees. The message is appended rather than
         * substituted because services/errors.ts matches on the code.
         */
        onerror: (code) => current() && this.fail(withStatus(String(code), status)),
        onerrormsg: (code, message) =>
          current() &&
          this.fail(withStatus(`${String(code)} ${String(message)}`.trim(), status)),
      });

      this.avPlayPreparing = true;
      this.emit({ type: "buffering-start" });
      const prepare = () =>
        av.prepareAsync(
          // IDLE -> READY
          () => {
            if (!current()) return;
            const completePreparation = () => {
              if (!current()) return;
              if (this.deferAVPlay("quality-prepare", completePreparation)) return;
              this.avPlayPreparing = false;
              this.readAvPlayQualities(av);
              if (this.qualityRenditions.length <= 1) this.requestQualities();
              const selected = renditionForQuality(
                this.qualityRenditions,
                this.effectiveQuality(),
              );
              if (
                (selected?.bitrate ?? 0) !== this.nativeQualityBitrate &&
                this.qualityRenditions.length > 1
              ) {
                // AVPlay accepts bitrate bounds only in IDLE, after discovering its ladder.
                this.playAVPlay(
                  url,
                  bufferSeconds,
                  startSeconds,
                  generation,
                  selected?.bitrate || undefined,
                );
                return;
              }
              const startPlayback = () => {
                if (!current() || this.held) return;
                if (this.deferAVPlay("transport", startPlayback)) return;
                try {
                  this.refreshFit();
                  if (!waitForClock) {
                    this.readAvPlayTracks(av);
                    this.applySubtitleSilence(av);
                  }
                  if (!current() || this.held) return;
                  if (this.options.staging) {
                    this.emit({ type: "playing" });
                    return;
                  }
                  // The native clock must start before a queued Pause can reach the decoder.
                  if (waitForClock) this.avPlayStarting = true;
                  if (av.getState() !== "PLAYING") av.play(); // READY -> PLAYING
                  if (!current() || this.held || this.failed) return;
                  if (this.fit === "auto") this.refreshFit();
                  if (!waitForClock) {
                    this.emit({ type: "playing" });
                    refreshAudio();
                  }
                } catch (error) {
                  this.fail(codeOf(error));
                }
              };
              let resumeSeconds = 0;
              if (this.mode === "live" && this.qualityLiveOffset !== null) {
                try {
                  const range = parseAvPlayLiveRange(
                    av.getStreamingProperty?.("GET_LIVE_DURATION") ?? "",
                  );
                  if (range)
                    resumeSeconds = Math.max(
                      range.startSeconds,
                      range.endSeconds - this.qualityLiveOffset,
                    );
                } catch {}
              }
              if (resumeSeconds > 0 && !this.options.staging) {
                if (av.seekTo) {
                  void this.seekTo(resumeSeconds).then((moved) => {
                    if (!current()) return;
                    if (!moved) this.resumeLimitation = "SEEK_FAILED";
                    startPlayback();
                  });
                  return;
                }
                this.resumeLimitation = "SEEK_UNSUPPORTED";
              }
              startPlayback();
            };
            if (
              typeof this.qualityChoice === "object" &&
              !this.manifestProbed &&
              extensionOf(this.sourceUrl) === "m3u8"
            ) {
              void this.probeManifestDynamicRange().then(completePreparation);
            } else completePreparation();
          },
          (e) => {
            if (!current()) return;
            this.avPlayPreparing = false;
            this.fail(codeOf(e));
          },
        );
      if (this.mode === "finite" && startSeconds > 0 && !this.options.staging) {
        if (!av.seekTo) {
          this.resumeLimitation = "SEEK_UNSUPPORTED";
          this.fail("SEEK_UNSUPPORTED");
          return;
        }
        // Acknowledge the IDLE position before preparing, and accept only the first callback.
        let settled = false;
        const positioned = (moved: boolean) => {
          if (settled || !current()) return;
          settled = true;
          if (!moved) {
            this.avPlayPreparing = false;
            this.resumeLimitation = "SEEK_FAILED";
            this.fail("SEEK_FAILED");
            return;
          }
          try {
            prepare();
          } catch (error) {
            this.avPlayPreparing = false;
            this.fail(codeOf(error));
          }
        };
        av.seekTo(
          Math.round(startSeconds * 1000),
          () => positioned(true),
          () => positioned(false),
        );
      } else {
        prepare();
      }
    } catch (e) {
      if (current()) {
        this.avPlayPreparing = false;
        this.fail(codeOf(e));
      }
    }
  }

  /**
   * Change how the picture is fitted, now, without interrupting it.
   *
   * Both engines accept this mid playback, which is what makes it worth having as a setting
   * rather than something that only takes effect on the next channel.
   */
  private nativeVideoShape(): VideoShape {
    try {
      const av = this.avplay();
      const state = av?.getState();
      if (this.nativeSeek || !state || !["READY", "PLAYING", "PAUSED"].includes(state))
        return {};
      const track = av?.getCurrentStreamInfo?.().find((item) => item.type === "VIDEO");
      const info = track ? streamInfo(track.extra_info) : {};
      return {
        width: this.nativeResolution?.width ?? finite(info.width),
        height: this.nativeResolution?.height ?? finite(info.height),
        pixelAspectRatio: pixelAspectRatio(info.pixelaspectratio ?? info.par ?? info.sar),
      };
    } catch {
      return {};
    }
  }

  private effectiveFit(shape?: VideoShape): ResolvedFit {
    if (this.fit !== "auto") return this.fit;
    if (this.mode === "finite") return "fit";
    if (this.android)
      return resolveFit(this.fit, this.mode, this.android.getStats(), this.screenAspect());
    if (this.usesAVPlay())
      return resolveFit(this.fit, this.mode, shape ?? this.nativeVideoShape());
    return resolveFit(
      this.fit,
      this.mode,
      {
        width: this.video?.videoWidth,
        height: this.video?.videoHeight,
      },
      this.screenAspect(),
    );
  }

  private screenAspect(): number {
    const width = this.video?.clientWidth || window.innerWidth;
    const height = this.video?.clientHeight || window.innerHeight;
    return width > 0 && height > 0 ? width / height : 16 / 9;
  }

  private refreshFit = () => {
    if (!this.options.staging) this.setFit(this.fit);
  };

  setFit(fit: Fit) {
    this.fit = fit;
    const native = this.usesAVPlay();
    if (native && this.deferAVPlay("fit", () => this.setFit(fit))) return;
    const shape =
      native && fit === "auto" && this.mode === "live" ? this.nativeVideoShape() : undefined;
    const effective = this.effectiveFit(shape);
    if (this.android) {
      this.android.command("fit", { fit: effective });
      return;
    }
    if (native) {
      try {
        const av = this.avplay();
        const autoRect = shape ? autoLiveVideoRect(shape) : null;
        const rect = autoRect ?? { x: 0, y: 0, width: 1920, height: 1080 };
        const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
        if (av && key !== this.nativeDisplayRect) {
          av.setDisplayRect(rect.x, rect.y, rect.width, rect.height);
          this.nativeDisplayRect = key;
        }
        av?.setDisplayMethod?.(
          autoRect
            ? "PLAYER_DISPLAY_MODE_FULL_SCREEN"
            : AVPLAY_MODE[effective],
        );
      } catch {
        /* older firmware, or not playing yet: the next open applies it */
      }
      return;
    }
    if (this.video) this.video.style.objectFit = OBJECT_FIT[effective];
  }

  /** Temporarily silence the audio without changing the live playback clock. */
  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.android) {
      this.android.command("mute", { muted });
      return;
    }
    if (this.video) this.video.muted = muted;
    if (!onTizen()) return;

    const audio = window.tizen?.tvaudiocontrol;
    if (!audio) return;
    try {
      if (muted) {
        if (this.muteBeforeSettings === null) this.muteBeforeSettings = audio.isMute();
        audio.setMute(true);
      } else if (this.muteBeforeSettings !== null) {
        audio.setMute(this.muteBeforeSettings);
        this.muteBeforeSettings = null;
      }
    } catch {
      // The TV audio privilege is optional on older firmware, so playback must continue.
    }
  }

  /** Change audio level without touching the live playback pipeline. */
  adjustVolume(delta: number) {
    if (this.android) {
      this.android.command("volume", { delta });
      return;
    }
    if (onTizen()) {
      const audio = window.tizen?.tvaudiocontrol;
      try {
        if (delta > 0) audio?.setVolumeUp?.();
        else if (delta < 0) audio?.setVolumeDown?.();
      } catch {
        // Volume belongs to the TV, so an unavailable audio API must not affect playback.
      }
      return;
    }

    if (this.video) {
      this.video.volume = Math.max(0, Math.min(1, this.video.volume + delta));
      if (this.usesDash() && this.browserVideo) this.browserVideo.volume = this.video.volume;
      if (delta > 0) this.video.muted = false;
    }
  }

  /**
   * Hand the decoder back while the app is off screen, and take it again on return.
   *
   * The guidance is explicit that a hidden app must suspend rather than pause: a TV short
   * of memory kills background apps, and the one holding a decoder goes first.
   *
   * Whether the viewer had paused is remembered, because these two have to be symmetrical.
   * hide() paused the element and show() returned early off the TV, so in a browser a
   * channel that was interrupted by switching tab never came back: the picture stayed frozen,
   * the interface went on claiming it was playing, and it took two presses of Play to sort
   * out, the first of which appeared to do nothing.
   */
  hide() {
    if (this.android) {
      if (!this.android.isActive() || this.androidHidden) return;
      this.androidHidden = true;
      this.pausedByViewer = this.held;
      this.held = true;
      this.android.command("suspend");
      return;
    }
    if (!this.usesAVPlay()) {
      this.pausedByViewer = !!this.video?.paused;
      this.video?.pause();
      return;
    }
    if (this.deferAVPlay("visibility", () => this.hide())) return;
    const av = this.avplay()!;
    try {
      const state = av.getState();
      if (state === "READY" || state === "PLAYING" || state === "PAUSED") av.suspend?.();
    } catch {
      /* nothing to suspend */
    }
  }

  show() {
    if (this.android) {
      if (!this.androidHidden) return;
      this.androidHidden = false;
      this.held = this.pausedByViewer;
      this.android.command("restore");
      return;
    }
    if (!this.usesAVPlay()) {
      if (!this.pausedByViewer && this.video) this.tryPlay(this.video);
      return;
    }
    if (this.deferAVPlay("visibility", () => this.show())) return;
    const av = this.avplay()!;
    try {
      const state = av.getState();
      // Samsung can release the decoder to NONE while retaining its suspended session.
      if (
        this.openRequest &&
        !this.failed &&
        (state === "NONE" || state === "PLAYING" || state === "PAUSED")
      ) {
        av.restore?.();
      }
    } catch {
      /* nothing to restore */
    }
  }

  private async playDash(
    url: string,
    clearKeys: ClearKeys | undefined,
    bufferSeconds: number,
    startSeconds: number,
    generation: number,
    inputstream?: KodiPlayback,
  ): Promise<void> {
    const current = () => generation === this.generation && !this.failed;
    this.emit({ type: "buffering-start" });
    if (!current()) return;
    if (!/^https?:\/\//i.test(url)) {
      this.fail("INVALID_URI");
      return;
    }

    let library: Awaited<ReturnType<typeof loadDashLibrary>>;
    try {
      library = await loadDashLibrary();
    } catch {
      if (current()) this.fail("DASH_LIBRARY_NETWORK_ERROR");
      return;
    }
    if (!current()) return;

    try {
      if (!supportsClearKeyDash(library)) {
        this.fail("ERROR_CODE_DRM_SCHEME_UNSUPPORTED");
        return;
      }
      if (inputstream) validateKodiBrowserSource(inputstream, url);
      const preferred = inputstream ? await chooseKodiDrm(library, inputstream) : undefined;
      const selected = preferred?.keySystem === "org.w3.clearkey" && clearKeys
        ? { ...preferred, clearKeys } : preferred;
      if (!current()) return;
      const host = this.options.pictureHost?.() ?? this.browserVideo?.parentElement;
      if (!host) {
        this.fail("DASH_PLAYBACK_ERROR");
        return;
      }
      // Each tune owns its element. Async MSE/DRM teardown can never reset its successor.
      const video = document.createElement("video");
      video.className = "video dash-video";
      video.playsInline = true;
      video.muted = this.muted;
      const browser = this.browserVideo;
      if (browser) video.volume = browser.volume;
      host.insertBefore(
        video,
        browser?.parentElement === host ? browser.nextSibling : host.firstChild,
      );
      this.dashVideo = video;
      this.listenToVideo(video, true);
      this.refreshFit();

      const dash = new library.Player();
      this.dash = dash;
      if (inputstream) configureKodiDash(library, dash, inputstream, selected, bufferSeconds);
      else if (clearKeys) configureClearKeyDash(library, dash, clearKeys, bufferSeconds);
      dash.addEventListener("error", (event) => {
        const error = (event as CustomEvent<Partial<{ severity: number }>>).detail;
        if (current() && error?.severity === library.util.Error.Severity.CRITICAL)
          this.fail(dashErrorCode(library, error));
      });
      const updateVariant = () => {
        if (!current() || !this.dashReady) return;
        const active = dash.getVariantTracks().find((track) => track.active);
        const level = active?.videoId ?? active?.id;
        if (level !== undefined) {
          if (this.lastLevel >= 0 && this.lastLevel !== level) this.switches += 1;
          this.lastLevel = level;
        }
      };
      const updateTracks = () => {
        if (current() && this.dashReady) this.readDashTracks(dash);
      };
      const updateQualities = () => {
        if (current() && this.dashReady) this.readDashQualities(dash, true);
      };
      const updateTrackLists = () => {
        updateQualities();
        updateTracks();
      };
      dash.addEventListener("adaptation", updateVariant);
      dash.addEventListener("variantchanged", updateVariant);
      dash.addEventListener("textchanged", updateTracks);
      dash.addEventListener("trackschanged", updateTrackLists);
      dash.addEventListener("audiotrackschanged", updateTrackLists);

      await dash.attach(video);
      if (!current()) return;
      await dash.load(url, this.mode === "finite" ? startSeconds :
        inputstream?.options?.startFromBeginning ? 0 : null,
        inputstream?.mimeType ?? (!inputstream && clearKeys ? "application/dash+xml" : undefined));
      if (!current()) return;
      this.dashReady = true;
      this.segmentSeconds = finite(dash.getStats().maxSegmentDuration) ?? this.segmentSeconds;
      this.watchTextTracks(video, true);
      updateVariant();
      updateQualities();
      updateTracks();
      if (current()) this.tryPlay(video, generation);
    } catch (error) {
      if (current()) this.fail(error instanceof KodiPlaybackError ? error.code : dashErrorCode(library, error));
    }
  }

  private playNative(
    video: HTMLVideoElement,
    url: string,
    startSeconds: number,
    generation: number,
  ): void {
    this.qualityLoading = false;
    this.publishQualities();
    this.watchNativeTracks(video, generation);
    const start = () => {
      this.nativeAttempt += 1;
      video.src = url;
      if (startSeconds > 0) video.currentTime = startSeconds;
      if (!this.held) this.tryPlay(video, generation);
    };
    // Embedded text tracks require CORS access, while some providers permit only opaque playback.
    video.crossOrigin = "anonymous";
    this.nativeCorsFallback = () => {
      video.removeAttribute("crossorigin");
      start();
    };
    start();
  }

  private async playBrowser(
    url: string,
    browserRepair: boolean,
    startSeconds: number,
    generation: number,
  ) {
    const video = this.video;
    if (!video) return;
    video.muted = this.muted;
    this.emit({ type: "buffering-start" });

    const extension = extensionOf(url);
    if (this.mode === "finite" && extension !== "m3u8") {
      this.playNative(video, url, startSeconds, generation);
      return;
    }

    if (
      !browserRepair &&
      this.qualityChoice === "adaptive" &&
      prefersNativeHls() &&
      video.canPlayType("application/vnd.apple.mpegurl")
    ) {
      this.playNative(video, url, startSeconds, generation);
      return;
    }

    this.browserOpening = true;
    let Hls: typeof HlsType;
    try {
      Hls = await loadHls();
    } catch {
      if (generation === this.generation && this.video === video) {
        this.browserOpening = false;
        this.fail("HLS_LIBRARY_NETWORK_ERROR", "network");
      }
      return;
    }
    // The viewer may have moved on while the engine was being fetched, and this attempt is
    // then for a channel nobody is watching.
    if (this.options.staging)
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    if (generation !== this.generation || this.video !== video || this.failed) return;
    this.browserOpening = false;

    // hls.js first, native second, and not the other way round. Chrome answers "maybe" to
    // canPlayType for HLS and then cannot play it, so asking the browser what it supports
    // sends every desktop down a path that fails. Where hls.js works it is the right
    // engine; native is for Safari, which genuinely does play HLS and where hls.js does
    // not run.
    if (!Hls.isSupported()) {
      if (this.options.staging && this.effectiveQuality() !== "adaptive") {
        this.fail("NOT_SUPPORTED");
        return;
      }
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        this.playNative(video, url, startSeconds, generation);
      } else {
        this.fail("NOT_SUPPORTED");
      }
      return;
    }
    /**
     * Tuned for live television, and specifically for what these playlists actually send.
     *
     * A measured example: 1800 segments of two seconds each, a full hour of rewind in a
     * 325 KB manifest, reloaded every couple of seconds because that is the target
     * duration. The hour is a DVR window for players that offer one, and this one does not,
     * so every frame behind the playhead is memory spent on something nobody can ask for.
     */
    const origin = originOf(url);
    const previousBandwidth = this.hlsBandwidth;
    const bandwidthAge = previousBandwidth ? Date.now() - previousBandwidth.at : Infinity;
    const bandwidth =
      previousBandwidth &&
      previousBandwidth.origin === origin &&
      bandwidthAge >= 0 &&
      bandwidthAge < HLS_BANDWIDTH_MAX_AGE_MS
        ? previousBandwidth.estimate
        : undefined;
    const hls = new Hls({
      autoStartLoad: false,
      pLoader: browserRepair ? createRepairingPlaylistLoader(Hls) : undefined,
      // Nothing here touches how far behind live to sit. That is the standard's business,
      // and the default already follows it.
      //
      // What is overridden is memory, which is this application's business rather than the
      // specification's: the library assumes a desktop and will happily keep everything it
      // has ever downloaded, and an hour long window on a set with two gigabytes is not
      // the place for that.

      // Nothing can rewind, so nothing behind the playhead is worth keeping.
      backBufferLength: 0,

      // Reuse a recent source measurement without delaying startup for a separate probe.
      // The engine still owns the initial rendition and subsequent quality changes.
      testBandwidth: false,
      abrEwmaDefaultEstimate: bandwidth ?? DEFAULT_STARTUP_BANDWIDTH,

      // A ceiling in front of the playhead, in time and in bytes. The library's own
      // starting point of thirty seconds is left alone, this only stops it growing.
      maxMaxBufferLength: 30,
      maxBufferSize: 24 * 1000 * 1000,

      // No part of these playlists is low latency HLS, so the machinery for it is cost
      // without benefit.
      lowLatencyMode: false,
    });
    this.hls = hls;

    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (generation !== this.generation || !data.fatal) return;
      const warmKind =
        data.type === Hls.ErrorTypes.NETWORK_ERROR
          ? "network"
          : data.type === Hls.ErrorTypes.MEDIA_ERROR
            ? "media"
            : null;
      const status = data.response?.code;
      const code =
        status != null && Number.isInteger(status) && status >= 400 && status <= 599
          ? `${data.details} (http ${status})`
          : data.details;
      this.fail(code, warmKind);
    });
    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
      if (generation !== this.generation) return;
      if (this.lastLevel >= 0 && this.lastLevel !== data.level) this.switches += 1;
      this.lastLevel = data.level;
    });
    hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
      if (
        generation !== this.generation ||
        !origin ||
        data.id !== "main" ||
        typeof data.frag.sn !== "number" ||
        !(data.stats.loaded > 0)
      )
        return;
      const estimate = hls.bandwidthEstimate;
      if (Number.isFinite(estimate) && estimate > 0) {
        this.hlsBandwidth = { origin, estimate, at: Date.now() };
      }
    });
    hls.on(Hls.Events.BUFFER_CODECS, (_event, data) => {
      if (generation !== this.generation) return;
      if (data.audio) this.browserCodecs.audio = data.audio.codec || data.audio.levelCodec;
      if (data.video) this.browserCodecs.video = data.video.codec || data.video.levelCodec;
    });
    hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
      if (generation !== this.generation) return;
      const details = data.details;
      this.engineLiveEdge = Number.isFinite(details.edge) ? details.edge : null;
      const durations = details.fragments.map((fragment) => fragment.duration);
      const longest = durations.length ? Math.max(...durations) : 0;
      if (longest > 0) this.segmentSeconds = longest;
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (generation !== this.generation) return;
      this.readHlsQualities(hls);
      this.applyHlsQuality(true);
      this.readHlsTracks(hls);
      /*
       * TextTrack objects are created asynchronously, when a subtitle track is actually
       * enabled, so the element's own loadedmetadata is the earliest point the cue
       * listeners can attach, and SUBTITLE_TRACKS_UPDATED the point they may need to again.
       */
      this.watchLoadedMetadata(video, generation, () => this.watchTextTracks(video));
      if (this.mode === "finite" && startSeconds > 0) video.currentTime = startSeconds;
      hls.startLoad(this.mode === "finite" && startSeconds > 0 ? startSeconds : -1);
      this.tryPlay(video, generation);
    });
    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
      if (generation !== this.generation) return;
      this.readHlsTracks(hls);
    });
    hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => {
      if (generation !== this.generation) return;
      this.readHlsTracks(hls);
    });
    hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
      if (generation !== this.generation) return;
      this.readHlsTracks(hls);
      this.watchTextTracks(video);
    });
    hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, () => {
      if (generation !== this.generation) return;
      this.readHlsTracks(hls);
      this.watchTextTracks(video);
    });
    hls.loadSource(url);
    hls.attachMedia(video);
  }

  /**
   * Track lists are empty until the browser has read the metadata, so every native path
   * reads them from loadedmetadata rather than the tick the address is set. The listener is
   * generation guarded like the rest, and removed by teardown so a stale load says nothing.
   */
  private watchLoadedMetadata(
    video: HTMLVideoElement,
    generation: number,
    onReady: () => void,
  ): void {
    this.metadataCleanup?.();
    const handler = () => {
      if (generation !== this.generation) return;
      onReady();
    };
    video.addEventListener("loadedmetadata", handler);
    this.metadataCleanup = () => video.removeEventListener("loadedmetadata", handler);
  }

  private watchNativeTracks(video: HTMLVideoElement, generation: number): void {
    this.nativeTrackCleanup?.();
    let lists: (EventTarget | undefined)[] = [];
    const events = ["addtrack", "removetrack", "change"];
    const bindLists = () => {
      const next = [
        (video as HTMLVideoElement & { audioTracks?: EventTarget }).audioTracks,
        video.textTracks,
      ];
      if (next.every((list, index) => list === lists[index])) return;
      for (const list of lists) {
        for (const event of events) list?.removeEventListener?.(event, read);
      }
      lists = next;
      for (const list of lists) {
        for (const event of events) list?.addEventListener?.(event, read);
      }
    };
    const read = () => {
      if (generation !== this.generation) return;
      bindLists();
      this.readNativeTracks(video);
    };
    bindLists();
    const mediaEvents = ["loadeddata", "canplay", "playing"];
    for (const event of mediaEvents) video.addEventListener(event, read);
    this.nativeTrackCleanup = () => {
      for (const event of mediaEvents) video.removeEventListener(event, read);
      for (const list of lists) {
        for (const event of events) list?.removeEventListener?.(event, read);
      }
    };
    this.watchLoadedMetadata(video, generation, read);
  }

  private setTracks(tracks: MediaTrack[]): void {
    this.tracks = tracks;
    this.emit({ type: "tracks", tracks: [...tracks] });
  }

  private readAvPlayTracks(av: AVPlay): void {
    if (this.nativeSeek || this.avPlayPreparing || this.avPlayStarting) return;
    try {
      const state = av.getState();
      if (state !== "READY" && state !== "PLAYING" && state !== "PAUSED") return;
      const native = av.getTotalTrackInfo?.() ?? [];
      let tracks = normalizeAvPlayTracks(native);
      if (
        this.mode === "finite" &&
        MP4_SOURCE.test(this.sourceUrl) &&
        tracks.some((track) => track.kind === "subtitle")
      ) {
        preloadMp4Subtitles(this.sourceUrl);
      }
      if (this.trackMetadataCache?.url === this.sourceUrl) {
        tracks = supplementMatroskaTracks(tracks, native, this.trackMetadataCache.tracks);
      } else if (
        !this.trackMetadataProbed &&
        this.mode === "finite" &&
        /\.(mkv|webm)(?:$|[?#])/i.test(this.sourceUrl) &&
        tracks.some((track) => !track.language)
      ) {
        this.trackMetadataProbed = true;
        const generation = this.generation;
        const controller = new AbortController();
        this.trackMetadataProbe = controller;
        void fetchMatroskaTracks(this.sourceUrl, controller.signal).then((metadata) => {
          if (generation !== this.generation || controller.signal.aborted) return;
          if (metadata.length) {
            this.trackMetadataCache = { url: this.sourceUrl, tracks: metadata };
            if (!this.deferAVPlay("track-metadata", () => this.readAvPlayTracks(av))) {
              this.readAvPlayTracks(av);
            }
          }
          if (this.trackMetadataProbe === controller) this.trackMetadataProbe = null;
        });
      }
      // Total track metadata can retain old selection flags after a track switch.
      let selected: AVPlayStreamInfo[] | undefined;
      try {
        selected = av.getCurrentStreamInfo?.();
      } catch {}
      for (const track of tracks) {
        const type = track.kind === "audio" ? "AUDIO" : "TEXT";
        const active = selected?.filter((item) => item.type === type);
        if (track.kind === "subtitle" && !this.subtitlesEnabled) track.selected = false;
        else if (active?.length) {
          track.selected = active.some((item) => item.index === track.engineIndex);
        } else if (!tracks.some((item) => item.kind === track.kind && item.selected)) {
          const previous = this.tracks.find(
            (item) => item.kind === track.kind && item.engineIndex === track.engineIndex,
          );
          track.selected = previous?.selected ?? false;
        }
      }
      if (JSON.stringify(tracks) !== JSON.stringify(this.tracks)) this.setTracks(tracks);
      /*
       * AVPlay opens a file with its first text track already selected, and the track list
       * shows it ticked, so the viewer never selects it and selectTrack never runs. The feed
       * has to start from the reported selection as well as from an explicit choice.
       */
      const active = this.tracks.find((track) => track.kind === "subtitle" && track.selected);
      if (active && this.subtitlesEnabled && !this.mp4Subtitles) {
        this.startMp4Subtitles(av, active.engineIndex);
      }
    } catch {}
  }

  private queueAvPlayAudio(av: AVPlay, generation: number): void {
    if (generation !== this.generation || this.held) return;
    window.clearTimeout(this.nativeTrackTimer);
    this.nativeTrackTimer = window.setTimeout(
      () => this.refreshAvPlayAudio(av, generation),
      1000,
    );
  }

  private refreshAvPlayAudio(av: AVPlay, generation: number, attempt = 0): void {
    if (
      generation !== this.generation ||
      this.held ||
      !this.trackChangesAllowed ||
      this.avPlayPreparing ||
      this.avPlayStarting
    )
      return;
    if (
      this.deferAVPlay("audio-discovery", () =>
        this.refreshAvPlayAudio(av, generation, attempt),
      )
    )
      return;
    window.clearTimeout(this.nativeTrackTimer);
    this.nativeTrackTimer = undefined;
    try {
      const state = av.getState();
      if (state !== "PLAYING" && state !== "PAUSED") return;
      if (this.fit === "auto") this.refreshFit();
      this.readAvPlayTracks(av);
      if (generation !== this.generation || this.held || !this.trackChangesAllowed) return;
      const selected = av.getCurrentStreamInfo?.();
      const audio = this.tracks.find((track) => track.kind === "audio");
      const hasAudio = selected?.some((track) => track.type === "AUDIO");
      // Subtitle names can arrive after audio discovery has already succeeded.
      const missingLabels = this.tracks.some(
        (track) => !track.language && /^(Audio|Subtitle) \d+$/.test(track.label),
      );
      if (hasAudio && audio && (!missingLabels || attempt >= 4)) return;
      if (selected && !hasAudio && audio && !this.triedUnselectedAudio && av.setSelectTrack) {
        try {
          av.setSelectTrack("AUDIO", audio.engineIndex);
          if (generation === this.generation) this.triedUnselectedAudio = true;
        } catch (error) {
          if (generation === this.generation)
            this.triedUnselectedAudio = /NOT.?SUPPORTED/i.test(codeOf(error));
        }
      }
    } catch {
      // An unavailable audio selection must not interrupt the picture.
    }
    if (generation !== this.generation || this.held) return;
    // Slow sources can expose audio much later. Keep checking without reopening the stream.
    const delay = [1000, 2000, 4000, 8000][attempt] ?? 15000;
    this.nativeTrackTimer = window.setTimeout(
      () => this.refreshAvPlayAudio(av, generation, Math.min(attempt + 1, 4)),
      delay,
    );
  }

  /**
   * The one place AVPlay subtitle silence is decided, so it is a function of
   * `subtitlesEnabled` and nothing else: selecting a track of any kind re-applies the
   * viewer's choice, and every open applies it again once READY makes the call legal, so a
   * channel change can never inherit a silenced engine the viewer did not ask for.
   */
  private applySubtitleSilence(av: AVPlay): void {
    try {
      const state = av.getState();
      if (state !== "READY" && state !== "PLAYING" && state !== "PAUSED") return;
      av.setSilentSubtitle?.(!this.subtitlesEnabled);
    } catch {
      /* firmware without it draws what it was always going to draw */
    }
  }

  private stopMp4Subtitles(): void {
    this.mp4Subtitles?.stop();
    this.mp4Subtitles = null;
  }

  /**
   * AVPlay on some firmware lists an MP4's timed text track and accepts its selection, then
   * never calls onsubtitlechange. For a finite MP4 the app reads the selected track's lines
   * from the file itself and emits them on AVPlay's clock, and AVPlay's own cue reports for
   * that file are ignored while it does.
   */
  private startMp4Subtitles(av: AVPlay, engineIndex: number | null): void {
    this.stopMp4Subtitles();
    if (engineIndex === null || this.mode !== "finite") return;
    const url = this.sourceUrl;
    if (!MP4_SOURCE.test(url)) return;
    const ordinal = this.tracks
      .filter((track) => track.kind === "subtitle")
      .map((track) => track.engineIndex)
      .sort((a, b) => a - b)
      .indexOf(engineIndex);
    if (ordinal < 0) return;
    const generation = this.generation;
    const feed = new Mp4SubtitleFeed(
      url,
      ordinal,
      () => {
        try {
          const state = av.getState();
          if (state !== "PLAYING" && state !== "PAUSED") return null;
          const ms = av.getCurrentTime?.();
          return typeof ms === "number" && Number.isFinite(ms) ? ms : null;
        } catch {
          return null;
        }
      },
      (text, durationMs) => {
        if (generation !== this.generation || this.mp4Subtitles !== feed) return;
        if (!this.subtitlesEnabled) return;
        this.emit({ type: "subtitle", text, durationMs });
      },
    );
    this.mp4Subtitles = feed;
    feed.start();
  }

  private readHlsTracks(hls: InstanceType<typeof HlsType>): void {
    const source = hls as InstanceType<typeof HlsType> & {
      audioTracks: Array<{ name?: string; lang?: string; default?: boolean }>;
      subtitleTracks: Array<{ name?: string; lang?: string; default?: boolean }>;
      audioTrack: number;
      subtitleTrack: number;
    };
    const audio = (source.audioTracks ?? []).map((track, index) => ({
      kind: "audio" as const,
      label: track.name ?? "",
      language: track.lang ?? "",
      selected: source.audioTrack === index || (source.audioTrack < 0 && !!track.default),
      engineIndex: index,
    }));
    const subtitles = (source.subtitleTracks ?? []).map((track, index) => ({
      kind: "subtitle" as const,
      label: track.name ?? "",
      language: track.lang ?? "",
      selected: source.subtitleTrack === index || (source.subtitleTrack < 0 && !!track.default),
      engineIndex: index,
    }));
    this.setTracks(normalizeBrowserTracks([...audio, ...subtitles]));
  }

  private readDashTracks(dash: DashPlayer): void {
    const audio = dash.getAudioTracks().map((track, engineIndex) => ({
      kind: "audio" as const,
      label: track.label ?? "",
      language: track.language,
      selected: track.active,
      engineIndex,
    }));
    const subtitles = dash.getTextTracks().map((track, engineIndex) => ({
      kind: "subtitle" as const,
      label: track.label ?? "",
      language: track.language,
      selected: this.subtitlesEnabled && track.active,
      engineIndex,
    }));
    const tracks = normalizeBrowserTracks([...audio, ...subtitles]);
    if (JSON.stringify(tracks) !== JSON.stringify(this.tracks)) this.setTracks(tracks);
  }

  /**
   * Cue listeners attach to every TextTrack the element knows, including any the engine adds
   * after this runs: hls.js creates them when a subtitle track is enabled, which can be well
   * past loadedmetadata. The list's own addtrack covers those, and teardown removes both.
   */
  private watchTextTracks(video: HTMLVideoElement, engineOwnsModes = false): void {
    this.textTrackCleanup?.();
    this.textTrackCleanup = null;
    const onCue = () => {
      if (!this.subtitlesEnabled) return;
      const cues: TextTrackCue[] = [];
      for (const track of Array.from(video.textTracks)) {
        for (const cue of Array.from(track.activeCues ?? [])) {
          cues.push(cue as TextTrackCue);
        }
      }
      const text = cues.map((cue) => (cue as VTTCue).text ?? "").join("\n");
      const durationMs = cues.length
        ? Math.max(...cues.map((cue) => Math.max(0, cue.endTime - cue.startTime) * 1000))
        : 0;
      this.emit({ type: "subtitle", text, durationMs });
    };
    const watched = new Set<TextTrack>();
    const attach = () => {
      for (const track of Array.from(video.textTracks)) {
        if (watched.has(track)) continue;
        watched.add(track);
        if (!engineOwnsModes) {
          if (!this.subtitlesEnabled) track.mode = "disabled";
          else if (track.mode !== "disabled") track.mode = "hidden";
        }
        track.addEventListener("cuechange", onCue);
      }
    };
    attach();
    const list = video.textTracks;
    list.addEventListener?.("addtrack", attach);
    this.textTrackCleanup = () => {
      list.removeEventListener?.("addtrack", attach);
      for (const track of Array.from(video.textTracks)) {
        track.removeEventListener("cuechange", onCue);
      }
    };
  }

  private readNativeTracks(video: HTMLVideoElement): void {
    const media = video as HTMLVideoElement & {
      audioTracks?: ArrayLike<{ label?: string; language?: string; enabled?: boolean }>;
    };
    const audio = Array.from(media.audioTracks ?? []).map((track, engineIndex) => ({
      kind: "audio" as const,
      label: track.label ?? "",
      language: track.language ?? "",
      selected: !!track.enabled,
      engineIndex,
    }));
    const text = Array.from(video.textTracks).map((track, engineIndex) => ({
      kind: "subtitle" as const,
      label: track.label,
      language: track.language,
      selected: track.mode !== "disabled",
      engineIndex,
    }));
    this.watchTextTracks(video);
    this.setTracks(normalizeBrowserTracks([...audio, ...text]));
  }

  getTracks(): MediaTrack[] {
    return [...this.tracks];
  }

  getQualityRenditions(): StreamRendition[] {
    return this.qualityRenditions.map((rendition) => ({ ...rendition }));
  }

  private effectiveQuality(): StreamQualityChoice {
    return typeof this.qualityChoice === "object" &&
      this.qualityRenditions.length > 0 &&
      !renditionForQuality(this.qualityRenditions, this.qualityChoice)
      ? this.defaultQuality
      : this.qualityChoice;
  }

  private publishQualities(reopening = false): void {
    const buffering =
      this.nativeQualityFrame !== 0 ||
      this.handover.preparing ||
      (this.qualityBuffering && this.avPlayPreparing);
    if (buffering !== this.qualityBuffering) {
      this.qualityBuffering = buffering;
      this.emit(
        buffering
          ? { type: "buffering-start", reason: "quality" }
          : { type: "buffering-complete" },
      );
    }
    this.emit({
      type: "qualities",
      renditions: this.getQualityRenditions(),
      loading: this.qualityLoading || buffering,
      unavailable:
        this.qualityUnavailable ||
        (typeof this.qualityChoice === "object" &&
          this.qualityRenditions.length > 0 &&
          !renditionForQuality(this.qualityRenditions, this.qualityChoice)),
      reopening,
    });
  }

  private readDashQualities(dash: DashPlayer, apply = false): void {
    const tracks = dash.getVideoTracks().slice(0, 512);
    this.qualityRenditions = tracks.map((track, engineIndex) => ({
      id: `dash-${engineIndex}`,
      engineIndex,
      width: track.width ?? 0,
      height: track.height ?? 0,
      bitrate: track.bandwidth,
    }));
    if (apply) {
      const rendition = renditionForQuality(this.qualityRenditions, this.effectiveQuality());
      const selected = rendition && tracks[rendition.engineIndex];
      dash.configure("abr.enabled", !selected);
      if (selected && !selected.active) dash.selectVideoTrack(selected, true);
    }
    this.qualityLoading = false;
    this.publishQualities();
  }

  private readHlsQualities(hls: HlsType): void {
    const hasVideo = hls.levels.some((level) => level.videoCodec || level.height);
    this.qualityRenditions = hls.levels.slice(0, 512).flatMap((level, engineIndex) =>
      hasVideo && !level.videoCodec && !level.height
        ? []
        : [
            {
              id: `hls-${engineIndex}`,
              engineIndex,
              width: level.width || 0,
              height: level.height || 0,
              bitrate: level.bitrate || level.averageBitrate || 0,
            },
          ],
    );
    this.qualityLoading = false;
    this.publishQualities();
  }

  private applyHlsQuality(starting = false): void {
    if (!this.hls) return;
    const level =
      renditionForQuality(this.qualityRenditions, this.effectiveQuality())?.engineIndex ?? -1;
    this.hls.startLevel = level;
    if (starting) {
      this.hls.loadLevel = level;
    } else if (level === -1 || level === this.hls.currentLevel) {
      this.hls.loadLevel = level;
    } else {
      // A decoder without a staging surface must replace its current rendition directly.
      this.hls.currentLevel = level;
    }
    this.publishQualities();
  }

  private readAvPlayQualities(av: AVPlay): void {
    if (!av.setStreamingProperty) {
      this.qualityLoading = false;
      this.publishQualities();
      return;
    }
    let bitrates: number[] = [];
    try {
      bitrates = availableNativeBitrates(av.getStreamingProperty?.("AVAILABLE_BITRATE") ?? "");
    } catch {
      // Manifest metadata can still describe variants when firmware omits the bitrate list.
    }
    const variants = this.manifestVariants.filter(
      (variant) =>
        variant.bitrate || variant.averageBitrate || (variant.width && variant.height),
    );
    if (variants.length && variants.length >= bitrates.length) {
      this.qualityRenditions = variants.slice(0, 512).map((variant, engineIndex) => {
        const bitrate =
          bitrates.find(
            (value) => value === variant.bitrate || value === variant.averageBitrate,
          ) ??
          variant.bitrate ??
          variant.averageBitrate ??
          0;
        return {
          id: `avplay-${engineIndex}-${bitrate}`,
          engineIndex,
          width: variant.width ?? 0,
          height: variant.height ?? 0,
          bitrate,
        };
      });
    } else if (
      bitrates.length &&
      (!this.nativeQualityBitrate || !this.qualityRenditions.length)
    ) {
      this.qualityRenditions = bitrates.map((bitrate, engineIndex) => ({
        id: `avplay-${bitrate}`,
        engineIndex,
        width: 0,
        height: 0,
        bitrate,
      }));
    }
    this.qualityRenditions = this.qualityRenditions.map((rendition) => {
      if (rendition.width && rendition.height) return rendition;
      const matching = variants.filter(
        (variant) =>
          variant.bitrate === rendition.bitrate ||
          variant.averageBitrate === rendition.bitrate,
      );
      const variant = matching[0];
      if (
        !variant ||
        matching.some(
          (candidate) =>
            candidate.width !== variant.width || candidate.height !== variant.height,
        )
      )
        return rendition;
      return {
        ...rendition,
        width: variant.width ?? 0,
        height: variant.height ?? 0,
      };
    });
    this.qualityLoading = false;
    this.publishQualities();
  }

  requestQualities(): void {
    if (this.browserOpening || this.avPlayPreparing) return;
    if (this.usesDash()) {
      if (this.dashReady && this.dash) this.readDashQualities(this.dash);
      return;
    }
    if (this.hls) {
      this.readHlsQualities(this.hls);
      return;
    }
    if (this.android) {
      this.publishQualities();
      return;
    }
    const generation = this.generation;
    if (this.usesAVPlay()) {
      if (this.deferAVPlay("qualities", () => this.requestQualities())) return;
      const av = this.avplay();
      if (!av || !["READY", "PLAYING", "PAUSED"].includes(av.getState())) return;
      this.readAvPlayQualities(av);
      this.qualityLoading = !this.manifestProbed && extensionOf(this.sourceUrl) === "m3u8";
      this.publishQualities();
      const update = () => {
        if (generation !== this.generation) return;
        if (this.deferAVPlay("quality-metadata", update)) return;
        this.readAvPlayQualities(av);
        if (av.getState() === "PLAYING" && !this.held) this.applyAvPlayQuality();
      };
      void this.probeManifestDynamicRange().then(update);
      return;
    }
    if (extensionOf(this.sourceUrl) !== "m3u8") return;
    try {
      if (!window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.42E01E"')) return;
    } catch {
      return;
    }
    this.qualityLoading = true;
    this.publishQualities();
    void this.probeManifestDynamicRange()
      .then(() => {
        if (generation !== this.generation) return;
        this.browserQualitySwitchable = this.manifestVariants.length > 0;
        this.qualityRenditions = this.manifestVariants
          .slice(0, 512)
          .map((variant, engineIndex) => ({
            id: `native-${engineIndex}`,
            engineIndex,
            width: variant.width ?? 0,
            height: variant.height ?? 0,
            bitrate: variant.bitrate ?? variant.averageBitrate ?? 0,
          }));
      })
      .catch(() => {})
      .finally(() => {
        if (generation !== this.generation) return;
        this.qualityLoading = false;
        this.publishQualities();
      });
  }

  selectQuality(
    choice: StreamQualityChoice,
    fallback: StreamQualityMode = "adaptive",
  ): boolean {
    if (
      sameStreamQuality(choice, this.qualityChoice) &&
      fallback === this.defaultQuality &&
      !this.qualityUnavailable
    )
      return true;
    if (
      !this.android &&
      !this.hls &&
      !this.usesDash() &&
      !this.usesAVPlay() &&
      !this.browserQualitySwitchable &&
      !this.browserOpening
    ) {
      return false;
    }
    if (this.usesAVPlay() && !this.avplay()?.setStreamingProperty) return false;
    if (this.handover.preparing) {
      this.handover.cancel();
      this.qualityLoading = false;
    }
    cancelAnimationFrame(this.nativeQualityFrame);
    this.nativeQualityFrame = 0;
    this.qualityNeedsHandover = false;
    this.qualityUnavailable = false;
    this.qualityChoice = choice;
    this.defaultQuality = fallback;
    if (this.openRequest)
      this.openRequest = { ...this.openRequest, quality: choice, defaultQuality: fallback };
    if (this.usesDash()) {
      if (this.dashReady && this.dash) this.readDashQualities(this.dash, true);
      else this.publishQualities();
      return true;
    }
    if (this.browserOpening && !this.hls) {
      this.publishQualities();
      return true;
    }
    if (this.android) {
      this.android.command("quality", { quality: choice, defaultQuality: fallback });
    } else if (this.hls) {
      const rendition = renditionForQuality(this.qualityRenditions, this.effectiveQuality());
      const replaceBufferedQuality = rendition
        ? rendition.engineIndex !== this.hls.currentLevel
        : this.effectiveQuality() === "adaptive" && !this.hls.autoLevelEnabled;
      if (
        replaceBufferedQuality &&
        this.video &&
        this.video.readyState >= 2 &&
        this.options.replaced &&
        this.video.parentElement
      ) {
        if (!this.prepareQualityHandover()) {
          this.qualityUnavailable = true;
          this.qualityLoading = false;
          this.publishQualities();
        }
        return true;
      }
      this.qualityNeedsHandover = false;
      this.applyHlsQuality();
    } else if (this.usesAVPlay()) {
      if (this.deferAVPlay("quality", () => this.applyAvPlayQuality())) return true;
      this.applyAvPlayQuality();
    } else if (this.openRequest && this.effectiveQuality() !== "adaptive") {
      if (this.video && this.video.readyState >= 2 && this.options.replaced) {
        if (!this.prepareQualityHandover()) {
          this.qualityUnavailable = true;
          this.publishQualities();
        }
        return true;
      }
      const request = { ...this.openRequest, startSeconds: this.getPosition() ?? 0 };
      this.play(request);
    }
    this.publishQualities();
    return true;
  }

  private applyAvPlayQuality(afterPaint = false): void {
    const request = this.openRequest;
    if (!request || this.avPlayPreparing) return;
    if (this.qualityRenditions.length <= 1) {
      this.publishQualities();
      return;
    }
    const bitrate =
      renditionForQuality(this.qualityRenditions, this.effectiveQuality())?.bitrate ?? 0;
    if (bitrate === this.nativeQualityBitrate) return;
    if (!afterPaint) {
      const generation = this.generation;
      cancelAnimationFrame(this.nativeQualityFrame);
      this.nativeQualityFrame = requestAnimationFrame(() => {
        this.nativeQualityFrame = requestAnimationFrame(() => {
          this.nativeQualityFrame = 0;
          if (generation === this.generation) this.applyAvPlayQuality(true);
        });
      });
      return;
    }
    if (this.deferAVPlay("quality", () => this.applyAvPlayQuality(true))) return;
    if (this.options.replaced && window.webapis?.avplaystore) {
      if (!this.prepareQualityHandover()) {
        this.qualityUnavailable = true;
        this.qualityLoading = false;
        this.publishQualities();
      }
      return;
    }
    const clock = this.getClock();
    this.qualityClock = clock;
    const edge = clock.engineLiveEdge ?? clock.seekableEnd;
    this.qualityLiveOffset =
      this.mode === "live" &&
      clock.position !== null &&
      edge !== null &&
      edge - clock.position > (this.segmentSeconds ?? 2) * 2
        ? edge - clock.position
        : null;
    this.publishQualities(true);
    this.playAVPlay(
      request.url,
      request.bufferSeconds,
      this.mode === "finite" ? (clock.position ?? request.startSeconds) : 0,
      this.generation,
      bitrate,
    );
  }

  private prepareQualityHandover(): boolean {
    const request = this.openRequest;
    if (!request || request.clearKeys || request.inputstream || !this.options.replaced || this.held || this.avPlayPreparing)
      return false;
    const generation = this.generation;
    const started = this.handover.prepare(() => {
      let lease: NativePlayerLease | undefined;
      if (onTizen()) {
        const store = window.webapis?.avplaystore;
        if (!store) return null;
        const players = nativeQualityPlayers.get(store) ?? new Set<AVPlay>();
        nativeQualityPlayers.set(store, players);
        if (players.size >= 2) return null;
        const player = store.getPlayer();
        players.add(player);
        lease = { player, release: () => players.delete(player) };
      } else if (!this.video?.parentElement) return null;

      let ready!: () => void;
      let failed!: () => void;
      const prepared = new Promise<void>((resolve, reject) => {
        ready = resolve;
        failed = () => reject(new Error("Quality preparation failed"));
      });
      const candidate = new Player(
        (event) => {
          if (event.type === "error") failed();
          else if (event.type === "playing" && onTizen()) ready();
        },
        {
          replaced: this.options.replaced,
          pictureHost: this.options.pictureHost,
          nativeLease: lease,
          initialBitrate:
            renditionForQuality(this.qualityRenditions, this.effectiveQuality())?.bitrate ||
            undefined,
          staging: true,
        },
      );
      const dispose = () => {
        candidate.sink = () => {};
        candidate.teardown(true);
        candidate.detach();
      };
      try {
        if (!onTizen()) {
          const video = document.createElement("video");
          video.className = this.video!.className;
          video.playsInline = true;
          video.preload = "auto";
          video.style.visibility = "hidden";
          video.addEventListener("canplay", ready);
          this.video!.parentElement!.appendChild(video);
          candidate.attach(video);
          candidate.ownsVideo = true;
          candidate.setMuted(true);
        }
        candidate.fit = this.fit;
        candidate.hlsBandwidth = this.hlsBandwidth;
        candidate.play({
          ...request,
          startSeconds:
            this.mode === "finite" ? (this.getPosition() ?? request.startSeconds) : 0,
          quality: this.qualityChoice,
          defaultQuality: this.defaultQuality,
        });
        candidate.qualityRenditions = this.getQualityRenditions();
        candidate.manifestVariants = this.manifestVariants.slice();
        candidate.manifestProbed = this.manifestVariants.length > 0;
        const candidateGeneration = candidate.generation;
        const current = () =>
          generation === this.generation &&
          candidateGeneration === candidate.generation &&
          !this.held &&
          !candidate.failed;
        return {
          ready: prepared,
          dispose,
          align: async () => {
            const readyVideo = async () => {
              const video = candidate.video;
              if (!video) return;
              await video.play();
              if (!video.seeking && video.readyState >= 2) return;
              await new Promise<void>((resolve) => {
                const settled = () => {
                  if (video.seeking || video.readyState < 2) return;
                  video.removeEventListener("canplay", settled);
                  video.removeEventListener("seeked", settled);
                  resolve();
                };
                video.addEventListener("canplay", settled);
                video.addEventListener("seeked", settled);
                settled();
              });
            };
            await readyVideo();
            for (let attempt = 0; attempt < 3; attempt += 1) {
              if (!current()) return false;
              const from = this.getClock();
              const to = candidate.getClock();
              let position = from.position;
              const fromDate = this.hls?.playingDate?.getTime();
              const toDate = candidate.hls?.playingDate?.getTime();
              if (
                this.mode === "live" &&
                position !== null &&
                fromDate !== undefined &&
                toDate !== undefined &&
                Number.isFinite(fromDate) &&
                Number.isFinite(toDate) &&
                to.position !== null
              )
                position = to.position + (fromDate - toDate) / 1000;
              else if (
                this.mode === "live" &&
                position !== null &&
                from.engineLiveEdge !== null &&
                to.engineLiveEdge !== null
              )
                position += to.engineLiveEdge - from.engineLiveEdge;
              if (
                position === null ||
                to.position === null ||
                to.seekableStart === null ||
                to.seekableEnd === null
              )
                break;
              if (Math.abs(position - to.position) < 0.15) break;
              if (!(await candidate.seekTo(Math.max(0, position)))) return false;
              await readyVideo();
            }
            if (onTizen()) {
              // Native activation and decoder retirement must not consume the same frame.
              await qualityPaint();
              if (!current() || !candidate.resumePlayback()) return false;
              await qualityPaint();
            }
            return current();
          },
          commit: () => {
            candidate.options.staging = false;
            candidate.fit = this.fit;
            candidate.refreshFit();
            const sink = this.sink;
            this.sink = () => {};
            if (this.video) this.video.style.visibility = "hidden";
            candidate.muteBeforeSettings = this.muteBeforeSettings;
            this.muteBeforeSettings = null;
            const muted = this.muted;
            candidate.switches = this.switches + 1;
            this.teardown(true);
            this.detach();
            this.options.replaced!(candidate);
            candidate.sink = sink;
            candidate.setMuted(muted);
            if (candidate.video) candidate.video.style.visibility = "";
            candidate.qualityLoading = false;
            candidate.publishQualities();
            candidate.emit({ type: "tracks", tracks: candidate.getTracks() });
            candidate.emit({ type: "playing" });
          },
        };
      } catch {
        dispose();
        return null;
      }
    });
    if (started) {
      this.qualityNeedsHandover = true;
      this.qualityLoading = true;
      this.publishQualities();
    }
    return started;
  }

  selectTrack(kind: "audio" | "subtitle", engineIndex: number | null): boolean {
    if (!this.trackChangesAllowed || this.avPlayPreparing) return false;
    if (kind === "audio" && engineIndex === null) return false;
    if (
      engineIndex !== null &&
      !this.tracks.some((track) => track.kind === kind && track.engineIndex === engineIndex)
    )
      return false;
    const updateSubtitleOutput = () => {
      if (kind !== "subtitle") return;
      this.subtitlesEnabled = engineIndex !== null;
      if (engineIndex === null) this.emit({ type: "subtitle", text: "", durationMs: 0 });
    };

    if (this.android) {
      if (!this.android.selectTrack(kind, engineIndex)) return false;
      updateSubtitleOutput();
      return true;
    }

    if (this.usesDash()) {
      const dash = this.dash;
      if (!dash || !this.dashReady) return false;
      if (kind === "audio") {
        const track = dash.getAudioTracks()[engineIndex!];
        if (!track) return false;
        dash.selectAudioTrack(track);
        this.readDashQualities(dash, true);
      } else {
        const track = engineIndex === null ? null : dash.getTextTracks()[engineIndex];
        if (track === undefined) return false;
        dash.selectTextTrack(track);
      }
      updateSubtitleOutput();
      this.readDashTracks(dash);
      return true;
    }

    if (this.usesAVPlay()) {
      if (this.deferAVPlay(`track:${kind}`, () => this.selectTrack(kind, engineIndex)))
        return true;
      const av = this.avplay();
      try {
        const state = av?.getState();
        if (!av || (state !== "READY" && state !== "PLAYING" && state !== "PAUSED"))
          return false;
        if (kind === "subtitle" && engineIndex === null) {
          if (!av.setSilentSubtitle) return false;
        } else {
          if (!av.setSelectTrack) return false;
          av.setSelectTrack(kind === "audio" ? "AUDIO" : "TEXT", engineIndex!);
        }
        updateSubtitleOutput();
        if (kind === "subtitle") this.startMp4Subtitles(av, engineIndex);
        /*
         * Silence follows the viewer's subtitle choice and nothing else, so selecting an
         * audio track can never unsilence what the viewer turned off.
         */
        this.applySubtitleSilence(av);
        // The total track list can retain stale selection flags after setSelectTrack.
        this.setTracks(
          this.tracks.map((track) =>
            track.kind === kind
              ? { ...track, selected: track.engineIndex === engineIndex }
              : track,
          ),
        );
        return true;
      } catch {
        return false;
      }
    }

    if (this.hls) {
      const hls = this.hls as InstanceType<typeof HlsType> & {
        audioTrack: number;
        subtitleTrack: number;
      };
      if (kind === "audio") hls.audioTrack = engineIndex!;
      else hls.subtitleTrack = engineIndex ?? -1;
      updateSubtitleOutput();
      // Selecting a subtitle is what makes hls.js create its TextTrack, so the cue
      // listeners have to be offered the new list again.
      if (this.video) this.watchTextTracks(this.video);
      this.readHlsTracks(this.hls);
      return true;
    }

    const video = this.video as
      | (HTMLVideoElement & {
          audioTracks?: ArrayLike<{ enabled: boolean }>;
        })
      | null;
    if (!video) return false;
    if (kind === "audio") {
      if (!video.audioTracks || engineIndex! >= video.audioTracks.length) return false;
      for (let index = 0; index < video.audioTracks.length; index += 1) {
        video.audioTracks[index].enabled = index === engineIndex;
      }
    } else {
      for (let index = 0; index < video.textTracks.length; index += 1) {
        video.textTracks[index].mode = index === engineIndex ? "hidden" : "disabled";
      }
    }
    updateSubtitleOutput();
    this.readNativeTracks(video);
    return true;
  }

  warmRecover(kind: "network" | "media" | null): boolean {
    if (this.hls && kind) {
      this.failed = false;
      this.emit({ type: "buffering-start" });
      if (kind === "network") this.hls.startLoad(this.video?.currentTime || -1);
      else this.hls.recoverMediaError();
      return true;
    }
    if (!this.usesAVPlay()) return false;
    if (this.deferAVPlay("transport", () => this.warmRecover(kind))) return true;
    try {
      const av = this.avplay();
      const state = av?.getState();
      if (!av || (state !== "READY" && state !== "PAUSED")) return false;
      this.failed = false;
      this.emit({ type: "buffering-start" });
      av.play();
      return true;
    } catch {
      return false;
    }
  }

  private avPlayRange(
    av: AVPlay,
    current: AVPlayStreamInfo | undefined,
    video: Record<string, unknown>,
  ): PlaybackDynamicRange | undefined {
    const reported = streamDynamicRange(video);
    if (!current || (reported && reported !== "PQ" && reported !== "HDR")) return reported;
    try {
      for (const track of av.getTotalTrackInfo?.() ?? []) {
        if (track.type !== "VIDEO" || track.index !== current.index) continue;
        const info = streamInfo(track.extra_info);
        const width = finite(video.width);
        const height = finite(video.height);
        const trackWidth = finite(info.width);
        const trackHeight = finite(info.height);
        const transfer = streamTransferRange(info);
        if (
          (width && trackWidth && width !== trackWidth) ||
          (height && trackHeight && height !== trackHeight) ||
          (transfer && !refinesRange(reported, transfer))
        ) {
          continue;
        }
        const range = streamDynamicRange(info);
        if (range && refinesRange(reported, range)) return range;
      }
    } catch {}
    return reported;
  }

  private probeManifestDynamicRange(): Promise<void> {
    if (this.manifestProbed) return this.manifestMetadata ?? Promise.resolve();
    if (extensionOf(this.sourceUrl) !== "m3u8" || typeof fetch !== "function") {
      return Promise.resolve();
    }
    this.manifestProbed = true;
    const controller = new AbortController();
    const generation = this.generation;
    this.manifestProbe = controller;
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    this.manifestMetadata = fetch(this.sourceUrl, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? manifestMetadataText(response) : Promise.reject()))
      .then((text) => {
        if (
          generation === this.generation &&
          !controller.signal.aborted &&
          text.length <= MANIFEST_METADATA_BYTES
        ) {
          this.manifestVariants = manifestRanges(text);
        }
      })
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(timeout);
        if (this.manifestProbe === controller) this.manifestProbe = null;
      });
    return this.manifestMetadata;
  }

  getStats(): PlaybackStats {
    if (this.android) return this.android.getStats();
    if (this.usesAVPlay()) {
      if (this.nativeSeek)
        return this.nativeStats ?? { engine: "AVPlay", switches: this.switches };
      const stats: PlaybackStats = { engine: "AVPlay", switches: this.switches };
      this.nativeStats = stats;
      const av = this.avplay()!;
      let video: Record<string, unknown> = {};
      let audio: Record<string, unknown> = {};
      let currentVideo: AVPlayStreamInfo | undefined;
      try {
        const state = av.getState();
        if (state !== "READY" && state !== "PLAYING" && state !== "PAUSED") return stats;
      } catch {
        return stats;
      }
      try {
        for (const track of av.getCurrentStreamInfo?.() ?? []) {
          if (track.type === "VIDEO") {
            currentVideo = track;
            video = streamInfo(track.extra_info);
          }
          if (track.type === "AUDIO") audio = streamInfo(track.extra_info);
        }
      } catch {}

      const width = finite(video.width);
      const height = finite(video.height);
      const matching = this.manifestVariants.filter(
        (variant) =>
          this.lastBitrate > 0 &&
          (variant.bitrate === this.lastBitrate ||
            variant.averageBitrate === this.lastBitrate),
      );
      const rendition = matching[0];
      const switched =
        rendition?.width &&
        rendition.height &&
        matching.every(
          (variant) =>
            variant.width === rendition.width && variant.height === rendition.height,
        )
          ? rendition
          : undefined;
      if (this.nativeResolution?.width === width && this.nativeResolution?.height === height) {
        this.nativeResolution = null;
      }
      // Samsung can announce only the new bitrate while retaining the initial dimensions.
      stats.width = this.nativeResolution?.width ?? switched?.width ?? width;
      stats.height = this.nativeResolution?.height ?? switched?.height ?? height;
      stats.videoCodec =
        String(video.fourcc ?? video.codec ?? video.codectype ?? "") || undefined;
      stats.audioCodec =
        String(audio.fourcc ?? audio.codec ?? audio.codectype ?? "") || undefined;
      stats.frameRate = finite(video.framerate);
      stats.bitrate = this.lastBitrate || finite(video.bitrate);
      if (this.lastBitrate > 0) this.probeManifestDynamicRange();
      const engineRange = this.avPlayRange(av, currentVideo, video);
      stats.dynamicRange = engineRange;
      if (engineRange) stats.dynamicRangeSource = "engine";
      if (!engineRange || engineRange === "PQ" || engineRange === "HDR") {
        const declaredRange = manifestDynamicRange(
          this.manifestVariants,
          stats.width,
          stats.height,
          engineRange,
        );
        if (
          declaredRange &&
          declaredRange !== engineRange &&
          refinesRange(engineRange, declaredRange)
        ) {
          stats.dynamicRange = declaredRange;
          stats.dynamicRangeSource = "manifest";
        }
        this.probeManifestDynamicRange();
      }

      const property = (key: string): string | undefined => {
        try {
          return av.getStreamingProperty?.(key);
        } catch {
          return undefined;
        }
      };
      stats.bandwidth = finite(property("CURRENT_BANDWIDTH"));
      const available = property("AVAILABLE_BITRATE") ?? "";
      const levels = Math.max(
        this.qualityRenditions.length,
        availableNativeBitrates(available).length,
      );
      if (levels) stats.levels = levels;
      const active = this.qualityRenditions.filter(
        (rendition) => rendition.bitrate === stats.bitrate,
      );
      const current =
        active.length === 1 ? this.qualityRenditions.indexOf(active[0]) + 1 : undefined;
      stats.level = finite(property("CURRENT_LEVEL")) ?? current;
      stats.bufferSeconds = finite(property("BUFFER_AHEAD"));
      stats.frameRate = finite(property("FRAME_RATE")) ?? stats.frameRate;
      const totalFrames = property("TOTAL_FRAMES");
      const droppedFrames = property("DROPPED_FRAMES");
      if (totalFrames) stats.totalFrames = nonNegative(totalFrames);
      if (droppedFrames) stats.droppedFrames = nonNegative(droppedFrames);
      try {
        const scan = av.getVideoSeamlessInfo?.().scan_type;
        if (scan === 0) stats.scan = "interlaced";
        if (scan === 1) stats.scan = "progressive";
      } catch {}
      return stats;
    }

    const stats: PlaybackStats = {
      engine: this.usesDash()
        ? "DASH"
        : this.hls
          ? "hls.js"
          : this.mode === "finite" && extensionOf(this.sourceUrl) !== "m3u8"
            ? "Native video"
            : "Native HLS",
      switches: this.switches,
    };
    const video = this.video;
    const hls = this.hls;
    const levelIndex = hls?.currentLevel ?? -1;
    const level = levelIndex >= 0 ? hls?.levels[levelIndex] : undefined;
    if (levelIndex >= 0) stats.level = levelIndex + 1;
    if (hls?.levels.length) stats.levels = hls.levels.length;
    stats.width = finite(video?.videoWidth) ?? finite(level?.width);
    stats.height = finite(video?.videoHeight) ?? finite(level?.height);
    stats.videoCodec = this.browserCodecs.video || level?.videoCodec || undefined;
    stats.audioCodec = this.browserCodecs.audio || level?.audioCodec || undefined;
    stats.dynamicRange = hlsDynamicRange(
      level?.videoRange,
      level?.attrs?.CODECS,
      level?.attrs?.["SUPPLEMENTAL-CODECS"],
    );
    if (stats.dynamicRange) stats.dynamicRangeSource = "manifest";
    stats.bitrate = finite(level?.bitrate);
    stats.bandwidth = finite(hls?.bandwidthEstimate);
    stats.frameRate = finite(level?.frameRate);

    if (this.dashReady && this.dash) {
      const active = this.dash.getVariantTracks().find((track) => track.active);
      const videoTracks = this.dash.getVideoTracks();
      const selected = videoTracks.findIndex((track) => track.active);
      stats.levels = videoTracks.length || undefined;
      stats.level = selected < 0 ? undefined : selected + 1;
      stats.width ??= finite(active?.width);
      stats.height ??= finite(active?.height);
      stats.videoCodec = active?.videoCodec ?? undefined;
      stats.audioCodec = active?.audioCodec ?? undefined;
      stats.bitrate = finite(active?.bandwidth);
      stats.bandwidth = finite(this.dash.getStats().estimatedBandwidth);
      stats.frameRate = finite(active?.frameRate);
      stats.dynamicRange = hlsDynamicRange(active?.hdr, active?.videoCodec, undefined);
      if (stats.dynamicRange) stats.dynamicRangeSource = "manifest";
    }

    if (video) {
      for (let index = 0; index < video.buffered.length; index += 1) {
        if (
          video.buffered.start(index) <= video.currentTime &&
          video.buffered.end(index) >= video.currentTime
        ) {
          stats.bufferSeconds = Math.max(0, video.buffered.end(index) - video.currentTime);
          break;
        }
      }

      const legacy = video as HTMLVideoElement & {
        webkitDecodedFrameCount?: number;
        webkitDroppedFrameCount?: number;
      };
      const quality =
        typeof video.getVideoPlaybackQuality === "function"
          ? video.getVideoPlaybackQuality()
          : {
              totalVideoFrames: legacy.webkitDecodedFrameCount,
              droppedVideoFrames: legacy.webkitDroppedFrameCount,
            };
      const total = nonNegative(quality.totalVideoFrames);
      const dropped = nonNegative(quality.droppedVideoFrames);
      if (total !== undefined) {
        stats.totalFrames = total;
        const now = Date.now();
        if (this.frameSample && now > this.frameSample.at && total >= this.frameSample.total) {
          stats.frameRate =
            Math.round(
              ((total - this.frameSample.total) * 10000) / (now - this.frameSample.at),
            ) / 10;
        }
        this.frameSample = { total, at: now };
      }
      if (dropped !== undefined) stats.droppedFrames = dropped;
    }
    return stats;
  }

  private deferAVPlay(key: string, run: () => void): boolean {
    if (!this.nativeSeek) return false;
    this.nativeDeferred.set(key, { generation: this.generation, run });
    return true;
  }

  private flushAVPlayDeferred(): void {
    const jobs = Array.from(this.nativeDeferred);
    this.nativeDeferred.clear();
    for (const [key, job] of jobs) {
      if (job.generation !== this.generation) continue;
      if (this.nativeSeek) this.nativeDeferred.set(key, job);
      else job.run();
    }
  }

  async seekTo(seconds: number): Promise<boolean> {
    if (!Number.isFinite(seconds) || seconds < 0) return false;
    const target = seconds;
    const generation = this.generation;
    const finish = (success: boolean) =>
      success && !this.failed && generation === this.generation;

    if (this.android) {
      if (!this.android.isActive()) return false;
      this.android.seek(target);
      return true;
    }
    if (!this.usesAVPlay()) {
      if (this.usesDash() && !this.dashReady) return false;
      if (!this.video) return finish(false);
      try {
        this.video.currentTime = target;
        return finish(true);
      } catch {
        return finish(false);
      }
    }

    if (this.mode === "finite" && !this.options.staging && this.openRequest) {
      const duration = this.getDuration();
      const request = {
        ...this.openRequest,
        startSeconds:
          duration !== null && duration > 0
            ? Math.min(target, Math.max(0, duration - 0.001))
            : target,
        quality: this.qualityChoice,
        defaultQuality: this.defaultQuality,
      };
      return new Promise<boolean>((resolve) => this.play(request, resolve));
    }

    const av = this.avplay()!;
    if (!av.seekTo) return finish(false);
    if (this.nativeSeek) {
      const pending = this.nativeSeek;
      this.nativeDeferred.delete("transport");
      await pending.done;
      if (generation !== this.generation) return false;
      return this.seekTo(target);
    }

    this.getClock();
    let release = () => {};
    const fence = {
      generation,
      canPause: false,
      done: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    this.nativeSeek = fence;
    const releaseFence = () => {
      if (this.nativeSeek !== fence) return;
      this.nativeSeek = null;
      release();
      window.setTimeout(() => this.flushAVPlayDeferred(), 0);
    };

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let nativePending = false;
      let retried = false;
      let retryTimer = 0;
      let attemptId = 0;
      const done = (success: boolean) => {
        if (!nativePending) releaseFence();
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        window.clearTimeout(retryTimer);
        resolve(finish(success));
      };
      const retry = (error: unknown) => {
        if (settled) {
          releaseFence();
          return;
        }
        if (
          retried ||
          generation !== this.generation ||
          /not.?supported|unsupported/i.test(
            `${codeOf(error)} ${error instanceof Error ? error.message : ""}`,
          )
        ) {
          done(false);
          return;
        }
        // AVPlay can reject the first seek while its pause or prepare state settles.
        retried = true;
        retryTimer = window.setTimeout(attempt, 200);
      };
      const attempt = () => {
        if (settled) return;
        if (generation !== this.generation) {
          done(false);
          return;
        }
        const id = ++attemptId;
        try {
          const state = av.getState();
          fence.canPause = state === "PLAYING" || state === "PAUSED";
          if (state !== "READY" && state !== "PLAYING" && state !== "PAUSED") {
            retry("InvalidStateError");
            return;
          }
          const duration = this.mode === "finite" ? (av.getDuration?.() ?? 0) : 0;
          const milliseconds = Math.round(target * 1000);
          nativePending = true;
          av.seekTo?.(
            duration > 0 ? Math.min(milliseconds, Math.max(0, duration - 1)) : milliseconds,
            () => {
              if (id !== attemptId) return;
              nativePending = false;
              done(true);
            },
            () => {
              if (id !== attemptId) return;
              nativePending = false;
              done(false);
            },
          );
        } catch (error) {
          if (
            !nativePending ||
            /not.?supported|unsupported|invalid.?state|invalid.?values|type.?mismatch/i.test(
              codeOf(error),
            )
          ) {
            nativePending = false;
            done(false);
          }
        }
      };
      // A timeout may update the UI, but only AVPlay's callback releases its API fence.
      const timeout = window.setTimeout(() => done(false), SEEK_TIMEOUT_MS);
      attempt();
    });
  }

  confirmPlayback(): void {
    this.failed = false;
  }

  /** Suppress a pending first picture after a newer channel has been requested. */
  holdPreparation(): void {
    this.held = true;
    this.ungate();
    if (this.android?.isActive()) this.android.command("pause");
    this.video?.pause();
  }

  pause(): boolean {
    if (!this.canPause()) return false;
    if (this.handover.preparing) {
      this.handover.cancel();
      this.qualityLoading = false;
      this.publishQualities();
    }
    this.held = true;
    // A viewer who has paused is not waiting for permission to start, so the gesture the
    // browser was holding out for is no longer wanted.
    this.ungate();
    if (this.android) {
      this.android.command("pause");
      return true;
    }
    if (this.usesAVPlay()) {
      if (this.deferAVPlay("transport", () => this.pause())) return true;
      try {
        const av = this.avplay()!;
        const reportedPaused = av.getState() === "PAUSED";
        if (!av.pause) {
          if (reportedPaused) return true;
          this.held = false;
          return false;
        }
        try {
          // Track and restore operations can leave this state stale while frames advance.
          av.pause();
        } catch (error) {
          if (!reportedPaused) throw error;
        }
      } catch {
        this.held = false;
        return false;
      }
    } else {
      this.video?.pause();
    }
    return true;
  }

  /**
   * Come back from a pause, at the live edge.
   *
   * A pause on live television is a hole, not a bookmark. Resuming where it stopped leaves
   * the viewer permanently behind the broadcast with no way back, which was a genuine trap
   * once the seek bar went: five minutes on the telephone and every channel is five minutes
   * late for the rest of the evening, with nothing on screen explaining why.
   *
   * So resuming rejoins the channel. One code path, both engines, and it repairs the case
   * these servers make common anyway: a relay that dropped the connection while nobody was
   * watching. It costs the couple of seconds any channel change costs, which is exactly what
   * a viewer pressing Play after a pause expects to see.
   */
  resumePlayback(): boolean {
    this.held = false;
    if (this.qualityNeedsHandover && !this.handover.preparing)
      requestAnimationFrame(() => {
        if (!this.held && this.openRequest && !this.handover.preparing)
          this.prepareQualityHandover();
      });
    if (this.android) {
      if (!this.android.isActive()) return false;
      this.android.command("resume");
      return true;
    }
    if (this.usesAVPlay()) {
      if (this.deferAVPlay("transport", () => this.resumePlayback())) return true;
      try {
        const av = this.avplay()!;
        const state = av.getState();
        if (state === "PLAYING") return true;
        // PREBUFFER_MODE can finish in IDLE until play() activates the prepared decoder.
        const prebuffered = state === "IDLE" && this.options.staging && !this.avPlayPreparing;
        if (state !== "READY" && state !== "PAUSED" && !prebuffered) return false;
        const generation = this.generation;
        av.play();
        this.queueAvPlayAudio(av, generation);
        return true;
      } catch {
        return false;
      }
    }
    if (this.usesDash() && !this.dashReady) return false;
    if (!this.video) return false;
    this.tryPlay(this.video);
    return true;
  }

  /** Stop playback, retaining the decoder only while another target is being prepared. */
  stop(release = true) {
    this.setMuted(false);
    this.teardown(release);
  }

  private stopDash(): void {
    const dash = this.dash;
    const video = this.dashVideo;
    this.dash = null;
    this.dashVideo = null;
    this.dashReady = false;
    if (video) {
      this.ungate();
      this.textTrackCleanup?.();
      this.textTrackCleanup = null;
      this.listenToVideo(video, false);
      video.pause();
      video.remove();
    }
    if (dash) {
      // Wait for the decoder to be released, including when returning to AVPlay.
      const closing = dash
        .destroy()
        .catch(() => {
          video?.removeAttribute("src");
          video?.load();
        })
        .finally(() => {
          if (this.dashClosing === closing) this.dashClosing = null;
        });
      this.dashClosing = closing;
    }
  }

  /**
   * Put everything back to a state a new channel can start from.
   *
   * `release` is the difference between changing channel and finishing with the player.
   * Both reach a state open() is legal in, but close() destroys the AVPlay instance, so
   * only a real stop asks for it. Zapping stays one stop away from the next channel.
   */
  private teardown(release: boolean) {
    const wasDash = this.usesDash();
    this.finishFiniteSeek(false);
    this.handover.cancel();
    this.qualityNeedsHandover = false;
    this.generation += 1;
    window.removeEventListener("resize", this.refreshFit);
    this.android?.stop();
    this.androidHidden = false;
    this.nativeClock = null;
    this.nativeStats = null;
    this.nativeResolution = null;
    this.nativeDisplayRect = "";
    this.lastBitrate = 0;
    this.browserCodecs = {};
    window.clearTimeout(this.nativeTrackTimer);
    this.nativeTrackTimer = undefined;
    this.triedUnselectedAudio = false;
    this.nativeCorsFallback = null;
    this.nativeAttempt += 1;
    this.pausedByViewer = false;
    this.held = false;
    this.avPlayStarting = false;
    this.ungate();
    this.textTrackCleanup?.();
    this.textTrackCleanup = null;
    this.metadataCleanup?.();
    this.metadataCleanup = null;
    this.nativeTrackCleanup?.();
    this.nativeTrackCleanup = null;
    this.manifestProbe?.abort();
    this.manifestProbe = null;
    this.trackMetadataProbe?.abort();
    this.trackMetadataProbe = null;
    this.trackMetadataProbed = false;
    this.stopMp4Subtitles();
    if (this.sourceUrl) cancelMp4SubtitlePreload(this.sourceUrl);
    this.sourceUrl = "";
    cancelAnimationFrame(this.nativeQualityFrame);
    this.nativeQualityFrame = 0;
    this.openRequest = null;
    this.qualityRenditions = [];
    this.qualityLoading = false;
    this.qualityBuffering = false;
    this.qualityClock = null;
    this.qualityLiveOffset = null;
    this.browserQualitySwitchable = false;
    this.qualityUnavailable = false;
    this.browserOpening = false;
    this.avPlayPreparing = false;
    this.nativeQualityBitrate = 0;
    this.manifestVariants = [];
    this.manifestProbed = false;
    this.manifestMetadata = null;
    this.tracks = [];
    this.segmentSeconds = null;
    this.engineLiveEdge = null;
    this.sink({ type: "tracks", tracks: [] });
    this.sink({ type: "subtitle", text: "", durationMs: 0 });
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    this.stopDash();
    if (!wasDash && this.browserVideo) {
      this.browserVideo.removeAttribute("src");
      this.browserVideo.load();
    }
    if (onTizen() && (!wasDash || this.nativeReleasePending || this.nativeSeek))
      this.stopAVPlay(release);
  }

  private stopAVPlay(release: boolean): void {
    this.nativeReleasePending ||= release;
    if (this.deferAVPlay("stop", () => this.stopAVPlay(release))) return;
    const close = this.nativeReleasePending;
    this.nativeReleasePending = false;
    const lease = this.options.nativeLease;
    const av = this.avplay()!;
    try {
      if (av.getState() !== "NONE") {
        try {
          av.stop();
        } finally {
          if (close) av.close();
        }
      } else if (close && lease) {
        av.close();
      }
    } catch {
      // Closing an already closed player throws, which is not worth reporting.
    }
    if (close && lease) {
      lease.release();
      this.options.nativeLease = undefined;
    }
  }
}
