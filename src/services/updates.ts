import { REPO_URL, UPDATE_MANIFEST_URL } from "../meta";
import { androidDistribution, networkUrl, waitForAndroidDistribution } from "./android";
import { platform } from "./tvPlatform";

/**
 * Where a newer version comes from, by installation channel.
 *
 * The app only reports an update and links to the place that installs it. A Samsung set cannot
 * install packages from an application, the direct APK is replaced by the viewer from the same
 * source, and Google Play checks and updates its own installation through its store listing.
 * Google's in app update API does not support Android TV.
 */
export type UpdateChannel = "samsung" | "direct" | "play";

export interface UpdateManifest {
  version: string;
  notes: string[];
  /** Legacy metadata for older Play builds. Current Play builds check through the store. */
  googlePlay: string | null;
}

export const UPDATE_CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT = 10_000;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const NOTE_LIMIT = 8;
const NOTE_LENGTH = 400;

export const UPDATE_GUIDES: Record<Exclude<UpdateChannel, "play">, string> = {
  samsung: `${REPO_URL}#updates`,
  direct: `${REPO_URL}/blob/master/docs/android.md#updates-and-rollback`,
};

export function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference > 0 ? 1 : -1;
  }
  return 0;
}

export const isVersion = (value: unknown): value is string =>
  typeof value === "string" && VERSION.test(value);

export function parseManifest(value: unknown): UpdateManifest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (data.schema !== 1 || !isVersion(data.version)) return null;
  const notes = Array.isArray(data.notes)
    ? data.notes
        .filter((note): note is string => typeof note === "string" && note.trim() !== "")
        .slice(0, NOTE_LIMIT)
        .map((note) => note.trim().slice(0, NOTE_LENGTH))
    : [];
  return {
    version: data.version,
    notes,
    googlePlay: isVersion(data.googlePlay) ? data.googlePlay : null,
  };
}

export function channelVersion(
  manifest: UpdateManifest,
  channel: UpdateChannel,
): string | null {
  return channel === "play" ? manifest.googlePlay : manifest.version;
}

export function checkDue(checkedAt: number | undefined, now: number): boolean {
  return !checkedAt || now - checkedAt >= UPDATE_CHECK_INTERVAL || now < checkedAt;
}

/** Samsung and Android TV report updates. The browser demo and other TVs always run the latest. */
export function updatesSupported(): boolean {
  const target = platform();
  return target === "tizen" || target === "android";
}

export function currentUpdateChannel(): UpdateChannel | null {
  const target = platform();
  if (target === "tizen") return "samsung";
  return target === "android" ? (androidDistribution() ?? null) : null;
}

export async function resolveUpdateChannel(): Promise<UpdateChannel | null> {
  if (platform() !== "android") return currentUpdateChannel();
  return (await waitForAndroidDistribution(5000)) ?? null;
}

export async function fetchManifest(): Promise<UpdateManifest> {
  const controller = typeof AbortController === "function" ? new AbortController() : undefined;
  const timer = window.setTimeout(() => controller?.abort(), FETCH_TIMEOUT);
  try {
    const response = await fetch(networkUrl(UPDATE_MANIFEST_URL), {
      cache: "no-store",
      credentials: "omit",
      signal: controller?.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = parseManifest(await response.json());
    if (!manifest) throw new Error("Invalid update manifest");
    return manifest;
  } finally {
    window.clearTimeout(timer);
  }
}
