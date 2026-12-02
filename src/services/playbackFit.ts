export type Fit = "auto" | "fit" | "fill" | "stretch";
export type ResolvedFit = Exclude<Fit, "auto">;

export interface VideoShape {
  width?: number;
  height?: number;
  pixelAspectRatio?: number;
}

export function pixelAspectRatio(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const parts = String(value).split(":");
  if (parts.length > 2) return undefined;
  const ratio = Number(parts[0]) / (parts.length === 2 ? Number(parts[1]) : 1);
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
  const { width, height } = shape;
  if (
    mode !== "live" ||
    !width || !height ||
    !Number.isFinite(width) || !Number.isFinite(height) ||
    width <= 0 || height <= 0 ||
    !Number.isFinite(screenAspect) || screenAspect <= 0
  ) return "fit";
  const ratio = width * (pixelAspectRatio(shape.pixelAspectRatio) ?? 1) / height;
  return ratio < screenAspect * 0.99 ? "stretch" : "fit";
}
