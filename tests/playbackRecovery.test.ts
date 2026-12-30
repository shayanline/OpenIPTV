import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PlaybackClock, PlayerOpenRequest } from "../src/services/player";
import {
  PlaybackRecoveryCoordinator,
  type RecoveryActions,
  type RecoverySession,
  type RecoveryState,
} from "../src/services/playbackRecovery";
import type { PlaybackTarget } from "../src/types";

const target = (id = "one"): PlaybackTarget => ({
  id,
  playlistId: "p",
  mode: "live",
  kind: "live",
  name: `Channel ${id}`,
  group: "g",
  logo: "",
  url: `https://stream.invalid/${id}`,
});

const openRequest = (url: string): PlayerOpenRequest => ({
  url,
  browserRepair: false,
  bufferSeconds: 6,
  segmentSeconds: 3,
  mode: "live",
  startSeconds: 0,
});

const session = (id = "one", extra: Partial<RecoverySession> = {}): RecoverySession => ({
  key: `key-${id}`,
  target: target(id),
  originalUrl: `https://stream.invalid/${id}`,
  request: openRequest(`https://stream.invalid/${id}`),
  segmentSeconds: 3,
  compatibility: true,
  continuousReconnect: false,
  ...extra,
});

interface Harness {
  coordinator: PlaybackRecoveryCoordinator;
  calls: string[];
  upstreams: string[];
  states: RecoveryState[];
  clockPosition: () => number | null;
  diagnoseDeferred: { resolve: (r: PlayerOpenRequest | null) => void } | null;
  options: {
    warm: boolean;
    diagnoseResult: PlayerOpenRequest | null;
    holdDiagnose: boolean;
    fallbackResult: PlayerOpenRequest | null;
    streamFallbackResult: PlayerOpenRequest | null;
    restore: boolean;
  };
}

const makeHarness = (extra?: Partial<Harness["options"]>): Harness => {
  const harness: Harness = {
    coordinator: null as unknown as PlaybackRecoveryCoordinator,
    calls: [],
    upstreams: [],
    states: [],
    clockPosition: () => null,
    diagnoseDeferred: null,
    options: {
      warm: false,
      diagnoseResult: null,
      holdDiagnose: false,
      fallbackResult: null,
      streamFallbackResult: null,
      restore: true,
      ...extra,
    },
  };
  const clock = (): PlaybackClock => ({
    position: harness.clockPosition(),
    duration: null,
    seekableStart: null,
    seekableEnd: null,
    engineLiveEdge: null,
    segmentSeconds: null,
  });
  const actions: RecoveryActions = {
    clock,
    warmRecover: () => {
      harness.calls.push("warm");
      return harness.options.warm;
    },
    diagnose: (session) => {
      harness.calls.push("compatibility");
      harness.upstreams.push(session.originalUrl);
      if (harness.options.holdDiagnose) {
        return new Promise<PlayerOpenRequest | null>((resolve) => {
          harness.diagnoseDeferred = { resolve };
        });
      }
      return Promise.resolve(harness.options.diagnoseResult);
    },
    streamFallback: () => {
      if (harness.options.streamFallbackResult) harness.calls.push("stream-fallback");
      return harness.options.streamFallbackResult;
    },
    fallback: (session) => {
      harness.calls.push("http-fallback");
      harness.upstreams.push(session.originalUrl);
      return harness.options.fallbackResult;
    },
    reopen: (request) => {
      harness.calls.push(`reopen:${request.url}`);
      return request;
    },
    suspend: () => {
      harness.calls.push("suspend");
    },
    restore: () => {
      harness.calls.push("restore");
      return harness.options.restore;
    },
    emit: (state) => {
      harness.states.push({ ...state });
    },
  };
  harness.coordinator = new PlaybackRecoveryCoordinator(actions);
  return harness;
};

const flushRecovery = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const lastState = (h: Harness): RecoveryState => h.states[h.states.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("target lifetime", () => {
  test("retuning retains picture history until the target changes", () => {
    const h = makeHarness();
    h.coordinator.select(session());
    h.coordinator.playing();
    h.coordinator.select(session());
    expect(lastState(h)).toMatchObject({ hasPlayed: true, statusVisible: true });
    h.coordinator.select(session("two"));
    expect(lastState(h)).toMatchObject({ hasPlayed: false, statusVisible: false });
    h.coordinator.dispose();
  });

  test("silent owner cleanup allows effect replay without publishing during teardown", () => {
    const h = makeHarness();
    h.coordinator.select(session());
    h.coordinator.playing();
    const beforeCleanup = h.states.length;
    h.coordinator.stop(false);
    expect(h.states).toHaveLength(beforeCleanup);
    h.coordinator.select(session());
    h.coordinator.playing();
    expect(lastState(h)).toMatchObject({ stage: "idle", hasPlayed: true });
    h.coordinator.dispose();
  });

  test("compact feedback remains visible when a scheduled retry opens the engine", async () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { compatibility: false }));
    h.coordinator.playing();
    h.coordinator.fault("socket dropped", null, "engine-network");
    await flushRecovery();
    expect(lastState(h)).toMatchObject({ stage: "waiting", statusVisible: true });
    vi.advanceTimersByTime(4000);
    expect(lastState(h)).toMatchObject({
      stage: "reopen",
      statusVisible: true,
      hasPlayed: true,
    });
    expect(h.calls.some((call) => call.startsWith("reopen:"))).toBe(true);
    h.coordinator.dispose();
  });
});

describe("recovery order", () => {
  test("an alternate upstream is tried once before diagnosis and remains the retry source", async () => {
    const alternate = openRequest("https://alternate.invalid/one.m3u8");
    const h = makeHarness({ streamFallbackResult: alternate });
    h.coordinator.select(session());
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(h.calls).toEqual(["warm", "stream-fallback"]);
    vi.advanceTimersByTime(999);
    expect(h.calls.some((call) => call.startsWith("reopen:"))).toBe(false);
    vi.advanceTimersByTime(1);
    expect(h.calls).toEqual(["warm", "stream-fallback", `reopen:${alternate.url}`]);

    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(h.upstreams).toEqual([alternate.url, alternate.url]);
    expect(h.calls.filter((call) => call === "stream-fallback")).toHaveLength(1);
    expect(lastState(h).stage).toBe("waiting");
    vi.advanceTimersByTime(4000);
    expect(h.calls[h.calls.length - 1]).toBe(`reopen:${alternate.url}`);

    h.coordinator.select(session("two"));
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(h.calls.filter((call) => call === "stream-fallback")).toHaveLength(2);
    h.coordinator.dispose();
  });

  test("an alternate upstream cannot bypass a terminal provider refusal", () => {
    const h = makeHarness({
      streamFallbackResult: openRequest("https://alternate.invalid/one.m3u8"),
    });
    h.coordinator.select(session());
    h.coordinator.fault("HTTP 403", "network", "engine-network");
    expect(lastState(h).stage).toBe("terminal");
    expect(h.calls).toEqual([]);
    h.coordinator.dispose();
  });

  test("recovery runs warm, compatibility, HTTP fallback, reopen, then application delay in order", async () => {
    const h = makeHarness({ fallbackResult: openRequest("http://fallback/one") });
    h.coordinator.select(session());
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    vi.advanceTimersByTime(1000);
    expect(h.calls).toEqual([
      "warm",
      "compatibility",
      "http-fallback",
      "reopen:http://fallback/one",
    ]);
  });

  test("a repaired diagnosis is reopened instead of reaching the fallback", async () => {
    const repaired = openRequest("http://127.0.0.1:9/repaired.m3u8");
    const h = makeHarness({
      diagnoseResult: repaired,
      fallbackResult: openRequest("http://fb"),
    });
    h.coordinator.select(session());
    h.coordinator.fault("STALLED", null, "frozen-playhead");
    await flushRecovery();
    vi.advanceTimersByTime(1000);
    expect(h.calls).toEqual([
      "warm",
      "compatibility",
      "reopen:http://127.0.0.1:9/repaired.m3u8",
    ]);
  });

  test("compatibility and fallback run once per session key even after a rewrite", async () => {
    const h = makeHarness({ fallbackResult: openRequest("http://fallback/one") });
    h.coordinator.select(session());
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    // The fallback rewrite selects a new session carrying the same key, so neither
    // corrective step may run again for it.
    h.coordinator.select({ ...session(), request: openRequest("http://fallback/one") });
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    const second = h.calls.slice(4);
    expect(second).not.toContain("compatibility");
    expect(second).not.toContain("http-fallback");
    expect(lastState(h).stage).toBe("waiting");
    expect(lastState(h).retryIn).toBe(4);
  });

  test("changing target invalidates an older asynchronous diagnosis", async () => {
    const h = makeHarness({ holdDiagnose: true });
    h.coordinator.select(session("first"));
    h.coordinator.fault("STALLED", null, "frozen-playhead");
    h.coordinator.select(session("second"));
    h.diagnoseDeferred?.resolve(openRequest("http://127.0.0.1:9/repaired.m3u8"));
    await flushRecovery();
    expect(h.calls).not.toContain("reopen:http://127.0.0.1:9/repaired.m3u8");
  });

  test("a warm attempt that the engine accepts bounds itself and continues the chain", async () => {
    const h = makeHarness({ warm: true });
    h.coordinator.select(session());
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(h.calls).toEqual(["warm"]);
    expect(lastState(h).stage).toBe("warm");
    // Warm recovery gets the same twenty second bound as a reported refill.
    vi.advanceTimersByTime(20000);
    await flushRecovery();
    expect(h.calls.slice(1)).toEqual(["compatibility", "http-fallback"]);
    expect(lastState(h).stage).toBe("waiting");
  });
});

describe("timers", () => {
  test("a target that never produces a picture fails at the thirty second startup limit", () => {
    const h = makeHarness();
    h.coordinator.select(session());
    vi.advanceTimersByTime(29999);
    expect(h.calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(lastState(h).cause).toBe("startup-timeout");
  });

  test("rebuffering shorter than 1.5 seconds stays invisible", () => {
    const h = makeHarness();
    h.coordinator.select(session());
    h.coordinator.playing();
    h.coordinator.bufferingStarted();
    vi.advanceTimersByTime(1499);
    expect(lastState(h).statusVisible).toBe(false);
    vi.advanceTimersByTime(1);
    expect(lastState(h).statusVisible).toBe(true);
  });

  test.each([false, true])(
    "requested quality buffering appears immediately when already buffering is %s",
    (alreadyBuffering) => {
      const h = makeHarness();
      h.coordinator.select(session());
      h.coordinator.playing();
      if (alreadyBuffering) h.coordinator.bufferingStarted();
      h.coordinator.bufferingStarted(true);
      expect(lastState(h)).toMatchObject({ stage: "buffering", statusVisible: true });
      h.coordinator.bufferingEnded();
      vi.advanceTimersByTime(1500);
      expect(lastState(h).statusVisible).toBe(false);
    },
  );

  test("reported buffering gets the greater of twenty seconds or twice the segment duration, capped at forty five", async () => {
    const direct = makeHarness();
    direct.coordinator.select(session("one", { segmentSeconds: 3 }));
    direct.coordinator.playing();
    direct.coordinator.bufferingStarted();
    vi.advanceTimersByTime(20000);
    await flushRecovery();
    expect(direct.calls).toContain("warm");
    expect(lastState(direct).cause).toBe("reported-buffer");

    const segmented = makeHarness();
    segmented.coordinator.select(session("two", { segmentSeconds: 15 }));
    segmented.coordinator.playing();
    segmented.coordinator.bufferingStarted();
    vi.advanceTimersByTime(29999);
    expect(lastState(segmented).cause).not.toBe("reported-buffer");
    vi.advanceTimersByTime(1);
    await flushRecovery();
    expect(lastState(segmented).cause).toBe("reported-buffer");

    const capped = makeHarness();
    capped.coordinator.select(session("three", { segmentSeconds: 30 }));
    capped.coordinator.playing();
    capped.coordinator.bufferingStarted();
    vi.advanceTimersByTime(45000);
    await flushRecovery();
    expect(lastState(capped).cause).toBe("reported-buffer");
  });

  test("a frozen playhead enters recovery after twelve seconds of no movement", () => {
    let position = 10;
    const h = makeHarness();
    h.clockPosition = () => position;
    h.coordinator.select(session());
    h.coordinator.playing();
    vi.advanceTimersByTime(3000);
    position = 11;
    vi.advanceTimersByTime(3000);
    expect(h.calls).toEqual([]);
    vi.advanceTimersByTime(12000);
    expect(lastState(h).cause).toBe("frozen-playhead");
  });

  test("deliberate pause and pending seek suppress frozen detection", () => {
    const h = makeHarness();
    h.clockPosition = () => 42;
    h.coordinator.select(session());
    h.coordinator.playing();
    h.coordinator.paused(true);
    vi.advanceTimersByTime(30000);
    expect(lastState(h).cause).not.toBe("frozen-playhead");
    h.coordinator.paused(false);
    h.coordinator.seeking(true);
    vi.advanceTimersByTime(30000);
    expect(lastState(h).cause).not.toBe("frozen-playhead");
  });

  test("reported buffering suppresses frozen detection while it is allowed to refill", () => {
    const h = makeHarness();
    h.clockPosition = () => 42;
    h.coordinator.select(session());
    h.coordinator.playing();
    h.coordinator.bufferingStarted();
    vi.advanceTimersByTime(15000);
    expect(lastState(h).cause).not.toBe("frozen-playhead");
  });

  test("thirty uninterrupted seconds of playing resets the attempt count", async () => {
    const h = makeHarness();
    h.coordinator.select(session());
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    vi.advanceTimersByTime(4000);
    await flushRecovery();
    expect(h.calls).toContain("reopen:https://stream.invalid/one");
    h.coordinator.playing();
    vi.advanceTimersByTime(30000);
    expect(lastState(h).attempt).toBe(0);
  });
});

describe("retry policy", () => {
  test("default retries wait four, eight and fifteen seconds then stop", async () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { compatibility: false }));
    for (const delay of [4000, 8000, 15000]) {
      h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
      await flushRecovery();
      expect(lastState(h).stage).toBe("waiting");
      expect(lastState(h).retryIn).toBe(delay / 1000);
      vi.advanceTimersByTime(delay);
      await flushRecovery();
    }
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(lastState(h).stage).toBe("terminal");
  });

  test("continuous reconnect keeps immediate failures at one reopen per second", async () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { compatibility: false, continuousReconnect: true }));
    const delays = [1000, 1000, 1000, 1000, 1000];
    for (const delay of delays) {
      h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
      await flushRecovery();
      expect(lastState(h).stage).toBe("waiting");
      expect(lastState(h).retryIn).toBe(delay / 1000);
      vi.advanceTimersByTime(delay);
      await flushRecovery();
    }
    expect(lastState(h).stage).not.toBe("terminal");
  });

  test("continuous reconnect also keeps finite targets retrying", async () => {
    const h = makeHarness();
    const finiteSession = session("movie", {
      compatibility: false,
      continuousReconnect: true,
    });
    finiteSession.request = { ...finiteSession.request, mode: "finite" };
    finiteSession.target = { ...finiteSession.target, mode: "finite", kind: "movie" };
    h.coordinator.select(finiteSession);
    for (const delay of [1000, 1000, 1000, 1000, 1000]) {
      h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
      await flushRecovery();
      expect(lastState(h).retryIn).toBe(delay / 1000);
      vi.advanceTimersByTime(delay);
      await flushRecovery();
    }
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(lastState(h).stage).toBe("waiting");
    h.coordinator.dispose();
  });
});

describe("network restoration", () => {
  test("restoration restarts an exhausted target with a fresh bounded retry budget", async () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { compatibility: false }));
    for (const delay of [4000, 8000, 15000]) {
      h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
      await flushRecovery();
      vi.advanceTimersByTime(delay);
    }
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(lastState(h).stage).toBe("terminal");
    const before = h.calls.filter((call) => call.startsWith("reopen:")).length;

    h.coordinator.networkRestored();
    vi.advanceTimersByTime(1000);
    expect(h.calls.filter((call) => call.startsWith("reopen:"))).toHaveLength(before + 1);
    expect(lastState(h)).toMatchObject({
      stage: "reopen",
      cause: "network-restore",
      attempt: 0,
      fault: null,
    });
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(lastState(h).retryIn).toBe(4);
  });

  test.each(["pause", "seek", "hidden"] as const)(
    "restoration waits until the target leaves %s",
    (state) => {
      const h = makeHarness();
      h.coordinator.select(session("one", { compatibility: false }));
      h.coordinator.playing();
      if (state === "pause") h.coordinator.paused(true);
      else if (state === "seek") h.coordinator.seeking(true);
      else h.coordinator.hidden();
      h.coordinator.networkRestored();
      expect(h.calls.filter((call) => call.startsWith("reopen:"))).toEqual([]);

      if (state === "pause") h.coordinator.paused(false);
      else if (state === "seek") h.coordinator.seeking(false);
      else h.coordinator.visible();
      vi.advanceTimersByTime(1000);
      expect(h.calls.filter((call) => call.startsWith("reopen:"))).toEqual([
        "reopen:https://stream.invalid/one",
      ]);
    },
  );

  test("restoration fences an older compatibility diagnosis", async () => {
    const h = makeHarness({ holdDiagnose: true });
    h.coordinator.select(session());
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    h.coordinator.networkRestored();
    h.diagnoseDeferred?.resolve(openRequest("http://127.0.0.1:9/abandoned.m3u8"));
    await flushRecovery();
    vi.advanceTimersByTime(1000);
    expect(h.calls.filter((call) => call.startsWith("reopen:"))).toEqual([
      "reopen:https://stream.invalid/one",
    ]);
  });

  test("restoration does not retry a provider refusal", () => {
    const h = makeHarness();
    h.coordinator.select(session());
    h.coordinator.fault("HTTP 403", null, "engine-network");
    h.coordinator.networkRestored();
    expect(h.calls.filter((call) => call.startsWith("reopen:"))).toEqual([]);
    expect(lastState(h)).toMatchObject({ stage: "terminal", fault: "HTTP 403" });
  });

  test("stopping discards a restoration that arrived during a pause", () => {
    const h = makeHarness();
    h.coordinator.select(session());
    h.coordinator.paused(true);
    h.coordinator.networkRestored();
    h.coordinator.stop();
    h.coordinator.paused(false);
    h.coordinator.networkRestored();
    expect(h.calls.filter((call) => call.startsWith("reopen:"))).toEqual([]);
  });
});

describe("terminal faults", () => {
  test.each(["live", "finite"] as const)(
    "%s terminal faults retry automatically without entering the terminal state",
    (mode) => {
      const h = makeHarness();
      const selected = session("one", { compatibility: false, continuousReconnect: true });
      selected.request = { ...selected.request, mode };
      selected.target = { ...selected.target, mode, kind: mode === "live" ? "live" : "movie" };
      h.coordinator.select(selected);
      for (let round = 0; round < 6; round += 1) {
        h.coordinator.fault("HTTP 403", null, "engine-network");
        expect(lastState(h)).toMatchObject({ stage: "waiting", retryIn: 1, continuous: true });
        const reopens = h.calls.length;
        vi.advanceTimersByTime(999);
        expect(h.calls).toHaveLength(reopens);
        vi.advanceTimersByTime(1);
        expect(h.calls).toHaveLength(reopens + 1);
      }
      expect(h.states.some((state) => state.stage === "terminal")).toBe(false);
      h.coordinator.dispose();
    },
  );

  test("manual terminal retries share the one second connection limit", () => {
    const h = makeHarness();
    h.coordinator.select(session());
    for (let round = 0; round < 3; round += 1) {
      h.coordinator.fault("HTTP 404", null, "engine-network");
      expect(h.coordinator.retry()).toBe(true);
      expect(h.coordinator.retry()).toBe(false);
      vi.advanceTimersByTime(999);
      expect(h.calls).toHaveLength(round);
      vi.advanceTimersByTime(1);
      expect(h.calls).toHaveLength(round + 1);
    }
    h.coordinator.dispose();
  });

  test("turning continuous recovery off stops terminal retries until OK", () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { continuousReconnect: true }));
    h.coordinator.fault("HTTP 404", null, "engine-network");
    h.coordinator.setContinuousReconnect(false);
    vi.advanceTimersByTime(120000);
    expect(lastState(h).stage).toBe("terminal");
    expect(h.calls).toEqual([]);
    expect(h.coordinator.retry()).toBe(true);
    expect(h.calls).toEqual(["reopen:https://stream.invalid/one"]);
    h.coordinator.dispose();
  });

  test("HTTP 429 skips repair traffic and doubles its backoff up to five minutes", () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { continuousReconnect: true }));
    for (const delay of [30000, 60000, 120000, 240000, 300000, 300000]) {
      const reopens = h.calls.length;
      h.coordinator.fault("HTTP 429", "network", "engine-network");
      expect(lastState(h)).toMatchObject({ stage: "waiting", retryIn: delay / 1000 });
      vi.advanceTimersByTime(100);
      // Multiple callbacks for one failed open keep the same backoff deadline.
      h.coordinator.fault("HTTP 429", "network", "engine-network");
      vi.advanceTimersByTime(delay - 101);
      expect(h.calls).toHaveLength(reopens);
      vi.advanceTimersByTime(1);
      expect(h.calls).toEqual(Array(reopens + 1).fill("reopen:https://stream.invalid/one"));
    }
    h.coordinator.dispose();
  });

  test("changing selection cancels an old rate limit timer", () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { continuousReconnect: true }));
    h.coordinator.fault("HTTP 429", null, "engine-network");
    h.coordinator.select(session("two", { continuousReconnect: true }));
    h.coordinator.fault("HTTP 403", null, "engine-network");
    vi.advanceTimersByTime(1000);
    expect(h.calls).toEqual(["reopen:https://stream.invalid/two"]);
    h.coordinator.dispose();
  });

  test("returning to a terminal fault keeps manual recovery waiting for OK", () => {
    const h = makeHarness({ restore: false });
    h.coordinator.select(session());
    h.coordinator.fault("HTTP 403", null, "engine-network");
    h.coordinator.hidden();
    h.coordinator.visible();
    vi.advanceTimersByTime(120000);
    expect(lastState(h).stage).toBe("terminal");
    expect(h.calls).toEqual(["suspend", "restore"]);
    h.coordinator.dispose();
  });

  test.each([false, true])(
    "a terminal refusal fences an older diagnosis with a repaired result: %s",
    async (repaired) => {
      const h = makeHarness({ holdDiagnose: true });
      h.coordinator.select(session());
      vi.advanceTimersByTime(30_000);
      expect(lastState(h).stage).toBe("compatibility");
      const pending = h.diagnoseDeferred;
      h.coordinator.fault("HTTP 403", null, "engine-network");
      pending?.resolve(repaired ? openRequest("http://127.0.0.1:9/obsolete.m3u8") : null);
      await flushRecovery();
      vi.advanceTimersByTime(60_000);
      expect(lastState(h)).toMatchObject({ stage: "terminal", fault: "HTTP 403" });
      expect(h.calls).toEqual(["warm", "compatibility"]);
      h.coordinator.dispose();
    },
  );

  for (const code of [
    "PLAYER_ERROR_CONNECTION_FAILED (http 401)",
    "PLAYER_ERROR_CONNECTION_FAILED (http 403)",
    "PLAYER_ERROR_CONNECTION_FAILED (http 451)",
    "PLAYER_ERROR_CONNECTION_FAILED (http 404)",
    "PLAYER_ERROR_INVALID_URI",
    "PLAYER_ERROR_NOT_SUPPORTED_FILE",
    "manifestParsingError",
    "FINITE_FORMAT_UNSUPPORTED",
  ]) {
    test(`${code} stays terminal and is never retried`, async () => {
      const h = makeHarness();
      h.coordinator.select(session());
      h.coordinator.fault(code, "network", "engine-network");
      await flushRecovery();
      expect(lastState(h).stage).toBe("terminal");
      expect(lastState(h).fault).toBe(code);
      expect(h.calls).toEqual([]);
    });
  }

  test("network, timeout, server failure, stream end and frozen playhead are recovery eligible", async () => {
    for (const code of [
      "PLAYER_ERROR_CONNECTION_FAILED",
      "TIMEOUT",
      "PLAYER_ERROR_CONNECTION_FAILED (http 502)",
      "STREAM_ENDED",
      "STALLED",
    ]) {
      const h = makeHarness();
      h.coordinator.select(session("one", { compatibility: false }));
      h.coordinator.fault(code, null, "engine-network");
      await flushRecovery();
      expect(lastState(h).stage).not.toBe("terminal");
    }
  });
});

describe("hiding and restoring", () => {
  test("hiding while waiting keeps the attempt count and opens no connection", async () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { compatibility: false }));
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    expect(lastState(h).stage).toBe("waiting");
    h.coordinator.hidden();
    const callsBefore = h.calls.length;
    vi.advanceTimersByTime(60000);
    await flushRecovery();
    expect(h.calls.length).toBe(callsBefore);
    expect(h.calls).toContain("suspend");
  });

  test("a healthy engine restores once with no recovery work", () => {
    const h = makeHarness({ restore: true });
    h.coordinator.select(session());
    h.coordinator.playing();
    h.coordinator.hidden();
    h.coordinator.visible();
    expect(h.calls.filter((c) => c === "restore")).toHaveLength(1);
    expect(lastState(h).stage).toBe("idle");
  });

  test("an engine that cannot restore begins one coordinated recovery with the retained attempt", async () => {
    const h = makeHarness({ restore: false });
    h.coordinator.select(session("one", { compatibility: false }));
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    vi.advanceTimersByTime(4000);
    await flushRecovery();
    expect(lastState(h).attempt).toBe(1);
    h.coordinator.hidden();
    h.coordinator.visible();
    await flushRecovery();
    expect(lastState(h).cause).toBe("visibility-restore");
    expect(lastState(h).attempt).toBe(1);
  });

  test("fault work cannot open a connection while hidden", async () => {
    const h = makeHarness({ holdDiagnose: true });
    h.coordinator.select(session());
    h.coordinator.fault("STALLED", null, "frozen-playhead");
    h.coordinator.hidden();
    h.diagnoseDeferred?.resolve(openRequest("http://127.0.0.1:9/repaired.m3u8"));
    await flushRecovery();
    expect(h.calls).not.toContain("reopen:http://127.0.0.1:9/repaired.m3u8");
  });

  test.each([0, 4000])(
    "a diagnosis abandoned by hiding cannot reopen over restored recovery after %i ms",
    async (elapsed) => {
      const h = makeHarness({ holdDiagnose: true, restore: false });
      h.coordinator.select(session());
      h.coordinator.fault("STALLED", null, "frozen-playhead");
      const abandoned = h.diagnoseDeferred;
      expect(abandoned).not.toBeNull();
      h.coordinator.hidden();
      h.coordinator.visible();
      await flushRecovery();
      vi.advanceTimersByTime(elapsed);
      await flushRecovery();
      abandoned?.resolve(openRequest("http://127.0.0.1:9/abandoned.m3u8"));
      await flushRecovery();
      vi.advanceTimersByTime(4000 - elapsed);
      await flushRecovery();
      expect(h.calls.filter((call) => call.startsWith("reopen:"))).toEqual([
        "reopen:https://stream.invalid/one",
      ]);
    },
  );
});

describe("cancellation", () => {
  test("decoded playback cancels an older pending diagnosis", async () => {
    const h = makeHarness({ holdDiagnose: true });
    h.coordinator.select(session());
    h.coordinator.fault("STALLED", null, "frozen-playhead");
    h.coordinator.playing();
    h.diagnoseDeferred?.resolve(openRequest("http://127.0.0.1:9/obsolete.m3u8"));
    await flushRecovery();
    expect(h.calls.filter((call) => call.startsWith("reopen:"))).toEqual([]);
    expect(lastState(h).stage).toBe("idle");
  });

  test("stop clears every timer and returns to idle", async () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { compatibility: false }));
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    h.coordinator.stop();
    const callsBefore = h.calls.length;
    vi.advanceTimersByTime(120000);
    await flushRecovery();
    expect(h.calls.length).toBe(callsBefore);
    expect(lastState(h).stage).toBe("idle");
  });

  test("dispose emits nothing more and leaves no live timer", async () => {
    const h = makeHarness();
    h.coordinator.select(session("one", { compatibility: false }));
    h.coordinator.fault("NETWORK_ERROR", "network", "engine-network");
    await flushRecovery();
    h.coordinator.dispose();
    const statesBefore = h.states.length;
    vi.advanceTimersByTime(120000);
    await flushRecovery();
    expect(h.states.length).toBe(statesBefore);
  });
});

describe("moving an on-demand title from AVPlay to video", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (extra: Partial<RecoverySession> = {}) => {
    const opened: PlayerOpenRequest[] = [];
    const outcomes: boolean[] = [];
    let position: number | null = null;
    let moving = false;
    const ticker = setInterval(() => {
      if (moving) position = (position ?? 0) + 0.25;
    }, 250);
    const coordinator = new PlaybackRecoveryCoordinator({
      clock: () => ({ position }) as PlaybackClock,
      warmRecover: () => false,
      diagnose: async () => null,
      fallback: () => null,
      reopen: (request) => {
        opened.push(request);
        return request;
      },
      videoOutcome: (_session, worked) => outcomes.push(worked),
      suspend: () => {},
      restore: () => true,
      emit: () => {},
    });
    coordinator.select(session("vod", { allowVideoFallback: true, compatibility: false, ...extra }));
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const play = () => {
      coordinator.playing();
      moving = true;
    };
    const refill = async () => {
      moving = false;
      coordinator.bufferingStarted();
      await wait(1000);
      coordinator.bufferingEnded();
      moving = true;
    };
    return {
      coordinator, opened, outcomes, wait, play, refill,
      jump: (to: number) => { position = to; },
      done: () => { clearInterval(ticker); coordinator.dispose(); },
    };
  };

  test("a playing report without a moving playhead does not hold the switch back", async () => {
    const h = setup();
    h.coordinator.bufferingStarted();
    h.coordinator.playing();
    h.jump(25);
    await h.wait(5000);
    expect(h.opened.map((r) => !!r.videoFallback)).toEqual([true]);
    h.done();
  });

  test("a title that plays smoothly stays on AVPlay", async () => {
    const h = setup();
    await h.wait(3000);
    h.play();
    await h.wait(120_000);
    expect(h.opened).toEqual([]);
    h.done();
  });

  test("two refills within a minute move it, one does not", async () => {
    const h = setup();
    h.play();
    await h.wait(12_000);
    await h.refill();
    await h.wait(70_000);
    await h.refill();
    await h.wait(5000);
    expect(h.opened).toEqual([]);
    await h.refill();
    await h.wait(1000);
    expect(h.opened.map((r) => !!r.videoFallback)).toEqual([true]);
    h.coordinator.playing();
    expect(h.outcomes).toEqual([true]);
    h.done();
  });

  test("refills around a seek and time spent paused do not count", async () => {
    const h = setup();
    h.play();
    await h.wait(12_000);
    for (let i = 0; i < 3; i++) {
      h.coordinator.seeking(true);
      h.coordinator.seeking(false);
      await h.refill();
    }
    expect(h.opened).toEqual([]);
    h.done();
    const paused = setup();
    paused.coordinator.paused(true);
    await paused.wait(10_000);
    expect(paused.opened).toEqual([]);
    paused.done();
  });

  test("an unsupported file moves at once, an HTTP refusal and Live never do", async () => {
    const file = setup();
    file.coordinator.fault("PLAYER_ERROR_NOT_SUPPORTED_FILE", null, "engine-media");
    await file.wait(1000);
    expect(file.opened.map((r) => !!r.videoFallback)).toEqual([true]);
    file.done();
    const refused = setup();
    refused.coordinator.fault("PLAYER_ERROR_CONNECTION_FAILED (http 403)", null, "engine-network");
    await refused.wait(6000);
    expect(refused.opened.some((r) => r.videoFallback)).toBe(false);
    refused.done();
    const live = setup({ allowVideoFallback: false });
    await live.wait(60_000);
    expect(live.opened.some((r) => r.videoFallback)).toBe(false);
    live.done();
  });
});
