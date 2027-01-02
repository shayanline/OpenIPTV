// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const URL_ = "http://provider.test/series/a/b/5.mp4";

class FakeWorker {
  static last: FakeWorker;
  static start: unknown;
  static path: string | null | undefined;
  sent: { type: string; id?: number; url?: string }[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(message: FakeWorker["sent"][number]) {
    this.sent.push(message);
    const { start, path } = FakeWorker;
    if (message.type === "start") queueMicrotask(() => this.emit(start));
    if (message.type === "open" && path !== undefined)
      queueMicrotask(() => this.emit({ type: "opened", id: message.id, path }));
  }
  terminate() {}
  emit(data: unknown) {
    this.onmessage?.({ data });
  }
}

const load = async () => {
  vi.resetModules();
  return import("../src/services/streamBooster");
};
const still = () => 0;

beforeEach(() => {
  vi.useFakeTimers();
  FakeWorker.start = { type: "listening", port: 31000 };
  FakeWorker.path = "/1.mp4";
  vi.stubGlobal("Worker", FakeWorker);
  (window as { webapis?: unknown }).webapis = { avplay: {} };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as { webapis?: unknown }).webapis;
});

describe("stream booster", () => {
  test("leaves playlists and other platforms alone", async () => {
    const { canBoost } = await load();
    expect(canBoost(URL_)).toBe(true);
    expect(canBoost("http://provider.test/live/1.m3u8")).toBe(false);
    delete (window as { webapis?: unknown }).webapis;
    expect(canBoost(URL_)).toBe(false);
  });

  test("answers with the worker's loopback address", async () => {
    const { openBoost } = await load();
    expect(await openBoost(URL_, still)).toBe("http://127.0.0.1:31000/1.mp4");
  });

  test("uses the original address when the television or the provider cannot do it", async () => {
    FakeWorker.path = null;
    const refused = await load();
    expect(await refused.openBoost(URL_, still)).toBeNull();
    expect(FakeWorker.last.sent.at(-1)).toEqual({ type: "close" });

    FakeWorker.start = { type: "error", reason: "no socket bindings" };
    const unbound = await load();
    expect(await unbound.openBoost(URL_, still)).toBeNull();
    expect(unbound.canBoost(URL_)).toBe(false);
  });

  test("does not wait for a worker that never answers, or one that fails meanwhile", async () => {
    FakeWorker.path = undefined;
    const { openBoost } = await load();
    const silent = openBoost(URL_, still);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await silent).toBeNull();
    const broken = openBoost(URL_, still);
    await vi.advanceTimersByTimeAsync(1);
    FakeWorker.last.emit({ type: "error", reason: "gone" });
    expect(await broken).toBeNull();
  });

  test("lets go of an opening that playback has already moved past", async () => {
    FakeWorker.path = undefined;
    const { openBoost, closeBoost } = await load();
    const abandoned = openBoost(URL_, still);
    await vi.advanceTimersByTimeAsync(1);
    closeBoost();
    expect(await abandoned).toBeNull();
    expect(FakeWorker.last.sent.at(-1)).toEqual({ type: "close" });
  });

  test("goes back to the original address after two openings that never played", async () => {
    const { openBoost } = await load();
    // A seek that lands at the end of the film is not playing, whatever the playhead says.
    let at = 85;
    expect(await openBoost(URL_, () => at)).not.toBeNull();
    at = 2535;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await openBoost(URL_, still)).not.toBeNull();
    expect(await openBoost(URL_, still)).toBeNull();
  });

  test("keeps trusting an address that plays", async () => {
    const { openBoost } = await load();
    for (let i = 0; i < 4; i += 1) {
      let at = 0;
      const clock = () => {
        at += 1;
        return at;
      };
      expect(await openBoost(URL_, clock)).not.toBeNull();
      await vi.advanceTimersByTimeAsync(7000);
    }
  });
});
