import type { PlaybackTarget } from "../types";

/** Series and movies that only played well in the video element, so the next open starts there. */
const KEY = "openiptv.videoEngine";
const LIMIT = 300;

const read = (): string[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** Episodes share their series, since a provider encodes a series alike. Never holds a media URL. */
const keyFor = (target: PlaybackTarget): string =>
  `${target.playlistId}:${target.progress?.parentProviderId ?? target.progress?.parentKey ?? target.id}`;

export const prefersVideo = (target: PlaybackTarget): boolean => read().includes(keyFor(target));

export function rememberVideo(target: PlaybackTarget, video: boolean): void {
  const key = keyFor(target);
  const before = read();
  if (before.includes(key) === video) return;
  const next = before.filter((x) => x !== key);
  if (video) next.push(key);
  try {
    localStorage.setItem(KEY, JSON.stringify(next.slice(-LIMIT)));
  } catch {
    /* storage may be full or unavailable, which only costs the shortcut */
  }
}
