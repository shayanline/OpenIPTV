import { read, write } from "./disk";
import { whenIdle } from "./idle";
import { useSettings, type Playlist } from "../stores/settings";

type Owner = Pick<Playlist, "id" | "sourceVersion">;
type Entry = {
  owner: Owner;
  empty: Set<string>;
  invalidatedAt: number;
  epoch: number;
  hydrated: boolean;
  sequence: number;
  accepted: Map<string, number>;
  ready: Promise<void>;
  writing: Promise<unknown>;
  cancelWrite?: () => void;
};

const entries = new Map<string, Entry>();
const keyFor = (owner: Owner) => `xtream:${owner.id}:v${owner.sourceVersion}:empty-categories`;
const validKey = (key: unknown): key is string =>
  typeof key === "string" && key.length <= 160 && /^(movie|series):.+/.test(key);
const ownerExists = (entry: Entry) =>
  useSettings
    .getState()
    .playlists.some(
      (playlist) =>
        playlist.id === entry.owner.id && playlist.sourceVersion === entry.owner.sourceVersion,
    );

function entryFor(owner: Owner): Entry {
  const key = keyFor(owner);
  const held = entries.get(key);
  if (held) return held;
  const entry: Entry = {
    owner: { id: owner.id, sourceVersion: owner.sourceVersion },
    empty: new Set(),
    invalidatedAt: 0,
    epoch: 0,
    hydrated: false,
    sequence: 0,
    accepted: new Map(),
    ready: Promise.resolve(),
    writing: Promise.resolve(),
  };
  entries.set(key, entry);
  entry.ready = Promise.resolve()
    .then(() => read(key))
    .then((value) => {
      if (typeof value !== "string") return;
      const stored = JSON.parse(value);
      if (stored?.version !== 1 || !Array.isArray(stored.empty)) return;
      entry.empty = new Set(stored.empty.slice(0, 10_000).filter(validKey));
      if (Number.isSafeInteger(stored.invalidatedAt) && stored.invalidatedAt > 0)
        entry.invalidatedAt = stored.invalidatedAt;
    })
    .catch(() => {})
    .then(() => {
      entry.hydrated = true;
    });
  return entry;
}

function persist(entry: Entry): Promise<unknown> {
  entry.writing = entry.writing.then(() => {
    if (!ownerExists(entry)) return;
    return write(
      keyFor(entry.owner),
      JSON.stringify({
        version: 1,
        empty: [...entry.empty],
        invalidatedAt: entry.invalidatedAt,
      }),
      "catalogue",
    ).catch(() => false);
  });
  return entry.writing;
}

function remember(entry: Entry, categoryKey: string, count: number) {
  if (!ownerExists(entry) || !validKey(categoryKey)) return false;
  const empty = count === 0;
  if (entry.empty.has(categoryKey) === empty) return false;
  if (empty) entry.empty.add(categoryKey);
  else {
    entry.empty.delete(categoryKey);
    entry.invalidatedAt = Math.max(entry.invalidatedAt, Date.now());
  }
  if (entry.cancelWrite) return true;
  entry.cancelWrite = () => {};
  const cancel = whenIdle(() => {
    entry.cancelWrite = undefined;
    void persist(entry);
  }, 500);
  if (entry.cancelWrite) entry.cancelWrite = cancel;
  return true;
}

export function loadEmptyCategories(owner: Owner): Promise<void> {
  return entryFor(owner).ready;
}

export function categoryWasEmpty(owner: Owner, categoryKey: string): boolean {
  return entries.get(keyFor(owner))?.empty.has(categoryKey) ?? false;
}

export function categoryCacheIsCurrent(owner: Owner, cachedAt: number): boolean {
  const invalidatedAt = entries.get(keyFor(owner))?.invalidatedAt ?? 0;
  return !invalidatedAt || cachedAt > invalidatedAt;
}

export function categoryCacheTimestamp(owner: Owner): number {
  return Math.max(Date.now(), (entries.get(keyFor(owner))?.invalidatedAt ?? 0) + 1);
}

export function categoryCacheObservation(owner: Owner, categoryKey: string): () => boolean {
  const entry = entryFor(owner);
  const epoch = entry.epoch;
  const accepted = entry.accepted.get(categoryKey);
  return () => entry.epoch === epoch && entry.accepted.get(categoryKey) === accepted;
}

export function categoryHasObservation(owner: Owner, categoryKey: string): boolean {
  return entries.get(keyFor(owner))?.accepted.has(categoryKey) ?? false;
}

/** A completed inspection or manual refresh fences older content observations. */
export function observeCategory(owner: Owner, categoryKey: string) {
  const entry = entryFor(owner);
  const epoch = entry.epoch;
  const request = ++entry.sequence;
  const isCurrent = () =>
    entry.epoch === epoch && (entry.accepted.get(categoryKey) ?? 0) <= request;
  return {
    isCurrent,
    commit(count: number) {
      if (!isCurrent()) return false;
      entry.accepted.set(categoryKey, request);
      const apply = () => isCurrent() && remember(entry, categoryKey, count);
      if (entry.hydrated) return apply();
      void entry.ready.then(apply);
      return false;
    },
  };
}

export function rememberCachedEmptyCategory(owner: Owner, categoryKey: string) {
  const entry = entryFor(owner);
  const epoch = entry.epoch;
  void entry.ready.then(() => {
    if (entry.epoch === epoch && !entry.accepted.has(categoryKey))
      remember(entry, categoryKey, 0);
  });
}

export async function clearEmptyCategories(owner: Owner): Promise<void> {
  const entry = entryFor(owner);
  await entry.ready;
  entry.epoch += 1;
  entry.accepted.clear();
  entry.empty.clear();
  entry.invalidatedAt = Date.now();
  entry.cancelWrite?.();
  entry.cancelWrite = undefined;
  await persist(entry);
}
