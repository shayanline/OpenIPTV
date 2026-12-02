import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Package Gradle's unsigned APK without distributing a temporary debug signing key. */
export function packageAndroidRelease(root) {
  const source = path.join(root, "android/app/build/outputs/apk/release");
  const metadata = JSON.parse(readFileSync(path.join(source, "output-metadata.json"), "utf8"));
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const outputs = Array.isArray(metadata?.elements) ? metadata.elements : [];
  const [output] = outputs;
  if (
    metadata?.applicationId !== "dev.openiptv.tv" ||
    outputs.length !== 1 ||
    output?.outputFile !== "app-release-unsigned.apk" ||
    output.versionName !== version ||
    !Number.isInteger(output.versionCode) ||
    output.versionCode < 1 ||
    output.versionCode > 2_100_000_000
  ) {
    throw new Error("Expected one unsigned OpenIPTV release APK matching package.json.");
  }
  const apk = path.join(source, output.outputFile);
  const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex");
  const ffmpegDirectory = path.join(root, "android/app/build/outputs/ffmpeg-source");
  const archives = readdirSync(ffmpegDirectory)
    .filter((name) => /^media3-ffmpeg-decoder-[\w.+-]+-ffmpeg-source\.tar\.xz$/.test(name));
  if (archives.length !== 1) throw new Error("Expected one corresponding FFmpeg source archive.");
  const ffmpegBytes = readFileSync(path.join(ffmpegDirectory, archives[0]));
  const ffmpegSha256 = createHash("sha256").update(ffmpegBytes).digest("hex");
  const ffmpegArtifact = "OpenIPTV-android-ffmpeg-source.tar.xz";
  const destination = path.join(root, "build/android");
  const artifact = "OpenIPTV-android-unsigned.apk";
  mkdirSync(destination, { recursive: true });
  copyFileSync(apk, path.join(destination, artifact));
  writeFileSync(path.join(destination, `${artifact}.sha256`), `${sha256}  ${artifact}\n`);
  writeFileSync(path.join(destination, ffmpegArtifact), ffmpegBytes);
  writeFileSync(
    path.join(destination, `${ffmpegArtifact}.sha256`),
    `${ffmpegSha256}  ${ffmpegArtifact}\n`,
  );
  writeFileSync(
    path.join(destination, "OpenIPTV-android.json"),
    `${JSON.stringify({
      platform: "android",
      version,
      versionCode: output.versionCode,
      applicationId: metadata.applicationId,
      artifact,
      sha256,
      ffmpegSource: {
        artifact: ffmpegArtifact,
        upstreamArtifact: archives[0],
        sha256: ffmpegSha256,
      },
      signing: "unsigned",
      experimental: true,
      hardwareValidated: false,
      storePublished: false,
    }, null, 2)}\n`,
  );
  return path.join(destination, artifact);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(packageAndroidRelease(fileURLToPath(new URL("../", import.meta.url))));
}
