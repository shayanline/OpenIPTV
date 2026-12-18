export const STREAM_QUALITY_MODES = ["adaptive", "highest", "lowest"] as const;
export type StreamQualityMode = (typeof STREAM_QUALITY_MODES)[number];

export const DEFAULT_STARTUP_BANDWIDTH = 5_000_000;
export const DEFAULT_STARTUP_STREAM_BITRATE = 2_500_000;

export interface FixedStreamQuality {
  mode: "fixed";
  width: number;
  height: number;
  bitrate: number;
}

export type StreamQualityChoice = StreamQualityMode | FixedStreamQuality;

export interface StreamRendition {
  id: string;
  engineIndex: number;
  width: number;
  height: number;
  bitrate: number;
}

export interface PlaybackQualityState {
  choice: StreamQualityChoice;
  remembered: boolean;
  renditions: readonly StreamRendition[];
  loading: boolean;
  queued?: boolean;
  unavailable?: boolean;
}

export function hasQualityAlternatives(renditions: readonly StreamRendition[]): boolean {
  const available = renditions.filter(
    (rendition) => rendition.bitrate > 0 || (rendition.width > 0 && rendition.height > 0),
  );
  const first = available[0];
  return available.some(
    (rendition) =>
      rendition.width !== first.width ||
      rendition.height !== first.height ||
      rendition.bitrate !== first.bitrate,
  );
}

export function isStreamQualityMode(value: unknown): value is StreamQualityMode {
  return (
    typeof value === "string" && (STREAM_QUALITY_MODES as readonly string[]).includes(value)
  );
}

export function streamQualityChoiceFrom(value: unknown): StreamQualityChoice | null {
  if (isStreamQualityMode(value)) return value;
  if (!value || typeof value !== "object") return null;
  const choice = value as Record<string, unknown>;
  if (
    choice.mode !== "fixed" ||
    typeof choice.width !== "number" ||
    !Number.isSafeInteger(choice.width) ||
    choice.width < 0 ||
    typeof choice.height !== "number" ||
    !Number.isSafeInteger(choice.height) ||
    choice.height < 0 ||
    typeof choice.bitrate !== "number" ||
    !Number.isFinite(choice.bitrate) ||
    choice.bitrate < 0 ||
    (!choice.bitrate && (!choice.width || !choice.height))
  )
    return null;
  return {
    mode: "fixed",
    width: choice.width,
    height: choice.height,
    bitrate: choice.bitrate,
  };
}

export function fixedStreamQuality(rendition: StreamRendition): FixedStreamQuality {
  return {
    mode: "fixed",
    width: rendition.width,
    height: rendition.height,
    bitrate: rendition.bitrate,
  };
}

export function sameStreamQuality(
  first: StreamQualityChoice | null,
  second: StreamQualityChoice | null,
): boolean {
  if (typeof first !== "object" || typeof second !== "object" || !first || !second) {
    return first === second;
  }
  return (
    first.width === second.width &&
    first.height === second.height &&
    first.bitrate === second.bitrate
  );
}

export function renditionForQuality(
  renditions: readonly StreamRendition[],
  choice: StreamQualityChoice,
): StreamRendition | null {
  if (choice === "adaptive" || !renditions.length) return null;
  if (typeof choice === "object") {
    const matching =
      choice.width &&
      choice.height &&
      renditions.some((rendition) => rendition.width && rendition.height)
        ? renditions.filter(
            (rendition) =>
              rendition.width === choice.width && rendition.height === choice.height,
          )
        : renditions;
    if (!matching.length) return null;
    return matching.reduce((best, rendition) =>
      Math.abs(rendition.bitrate - choice.bitrate) < Math.abs(best.bitrate - choice.bitrate)
        ? rendition
        : best,
    );
  }
  return renditions.reduce((best, rendition) => {
    const rank = rendition.bitrate || rendition.width * rendition.height;
    const bestRank = best.bitrate || best.width * best.height;
    return (choice === "highest" ? rank > bestRank : rank < bestRank) ? rendition : best;
  });
}

export function availableNativeBitrates(value: string): number[] {
  return Array.from(
    new Set(
      value
        .slice(0, 16384)
        .split(/[|:,;\s]+/)
        .slice(0, 512)
        .map(Number)
        .filter((bitrate) => Number.isFinite(bitrate) && bitrate > 0),
    ),
  ).sort((first, second) => first - second);
}
