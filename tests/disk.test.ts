import { test } from "vitest";
import assert from "node:assert/strict";
import {
  BUDGET_BYTES,
  CACHE_BUDGET_BYTES,
  entries,
  evictionPlan,
  forget,
  forgetAll,
  read,
  usage,
  usageByClass,
  write,
} from "../src/services/disk";

/**
 * What the cache throws away, and what it does when it has nowhere to keep anything.
 *
 * The arithmetic is tested rather than the database, on the same reasoning as windowOf in
 * useWindowed: it is a pure function over a list, a mistake in it is silent, and the symptom
 * of getting it wrong is a cache that quietly evicts the entry it was about to read. The
 * IndexedDB plumbing is exercised by `npm run tv:engines`, which loads the built application
 * in a real Chromium 69 and fails on any exception, so it is checked on the engine that would
 * actually have trouble with it rather than against a fake.
 */

const at = (
  key: string,
  bytes: number,
  when: number,
  cacheClass: "catalogue" | "guide" | "poster" | "logo" = "catalogue",
) => ({ key, class: cacheClass, bytes, at: when });
const MB = 1024 * 1024;

test("nothing is evicted while there is room", () => {
  const plan = evictionPlan(
    [at("a", 100, 1), at("b", 100, 2)],
    { key: "c", class: "catalogue", bytes: 100 },
    1000,
  );
  assert.deepEqual(plan, { evict: [], refused: false });
});

test("the least recently used goes first, and only as many as it takes", () => {
  const plan = evictionPlan(
    [at("oldest", 300, 1), at("middle", 300, 2), at("newest", 300, 3)],
    { key: "incoming", class: "catalogue", bytes: 300 },
    1000,
  );
  // 900 held plus 300 arriving is 1200 against 1000, so one has to go and exactly one does.
  // Evicting until it merely fits, rather than down to some comfortable level, is what stops
  // a cache emptying itself a step at a time.
  assert.deepEqual(plan, { evict: ["oldest"], refused: false });
});

test("several go when one is not enough, and no more than several", () => {
  // 400 held, 800 arriving, 1000 allowed. Dropping the oldest leaves 1050 and is not enough;
  // dropping the next leaves 900 and is. The third is untouched, which is the assertion worth
  // having: it walks in order and stops, rather than clearing the cache to be sure.
  const plan = evictionPlan(
    [at("oldest", 150, 1), at("middle", 150, 2), at("newest", 100, 3)],
    { key: "big", class: "catalogue", bytes: 800 },
    1000,
  );
  assert.deepEqual(plan.evict, ["oldest", "middle"]);
  assert.equal(plan.refused, false);
});

test("replacing an entry does not have to evict the copy it replaces", () => {
  // A playlist refresh writes a new version of something already held. Counting the old copy
  // against the budget alongside the new one would evict every logo on every refresh, to make
  // room for a thing whose space was about to be freed anyway.
  const plan = evictionPlan(
    [at("playlist", 900, 1), at("logo", 50, 2)],
    { key: "playlist", class: "catalogue", bytes: 950 },
    1000,
  );
  assert.deepEqual(plan, { evict: [], refused: false });
});

test("something larger than the whole budget is refused rather than cached", () => {
  const plan = evictionPlan(
    [at("a", 100, 1)],
    { key: "enormous", class: "catalogue", bytes: 2000 },
    1000,
  );
  // Not "evict everything and then fail": there is no arrangement of the cache that fits it,
  // so emptying the cache first would be throwing away useful things for nothing.
  assert.deepEqual(plan, { evict: [], refused: true });
});

test("an empty cache accepts anything that fits", () => {
  assert.deepEqual(evictionPlan([], { key: "a", class: "catalogue", bytes: 1000 }, 1000), {
    evict: [],
    refused: false,
  });
});

test("the budget holds the largest playlist anybody actually uses", () => {
  /*
   * The number was made 24MB, before guides had their own, rather than the 5MB localStorage allowed, and this is the case that
   * moved it. iptv-org's index is 2.7MB of text, which sizeOf counts as 5.4MB at two bytes a
   * character, so under a 5MB budget it was refused outright: bigger than the whole cache means
   * there is no arrangement that fits it. Nothing reported that, quite deliberately, since a
   * cache that will not take is not worth interrupting a viewer over, so the visible effect was
   * only that every launch downloaded and reparsed 2.7MB.
   *
   * Asserted as the playlist rather than as the constant, because it is the requirement. If the
   * budget ever has to come down again, this is the test that should have to be argued with.
   */
  const playlist = {
    key: "playlist:https://iptv-org.github.io/iptv/index.m3u",
    class: "catalogue" as const,
    bytes: 2.7 * MB * 2,
  };
  assert.deepEqual(evictionPlan([], playlist), { evict: [], refused: false });
  assert.ok(BUDGET_BYTES >= playlist.bytes * 2, "and with room for logos beside it");
});

test("cache class budgets add up to the whole budget", () => {
  const total = Object.values(CACHE_BUDGET_BYTES).reduce((sum, bytes) => sum + bytes, 0);
  assert.equal(total, BUDGET_BYTES);
});

test("poster eviction cannot remove catalogue or logo entries", () => {
  const plan = evictionPlan(
    [
      at("catalogue", 11 * MB, 1, "catalogue"),
      at("logo", 3 * MB, 2, "logo"),
      at("poster-old", 5 * MB, 3, "poster"),
      at("poster-new", 2 * MB, 4, "poster"),
    ],
    { key: "poster-incoming", class: "poster", bytes: 3 * MB },
  );
  assert.deepEqual(plan, { evict: ["poster-old"], refused: false });
});

test("each class refuses an item larger than its own allowance", () => {
  for (const cacheClass of ["catalogue", "guide", "poster", "logo"] as const) {
    const plan = evictionPlan([], {
      key: cacheClass,
      class: cacheClass,
      bytes: CACHE_BUDGET_BYTES[cacheClass] + 1,
    });
    assert.deepEqual(plan, { evict: [], refused: true });
  }
});

/**
 * jsdom has no IndexedDB, which makes this the no database case for free.
 *
 * Writes cannot persist without a database, but bounded warm metadata can still be reused
 * until the app closes. Persistent usage remains empty, and cache clearing covers memory.
 */
test("without a database, writes stay in warm memory without claiming persistent usage", async () => {
  assert.equal(typeof indexedDB, "undefined", "jsdom grew an IndexedDB, so rewrite this test");

  assert.equal(await read("anything"), null);
  assert.equal(await write("anything", "some text", "catalogue"), false);
  assert.equal(await read("anything"), "some text");
  assert.deepEqual(await entries(), []);
  assert.deepEqual(await usage(), { bytes: 0, count: 0 });
  assert.deepEqual(await usageByClass(), {
    catalogue: { bytes: 0, count: 0 },
    poster: { bytes: 0, count: 0 },
    logo: { bytes: 0, count: 0 },
    guide: { bytes: 0, count: 0 },
  });
  await forgetAll();
  assert.equal(await read("anything"), null);
});

test("warm metadata promotes revisits and evicts the least recently used entry", async () => {
  await forgetAll();
  for (let index = 0; index < 64; index += 1) {
    await write(`warm:${index}`, `catalogue ${index}`, "catalogue");
  }
  assert.equal(await read("warm:0"), "catalogue 0");
  await write("warm:64", "next catalogue", "catalogue");
  assert.equal(await read("warm:0"), "catalogue 0");
  assert.equal(await read("warm:1"), null);
  await forget((key) => key.startsWith("warm:"));
  assert.equal(await read("warm:0"), null);
});

test("warm metadata is byte bounded and does not retain artwork blobs", async () => {
  await forgetAll();
  await write("warm:first", "a".repeat(1024 * 1024), "catalogue");
  await write("warm:second", "b".repeat(1024 * 1024), "catalogue");
  await write("warm:third", "c".repeat(1024 * 1024), "catalogue");
  assert.equal(await read("warm:first"), null);
  assert.notEqual(await read("warm:second"), null);
  const image = new Blob(["image"], { type: "image/jpeg" });
  await write("warm:image", image, "poster");
  assert.equal(await read("warm:image"), null);
  await forgetAll();
});
