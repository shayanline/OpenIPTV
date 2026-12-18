import { expect, test } from "vitest";
import { autoLiveVideoRect, pixelAspectRatio, resolveFit } from "../src/services/playbackFit";

test("Auto expands legacy Live pictures without choosing a cropping mode", () => {
  for (const shape of [
    { width: 640, height: 480 },
    { width: 720, height: 576 },
    { width: 720, height: 576, pixelAspectRatio: 16 / 15 },
  ]) expect(resolveFit("auto", "live", shape)).toBe("stretch");
});

test("Auto accounts for anamorphic pixels before expanding Live video", () => {
  expect(resolveFit("auto", "live", {
    width: 720, height: 576, pixelAspectRatio: 64 / 45,
  })).toBe("fit");
  expect(resolveFit("auto", "live", {
    width: 1440, height: 1080, pixelAspectRatio: 4 / 3,
  })).toBe("fit");
});

test("Auto preserves finite 4:3, IMAX and cinematic widescreen pictures", () => {
  for (const [width, height] of [[640, 480], [1900, 1000], [2390, 1000]]) {
    expect(resolveFit("auto", "finite", { width, height })).toBe("fit");
  }
  expect(resolveFit("auto", "live", { width: 2390, height: 1000 })).toBe("fit");
});

test("Auto responds to the actual screen shape and tolerates rounded widescreen dimensions", () => {
  expect(resolveFit("auto", "live", { width: 640, height: 480 }, 4 / 3)).toBe("fit");
  expect(resolveFit("auto", "live", { width: 1918, height: 1080 })).toBe("fit");
  expect(resolveFit("auto", "live", { width: 1920, height: 1080 }, 21 / 9)).toBe("stretch");
});

test("missing and invalid geometry cannot cause Auto to crop", () => {
  for (const shape of [{}, { width: 0, height: 480 }, { width: 640, height: NaN }]) {
    expect(resolveFit("auto", "live", shape)).toBe("fit");
    expect(autoLiveVideoRect(shape)).toBeNull();
  }
});

test("the 576p Auto rectangle fills the native plane width while preserving its aspect", () => {
  expect(autoLiveVideoRect({ width: 1047, height: 576 })).toEqual({
    x: 0, y: 12, width: 1920, height: 1056,
  });
  for (const shape of [
    { width: 640, height: 480 },
    { width: 720, height: 576, pixelAspectRatio: 64 / 45 },
    { width: 1920, height: 1080 },
  ]) {
    expect(autoLiveVideoRect(shape)).toEqual({
      x: 0, y: 0, width: 1920, height: 1080,
    });
  }
});

test("manual Fit, Fill and Stretch remain explicit overrides", () => {
  for (const fit of ["fit", "fill", "stretch"] as const) {
    expect(resolveFit(fit, "live", { width: 640, height: 480 })).toBe(fit);
    expect(resolveFit(fit, "finite", { width: 2390, height: 1000 })).toBe(fit);
  }
});

test("pixel aspect metadata accepts numeric and rational values without unsafe ratios", () => {
  expect(pixelAspectRatio("64:45")).toBeCloseTo(64 / 45);
  expect(pixelAspectRatio(4 / 3)).toBeCloseTo(4 / 3);
  for (const value of ["1:0", "-1", "invalid", Infinity, null]) {
    expect(pixelAspectRatio(value)).toBeUndefined();
  }
});
