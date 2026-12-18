export type Fit = "auto" | "fit" | "fill" | "stretch";
export type ResolvedFit = Exclude<Fit, "auto">;

export interface VideoShape {
  width?: number;
  height?: number;
  pixelAspectRatio?: number;
}

export interface VideoRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function pixelAspectRatio(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const parts = String(value).split(":");
  if (parts.length > 2) return undefined;
  const ratio = Number(parts[0]) / (parts.length === 2 ? Number(parts[1]) : 1);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined;
}

function videoAspectRatio(shape: VideoShape): number | undefined {
  const { width, height } = shape;
  if (
    !width || !height ||
    !Number.isFinite(width) || !Number.isFinite(height) ||
    width <= 0 || height <= 0
  ) return undefined;
  const ratio = width * (pixelAspectRatio(shape.pixelAspectRatio) ?? 1) / height;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined;
}

/** Auto expands narrower Live pictures without cropping and preserves finite video geometry. */
export function resolveFit(
  fit: Fit,
  mode: "live" | "finite",
  shape: VideoShape,
  screenAspect = 16 / 9,
): ResolvedFit {
  if (fit !== "auto") return fit;
  const ratio = videoAspectRatio(shape);
  if (
    mode !== "live" ||
    ratio === undefined ||
    !Number.isFinite(screenAspect) || screenAspect <= 0
  ) return "fit";
  return ratio < screenAspect * 0.99 ? "stretch" : "fit";
}

/** AVPlay display coordinates always use a 1920 by 1080 plane. */
export function autoLiveVideoRect(shape: VideoShape): VideoRect | null {
  const ratio = videoAspectRatio(shape);
  if (ratio === undefined) return null;
  if (resolveFit("auto", "live", shape) === "stretch")
    return { x: 0, y: 0, width: 1920, height: 1080 };
  const height = Math.min(1080, 1920 / ratio);
  const width = Math.max(1, Math.round(height * ratio));
  const roundedHeight = Math.max(1, Math.round(height));
  return {
    x: Math.round((1920 - width) / 2),
    y: Math.round((1080 - roundedHeight) / 2),
    width,
    height: roundedHeight,
  };
}
