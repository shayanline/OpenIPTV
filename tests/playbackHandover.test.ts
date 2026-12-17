import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PlaybackHandover, type PreparedPlayback } from "../src/services/playbackHandover";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function candidate() {
  const ready = deferred<void>();
  const playback = {
    ready: ready.promise,
    align: vi.fn(async () => true),
    commit: vi.fn(),
    dispose: vi.fn(),
  } satisfies PreparedPlayback;
  return { ready, playback };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("the current playback continues until replacement data and timeline alignment are ready", async () => {
  const failed = vi.fn();
  const handover = new PlaybackHandover(failed);
  const next = candidate();
  const aligned = deferred<boolean>();
  next.playback.align.mockReturnValue(aligned.promise);
  expect(handover.prepare(() => next.playback)).toBe(true);
  expect(next.playback.commit).not.toHaveBeenCalled();
  next.ready.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(next.playback.align).toHaveBeenCalledOnce();
  expect(next.playback.commit).not.toHaveBeenCalled();
  aligned.resolve(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(next.playback.commit).toHaveBeenCalledOnce();
  expect(next.playback.dispose).not.toHaveBeenCalled();
  expect(handover.preparing).toBe(false);
  expect(failed).not.toHaveBeenCalled();
});

test("a superseded quality cannot replace playback when its late preparation completes", async () => {
  const handover = new PlaybackHandover(vi.fn());
  const first = candidate();
  const second = candidate();
  handover.prepare(() => first.playback);
  handover.prepare(() => second.playback);
  expect(first.playback.dispose).toHaveBeenCalledOnce();
  first.ready.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(first.playback.align).not.toHaveBeenCalled();
  expect(first.playback.commit).not.toHaveBeenCalled();
  second.ready.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(second.playback.commit).toHaveBeenCalledOnce();
});

test("tuning away during alignment releases the replacement and rejects its late completion", async () => {
  const handover = new PlaybackHandover(vi.fn());
  const next = candidate();
  const aligned = deferred<boolean>();
  next.playback.align.mockReturnValue(aligned.promise);
  handover.prepare(() => next.playback);
  next.ready.resolve();
  await vi.advanceTimersByTimeAsync(0);
  handover.cancel();
  aligned.resolve(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(next.playback.dispose).toHaveBeenCalledOnce();
  expect(next.playback.commit).not.toHaveBeenCalled();
});

test.each(["network", "deadline"] as const)(
  "a replacement %s failure keeps the existing playback and releases only the candidate",
  async (reason) => {
    const failed = vi.fn();
    const handover = new PlaybackHandover(failed);
    const next = candidate();
    handover.prepare(() => next.playback);
    if (reason === "network") next.ready.reject(new Error("Unavailable rendition"));
    await vi.advanceTimersByTimeAsync(reason === "deadline" ? 15_000 : 0);
    expect(failed).toHaveBeenCalledOnce();
    expect(next.playback.dispose).toHaveBeenCalledOnce();
    expect(next.playback.commit).not.toHaveBeenCalled();
    next.ready.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(next.playback.commit).not.toHaveBeenCalled();
  },
);

test("a replacement that cannot align its timeline never takes over the current stream", async () => {
  const failed = vi.fn();
  const handover = new PlaybackHandover(failed);
  const next = candidate();
  next.playback.align.mockResolvedValue(false);
  handover.prepare(() => next.playback);
  next.ready.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(next.playback.commit).not.toHaveBeenCalled();
  expect(next.playback.dispose).toHaveBeenCalledOnce();
  expect(handover.preparing).toBe(false);
  expect(failed).toHaveBeenCalledOnce();
});
