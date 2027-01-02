import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MessageKey } from "../services/locale";
import { ANDROID_VISIBILITY_EVENT, onAndroid } from "../services/android";
import { releaseAllArtwork } from "../services/artwork";
import { DEFAULT_INITIAL_BUFFER_SECONDS } from "../services/manifest";
import { subscribeNetworkRestored } from "../services/network";
import {
  clampSeekTarget,
  DEFAULT_SEGMENT_SECONDS,
  finiteSeekRange,
  isAtLiveEdge,
  safeLiveTarget,
  SEEK_SETTLE_MS,
  usefulLiveRange,
} from "../services/playbackRange";
import {
  type Fit,
  onTizen,
  Player,
  type PlaybackClock,
  type PlaybackStats,
  type PlayerEvent,
  type PlayerOpenRequest,
} from "../services/player";
import {
  PlaybackRecoveryCoordinator,
  type RecoverySession,
  type RecoveryState,
} from "../services/playbackRecovery";
import { trackForSelection } from "../services/playbackTracks";
import { platform } from "../services/tvPlatform";
import {
  flushPlaybackTrackChoices,
  playbackTrackChoices,
  rememberPlaybackQuality,
  rememberPlaybackTrackChoice,
  type PlaybackTrackChoices,
  type TrackSelection,
} from "../services/playbackTrackChoices";
import {
  renditionForQuality,
  sameStreamQuality,
  streamQualityChoiceFrom,
  type PlaybackQualityState,
  type StreamQualityChoice,
  type StreamQualityMode,
} from "../services/playbackQuality";
import {
  idleRepair,
  pauseRepair,
  prepare,
  resumeRepair,
  revalidate,
  stopRepair,
} from "../services/repair";
import type {
  MediaTrack,
  PlaybackSnapshot,
  PlaybackTarget,
  QuickSeekState,
  SeekRange,
  TuneItem,
} from "../types";

export interface PlaybackCapabilities {
  /** An active session accepts Play/Pause intent even while its engine is loading. */
  readonly canPause: boolean;
  readonly audioTracks: readonly MediaTrack[];
  readonly subtitleTracks: readonly MediaTrack[];
}

export type { TrackSelection } from "../services/playbackTrackChoices";

export interface PlaybackController {
  readonly snapshot: PlaybackSnapshot;
  readonly preview: PlaybackTarget | null;
  readonly capabilities: PlaybackCapabilities;
  readonly trackChoices?: Readonly<PlaybackTrackChoices>;
  readonly queuedTrackChoices?: Readonly<PlaybackTrackChoices>;
  readonly quality?: Readonly<PlaybackQualityState>;
  readonly quickSeek: QuickSeekState | null;
  readonly subtitleCue: string;
  readonly recovery: RecoveryState;
  readonly shown: PlaybackTarget | null;
  start(item: TuneItem, options?: { restart?: boolean }): void;
  stop(): void;
  retune(): void;
  retry(): boolean;
  step(delta: 1 | -1, list: readonly TuneItem[], repeated?: boolean): void;
  commitStep(): void;
  setPlaying(play: boolean): boolean;
  togglePlaying(): boolean;
  seekBy(deltaSeconds: number, waitForRelease?: boolean): void;
  seekTo(seconds: number, waitForRelease?: boolean): void;
  settleSeek(): void;
  /**
   * Commit a debounced seek now rather than after its settle period, so dismissing the
   * controls never leaves a pending intent to fire behind whatever opened next.
   */
  flushSeek(): void;
  /** A seek is in flight, or a queued replacement is waiting for it. */
  readonly seeking: boolean;
  readonly seekTarget: number | null;
  goLive(): void;
  selectTrack(
    kind: "audio" | "subtitle",
    engineIndex: number | null,
    selection?: TrackSelection,
  ): boolean;
  selectQuality?(choice: StreamQualityChoice | null): boolean;
  requestQualities?(): void;
  setMuted(mute: boolean): void;
  adjustVolume(dir: 1 | -1): void;
  getStats(): PlaybackStats | null;
}

export interface PlaybackControllerOptions {
  playlistId?: string;
  fit: Fit;
  video: React.RefObject<HTMLVideoElement | null>;
  pictureHost?: React.RefObject<HTMLDivElement | null>;
  compatibility: boolean;
  continuousReconnect: boolean;
  streamQuality?: StreamQualityMode;
  onNamed(target: PlaybackTarget): void;
  onPicture?(target: PlaybackTarget): void;
  onMessage(message: MessageKey): void;
  onEnded(target: PlaybackTarget): void;
  onStopped(target: PlaybackTarget, clock: PlaybackClock): void;
  /** Remember what was on, so the app can come back to it. */
  rememberLast(id: string): void;
}

/** The browser trick for an HTTP address, on a page that can proxy it. */
export const httpFallback = (url: string, protocol?: string, origin?: string): string => {
  const scheme = protocol ?? window.location.protocol;
  const host = origin ?? window.location.origin;
  if (url.startsWith("https://")) {
    // HTTPS media can be fetched by an HTTP or packaged page when nothing else intervenes.
    if (scheme === "https:") return "";
    return `http://${url.slice("https://".length)}`;
  }
  if (!url.startsWith("http://")) return "";
  // HTTP media on an HTTP page does not need a relay, unless the engine already
  // refused it and the page can proxy it through itself.
  if (scheme === "http:") {
    const relay = new URL("/__openiptv_http_relay__", host);
    relay.searchParams.set("url", url);
    return relay.toString();
  }
  // Packaged pages have no server to relay through, so nothing can help.
  return "";
};

export const canUseHttpFallback = (): boolean =>
  !onAndroid() &&
  !onTizen() &&
  platform() === "browser" &&
  new Set(["http:", "https:"]).has(window.location.protocol);

const IDLE_SNAPSHOT: PlaybackSnapshot = {
  phase: "idle",
  paused: false,
  target: null,
  position: null,
  duration: null,
  seekRange: null,
  bufferedPercent: null,
  recoveryAttempt: 0,
  recoveryIn: 0,
  fault: null,
};

const EMPTY_CLOCK: PlaybackClock = {
  position: null,
  duration: null,
  seekableStart: null,
  seekableEnd: null,
  engineLiveEdge: null,
  segmentSeconds: null,
};

const IDLE_CAPABILITIES: PlaybackCapabilities = {
  canPause: false,
  audioTracks: [],
  subtitleTracks: [],
};

const RECOVERING_STAGES = new Set([
  "warm",
  "stream-fallback",
  "compatibility",
  "http-fallback",
  "reopen",
  "waiting",
]);

/*
 * What the session is keyed on: the target identity and a fingerprint of the address it was
 * first tuned with. A faulting session that has been redirected by a warm fix, a repair or an
 * HTTP fallback must still be recognised as the same session, so the address used by any given
 * attempt cannot be the key. The fingerprint keeps the key itself free of the full address.
 */
const fingerprint = (value: string): string => {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return hash.toString(36);
};

/**
 * One serialized seek intent. `ready` marks a session whose debounce is over, so a queued
 * session that is still accumulating waits rather than jumping an older engine call.
 * Playback intent belongs to the target and is read again when the seek finishes.
 * `goLive` marks a Go live request,
 * which rides the same queue so it serializes with ordinary seeks instead of calling the
 * engine in parallel.
 */
interface SeekSession {
  target: number;
  ready: boolean;
  goLive?: boolean;
}

const isLoading = (phase: PlaybackSnapshot["phase"]): boolean =>
  phase === "connecting" || phase === "rebuffering" || phase === "recovering";

const keyOf = (target: PlaybackTarget): string =>
  `${target.playlistId}:${target.id}:${fingerprint(target.url)}`;
const sameSettings = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) || Array.isArray(right))
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => sameSettings(value, right[index]));
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) =>
    Object.getOwnPropertyDescriptor(right, key) !== undefined &&
    sameSettings((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
};
const sameTarget = (left: PlaybackTarget | null, right: PlaybackTarget): boolean =>
  left?.id === right.id &&
  left.playlistId === right.playlistId &&
  left.url === right.url &&
  sameSettings(left.clearKeys, right.clearKeys) &&
  sameSettings(left.inputstream, right.inputstream);

export const targetOf = (item: TuneItem, playlistId = ""): PlaybackTarget =>
  "mode" in item
    ? item
    : {
        id: item.id,
        playlistId: item.xtream?.playlistId ?? playlistId,
        mode: "live",
        kind: "live",
        name: item.name,
        group: item.group,
        logo: item.logo,
        url: item.url,
        ...(item.clearKeys ? { clearKeys: item.clearKeys } : {}),
        ...(item.inputstream ? { inputstream: item.inputstream } : {}),
        ...(item.fallbackUrl ? { fallbackUrl: item.fallbackUrl } : {}),
      };

/**
 * The player's life.
 *
 * One engine-agnostic place that owns what it means to be watching something: the single
 * snapshot every surface reads, the preview channel a channel key settles on, the quick seek
 * that accumulates presses before asking the engine, and the recovery coordinator that
 * decides what a fault means. App.tsx renders the result; nothing else touches the player.
 */
export function usePlaybackController(options: PlaybackControllerOptions): PlaybackController {
  const { fit, video, compatibility, continuousReconnect } = options;

  const [snapshot, setSnapshot] = useState<PlaybackSnapshot>(IDLE_SNAPSHOT);
  const [preview, setPreview] = useState<PlaybackTarget | null>(null);
  const [capabilities, setCapabilities] = useState<PlaybackCapabilities>(IDLE_CAPABILITIES);
  const [quickSeek, setQuickSeek] = useState<QuickSeekState | null>(null);
  const [subtitleCue, setSubtitleCue] = useState("");
  const [qualityMetadata, setQualityMetadata] = useState<
    Pick<PlaybackQualityState, "renditions" | "loading" | "unavailable">
  >({ renditions: [], loading: false });
  const [recovery, setRecovery] = useState<RecoveryState>({
    stage: "idle",
    cause: null,
    attempt: 0,
    retryIn: 0,
    statusVisible: false,
    hasPlayed: false,
    continuous: false,
    fault: null,
  });

  const player = useRef<Player>(null as unknown as Player);
  const coordinator = useRef<PlaybackRecoveryCoordinator>(
    null as unknown as PlaybackRecoveryCoordinator,
  );
  const currentRef = useRef<PlaybackTarget | null>(null);
  const knownTrackMetadata = useRef<readonly MediaTrack[]>([]);
  const clockOwner = useRef("");
  const previewRef = useRef<PlaybackTarget | null>(null);
  const playingIntent = useRef(true);
  const readyPausePending = useRef(false);
  const readyResumePending = useRef(false);
  const decoderSuspended = useRef(false);
  const deferredRecovery = useRef(false);
  const zapTimer = useRef(0);
  const zapFrame = useRef(0);
  const pendingStep = useRef<TuneItem | null>(null);
  const quickSeekTimer = useRef(0);
  const quickSeekTarget = useRef<number | null>(null);
  const pendingDelta = useRef(0);
  const [seeking, setSeeking] = useState(false);
  /*
   * Seek intent is serialized: the newest request waits in seekSession while at most one
   * native seek runs as seekInFlight.
   */
  const seekSession = useRef<SeekSession | null>(null);
  const seekInFlight = useRef<SeekSession | null>(null);
  const seekCompletion = useRef<(() => void) | null>(null);
  const offscreen = useRef(document.hidden);
  const reopenOnVisible = useRef<PlaybackTarget | null>(null);
  const openingStartSeconds = useRef(0);
  const preparingCompatibility = useRef(false);
  /** Choices belong to the current item and match tracks by normalized identity. */
  const chosenTracks = useRef<PlaybackTrackChoices>({ audio: null, subtitle: null });
  const queuedTracks = useRef<PlaybackTrackChoices>({ audio: null, subtitle: null });
  const queuedQuality = useRef(false);
  const appliedQuality = useRef<StreamQualityChoice | null>(null);
  const appliedQualityDefault = useRef<StreamQualityMode>("adaptive");
  const cueTimer = useRef(0);
  const tuneToken = useRef(0);
  /** The token of the session the engine events belong to, so a late event from a torn
     down engine cannot mutate the session that replaced it. */
  const eventToken = useRef(-1);
  const seenPicture = useRef(false);
  const holdingPreparation = useRef(false);
  const resumedProgress = useRef(() => {});
  const announced = useRef("");
  const wasAtLiveEdge = useRef(true);
  const hooks = useRef(options);
  const recoveryRef = useRef(recovery);
  const compatRef = useRef(compatibility && !onAndroid());
  const continuousRef = useRef(continuousReconnect);
  /*
   * The mutable half of the snapshot: the fields the events and the clock fill in, published
   * as one object so every surface reads the same frame. Recovery fields come from the
   * coordinator's own state at publish time.
   */
  const parts = useRef({
    phase: IDLE_SNAPSHOT.phase,
    position: null as number | null,
    duration: null as number | null,
    seekRange: null as SeekRange | null,
    bufferedPercent: null as number | null,
    fault: null as string | null,
  });

  const ownedClock = useCallback((confirmedOnly = false): PlaybackClock => {
    const target = currentRef.current;
    if (target?.mode === "finite" && seekInFlight.current) {
      return {
        ...EMPTY_CLOCK,
        position: parts.current.position,
        duration: parts.current.duration,
        seekableStart: parts.current.seekRange?.startSeconds ?? null,
        seekableEnd: parts.current.seekRange?.endSeconds ?? null,
      };
    }
    const clock = player.current.getClock();
    if (target?.mode !== "finite") return clock;
    const owned = clockOwner.current === keyOf(target);
    if (owned && seenPicture.current) return clock;
    // A failed open can leave the previous movie's clock on the shared decoder.
    return {
      ...EMPTY_CLOCK,
      position: confirmedOnly
        ? null
        : owned
          ? openingStartSeconds.current
          : (target.resumeAt ?? 0),
      duration: owned ? parts.current.duration : null,
      seekableStart: owned ? (parts.current.seekRange?.startSeconds ?? null) : null,
      seekableEnd: owned ? (parts.current.seekRange?.endSeconds ?? null) : null,
    };
  }, []);

  const setPlayingIntent = useCallback((play: boolean) => {
    playingIntent.current = play;
    player.current?.setTrackChangesAllowed(
      play && !offscreen.current && !holdingPreparation.current,
    );
  }, []);

  const restoreDecoder = useCallback(() => {
    if (!decoderSuspended.current) return;
    decoderSuspended.current = false;
    player.current?.show();
  }, []);

  const resumeDecoder = useCallback(() => {
    restoreDecoder();
    return player.current?.resumePlayback() ?? false;
  }, [restoreDecoder]);

  const publish = useCallback(() => {
    const p = parts.current;
    const r = recoveryRef.current;
    setSnapshot({
      phase: p.phase,
      paused: !playingIntent.current,
      target: currentRef.current,
      position: p.position,
      duration: p.duration,
      seekRange: p.seekRange,
      bufferedPercent: p.bufferedPercent,
      recoveryAttempt: r.attempt,
      recoveryIn: r.retryIn,
      fault: p.fault,
    });
  }, []);

  const refreshCapabilities = useCallback(() => {
    const currentTracks = player.current?.getTracks() ?? [];
    // A finite AVPlay seek reopens the decoder before its track metadata returns.
    const tracks = currentTracks.length === 0 && (seekSession.current || seekInFlight.current)
      ? knownTrackMetadata.current
      : currentTracks;
    knownTrackMetadata.current = tracks;
    setCapabilities({
      canPause: !!currentRef.current,
      audioTracks: tracks.filter((track) => track.kind === "audio"),
      subtitleTracks: tracks.filter((track) => track.kind === "subtitle"),
    });
  }, []);

  /*
   * Apply choices as metadata arrives, then restore them on Play because AVPlay may reset
   * READY selections. An exact
   * normalized identity match wins, an automatic subtitle choice takes the one track in the
   * device language, and an explicit Off stays off. Anything absent falls back to the
   * provider's default rather than guessing.
   */
  const applyingTracks = useRef(false);
  const trackPlaybackReady = useRef(false);
  const reapplyTrackChoices = useCallback((force = false) => {
    if (applyingTracks.current) return;
    if (
      !playingIntent.current ||
      offscreen.current ||
      holdingPreparation.current ||
      preparingCompatibility.current ||
      seekSession.current ||
      seekInFlight.current ||
      player.current?.canChangeTracks?.() === false
    ) {
      if (force) queuedTracks.current = { ...chosenTracks.current };
      return;
    }
    applyingTracks.current = true;
    try {
      const tracks = player.current?.getTracks() ?? [];
      const deviceLanguage = typeof navigator !== "undefined" ? navigator.language : "";
      for (const kind of ["audio", "subtitle"] as const) {
        const choice = chosenTracks.current[kind];
        if (!choice) continue;
        const ofKind = tracks.filter((track) => track.kind === kind);
        if (choice.identity === null && !choice.automatic) {
          // AVPlay can omit selection flags even while subtitle output is enabled.
          if (
            (force || queuedTracks.current[kind] || ofKind.some((track) => track.selected)) &&
            player.current?.selectTrack(kind, null)
          ) {
            queuedTracks.current[kind] = null;
            window.clearTimeout(cueTimer.current);
            setSubtitleCue("");
          }
          continue;
        }
        const wanted = trackForSelection(ofKind, choice, deviceLanguage);
        if (
          wanted &&
          (force || queuedTracks.current[kind] || !wanted.selected) &&
          player.current?.selectTrack(kind, wanted.engineIndex)
        ) {
          queuedTracks.current[kind] = null;
          if (kind === "subtitle") {
            window.clearTimeout(cueTimer.current);
            setSubtitleCue("");
          }
        }
      }
    } finally {
      applyingTracks.current = false;
    }
  }, []);

  const applyReadyIntent = useCallback(() => {
    if (seekSession.current || seekInFlight.current) {
      readyPausePending.current = !playingIntent.current;
      readyResumePending.current = playingIntent.current;
      coordinator.current.paused(!playingIntent.current);
      return;
    }
    parts.current.phase = playingIntent.current ? "playing" : "paused";
    const pause = !playingIntent.current;
    // Some firmware announces readiness before Pause becomes a legal command.
    readyPausePending.current =
      pause && (decoderSuspended.current || !player.current.canPause());
    if (playingIntent.current && readyResumePending.current) {
      readyResumePending.current = false;
      if (!resumeDecoder()) {
        readyResumePending.current = true;
        parts.current.phase = seenPicture.current ? "rebuffering" : "connecting";
      }
    }
    if (pause && !readyPausePending.current && !player.current.pause()) {
      setPlayingIntent(true);
      parts.current.phase = "playing";
      hooks.current.onMessage("deck.pauseUnavailable");
    }
    coordinator.current.paused(!playingIntent.current);
  }, [setPlayingIntent, resumeDecoder]);

  const refreshClock = useCallback(() => {
    const target = currentRef.current;
    if (!player.current || !target) return;
    const clock = ownedClock();
    if (
      (readyPausePending.current || readyResumePending.current) &&
      !decoderSuspended.current &&
      !offscreen.current &&
      !holdingPreparation.current &&
      player.current.canPause()
    )
      applyReadyIntent();
    if (
      parts.current.fault &&
      seenPicture.current &&
      playingIntent.current &&
      !holdingPreparation.current &&
      !seekSession.current &&
      !seekInFlight.current &&
      eventToken.current === tuneToken.current &&
      parts.current.position !== null &&
      clock.position !== null &&
      clock.position > parts.current.position &&
      (!/AUDIO/i.test(parts.current.fault) || player.current.getStats()?.audioCodec)
    ) {
      parts.current.fault = null;
      resumedProgress.current();
      return;
    }
    const finite = target.mode === "finite";
    parts.current.position = clock.position ?? (finite ? parts.current.position : null);
    parts.current.duration =
      finite && !(clock.duration !== null && clock.duration > 0)
        ? parts.current.duration
        : clock.duration;
    if (clock.seekableStart !== null && clock.seekableEnd !== null) {
      const range: SeekRange = {
        startSeconds: clock.seekableStart,
        endSeconds: clock.seekableEnd,
        liveEdge: false,
      };
      const useful =
        target.mode === "finite"
          ? finiteSeekRange(
              parts.current.duration,
              clock.seekableStart ?? undefined,
              clock.seekableEnd ?? undefined,
            )
          : usefulLiveRange(range)
            ? range
            : null;
      if (useful && target.mode === "live") {
        const edge = clock.engineLiveEdge ?? clock.seekableEnd;
        const safe = safeLiveTarget(
          range,
          clock.segmentSeconds ?? DEFAULT_SEGMENT_SECONDS,
          edge,
        );
        useful.liveEdge =
          clock.position !== null &&
          isAtLiveEdge(
            clock.position,
            safe,
            clock.segmentSeconds ?? DEFAULT_SEGMENT_SECONDS,
            wasAtLiveEdge.current,
          );
        wasAtLiveEdge.current = useful.liveEdge;
      }
      parts.current.seekRange = useful;
    } else {
      parts.current.seekRange =
        target.mode === "finite" ? finiteSeekRange(parts.current.duration) : null;
    }
    publish();
  }, [publish, applyReadyIntent, ownedClock]);

  const open = useCallback((request: PlayerOpenRequest) => {
    readyPausePending.current = false;
    readyResumePending.current = false;
    decoderSuspended.current = false;
    deferredRecovery.current = false;
    trackPlaybackReady.current = false;
    openingStartSeconds.current = request.startSeconds;
    const fallback = hooks.current.streamQuality ?? "adaptive";
    const quality = chosenTracks.current.quality ?? fallback;
    appliedQuality.current = quality;
    appliedQualityDefault.current = fallback;
    queuedQuality.current = false;
    player.current?.play({ ...request, quality, defaultQuality: fallback });
  }, []);

  const diagnose = useCallback(async (session: RecoverySession) => {
    if (session.target.inputstream || !compatRef.current || offscreen.current) return null;
    const prepared = await prepare(session.originalUrl, session.target.playlistId, true);
    if (!compatRef.current || offscreen.current || !prepared?.repaired) return null;
    return {
      ...session.request,
      url: prepared.url,
      browserRepair: prepared.browser,
      bufferSeconds: prepared.bufferSeconds,
      segmentSeconds: prepared.segmentSeconds,
    };
  }, []);

  const fallback = useCallback((session: RecoverySession) => {
    if (session.target.inputstream || session.target.clearKeys || !canUseHttpFallback()) return null;
    const url = httpFallback(session.originalUrl);
    if (!url) return null;
    return { ...session.request, url };
  }, []);

  const suspend = useCallback(() => {
    decoderSuspended.current = true;
    player.current?.hide();
    pauseRepair();
    releaseAllArtwork();
  }, []);

  const restore = useCallback(() => {
    resumeRepair();
    if (!currentRef.current) return true;
    if (!playingIntent.current) return true;
    restoreDecoder();
    const stage = recoveryRef.current.stage;
    // True when the engine is expected to come back on its own: an untouched picture, a
    // terminal state, or a buffer that simply resumes. A fault episode already in flight
    // needs one coordinated reopen instead of whatever the engine was doing when hidden.
    return stage === "idle" || stage === "terminal" || stage === "buffering";
  }, [restoreDecoder]);

  if (!coordinator.current) {
    coordinator.current = new PlaybackRecoveryCoordinator({
      clock: () => ownedClock(),
      warmRecover: (kind) => {
        if (!playingIntent.current) {
          deferredRecovery.current = true;
          return false;
        }
        trackPlaybackReady.current = false;
        return player.current?.warmRecover(kind) ?? false;
      },
      diagnose,
      streamFallback: (session) => {
        if (session.target.inputstream) return null;
        const url = session.target.fallbackUrl;
        if (!url || url === session.originalUrl) return null;
        return { ...session.request, url, browserRepair: false };
      },
      fallback,
      reopen: (request) => {
        if (!playingIntent.current) {
          deferredRecovery.current = true;
          return request;
        }
        const position =
          seekSession.current?.target ??
          seekInFlight.current?.target ??
          parts.current.position;
        seenPicture.current = false;
        parts.current.phase = "connecting";
        const target = currentRef.current;
        const opened = {
          ...request,
          startSeconds:
            target?.mode === "finite" &&
            position !== null &&
            position !== undefined
              ? position
              : request.startSeconds,
        };
        open(opened);
        return opened;
      },
      suspend,
      restore,
      emit: (state) => {
        recoveryRef.current = state;
        setRecovery(state);
        if (state.stage === "terminal") {
          parts.current.phase = "failed";
          parts.current.fault = state.fault;
        } else if (RECOVERING_STAGES.has(state.stage)) {
          parts.current.phase = "recovering";
          parts.current.fault = null;
        }
        publish();
      },
    });
  }

  const handleEvent = useCallback(
    (e: PlayerEvent) => {
      if (eventToken.current !== tuneToken.current || holdingPreparation.current) return;
      switch (e.type) {
        case "buffering-start":
          coordinator.current.bufferingStarted(e.reason === "quality");
          parts.current.phase = seenPicture.current ? "rebuffering" : "connecting";
          break;
        case "buffering-progress":
          coordinator.current.bufferingProgress(e.percent);
          parts.current.bufferedPercent = Math.max(0, Math.min(100, Math.round(e.percent)));
          break;
        case "buffering-complete":
          coordinator.current.bufferingEnded();
          if (seenPicture.current && !RECOVERING_STAGES.has(recoveryRef.current.stage)) {
            applyReadyIntent();
            reapplyTrackChoices();
          }
          break;
        case "paused":
          if (seenPicture.current) {
            coordinator.current.paused(!playingIntent.current);
            if (!isLoading(parts.current.phase)) parts.current.phase = "paused";
          } else {
            parts.current.phase = "connecting";
          }
          break;
        case "playing": {
          player.current.confirmPlayback();
          const firstTrackRestore = !trackPlaybackReady.current;
          trackPlaybackReady.current = true;
          seenPicture.current = true;
          coordinator.current.playing();
          if (playingIntent.current) parts.current.phase = "playing";
          reapplyTrackChoices(firstTrackRestore);
          // Samsung track restoration can restart decoding while still reporting PAUSED.
          applyReadyIntent();
          parts.current.fault = null;
          refreshClock();
          const target = currentRef.current;
          if (target && announced.current !== target.id) {
            announced.current = target.id;
            hooks.current.onPicture?.(target);
          }
          refreshCapabilities();
          break;
        }
        case "ended": {
          const target = currentRef.current;
          if (!target) break;
          trackPlaybackReady.current = false;
          window.clearTimeout(cueTimer.current);
          setSubtitleCue("");
          if (target.mode === "live") {
            coordinator.current.fault("STREAM_ENDED", null, "stream-ended");
            break;
          }
          coordinator.current.stop();
          refreshClock();
          hooks.current.onEnded(target);
          tuneToken.current += 1;
          currentRef.current = null;
          setPlayingIntent(true);
          queuedTracks.current = { audio: null, subtitle: null };
          announced.current = "";
          seenPicture.current = false;
          setPreview(null);
          setQuickSeek(null);
          knownTrackMetadata.current = [];
          setCapabilities(IDLE_CAPABILITIES);
          window.clearTimeout(quickSeekTimer.current);
          quickSeekTarget.current = null;
          pendingDelta.current = 0;
          seekSession.current = null;
          seekInFlight.current = null;
          seekCompletion.current = null;
          reopenOnVisible.current = null;
          setSeeking(false);
          player.current?.stop();
          stopRepair();
          parts.current.phase = "idle";
          parts.current.position = null;
          parts.current.duration = null;
          parts.current.seekRange = null;
          parts.current.bufferedPercent = null;
          parts.current.fault = null;
          break;
        }
        case "error":
          window.clearTimeout(cueTimer.current);
          setSubtitleCue("");
          if (currentRef.current?.mode === "finite") {
            const position =
              seekSession.current?.target ??
              seekInFlight.current?.target ??
              parts.current.position;
            if (position !== null) {
              openingStartSeconds.current = position;
              parts.current.position = position;
            }
            seenPicture.current = false;
          }
          if (!playingIntent.current) {
            deferredRecovery.current = true;
            parts.current.phase = "paused";
            // Keep deferred recovery out of the terminal fault surface.
            parts.current.fault = null;
            break;
          }
          coordinator.current.setContinuousReconnect(continuousRef.current);
          coordinator.current.fault(
            e.code,
            e.warmKind,
            e.warmKind === "media" ? "engine-media" : "engine-network",
          );
          break;
        case "tracks":
          refreshCapabilities();
          reapplyTrackChoices();
          break;
        case "qualities": {
          if (e.reopening) trackPlaybackReady.current = false;
          const retain = e.renditions.length === 0 &&
            !!(seekSession.current || seekInFlight.current);
          setQualityMetadata((state) => ({
            renditions: retain ? state.renditions : e.renditions,
            loading: e.loading,
            unavailable: e.unavailable,
          }));
          break;
        }
        case "subtitle": {
          window.clearTimeout(cueTimer.current);
          setSubtitleCue(e.text);
          if (e.text && e.durationMs > 0) {
            cueTimer.current = window.setTimeout(() => setSubtitleCue(""), e.durationMs);
          }
          break;
        }
      }
      publish();
    },
    [
      publish,
      refreshCapabilities,
      refreshClock,
      reapplyTrackChoices,
      applyReadyIntent,
      setPlayingIntent,
    ],
  );
  resumedProgress.current = () => handleEvent({ type: "playing" });

  if (!player.current) {
    player.current = new Player(handleEvent, {
      pictureHost: () => hooks.current.pictureHost?.current ?? null,
      replaced: (replacement) => {
        player.current = replacement;
      },
    });
  }

  hooks.current = options;
  compatRef.current = compatibility && !onAndroid();
  continuousRef.current = continuousReconnect;

  const tuneTo = useCallback(
    (target: PlaybackTarget) => {
      trackPlaybackReady.current = false;
      deferredRecovery.current = false;
      chosenTracks.current = playbackTrackChoices(target);
      queuedTracks.current = playingIntent.current
        ? { audio: null, subtitle: null }
        : { ...chosenTracks.current };
      player.current.setTrackChangesAllowed(
        playingIntent.current && !offscreen.current && !holdingPreparation.current,
      );
      tuneToken.current += 1;
      const token = tuneToken.current;
      preparingCompatibility.current = false;
      seekCompletion.current = null;
      if (offscreen.current) {
        openingStartSeconds.current = target.resumeAt ?? 0;
        reopenOnVisible.current = target;
        return;
      }
      reopenOnVisible.current = null;
      const preserveClock = target.mode === "finite" && clockOwner.current === keyOf(target);
      clockOwner.current = keyOf(target);
      eventToken.current = token;
      window.clearTimeout(quickSeekTimer.current);
      setQuickSeek(null);
      knownTrackMetadata.current = [];
      setCapabilities({ ...IDLE_CAPABILITIES, canPause: true });
      setQualityMetadata({ renditions: [], loading: true });
      quickSeekTarget.current = null;
      pendingDelta.current = 0;
      seekSession.current = null;
      seekInFlight.current = null;
      setSeeking(false);
      seenPicture.current = false;
      parts.current.bufferedPercent = null;
      parts.current.fault = null;
      parts.current.phase = "connecting";
      parts.current.position = preserveClock
        ? (target.resumeAt ?? parts.current.position)
        : null;
      if (!preserveClock) {
        parts.current.duration = null;
        parts.current.seekRange = null;
      }
      publish();

      const allowsCompatibility = target.mode === "live" && !target.clearKeys && !target.inputstream;
      const begin = (request: PlayerOpenRequest) => {
        if (tuneToken.current !== token || holdingPreparation.current) return;
        preparingCompatibility.current = false;
        if (offscreen.current) {
          reopenOnVisible.current = target;
          return;
        }
        coordinator.current.select({
          key: keyOf(target),
          target,
          originalUrl: target.url,
          request,
          segmentSeconds: request.segmentSeconds,
          compatibility: allowsCompatibility && compatRef.current,
          continuousReconnect: continuousRef.current,
        });
        coordinator.current.paused(!playingIntent.current);
        open(request);
      };

      if (!allowsCompatibility || !compatRef.current) {
        idleRepair();
        begin({
          url: target.url,
          ...(target.clearKeys ? { clearKeys: target.clearKeys } : {}),
          ...(target.inputstream ? { inputstream: target.inputstream } : {}),
          browserRepair: false,
          bufferSeconds: DEFAULT_INITIAL_BUFFER_SECONDS,
          segmentSeconds: DEFAULT_SEGMENT_SECONDS,
          mode: target.mode,
          startSeconds: target.resumeAt ?? 0,
        });
        return;
      }
      /*
       * Compatibility mode asks the playlist about its own health before the engine sees it,
       * so a broken channel is repaired before it can show one frame and stall rather than
       * after. The result is an ordinary open request, so the player itself never knows.
       */
      const preparing = prepare(target.url, target.playlistId);
      const finish = (prepared: Awaited<ReturnType<typeof prepare>>) => {
        if (tuneToken.current !== token || holdingPreparation.current) return;
        if (!compatRef.current || !prepared) {
          idleRepair();
          begin({
            url: target.url,
            browserRepair: false,
            bufferSeconds: DEFAULT_INITIAL_BUFFER_SECONDS,
            segmentSeconds: DEFAULT_SEGMENT_SECONDS,
            mode: target.mode,
            startSeconds: 0,
          });
          return;
        }
        if (!prepared.repaired) idleRepair();
        begin({
          url: prepared.repaired ? prepared.url : target.url,
          browserRepair: prepared.browser,
          bufferSeconds: prepared.bufferSeconds,
          segmentSeconds: prepared.segmentSeconds,
          mode: target.mode,
          startSeconds: 0,
        });
        if (prepared.cached) {
          void revalidate(target.url, target.playlistId).then((changed) => {
            if (
              changed &&
              tuneToken.current === token &&
              !holdingPreparation.current &&
              sameTarget(currentRef.current, target)
            )
              tuneTo(target);
          });
        }
      };
      if (preparing && "then" in preparing) {
        preparingCompatibility.current = true;
        coordinator.current.stop();
        // Stop the old picture only while a network preflight is pending.
        player.current?.stop(false);
        void preparing.then(finish);
      } else {
        finish(preparing);
      }
    },
    [open, publish, setPlayingIntent],
  );

  const previousCompatibility = useRef(compatibility);
  useLayoutEffect(() => {
    if (previousCompatibility.current === compatibility) return;
    previousCompatibility.current = compatibility;
    const rebuild =
      !currentRef.current?.inputstream && !currentRef.current?.clearKeys &&
      coordinator.current.setCompatibility(compatibility);
    if (compatibility) return;
    stopRepair();
    const target = currentRef.current;
    if (target?.mode === "live" && (rebuild || preparingCompatibility.current)) tuneTo(target);
  }, [compatibility, tuneTo]);

  const start = useCallback(
    (item: TuneItem, opts?: { restart?: boolean }) => {
      const target = { ...targetOf(item, hooks.current.playlistId) };
      if (opts?.restart) target.resumeAt = 0;
      window.clearTimeout(zapTimer.current);
      cancelAnimationFrame(zapFrame.current);
      zapFrame.current = 0;
      pendingStep.current = null;
      previewRef.current = null;
      setPreview(null);
      const wasHeld = holdingPreparation.current;
      holdingPreparation.current = false;
      const selected = sameTarget(currentRef.current, target);
      const active =
        !parts.current.fault &&
        (parts.current.phase === "playing" || isLoading(parts.current.phase));
      if (selected && !opts?.restart && !wasHeld && (target.mode !== "live" || active)) return;
      if (selected && target.mode === "live") {
        coordinator.current.stop();
        if (!active) player.current.stop();
      }
      currentRef.current = target;
      setPlayingIntent(true);
      announced.current = "";
      wasAtLiveEdge.current = true;
      setQuickSeek(null);
      quickSeekTarget.current = null;
      pendingDelta.current = 0;
      seekSession.current = null;
      seekInFlight.current = null;
      setSeeking(false);
      window.clearTimeout(quickSeekTimer.current);
      window.clearTimeout(cueTimer.current);
      setSubtitleCue("");
      hooks.current.onNamed(target);
      hooks.current.rememberLast(target.id);
      tuneTo(target);
    },
    [tuneTo, setPlayingIntent],
  );

  const stop = useCallback(() => {
    trackPlaybackReady.current = false;
    flushPlaybackTrackChoices();
    const target = currentRef.current;
    if (target) hooks.current.onStopped(target, ownedClock(true));
    tuneToken.current += 1;
    currentRef.current = null;
    setPlayingIntent(true);
    queuedTracks.current = { audio: null, subtitle: null };
    readyPausePending.current = false;
    readyResumePending.current = false;
    decoderSuspended.current = false;
    deferredRecovery.current = false;
    announced.current = "";
    seenPicture.current = false;
    holdingPreparation.current = false;
    previewRef.current = null;
    setPreview(null);
    setQuickSeek(null);
    knownTrackMetadata.current = [];
    setCapabilities(IDLE_CAPABILITIES);
    setQualityMetadata({ renditions: [], loading: false });
    quickSeekTarget.current = null;
    pendingDelta.current = 0;
    seekSession.current = null;
    seekInFlight.current = null;
    seekCompletion.current = null;
    reopenOnVisible.current = null;
    preparingCompatibility.current = false;
    setSeeking(false);
    window.clearTimeout(zapTimer.current);
    cancelAnimationFrame(zapFrame.current);
    zapFrame.current = 0;
    pendingStep.current = null;
    window.clearTimeout(quickSeekTimer.current);
    window.clearTimeout(cueTimer.current);
    setSubtitleCue("");
    coordinator.current.stop();
    player.current?.stop();
    // Nothing is playing, so nothing needs a socket listening on the set's loopback address.
    stopRepair();
    parts.current.phase = "idle";
    parts.current.position = null;
    parts.current.duration = null;
    parts.current.seekRange = null;
    parts.current.bufferedPercent = null;
    parts.current.fault = null;
    publish();
  }, [publish, setPlayingIntent, ownedClock]);

  const retune = useCallback(() => {
    const target = currentRef.current;
    if (!target) return;
    announced.current = "";
    tuneTo(target);
  }, [tuneTo]);

  const retry = useCallback(() => {
    if (!currentRef.current || recoveryRef.current.stage !== "terminal") return false;
    setPlayingIntent(true);
    return coordinator.current.retry();
  }, [setPlayingIntent]);

  const commitStep = useCallback(() => {
    if (!pendingStep.current || zapFrame.current) return;
    window.clearTimeout(zapTimer.current);
    cancelAnimationFrame(zapFrame.current);
    // Paint the latest preview before AVPlay's synchronous stop and open calls.
    zapFrame.current = requestAnimationFrame(() => {
      zapFrame.current = requestAnimationFrame(() => {
        zapFrame.current = 0;
        const item = pendingStep.current;
        if (item) start(item);
      });
    });
  }, [start]);

  const step = useCallback(
    (delta: 1 | -1, list: readonly TuneItem[], repeated = false) => {
      if (!list.length) return;
      const anchor = previewRef.current ?? currentRef.current;
      const fromIndex = list.findIndex((item) => item.id === anchor?.id);
      const origin = fromIndex === -1 ? (delta > 0 ? -1 : 0) : fromIndex;
      const item = list[(((origin + delta) % list.length) + list.length) % list.length];
      const target = targetOf(item, hooks.current.playlistId);
      previewRef.current = target;
      setPreview(target);
      hooks.current.onNamed(target);
      if (
        !seenPicture.current &&
        !holdingPreparation.current &&
        currentRef.current &&
        !sameTarget(currentRef.current, target)
      ) {
        holdingPreparation.current = true;
        player.current?.holdPreparation();
        coordinator.current.stop();
      }
      window.clearTimeout(zapTimer.current);
      cancelAnimationFrame(zapFrame.current);
      zapFrame.current = 0;
      pendingStep.current = item;
      zapTimer.current = window.setTimeout(() => start(item), 450);
      if (!repeated) commitStep();
    },
    [start, commitStep],
  );

  const setPlaying = useCallback(
    (play: boolean): boolean => {
      const target = currentRef.current;
      if (!target || !player.current) return false;
      if (parts.current.phase === "failed") return play && retry();
      if (play && deferredRecovery.current) {
        const position = parts.current.position;
        const next =
          target.mode === "finite" && position !== null
            ? { ...target, resumeAt: position }
            : target;
        setPlayingIntent(true);
        currentRef.current = next;
        tuneTo(next);
        publish();
        return true;
      }
      const phase = parts.current.phase;
      if (phase === "idle" || phase === "ended") return false;
      const previous = playingIntent.current;
      setPlayingIntent(play);
      if (play) readyPausePending.current = false;
      if (!play) {
        readyResumePending.current = false;
        readyPausePending.current = true;
      }
      coordinator.current.paused(!play);
      // Loading and serialized seeks finish before the latest choice reaches the engine.
      if (
        offscreen.current ||
        isLoading(parts.current.phase) ||
        seekSession.current ||
        seekInFlight.current
      ) {
        if (play) readyResumePending.current = true;
        publish();
        return true;
      }
      if (
        previous === play &&
        ((play && phase === "playing") || (!play && phase === "paused"))
      ) {
        publish();
        return previous !== play;
      }
      if (play) {
        /*
         * A live channel holding a seek window is a DVR channel, and resume means resume:
         * retuning would land back on the live edge and throw the paused position away.
         * Only an ordinary channel with no window earns a retune.
         */
        if (target.mode === "finite" || parts.current.seekRange) {
          const restoring = decoderSuspended.current;
          if (!resumeDecoder()) {
            if (restoring) {
              const position = parts.current.position;
              const next =
                target.mode === "finite" && position !== null
                  ? { ...target, resumeAt: position }
                  : target;
              currentRef.current = next;
              tuneTo(next);
              publish();
              return true;
            }
            setPlayingIntent(previous);
            coordinator.current.paused(!previous);
            publish();
            return false;
          }
          readyResumePending.current = false;
          parts.current.phase = "playing";
          reapplyTrackChoices(true);
          refreshCapabilities();
        } else {
          tuneTo(target);
        }
      } else {
        if (!player.current.pause()) {
          setPlayingIntent(previous);
          coordinator.current.paused(!previous);
          publish();
          return false;
        }
        readyPausePending.current = false;
        parts.current.phase = "paused";
      }
      publish();
      return true;
    },
    [
      publish,
      tuneTo,
      reapplyTrackChoices,
      refreshCapabilities,
      setPlayingIntent,
      resumeDecoder,
      retry,
    ],
  );

  const togglePlaying = useCallback((): boolean => {
    return setPlaying(!!parts.current.fault || !playingIntent.current);
  }, [setPlaying]);

  /*
   * One native seek at a time. The named inner function lets a finished seek hand straight
   * on to a queued session that is ready, without the callback depending on its own
   * identity.
   */
  const commitSeek = useCallback(
    function run(session: SeekSession) {
      const target = currentRef.current;
      const engine = player.current;
      if (!target || !engine) return;
      if (offscreen.current) {
        seekSession.current ??= session;
        return;
      }
      const range = parts.current.seekRange;
      if (!range) {
        const reopened = coordinator.current.seeking(false, !playingIntent.current);
        setSeeking(false);
        if (!reopened) applyReadyIntent();
        publish();
        return;
      }
      const clamped = clampSeekTarget(session.target, range);
      session.target = clamped;
      restoreDecoder();
      seekInFlight.current = session;
      setSeeking(true);
      coordinator.current.seeking(true);
      coordinator.current.paused(!playingIntent.current);
      publish();
      const token = tuneToken.current;
      const complete = (moved: boolean) => {
        if (tuneToken.current !== token || currentRef.current !== target) return;
        if (seekInFlight.current !== session) return;
        if (offscreen.current) {
          seekCompletion.current = () => complete(moved);
          return;
        }
        seekCompletion.current = null;
        seekInFlight.current = null;
        /*
         * A newer request that arrived while the engine was moving wins. It is already the
         * viewer's latest word, so resuming this session's intent would be wrong: seeking
         * stays flagged and only its own completion restores playback.
         */
        const newer = seekSession.current;
        if (newer) {
          if (newer.ready) {
            seekSession.current = null;
            run(newer);
          }
          publish();
          return;
        }
        if (moved && target.mode === "finite") {
          openingStartSeconds.current = clamped;
          parts.current.position = clamped;
        }
        const reopened = coordinator.current.seeking(false, !playingIntent.current);
        setSeeking(false);
        if (reopened) {
          publish();
          return;
        }
        if (!moved) {
          /*
           * A Go live the engine refused falls back to a fresh tune, the same recovery
           * the old direct call used, and the retune resets the seek state itself.
           */
          if (session.goLive) {
            tuneTo(target);
            return;
          }
          hooks.current.onMessage("error.seekUnavailable");
          publish();
          return;
        }
        deferredRecovery.current = false;
        applyReadyIntent();
        if (target.mode === "live") wasAtLiveEdge.current = !!session.goLive;
        refreshClock();
        reapplyTrackChoices(true);
        refreshCapabilities();
        setQualityMetadata((state) => state.loading ? state : {
          ...state,
          renditions: engine.getQualityRenditions?.() ?? [],
        });
        publish();
      };
      void engine.seekTo(clamped).then(complete, () => complete(false));
    },
    [
      publish,
      refreshClock,
      tuneTo,
      reapplyTrackChoices,
      refreshCapabilities,
      restoreDecoder,
      applyReadyIntent,
    ],
  );

  /*
   * End the debounce now. Dismissing the controls, opening a drawer, or the settle timer
   * itself all land here: the pending session becomes ready and commits at once unless an
   * older native seek is still running, in which case its callback picks this up. With no
   * pending session there is nothing to do.
   */
  const flushSeek = useCallback(() => {
    window.clearTimeout(quickSeekTimer.current);
    setQuickSeek(null);
    quickSeekTarget.current = null;
    pendingDelta.current = 0;
    const pending = seekSession.current;
    if (!pending) return;
    pending.ready = true;
    if (!offscreen.current && !seekInFlight.current) {
      seekSession.current = null;
      commitSeek(pending);
    } else publish();
  }, [commitSeek, publish]);

  const queueSeek = useCallback(
    (seconds: number, deltaSeconds = 0, goLive = false, waitForRelease = false) => {
      const target = currentRef.current;
      if (!target) return;
      const range = parts.current.seekRange ?? finiteSeekRange(parts.current.duration);
      if (!range) return;
      // Request Play now so a later Pause survives debouncing and native loading.
      setPlayingIntent(true);
      readyResumePending.current = true;
      readyPausePending.current = false;
      const next = clampSeekTarget(seconds, range);
      let session = seekSession.current;
      if (!session) {
        session = { target: next, ready: false, goLive };
        seekSession.current = session;
      } else {
        /* The newest request always wins, including an ordinary seek superseding a
           queued Go live. */
        session.target = next;
        session.ready = false;
        session.goLive = goLive;
      }
      if (deltaSeconds) {
        pendingDelta.current += deltaSeconds;
        quickSeekTarget.current = next;
        setQuickSeek({ deltaSeconds: pendingDelta.current, targetSeconds: next });
      }
      window.clearTimeout(quickSeekTimer.current);
      if (offscreen.current) {
        coordinator.current.paused(!playingIntent.current);
        session.ready = true;
      } else if (!waitForRelease) {
        quickSeekTimer.current = window.setTimeout(flushSeek, SEEK_SETTLE_MS);
      }
      publish();
    },
    [flushSeek, publish, setPlayingIntent],
  );

  const seekBy = useCallback(
    (deltaSeconds: number, waitForRelease = false) => {
      const target = currentRef.current;
      if (!target) return;
      /*
       * Quick seeks accumulate presses for one settle period, because a held Rewind key
       * sends a stream of them and the engine only needs to hear about the last. Deck
       * seeks commit through seekTo instead, where the highlight already is. The base is
       * the newest word on position: a queued target, then the seek already running, then
       * the clock.
       */
      const range = parts.current.seekRange ?? finiteSeekRange(parts.current.duration);
      if (!range) return;
      const base =
        seekSession.current?.target ??
        seekInFlight.current?.target ??
        quickSeekTarget.current ??
        parts.current.position ??
        target.resumeAt ??
        0;
      queueSeek(base + deltaSeconds, deltaSeconds, false, waitForRelease);
    },
    [queueSeek],
  );

  const settleSeek = useCallback(() => {
    if (!seekSession.current || seekSession.current.ready) return;
    window.clearTimeout(quickSeekTimer.current);
    if (offscreen.current) {
      flushSeek();
      return;
    }
    quickSeekTimer.current = window.setTimeout(flushSeek, SEEK_SETTLE_MS);
  }, [flushSeek]);

  const seekTo = useCallback(
    (seconds: number, waitForRelease = false) => {
      pendingDelta.current = 0;
      quickSeekTarget.current = null;
      setQuickSeek(null);
      queueSeek(seconds, 0, false, waitForRelease);
    },
    [queueSeek],
  );

  const goLive = useCallback(() => {
    const target = currentRef.current;
    const engine = player.current;
    const range = parts.current.seekRange;
    if (!target || !engine || !range || target.mode !== "live") return;
    const clock = engine.getClock();
    const segment = clock.segmentSeconds ?? DEFAULT_SEGMENT_SECONDS;
    const safe = safeLiveTarget(range, segment, clock.engineLiveEdge ?? range.endSeconds);
    /*
     * Go live is a seek like any other: it queues, commits at once, and serializes
     * behind a seek already in flight rather than calling the engine in parallel. A
     * newer request still supersedes it, exactly as an ordinary seek would.
     */
    queueSeek(safe, 0, true);
    flushSeek();
  }, [queueSeek, flushSeek]);

  const selectTrack = useCallback(
    (kind: "audio" | "subtitle", engineIndex: number | null, selection?: TrackSelection) => {
      if (!currentRef.current) return false;
      const previous = chosenTracks.current[kind];
      const currentTracks = player.current?.getTracks() ?? [];
      const tracks = currentTracks.length === 0 && (seekSession.current || seekInFlight.current)
        ? knownTrackMetadata.current
        : currentTracks;
      const selected = tracks.find(
        (track) => track.kind === kind && track.engineIndex === engineIndex,
      );
      let choice: TrackSelection = selection ?? {
        identity: selected?.identity ?? null,
      };
      if (
        !choice.automatic &&
        selected &&
        selected.identity === choice.identity &&
        tracks.filter((track) => track.kind === kind && track.identity === choice.identity)
          .length > 1
      )
        choice = { ...choice, trackId: selected.id };
      if (!selected && !(kind === "subtitle" && engineIndex === null)) return false;
      // Metadata can be ready while the decoder is still preparing or seeking.
      const queued =
        !playingIntent.current ||
        offscreen.current ||
        holdingPreparation.current ||
        preparingCompatibility.current ||
        player.current?.canChangeTracks?.() === false ||
        !!seekSession.current ||
        !!seekInFlight.current;
      chosenTracks.current[kind] = choice;
      applyingTracks.current = true;
      let moved = false;
      try {
        if (queued) {
          queuedTracks.current[kind] = choice;
          moved = true;
        } else {
          moved = player.current?.selectTrack(kind, engineIndex) ?? false;
          if (moved) queuedTracks.current[kind] = null;
        }
      } finally {
        applyingTracks.current = false;
        if (!moved) chosenTracks.current[kind] = previous;
      }
      if (moved) {
        const target = currentRef.current;
        if (target) rememberPlaybackTrackChoice(target, kind, choice);
        if (kind === "subtitle" && !queued) {
          window.clearTimeout(cueTimer.current);
          setSubtitleCue("");
        }
        refreshCapabilities();
      }
      return moved;
    },
    [refreshCapabilities],
  );

  const selectQuality = useCallback((value: StreamQualityChoice | null) => {
    const target = currentRef.current;
    if (!target) return false;
    const choice = streamQualityChoiceFrom(value);
    if (value !== null && !choice) return false;
    const fallback = hooks.current.streamQuality ?? "adaptive";
    const effective = choice ?? fallback;
    const renditions = player.current?.getQualityRenditions?.() ?? [];
    if (
      typeof effective === "object" &&
      renditions.length > 0 &&
      !renditionForQuality(renditions, effective)
    )
      return false;
    const queued =
      !playingIntent.current ||
      offscreen.current ||
      holdingPreparation.current ||
      preparingCompatibility.current ||
      parts.current.phase === "failed" ||
      !!seekSession.current ||
      !!seekInFlight.current;
    const changed = !queued && (player.current?.selectQuality?.(effective, fallback) ?? false);
    if (!queued && !changed && value !== null) return false;
    if (choice === null) delete chosenTracks.current.quality;
    else chosenTracks.current.quality = choice;
    queuedQuality.current = queued;
    if (changed) {
      appliedQuality.current = effective;
      appliedQualityDefault.current = fallback;
    }
    rememberPlaybackQuality(target, choice);
    setQualityMetadata((state) => ({ ...state }));
    return true;
  }, []);

  const applyQuality = useCallback(() => {
    if (!currentRef.current) return;
    const fallback = hooks.current.streamQuality ?? "adaptive";
    const choice = chosenTracks.current.quality ?? fallback;
    if (
      sameStreamQuality(appliedQuality.current, choice) &&
      appliedQualityDefault.current === fallback
    ) {
      if (queuedQuality.current) {
        queuedQuality.current = false;
        setQualityMetadata((state) => ({ ...state }));
      }
      return;
    }
    if (
      !playingIntent.current ||
      offscreen.current ||
      holdingPreparation.current ||
      preparingCompatibility.current ||
      parts.current.phase === "failed" ||
      seekSession.current ||
      seekInFlight.current
    ) {
      if (!queuedQuality.current) {
        queuedQuality.current = true;
        setQualityMetadata((state) => ({ ...state }));
      }
      return;
    }
    if (player.current?.selectQuality?.(choice, fallback)) {
      appliedQuality.current = choice;
      appliedQualityDefault.current = fallback;
      queuedQuality.current = false;
      setQualityMetadata((state) => ({ ...state }));
    } else if (queuedQuality.current) {
      queuedQuality.current = false;
      setQualityMetadata((state) => ({ ...state, unavailable: true }));
    }
  }, []);

  const requestQualities = useCallback(() => player.current?.requestQualities?.(), []);

  useEffect(() => {
    if (snapshot.target && qualityMetadata.unavailable) {
      hooks.current.onMessage("quality.savedUnavailable");
    }
  }, [qualityMetadata.unavailable, snapshot.target]);

  const setMuted = useCallback((mute: boolean) => player.current?.setMuted(mute), []);
  const adjustVolume = useCallback((dir: 1 | -1) => player.current?.adjustVolume(dir), []);
  const getStats = useCallback(() => player.current?.getStats() ?? null, []);

  /* The engine attaches to whichever video element the active screen currently renders. */
  const attachedVideo = useRef<HTMLVideoElement | null>(null);
  useLayoutEffect(() => {
    const element = video.current;
    if (attachedVideo.current === element) return;
    if (attachedVideo.current) player.current.detach();
    if (element) player.current.attach(element);
    attachedVideo.current = element;
  });
  useEffect(
    () => () => {
      player.current.detach();
      attachedVideo.current = null;
    },
    [],
  );

  useEffect(() => {
    player.current.setFit(fit);
  }, [fit]);

  useEffect(() => {
    applyQuality();
  }, [options.streamQuality, snapshot.phase, snapshot.paused, seeking, applyQuality]);

  /*
   * The clock: finite positions are sampled once a second, live ranges every two seconds so
   * the drift between the seekable window and the live edge stays honest, and nothing is
   * polled while the page is hidden.
   */
  const targetId = snapshot.target?.id;
  const targetMode = snapshot.target?.mode;
  useEffect(() => {
    if (!targetId) return;
    const live = targetMode === "live";
    const tick = () => {
      if (offscreen.current) return;
      refreshClock();
    };
    refreshClock();
    const timer = window.setInterval(tick, live ? 2000 : 1000);
    return () => window.clearInterval(timer);
  }, [targetId, targetMode, refreshClock]);

  /* The setting is read live so toggling it mid wait takes effect on this session. */
  useEffect(() => {
    coordinator.current?.setContinuousReconnect(continuousReconnect);
  }, [continuousReconnect]);

  useEffect(() => subscribeNetworkRestored(() => coordinator.current?.networkRestored()), []);

  /* Hiding the page suspends whatever is playing; returning coordinates one restore. */
  useEffect(() => {
    const visibility = (hidden: boolean) => {
      if (hidden === offscreen.current) return;
      if (hidden) {
        offscreen.current = true;
        player.current.setTrackChangesAllowed(false);
        flushSeek();
        flushPlaybackTrackChoices();
        coordinator.current.hidden();
        const target = currentRef.current;
        if (
          target &&
          (!seenPicture.current ||
            (onTizen() && !target.clearKeys && !target.inputstream &&
              target.mode === "finite" && seekInFlight.current))
        ) {
          // A preparing decoder cannot be suspended until READY. Cancel it now so its
          // completion cannot start a first picture or a native resume seek off screen.
          openingStartSeconds.current =
            seekSession.current?.target ??
            seekInFlight.current?.target ??
            openingStartSeconds.current;
          reopenOnVisible.current = target;
          tuneToken.current += 1;
          preparingCompatibility.current = false;
          seekCompletion.current = null;
          player.current.stop();
          idleRepair();
        }
      } else {
        offscreen.current = false;
        player.current.setTrackChangesAllowed(
          playingIntent.current && !holdingPreparation.current,
        );
        const target = reopenOnVisible.current;
        reopenOnVisible.current = null;
        if (target && currentRef.current === target && !holdingPreparation.current) {
          const restored =
            target.mode === "finite"
              ? {
                  ...target,
                  resumeAt:
                    seekSession.current?.target ??
                    seekInFlight.current?.target ??
                    openingStartSeconds.current,
                }
              : target;
          currentRef.current = restored;
          coordinator.current.stop();
          tuneTo(restored);
        } else {
          coordinator.current.visible();
          const complete = seekCompletion.current;
          seekCompletion.current = null;
          complete?.();
          if (!seekInFlight.current) flushSeek();
        }
      }
    };
    const onVisibility = () => visibility(document.hidden);
    const onAndroidVisibility = (event: Event) =>
      visibility((event as CustomEvent<{ hidden: boolean }>).detail.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(ANDROID_VISIBILITY_EVENT, onAndroidVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(ANDROID_VISIBILITY_EVENT, onAndroidVisibility);
    };
  }, [flushSeek, tuneTo]);

  useEffect(
    () => () => {
      flushPlaybackTrackChoices();
      const target = currentRef.current;
      if (target) hooks.current.onStopped(target, ownedClock(true));
      /*
       * Invalidate every callback still owed by the engine: a native seek or a late
       * event resolving after teardown must not resume playback, report through a dead
       * hook, or mutate whatever replaces this session. No state may be set here, the
       * component is already gone.
       */
      tuneToken.current += 1;
      currentRef.current = null;
      seekSession.current = null;
      seekInFlight.current = null;
      seekCompletion.current = null;
      reopenOnVisible.current = null;
      quickSeekTarget.current = null;
      pendingDelta.current = 0;
      window.clearTimeout(zapTimer.current);
      cancelAnimationFrame(zapFrame.current);
      zapFrame.current = 0;
      pendingStep.current = null;
      window.clearTimeout(quickSeekTimer.current);
      window.clearTimeout(cueTimer.current);
      // Effect replay reuses this coordinator, so release the session without disposing it.
      coordinator.current.stop(false);
      player.current.stop();
      idleRepair();
    },
    [ownedClock],
  );

  const shown = preview ?? snapshot.target;

  return {
    snapshot,
    preview,
    capabilities,
    trackChoices: chosenTracks.current,
    queuedTrackChoices: queuedTracks.current,
    quality: {
      ...qualityMetadata,
      choice: chosenTracks.current.quality ?? options.streamQuality ?? "adaptive",
      remembered: chosenTracks.current.quality !== undefined,
      queued: queuedQuality.current,
    },
    quickSeek,
    subtitleCue,
    recovery,
    shown,
    start,
    stop,
    retune,
    retry,
    step,
    commitStep,
    setPlaying,
    togglePlaying,
    seekBy,
    seekTo,
    settleSeek,
    flushSeek,
    seeking,
    seekTarget: seekSession.current?.target ?? seekInFlight.current?.target ?? null,
    goLive,
    selectTrack,
    selectQuality,
    requestQualities,
    setMuted,
    adjustVolume,
    getStats,
  };
}
