import type { PlaybackTarget } from "../types";
import { faultPolicy } from "./errors";
import type { PlaybackClock, PlayerOpenRequest } from "./player";
import { DEFAULT_SEGMENT_SECONDS } from "./playbackRange";

/**
 * The one place that decides what happens after a stream misbehaves.
 *
 * Recovery used to live in three places at once: the player ran a startup watchdog and a
 * frozen picture sampler, the hook ran compatibility diagnosis, the HTTP fallback and the
 * retry countdown as separate effects, and each owned its own timers. A channel change had
 * to cancel work in four places and routinely missed one, which is how a repair belonging
 * to a channel nobody was watching any more could still open a connection.
 *
 * Here one token invalidates every pending step, one stage describes where recovery is,
 * and the timers are named fields rather than whatever an effect happened to leave behind.
 * The engine itself is reached only through the injected actions, so this file never
 * touches AVPlay, hls.js, the network or the DOM, and the only thing it ever says about a
 * target is a cause and an attempt number.
 */

export type RecoveryCause =
  | "startup-timeout"
  | "reported-buffer"
  | "frozen-playhead"
  | "engine-network"
  | "engine-media"
  | "stream-ended"
  | "network-restore"
  | "visibility-restore";

export type RecoveryStage =
  | "idle"
  | "buffering"
  | "warm"
  | "stream-fallback"
  | "compatibility"
  | "http-fallback"
  | "reopen"
  | "waiting"
  | "terminal";

export interface RecoverySession {
  /**
   * Identity of the original target: the target id plus a fingerprint of its original
   * address. Corrective steps are marked against this, so an HTTP fallback that rewrites
   * the address cannot earn a second compatibility diagnosis. The address itself is never
   * kept beyond the session's own request.
   */
  key: string;
  target: PlaybackTarget;
  /** The upstream address, advanced only when a provider fallback replaces it. */
  originalUrl: string;
  /** The open request an ordinary reopen uses. */
  request: PlayerOpenRequest;
  segmentSeconds: number;
  /** The platform can open this on-demand item with its video element. */
  allowVideoFallback?: boolean;
  /** This title was last playable only in the video element, so start there. */
  startWithVideo?: boolean;
  /** Whether compatibility diagnosis is enabled for this session. */
  compatibility: boolean;
  /** Whether the viewer has asked live channels to keep reconnecting. */
  continuousReconnect: boolean;
}

export interface RecoveryState {
  stage: RecoveryStage;
  cause: RecoveryCause | null;
  /** Application delayed retries already fired for the selected session. */
  attempt: number;
  /** Seconds until the next delayed retry, or zero when none is pending. */
  retryIn: number;
  /** Whether compact recovery feedback may be shown over the picture. */
  statusVisible: boolean;
  /** Whether this target has produced a picture at least once. */
  hasPlayed: boolean;
  /** Whether the session retries without a bound, so the attempt number has no total. */
  continuous: boolean;
  /** The engine code behind the current episode, for classification rather than display. */
  fault: string | null;
}

export interface RecoveryActions {
  /** The engine's current clock, sampled for frozen picture detection. */
  clock(): PlaybackClock;
  /** Let the engine fix itself without a teardown. True means an attempt was started. */
  warmRecover(kind: "network" | "media" | null): boolean;
  /** Compatibility diagnosis of the original address, or null when nothing was repaired. */
  diagnose(session: RecoverySession): Promise<PlayerOpenRequest | null>;
  /** The HTTP fallback request for the original address, or null when none applies. */
  fallback(session: RecoverySession): PlayerOpenRequest | null;
  /** An alternate provider address, tried once before diagnosis or HTTP fallback. */
  streamFallback?(session: RecoverySession): PlayerOpenRequest | null;
  /** The video element proved itself for this target, or failed to. */
  videoOutcome?(session: RecoverySession, worked: boolean): void;
  /** Open a request and return any adjusted resume position for subsequent attempts. */
  reopen(request: PlayerOpenRequest): PlayerOpenRequest;
  /** Give the engine and decoder back while the app is off screen. */
  suspend(): void;
  /** Take the engine back on return. False means a coordinated recovery is needed. */
  restore(): boolean;
  /** Publish the whole recovery state after any change. */
  emit(state: RecoveryState): void;
}

/**
 * How long a new target may sit without a picture before it counts as failed. Thirty
 * seconds, matching the limit the player used to run itself: public relays can genuinely
 * take twenty to produce a first segment.
 */
const STARTUP_LIMIT_MS = 30000;

/**
 * How long AVPlay may sit without a moving playhead before an on-demand title switches to the
 * video element. The playhead is the evidence, because AVPlay can loop on a file without
 * reporting any fault, or report playback that never advances.
 */
const VIDEO_SWITCH_MS = 5000;
const VIDEO_WATCH_MS = 500;
/** This many refills inside the window is stutter rather than one slow moment. */
const VIDEO_REFILLS = 2;
const VIDEO_REFILL_WINDOW_MS = 60000;
/** Refills right after the first picture or a seek are ordinary. */
const VIDEO_REFILL_GRACE_MS = 5000;

/**
 * Rebuffering shorter than this produces no overlay at all, since a one second refill is
 * ordinary adaptive playback and not worth telling anybody about.
 */
const STATUS_DELAY_MS = 1500;

/**
 * How long a reported buffer refill may continue before it is treated as a fault. Twenty
 * seconds for a direct stream, or twice the known segment duration where one is measured,
 * capped so a pathological manifest cannot stall recovery for ever.
 */
const BUFFER_LIMIT_MS = 20000;
const BUFFER_LIMIT_CAP_MS = 45000;

/**
 * A frozen picture is the fault neither engine reports, so it is found by sampling the
 * playhead: no advance in twelve seconds means no programme, whatever the engine claims.
 */
const STALL_TICK_MS = 3000;
const STALL_LIMIT_MS = 12000;

/**
 * Playing uninterrupted for this long proves the fault is over, so the attempt count and
 * any continuous reconnect delay return to their start.
 */
const STABLE_PLAYING_MS = 30000;

/** Application retry delays for a fault nothing else fixed: four, eight, fifteen. */
export const RETRY_DELAYS_MS = [4000, 8000, 15000];

/** Connection attempts share a minimum interval, while HTTP 429 has a longer backoff. */
const MIN_REOPEN_MS = 1000;
const RATE_LIMIT_FIRST_MS = 30000;
const RATE_LIMIT_MAX_MS = 300000;
/** The server answered and said no, which another engine would hear as well. */
const httpRefusal = (code: string | null) => /\b[45]\d\d\b/.test(code ?? "");
const rateLimited = (code: string) => /\b429\b|http\s*429\b/i.test(code);

export class PlaybackRecoveryCoordinator {
  private session: RecoverySession | null = null;
  /**
   * One number that invalidates every pending step. A diagnosis in flight for a target the
   * viewer has already left compares against it and quietly does nothing.
   */
  private token = 0;
  private stage: RecoveryStage = "idle";
  private cause: RecoveryCause | null = null;
  private attempt = 0;
  private retryIn = 0;
  private statusVisible = false;
  private faultCode: string | null = null;
  private seenPicture = false;
  private hasPlayed = false;
  private offscreen = false;
  private disposed = false;
  private seekingActive = false;
  private pausedActive = false;
  private networkRestorePending = false;
  private lastOpenAt = 0;
  private rateLimitUntil = 0;
  private rateLimitAttempt = 0;
  private rateLimitedOpenAt = Number.NEGATIVE_INFINITY;
  /** Whether this episode has already offered the engine a warm fix. */
  private warmTried = false;
  /** The request the next reopen uses, rewritten by diagnosis or fallback. */
  private currentRequest: PlayerOpenRequest | null = null;
  private usingRepair = false;
  private diagnosisToken: number | null = null;
  /** Corrective steps already spent, keyed by the original target identity. */
  private compatibilityTried = new Set<string>();
  private fallbackTried = new Set<string>();
  private streamFallbackTried = false;
  private videoFallbackTried = false;
  private videoProven = false;
  private nativeProven = false;
  private videoWatch: number | undefined;
  private refills: number[] = [];
  private refillGraceUntil = 0;

  private startupTimer: number | undefined;
  private statusTimer: number | undefined;
  private bufferTimer: number | undefined;
  private retryTimer: number | undefined;
  private retryTick: number | undefined;
  private stallTimer: number | undefined;
  private stableTimer: number | undefined;
  private lastPosition = -1;
  private stalledFor = 0;

  constructor(private readonly actions: RecoveryActions) {}

  private emit() {
    this.actions.emit({
      stage: this.stage,
      cause: this.cause,
      attempt: this.attempt,
      retryIn: this.retryIn,
      statusVisible: this.statusVisible,
      hasPlayed: this.hasPlayed,
      continuous: this.session?.continuousReconnect === true,
      fault: this.faultCode,
    });
  }

  private clearDetection() {
    window.clearTimeout(this.startupTimer);
    window.clearTimeout(this.statusTimer);
    window.clearTimeout(this.bufferTimer);
    window.clearInterval(this.stallTimer);
    window.clearTimeout(this.stableTimer);
    this.startupTimer = undefined;
    this.statusTimer = undefined;
    this.bufferTimer = undefined;
    this.stallTimer = undefined;
    this.stableTimer = undefined;
  }

  private clearRetry() {
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.retryTick);
    this.retryTimer = undefined;
    this.retryTick = undefined;
  }

  private stopVideoWatch() {
    window.clearInterval(this.videoWatch);
    this.videoWatch = undefined;
  }

  /** Whether AVPlay owns an on-demand title that may still move to the video element. */
  private canSwitchToVideo(): boolean {
    return (
      !!this.session?.allowVideoFallback &&
      !this.videoFallbackTried &&
      !this.currentRequest?.videoFallback &&
      !this.offscreen &&
      !this.disposed
    );
  }

  /**
   * Watch the playhead from the moment AVPlay opens. Kept apart from clearAll because it has to
   * outlive the recovery steps in between, and pauses, seeks and server backoff do not count.
   */
  private armVideoWatch() {
    this.stopVideoWatch();
    this.nativeProven = false;
    this.refills = [];
    if (!this.canSwitchToVideo()) return;
    let waited = 0;
    let moves = 0;
    let last: number | null = null;
    this.videoWatch = window.setInterval(() => {
      if (!this.canSwitchToVideo()) {
        if (!this.offscreen) this.stopVideoWatch();
        return;
      }
      if (this.pausedActive || this.seekingActive || Date.now() < this.rateLimitUntil) return;
      const now = this.actions.clock().position;
      // A resume point arrives as one jump, so only small steps count as playback.
      if (now !== null && last !== null && now > last && now - last < 3) moves += 1;
      if (now !== null) last = now;
      if (moves >= 2) {
        this.nativeProven = true;
        this.refillGraceUntil = Date.now() + VIDEO_REFILL_GRACE_MS;
        this.stopVideoWatch();
        return;
      }
      waited += VIDEO_WATCH_MS;
      if (waited >= VIDEO_SWITCH_MS) this.switchToVideo("startup-timeout");
    }, VIDEO_WATCH_MS);
  }

  private switchToVideo(cause: RecoveryCause) {
    const session = this.session;
    if (!session) return;
    this.token += 1;
    this.clearAll();
    this.stopVideoWatch();
    this.videoFallbackTried = true;
    this.cause = cause;
    this.faultCode = null;
    this.retryIn = 0;
    this.currentRequest = { ...session.request, videoFallback: true };
    this.stage = "reopen";
    this.statusVisible = true;
    this.emit();
    this.reopen(this.currentRequest);
  }

  /** Count one refill, and move a title that keeps stopping. */
  private refillStutters(): boolean {
    const now = Date.now();
    if (!this.nativeProven || this.seekingActive || this.pausedActive) return false;
    if (now < this.refillGraceUntil || !this.canSwitchToVideo()) return false;
    this.refills = this.refills.filter((at) => now - at < VIDEO_REFILL_WINDOW_MS);
    this.refills.push(now);
    return this.refills.length >= VIDEO_REFILLS;
  }

  private clearAll() {
    this.clearDetection();
    this.clearRetry();
  }

  private bufferLimitMs(): number {
    const segment = this.session?.segmentSeconds || DEFAULT_SEGMENT_SECONDS;
    return Math.min(BUFFER_LIMIT_CAP_MS, Math.max(BUFFER_LIMIT_MS, segment * 2000));
  }

  /** The buffer limit doubles as the bound on a warm attempt that never answers. */
  private armBufferLimit() {
    window.clearTimeout(this.bufferTimer);
    this.bufferTimer = window.setTimeout(() => {
      if (this.stage === "warm") {
        void this.continueRecovery();
        return;
      }
      this.cause = "reported-buffer";
      this.runRecovery(null);
    }, this.bufferLimitMs());
  }

  private armStatusDelay() {
    window.clearTimeout(this.statusTimer);
    this.statusTimer = window.setTimeout(() => {
      this.statusVisible = true;
      this.emit();
    }, STATUS_DELAY_MS);
  }

  private armStartup() {
    window.clearTimeout(this.startupTimer);
    this.startupTimer = window.setTimeout(() => {
      this.faultCode = "TIMEOUT";
      this.cause = "startup-timeout";
      this.runRecovery(null);
    }, STARTUP_LIMIT_MS);
  }

  /**
   * Watch the playhead while a picture claims to be playing.
   *
   * Deliberate pause, a pending seek, reported buffering and being off screen are all
   * legitimate stillness, so none of them count. Everything else gets twelve seconds.
   */
  private armStallSampling() {
    window.clearInterval(this.stallTimer);
    this.lastPosition = -1;
    this.stalledFor = 0;
    this.stallTimer = window.setInterval(() => {
      if (
        this.stage !== "idle" ||
        this.offscreen ||
        this.seekingActive ||
        this.pausedActive ||
        !this.session
      )
        return;
      const now = this.actions.clock().position;
      if (now === null) return;
      if (now > this.lastPosition + 0.1) {
        this.lastPosition = now;
        this.stalledFor = 0;
        return;
      }
      if (this.lastPosition < 0) {
        this.lastPosition = now;
        return;
      }
      this.stalledFor += STALL_TICK_MS;
      if (this.stalledFor < STALL_LIMIT_MS) return;
      if (this.canSwitchToVideo()) {
        this.switchToVideo("frozen-playhead");
        return;
      }
      this.faultCode = "STALLED";
      this.cause = "frozen-playhead";
      this.runRecovery(null);
    }, STALL_TICK_MS);
  }

  private armStableReset() {
    window.clearTimeout(this.stableTimer);
    this.stableTimer = window.setTimeout(() => {
      this.attempt = 0;
      this.rateLimitAttempt = 0;
      this.rateLimitUntil = 0;
      this.rateLimitedOpenAt = Number.NEGATIVE_INFINITY;
      this.emit();
    }, STABLE_PLAYING_MS);
  }

  /**
   * Run the corrective chain once per fault: warm recovery, one compatibility diagnosis,
   * one HTTP fallback, a reopen, then application delays. Everything after warm runs inside
   * continueRecovery so a warm attempt that fails mid flight lands in the same place.
   */
  private runRecovery(kind: "network" | "media" | null) {
    this.clearDetection();
    if (!this.session || this.offscreen || this.disposed) return;
    if (!this.warmTried) {
      this.warmTried = true;
      if (this.actions.warmRecover(kind)) {
        this.stage = "warm";
        this.statusVisible = true;
        this.emit();
        this.armBufferLimit();
        return;
      }
    }
    void this.continueRecovery();
  }

  private async continueRecovery() {
    const session = this.session;
    const token = this.token;
    if (!session || this.offscreen || this.disposed) return;

    const policy = faultPolicy(this.faultCode ?? "");
    if (policy.httpFallback && !this.streamFallbackTried) {
      this.streamFallbackTried = true;
      const request = this.actions.streamFallback?.(session);
      if (request) {
        // Keep the target identity, but repair and retry the newly selected upstream.
        this.session = { ...session, originalUrl: request.url, request };
        this.currentRequest = request;
        this.usingRepair = false;
        this.stage = "stream-fallback";
        this.statusVisible = true;
        this.emit();
        this.reopen(request);
        return;
      }
    }
    // Keep provider failover first, and never switch engines over an HTTP refusal.
    if (this.canSwitchToVideo() && !this.hasPlayed && !httpRefusal(this.faultCode)) {
      this.switchToVideo(this.cause ?? "engine-media");
      return;
    }
    if (
      session.compatibility &&
      policy.compatibility &&
      !this.compatibilityTried.has(session.key)
    ) {
      this.compatibilityTried.add(session.key);
      this.stage = "compatibility";
      this.statusVisible = true;
      this.emit();
      let diagnosed: PlayerOpenRequest | null;
      this.diagnosisToken = token;
      try {
        diagnosed = await this.actions.diagnose(session);
      } finally {
        if (this.diagnosisToken === token) this.diagnosisToken = null;
      }
      // A stale diagnosis belongs to a target nobody is watching. Opening it would be a
      // provider connection for the abandoned channel, so it goes nowhere.
      if (token !== this.token || !this.session || this.offscreen || this.disposed) return;
      if (diagnosed) {
        this.currentRequest = diagnosed;
        this.usingRepair = true;
        this.stage = "reopen";
        this.emit();
        this.reopen(diagnosed);
        return;
      }
    }

    if (policy.httpFallback && !this.fallbackTried.has(session.key)) {
      this.fallbackTried.add(session.key);
      const request = this.actions.fallback(session);
      if (request) {
        this.stage = "http-fallback";
        this.statusVisible = true;
        this.emit();
        this.currentRequest = request;
        this.usingRepair = false;
        this.stage = "reopen";
        this.emit();
        this.reopen(request);
        return;
      }
    }

    this.scheduleRetry(session);
  }

  private reopen(request: PlayerOpenRequest) {
    if (!this.session || this.offscreen || this.disposed) return;
    const delay = Math.max(
      0,
      this.lastOpenAt + MIN_REOPEN_MS - Date.now(),
      this.rateLimitUntil - Date.now(),
    );
    if (delay > 0) {
      this.waitToReopen(delay, request, false);
      return;
    }
    this.lastOpenAt = Date.now();
    this.seenPicture = false;
    const token = this.token;
    const opened = this.actions.reopen(request);
    if (token !== this.token || !this.session) return;
    this.currentRequest = opened;
    this.session.segmentSeconds = opened.segmentSeconds;
    this.session.request = {
      ...this.session.request,
      startSeconds: opened.startSeconds,
      bufferSeconds: opened.bufferSeconds,
      segmentSeconds: opened.segmentSeconds,
    };
    if (this.videoWatch === undefined) this.armVideoWatch();
    this.armStartup();
    if (!this.hasPlayed && !this.statusVisible) this.armStatusDelay();
  }

  /**
   * Bounded recovery keeps its three delays. Continuous recovery retries at most once
   * per second, while a reported HTTP 429 retains its longer backoff deadline.
   */
  private scheduleRetry(session: RecoverySession) {
    // If video never started, spend the ordinary retry budget on the original engine.
    if (this.currentRequest?.videoFallback && !this.videoProven) {
      this.currentRequest = session.request;
      this.actions.videoOutcome?.(session, false);
    }
    const continuous = session.continuousReconnect;
    if (!continuous && this.attempt >= RETRY_DELAYS_MS.length) {
      this.stage = "terminal";
      this.statusVisible = true;
      this.emit();
      return;
    }
    const delay = Math.max(
      continuous ? 0 : RETRY_DELAYS_MS[this.attempt],
      this.lastOpenAt + MIN_REOPEN_MS - Date.now(),
      this.rateLimitUntil - Date.now(),
    );
    this.waitToReopen(delay, this.currentRequest ?? session.request, true);
  }

  private waitToReopen(delay: number, request: PlayerOpenRequest, countAttempt: boolean) {
    const token = this.token;
    this.stage = "waiting";
    this.statusVisible = true;
    const due = Date.now() + delay;
    this.retryIn = Math.ceil(delay / 1000);
    this.emit();

    this.clearRetry();
    this.retryTick = window.setInterval(() => {
      if (token !== this.token) return;
      const next = Math.max(0, Math.ceil((due - Date.now()) / 1000));
      if (next === this.retryIn) return;
      this.retryIn = next;
      this.emit();
    }, 500);
    this.retryTimer = window.setTimeout(() => {
      if (token !== this.token) return;
      this.clearRetry();
      if (!this.session || this.offscreen || this.disposed) return;
      if (countAttempt) this.attempt += 1;
      this.retryIn = 0;
      this.stage = "reopen";
      this.statusVisible = this.hasPlayed;
      this.emit();
      this.reopen(request);
    }, delay);
  }

  /** Select a target or retune it, abandoning the previous attempt. */
  select(session: RecoverySession): void {
    const hasPlayed = this.session?.key === session.key && this.hasPlayed;
    this.clearAll();
    this.token += 1;
    this.session = session;
    this.stage = "buffering";
    this.cause = null;
    this.faultCode = null;
    this.attempt = 0;
    this.retryIn = 0;
    this.statusVisible = hasPlayed;
    this.seenPicture = false;
    this.hasPlayed = hasPlayed;
    this.warmTried = false;
    this.seekingActive = false;
    this.pausedActive = false;
    this.networkRestorePending = false;
    this.lastOpenAt = Date.now();
    this.rateLimitUntil = 0;
    this.rateLimitAttempt = 0;
    this.rateLimitedOpenAt = Number.NEGATIVE_INFINITY;
    this.currentRequest = session.request;
    this.usingRepair =
      session.request.browserRepair || session.request.url !== session.originalUrl;
    this.streamFallbackTried = false;
    this.videoProven = false;
    this.videoFallbackTried = !!(session.allowVideoFallback && session.startWithVideo);
    if (this.videoFallbackTried) {
      this.currentRequest = { ...session.request, videoFallback: true };
    }
    this.armVideoWatch();
    this.armStartup();
    if (!hasPlayed) this.armStatusDelay();
    this.emit();
  }

  /** Return true when opting out requires a new upstream request rather than a restore. */
  setCompatibility(enabled: boolean): boolean {
    const session = this.session;
    if (!session || session.request.mode !== "live") return false;
    session.compatibility = enabled;
    if (enabled) return false;
    const diagnosing = this.diagnosisToken === this.token;
    this.token += 1;
    if (!this.usingRepair && !diagnosing && this.stage !== "compatibility") return false;
    this.clearAll();
    return true;
  }

  /**
   * The viewer's continuous reconnect choice, re read when the setting changes or a new
   * failure begins. Turning it off ends a wait that only exists because of it; turning it
   * on is picked up the next time a retry is scheduled.
   */
  setContinuousReconnect(continuous: boolean): void {
    const session = this.session;
    if (!session) return;
    session.continuousReconnect = continuous;
    if (continuous && this.stage === "terminal") {
      this.scheduleRetry(session);
    } else if (!continuous && this.stage === "waiting") {
      this.clearRetry();
      if (
        this.attempt >= RETRY_DELAYS_MS.length ||
        (this.faultCode !== null && faultPolicy(this.faultCode).terminal)
      ) {
        this.retryIn = 0;
        this.stage = "terminal";
        this.emit();
      } else {
        /*
         * Reprice the pending wait against the bounded policy without bypassing a
         * server backoff deadline.
         */
        this.scheduleRetry(session);
      }
    }
  }

  /** The engine says it is filling its buffer, which is only news after a picture. */
  bufferingStarted(immediate = false): void {
    if (!this.session || this.offscreen || this.disposed || this.stage === "terminal") return;
    if (immediate) {
      window.clearTimeout(this.statusTimer);
      this.statusTimer = undefined;
      this.statusVisible = true;
    }
    if (this.stage === "buffering") {
      if (immediate) this.emit();
      return;
    }
    if (!immediate && this.stage === "idle" && this.refillStutters()) {
      this.switchToVideo("reported-buffer");
      return;
    }
    this.stage = "buffering";
    if (!immediate) this.armStatusDelay();
    // Before the first picture the startup limit still governs. The rebuffer limit exists
    // for a picture that was there and stopped refilling.
    if (this.seenPicture) this.armBufferLimit();
    this.emit();
  }

  bufferingProgress(_percent?: number): void {
    if (!this.session || this.disposed) return;
    this.emit();
  }

  bufferingEnded(): void {
    if (this.stage !== "buffering" || !this.seenPicture) return;
    window.clearTimeout(this.bufferTimer);
    window.clearTimeout(this.statusTimer);
    this.bufferTimer = undefined;
    this.statusTimer = undefined;
    this.stage = "idle";
    this.statusVisible = false;
    this.emit();
    // Thirty uninterrupted seconds still proves the fault is over, so the reset clock
    // starts again from this refill rather than measuring across it.
    this.armStableReset();
  }

  /**
   * Terminal codes wait for OK unless continuous reconnect owns recovery. A rate limit
   * skips corrective requests and backs off before touching the upstream again.
   */
  fault(code: string, warmKind: "network" | "media" | null, cause: RecoveryCause): void {
    if (!this.session || this.disposed) return;
    this.token += 1;
    this.clearAll();
    this.faultCode = code;
    this.cause = cause;
    // A refusal or a break in a running picture belongs to ordinary recovery. The reopen it
    // leads to starts a fresh watch.
    if (httpRefusal(code) || this.hasPlayed) this.stopVideoWatch();
    if (rateLimited(code)) {
      if (this.rateLimitedOpenAt !== this.lastOpenAt) {
        this.rateLimitedOpenAt = this.lastOpenAt;
        this.rateLimitAttempt = Math.min(5, this.rateLimitAttempt + 1);
        this.rateLimitUntil = Date.now() + Math.min(
          RATE_LIMIT_MAX_MS,
          RATE_LIMIT_FIRST_MS * 2 ** (this.rateLimitAttempt - 1),
        );
      }
      this.scheduleRetry(this.session);
      return;
    }
    // AVPlay naming a format it cannot open says nothing about the other engine.
    if (
      faultPolicy(code).terminal &&
      this.canSwitchToVideo() &&
      !this.hasPlayed &&
      !httpRefusal(code)
    ) {
      this.switchToVideo(cause);
      return;
    }
    if (faultPolicy(code).terminal) {
      this.stopVideoWatch();
      this.networkRestorePending = false;
      if (this.session.continuousReconnect) {
        this.scheduleRetry(this.session);
        return;
      }
      this.stage = "terminal";
      this.statusVisible = true;
      this.emit();
      return;
    }
    this.runRecovery(warmKind);
  }

  /** A restored gateway starts a fresh bounded attempt, including after retry exhaustion. */
  networkRestored(): boolean {
    const session = this.session;
    if (
      !session ||
      this.disposed ||
      (this.faultCode !== null &&
        faultPolicy(this.faultCode).terminal &&
        !session.continuousReconnect)
    ) {
      this.networkRestorePending = false;
      return false;
    }
    this.networkRestorePending = true;
    if (this.offscreen || this.pausedActive || this.seekingActive) return false;
    return this.reopenNow("network-restore");
  }

  /** Retry the selected failure once without changing the viewer's recovery setting. */
  retry(): boolean {
    if (
      !this.session ||
      this.stage !== "terminal" ||
      this.offscreen ||
      this.disposed
    ) {
      return false;
    }
    this.pausedActive = false;
    this.seekingActive = false;
    return this.reopenNow(this.cause);
  }

  private reopenNow(cause: RecoveryCause | null): boolean {
    const session = this.session;
    if (!session) return false;
    this.networkRestorePending = false;
    this.token += 1;
    this.clearAll();
    this.attempt = 0;
    this.retryIn = 0;
    this.faultCode = null;
    this.cause = cause;
    this.stage = "reopen";
    this.statusVisible = this.hasPlayed;
    this.seenPicture = false;
    this.warmTried = false;
    this.emit();
    this.reopen(this.currentRequest ?? session.request);
    return true;
  }

  /** Decoded picture evidence: connecting becomes playing, and detection starts. */
  playing(): void {
    if (!this.session || this.disposed) return;
    this.token += 1;
    this.clearDetection();
    this.clearRetry();
    this.stage = "idle";
    this.cause = null;
    this.faultCode = null;
    this.retryIn = 0;
    this.statusVisible = false;
    this.seenPicture = true;
    this.hasPlayed = true;
    if (this.currentRequest?.videoFallback && !this.videoProven) {
      this.videoProven = true;
      this.actions.videoOutcome?.(this.session, true);
    }
    this.warmTried = false;
    this.networkRestorePending = false;
    this.emit();
    this.armStallSampling();
    this.armStableReset();
  }

  /** Return whether completing a seek reopened the decoder after a network restoration. */
  seeking(active: boolean, paused = this.pausedActive): boolean {
    this.seekingActive = active;
    this.refillGraceUntil = Date.now() + VIDEO_REFILL_GRACE_MS;
    if (active || !this.networkRestorePending) return false;
    this.pausedActive = paused;
    return this.networkRestored();
  }

  /** A deliberate pause is legitimate stillness and suspends frozen detection. */
  paused(active: boolean): void {
    this.pausedActive = active;
    if (!active && this.networkRestorePending) this.networkRestored();
  }

  /**
   * Off screen: every timer clears and the engine suspends, but the attempt count stays.
   * Nothing below may open a provider connection until visible() says so.
   */
  hidden(): void {
    if (this.offscreen || this.disposed) return;
    this.offscreen = true;
    this.token += 1;
    this.clearAll();
    this.actions.suspend();
    this.retryIn = 0;
    this.statusVisible = false;
    this.emit();
  }

  /**
   * Back on screen: restore the suspended engine, or begin one coordinated recovery from
   * the retained attempt state when the engine cannot simply resume.
   */
  visible(): void {
    if (!this.offscreen) return;
    this.offscreen = false;
    if (!this.session) {
      this.emit();
      return;
    }
    const restored = this.actions.restore();
    if (this.networkRestorePending && this.networkRestored()) return;
    if (this.stage === "terminal") {
      this.emit();
      return;
    }
    if (this.faultCode && (rateLimited(this.faultCode) || faultPolicy(this.faultCode).terminal)) {
      this.scheduleRetry(this.session);
      return;
    }
    if (restored) {
      if (!this.seenPicture) {
        this.stage = "buffering";
        this.statusVisible = false;
        this.emit();
        this.armStartup();
        this.armStatusDelay();
      } else {
        this.stage = "idle";
        this.statusVisible = false;
        this.emit();
        this.armStallSampling();
        this.armStableReset();
      }
      return;
    }
    this.cause = "visibility-restore";
    this.warmTried = false;
    this.runRecovery(null);
  }

  /** Release the target, optionally without notifying an owner during cleanup. */
  stop(notify = true): void {
    this.clearAll();
    this.stopVideoWatch();
    this.token += 1;
    this.session = null;
    this.stage = "idle";
    this.cause = null;
    this.faultCode = null;
    this.attempt = 0;
    this.retryIn = 0;
    this.statusVisible = false;
    this.seenPicture = false;
    this.hasPlayed = false;
    this.offscreen = false;
    this.seekingActive = false;
    this.pausedActive = false;
    this.networkRestorePending = false;
    this.rateLimitUntil = 0;
    this.rateLimitAttempt = 0;
    this.rateLimitedOpenAt = Number.NEGATIVE_INFINITY;
    this.currentRequest = null;
    this.usingRepair = false;
    this.diagnosisToken = null;
    if (notify) this.emit();
  }

  /** The coordinator is finished: no further emission, and every timer is dead. */
  dispose(): void {
    this.clearAll();
    this.stopVideoWatch();
    this.token += 1;
    this.session = null;
    this.disposed = true;
  }
}
