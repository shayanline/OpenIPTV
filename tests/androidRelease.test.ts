import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { packageAndroidRelease } from "../scripts/android-release.mjs";

let root: string;
let source: string;
const metadata = (overrides: Record<string, unknown> = {}) => ({
  applicationId: "dev.openiptv.tv",
  elements: [{
    outputFile: "app-release-unsigned.apk",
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
  writeFileSync(join(source, "app-release-unsigned.apk"), Buffer.from([0x50, 0x4b, 0, 1, 255]));
  writeMetadata(metadata());
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the Android download preserves APK bytes and provides a usable checksum and release identity", () => {
  const apk = packageAndroidRelease(root);
  const bytes = readFileSync(apk);
  expect(bytes.equals(readFileSync(join(source, "app-release-unsigned.apk")))).toBe(true);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  expect(readFileSync(`${apk}.sha256`, "utf8")).toBe(
    `${checksum}  OpenIPTV-android-unsigned.apk\n`,
  );
  expect(JSON.parse(readFileSync(join(root, "build/android/OpenIPTV-android.json"), "utf8")))
    .toMatchObject({
      version: "2.0.0",
      versionCode: 42,
      applicationId: "dev.openiptv.tv",
      sha256: checksum,
      signing: "unsigned",
      experimental: true,
      hardwareValidated: false,
      storePublished: false,
    });
});

test.each([
  metadata({ applicationId: "other.app" }),
  metadata({ elements: [] }),
  metadata({ elements: [{ outputFile: "app-debug.apk", versionName: "2.0.0", versionCode: 42 }] }),
  metadata({ elements: [{ outputFile: "../app.apk", versionName: "2.0.0", versionCode: 42 }] }),
  metadata({ elements: [{ outputFile: "app-release-unsigned.apk", versionName: "1.0.0", versionCode: 42 }] }),
  metadata({ elements: [{ outputFile: "app-release-unsigned.apk", versionName: "2.0.0", versionCode: 0 }] }),
])("invalid Gradle metadata cannot publish an incorrect Android artifact: %j", (value) => {
  writeMetadata(value);
  expect(() => packageAndroidRelease(root)).toThrow(/unsigned OpenIPTV release APK/);
  expect(existsSync(join(root, "build/android"))).toBe(false);
});
