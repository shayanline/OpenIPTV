import { afterEach, beforeEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  playlists: [{ id: "one", sourceVersion: 1 }],
}));

vi.mock("../src/services/disk", () => ({
  read: async (key: string) => state.disk.get(key) ?? null,
  write: async (key: string, value: string) => {
    state.disk.set(key, value);
    return true;
  },
}));
vi.mock("../src/stores/settings", () => ({
  useSettings: { getState: () => ({ playlists: state.playlists }) },
}));

const owner = { id: "one", sourceVersion: 1 };
const flush = async () => {
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(501);
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  state.disk.clear();
  state.playlists = [owner];
});
afterEach(() => vi.useRealTimers());

test("empty Movie and Series observations survive a fresh application module", async () => {
  const first = await import("../src/services/emptyCategories");
  await first.loadEmptyCategories(owner);
  first.observeCategory(owner, "movie:7").commit(0);
  first.observeCategory(owner, "series:8").commit(0);
  await flush();

  vi.resetModules();
  const restarted = await import("../src/services/emptyCategories");
  await restarted.loadEmptyCategories(owner);
  expect(restarted.categoryWasEmpty(owner, "movie:7")).toBe(true);
  expect(restarted.categoryWasEmpty(owner, "series:8")).toBe(true);
  expect(restarted.categoryWasEmpty({ ...owner, sourceVersion: 2 }, "movie:7")).toBe(false);
  expect(restarted.categoryWasEmpty({ ...owner, id: "other" }, "movie:7")).toBe(false);
});

test("a successful nonempty inspection supersedes an older empty response", async () => {
  const service = await import("../src/services/emptyCategories");
  await service.loadEmptyCategories(owner);
  service.observeCategory(owner, "movie:7").commit(0);
  await flush();
  const oldStamp = Date.now();
  const older = service.observeCategory(owner, "movie:7");
  service.observeCategory(owner, "movie:7").commit(2);
  older.commit(0);
  await flush();
  expect(service.categoryWasEmpty(owner, "movie:7")).toBe(false);
  expect(service.categoryCacheIsCurrent(owner, oldStamp)).toBe(false);

  vi.resetModules();
  const restarted = await import("../src/services/emptyCategories");
  await restarted.loadEmptyCategories(owner);
  expect(restarted.categoryWasEmpty(owner, "movie:7")).toBe(false);
});

test("starting another inspection does not discard a valid result if that inspection fails", async () => {
  const service = await import("../src/services/emptyCategories");
  await service.loadEmptyCategories(owner);
  const older = service.observeCategory(owner, "movie:7");
  service.observeCategory(owner, "movie:7");
  expect(older.isCurrent()).toBe(true);
  older.commit(0);
  await flush();
  expect(service.categoryWasEmpty(owner, "movie:7")).toBe(true);
});

test("manual refresh clears persisted results and fences older requests and cache timestamps", async () => {
  const service = await import("../src/services/emptyCategories");
  await service.loadEmptyCategories(owner);
  service.observeCategory(owner, "movie:7").commit(0);
  await flush();
  const older = service.observeCategory(owner, "series:8");
  const oldStamp = Date.now();
  await service.clearEmptyCategories(owner);
  older.commit(0);
  await flush();
  expect(service.categoryWasEmpty(owner, "movie:7")).toBe(false);
  expect(service.categoryWasEmpty(owner, "series:8")).toBe(false);
  expect(service.categoryCacheIsCurrent(owner, oldStamp)).toBe(false);
  const freshStamp = service.categoryCacheTimestamp(owner);
  expect(service.categoryCacheIsCurrent(owner, freshStamp)).toBe(true);

  vi.resetModules();
  const restarted = await import("../src/services/emptyCategories");
  await restarted.loadEmptyCategories(owner);
  expect(restarted.categoryWasEmpty(owner, "movie:7")).toBe(false);
  expect(restarted.categoryCacheIsCurrent(owner, oldStamp)).toBe(false);
});

test("a removed or replaced playlist cannot receive a queued observation write", async () => {
  const service = await import("../src/services/emptyCategories");
  await service.loadEmptyCategories(owner);
  service.observeCategory(owner, "movie:7").commit(0);
  await Promise.resolve();
  state.playlists = [{ ...owner, sourceVersion: 2 }];
  await flush();
  expect(state.disk.size).toBe(0);
});
