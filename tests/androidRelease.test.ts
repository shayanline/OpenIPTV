import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { packageAndroidRelease } from "../scripts/android-release.mjs";

let root: string;
let source: string;
let ffmpegSource: string;
const metadata = (overrides: Record<string, unknown> = {}) => ({
  applicationId: "apk.shayanline.openiptv",
  elements: [{
    outputFile: "app-release.apk",
    versionCode: 42,
    versionName: "2.0.0",
  }],
  ...overrides,
});
const writeMetadata = (value: unknown) =>
  writeFileSync(join(source, "output-metadata.json"), JSON.stringify(value));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "openiptv-android-release-"));
  source = join(root, "android/app/build/outputs/apk/release");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "2.0.0" }));
  writeFileSync(join(source, "app-release.apk"), Buffer.from([0x50, 0x4b, 0, 1, 255]));
  const ffmpegDirectory = join(root, "android/app/build/outputs/ffmpeg-source");
  mkdirSync(ffmpegDirectory, { recursive: true });
  ffmpegSource = join(ffmpegDirectory, "media3-ffmpeg-decoder-1.11.1+2-ffmpeg-source.tar.xz");
  writeFileSync(ffmpegSource, "corresponding source fixture");
  writeMetadata(metadata());
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the Android download preserves APK bytes and provides a usable checksum and release identity", () => {
  const apk = packageAndroidRelease(root);
  const bytes = readFileSync(apk);
  expect(bytes.equals(readFileSync(join(source, "app-release.apk")))).toBe(true);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const sourceBytes = readFileSync(ffmpegSource);
  const sourceChecksum = createHash("sha256").update(sourceBytes).digest("hex");
  const sourceArtifact = "OpenIPTV-android-ffmpeg-source.tar.xz";
  expect(readFileSync(join(root, "build/android", sourceArtifact)).equals(sourceBytes)).toBe(true);
  expect(readFileSync(join(root, "build/android", `${sourceArtifact}.sha256`), "utf8"))
    .toBe(`${sourceChecksum}  ${sourceArtifact}\n`);
  expect(readFileSync(`${apk}.sha256`, "utf8")).toBe(
    `${checksum}  OpenIPTV-android.apk\n`,
  );
  expect(JSON.parse(readFileSync(join(root, "build/android/OpenIPTV-android.json"), "utf8")))
    .toMatchObject({
      version: "2.0.0",
      versionCode: 42,
      applicationId: "apk.shayanline.openiptv",
      sha256: checksum,
      ffmpegSource: { artifact: sourceArtifact, sha256: sourceChecksum },
      distribution: "direct",
      signing: "release-key",
      experimental: true,
      hardwareValidated: false,
      storePublished: false,
    });
});

test("an Android release cannot omit the corresponding FFmpeg source", () => {
  rmSync(ffmpegSource);
  expect(() => packageAndroidRelease(root)).toThrow(/corresponding FFmpeg source archive/);
  expect(existsSync(join(root, "build/android"))).toBe(false);
});

test.each([
  metadata({ applicationId: "other.app" }),
  metadata({ elements: [] }),
  metadata({ elements: [{ outputFile: "app-debug.apk", versionName: "2.0.0", versionCode: 42 }] }),
  metadata({ elements: [{ outputFile: "../app.apk", versionName: "2.0.0", versionCode: 42 }] }),
  metadata({ elements: [{ outputFile: "app-release-unsigned.apk", versionName: "2.0.0", versionCode: 42 }] }),
  metadata({ elements: [{ outputFile: "app-release.apk", versionName: "1.0.0", versionCode: 42 }] }),
  metadata({ elements: [{ outputFile: "app-release.apk", versionName: "2.0.0", versionCode: 0 }] }),
])("invalid Gradle metadata cannot publish an incorrect Android artifact: %j", (value) => {
  writeMetadata(value);
  expect(() => packageAndroidRelease(root)).toThrow(/signed OpenIPTV release APK/);
  expect(existsSync(join(root, "build/android"))).toBe(false);
});

test("a Play bundle has a separate identity and cannot replace the direct download", () => {
  const direct = packageAndroidRelease(root);
  const directBytes = readFileSync(direct);
  writeMetadata(metadata({ applicationId: "googleplay.shayanline.openiptv" }));
  const bundleDirectory = join(root, "android/app/build/outputs/bundle/release");
  mkdirSync(bundleDirectory, { recursive: true });
  const bundleBytes = Buffer.from("Play bundle fixture");
  writeFileSync(join(bundleDirectory, "app-release.aab"), bundleBytes);

  const bundle = packageAndroidRelease(root, "play");
  expect(readFileSync(bundle).equals(bundleBytes)).toBe(true);
  expect(readFileSync(direct).equals(directBytes)).toBe(true);
  expect(JSON.parse(readFileSync(join(root, "build/android-play/OpenIPTV-google-play.json"), "utf8")))
    .toMatchObject({
      applicationId: "googleplay.shayanline.openiptv",
      distribution: "play",
      artifact: "OpenIPTV-google-play.aab",
      signing: "upload-key",
      storePublished: false,
    });
  expect(() => packageAndroidRelease(root)).toThrow(/matching its distribution/);
});

test("the direct identity cannot be uploaded as the separate Play edition", () => {
  expect(() => packageAndroidRelease(root, "play")).toThrow(/matching its distribution/);
  expect(existsSync(join(root, "build/android-play"))).toBe(false);
});
