import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { packageAndroidRelease } from "./android-release.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const android = path.join(root, "android");
const action = process.argv[2];
const options = process.argv.slice(3);
const windows = process.platform === "win32";

function fail(message) {
  throw new Error(message);
}

function sdkDirectory() {
  const localProperties = path.join(android, "local.properties");
  const local = existsSync(localProperties)
    ? readFileSync(localProperties, "utf8").match(/^sdk\.dir=(.+)$/m)?.[1]?.trim()
    : undefined;
  const sdk =
    local?.replace(/\\([\\ :])/g, "$1") ??
    process.env.ANDROID_HOME ??
    process.env.ANDROID_SDK_ROOT ??
    (process.platform === "darwin"
      ? path.join(homedir(), "Library/Android/sdk")
      : windows
        ? path.join(process.env.LOCALAPPDATA ?? "", "Android/Sdk")
        : path.join(homedir(), "Android/Sdk"));
  if (!existsSync(path.join(sdk, "platform-tools"))) {
    fail(
      "Install the Android SDK in Android Studio's SDK Manager. " +
        "Set ANDROID_HOME to its SDK location. See docs/android.md.",
    );
  }
  return sdk;
}

function javaDirectory() {
  if (process.env.JAVA_HOME) return process.env.JAVA_HOME;
  const bundled =
    process.platform === "darwin"
      ? "/Applications/Android Studio.app/Contents/jbr/Contents/Home"
      : windows
        ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Android/Android Studio/jbr")
        : "/opt/android-studio/jbr";
  return existsSync(path.join(bundled, "bin", windows ? "java.exe" : "java"))
    ? bundled
    : undefined;
}

async function run(executable, args, env, capture = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: android,
      env,
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    });
    let output = "";
    if (capture) {
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
    }
    child.on("error", () =>
      reject(new Error(`Could not start ${path.basename(executable)}. See docs/android.md.`)),
    );
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`${path.basename(executable)} failed with exit code ${code}.`));
    });
  });
}

async function emulatorSerial(adb, env) {
  const requested =
    options.find((option) => option.startsWith("--serial="))?.slice("--serial=".length) ??
    process.env.ANDROID_SERIAL;
  const output = await run(adb, ["devices"], env, true);
  const connected = output
    .split(/\r?\n/)
    .map((line) => line.match(/^(emulator-\d+)\s+device$/)?.[1])
    .filter(Boolean);
  if (requested && !connected.includes(requested)) {
    fail("The selected emulator is not connected. Start it in Android Studio's Device Manager.");
  }
  const candidates = requested ? [requested] : connected;
  const televisions = [];
  for (const serial of candidates) {
    const television = await run(
      adb,
      ["-s", serial, "shell", "pm", "has-feature", "android.software.leanback"],
      env,
      true,
    );
    if (television.trim() === "true") televisions.push(serial);
  }
  if (televisions.length !== 1) {
    fail(
      "Start one Android TV or Google TV emulator in Device Manager, " +
        "or select one with --serial=emulator-5554. See docs/android.md.",
    );
  }
  return televisions[0];
}

async function main() {
  if (!["build", "run", "release", "play"].includes(action)) {
    fail("Use npm run android:build, android:run, android:release or android:play.");
  }
  if (options.some((option) => action !== "run" || !/^--serial=emulator-\d+$/.test(option))) {
    fail("Only android:run accepts --serial=emulator-5554.");
  }
  const sdk = sdkDirectory();
  const javaHome = javaDirectory();
  const env = {
    ...process.env,
    ANDROID_HOME: sdk,
    ANDROID_SDK_ROOT: sdk,
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
    ...(javaHome ? { JAVA_HOME: javaHome } : {}),
  };
  const adb = path.join(sdk, "platform-tools", windows ? "adb.exe" : "adb");
  const serial = action === "run" ? await emulatorSerial(adb, env) : null;
  const java = javaHome ? path.join(javaHome, "bin", windows ? "java.exe" : "java") : "java";
  await run(
    java,
    [
      "-Dfile.encoding=UTF-8",
      "-classpath",
      path.join(android, "gradle/wrapper/gradle-wrapper.jar"),
      "org.gradle.wrapper.GradleWrapperMain",
      "--console=plain",
      ...(process.env.OPENIPTV_ANDROID_VERSION_CODE
        ? [`-PandroidVersionCode=${process.env.OPENIPTV_ANDROID_VERSION_CODE}`]
        : []),
      ...(action === "play" ? ["-PandroidDistribution=play"] : []),
      ...(
        action === "play"
          ? [":app:assembleRelease", ":app:bundleRelease"]
          : [action === "release" ? ":app:assembleRelease" : ":app:assembleDebug"]
      ),
    ],
    env,
  );
  if (action === "release" || action === "play") {
    const distribution = action === "play" ? "play" : "direct";
    console.log(`Android ${distribution} release: ${packageAndroidRelease(root, distribution)}`);
    return;
  }
  const apk = path.join(android, "app/build/outputs/apk/debug/app-debug.apk");
  console.log(`Android TV debug APK: ${apk}`);
  if (!serial) return;

  const timeout = Date.now() + 120_000;
  while (true) {
    const booted = await run(
      adb,
      ["-s", serial, "shell", "getprop", "sys.boot_completed"],
      env,
      true,
    );
    if (booted.trim() === "1") break;
    if (Date.now() >= timeout) fail("The emulator did not finish booting within 120 seconds.");
    await sleep(1_000);
  }
  await run(adb, ["-s", serial, "install", "-r", apk], env);
  await run(
    adb,
    [
      "-s", serial, "shell", "am", "start", "-W", "-n",
      "shayanline.openiptv.direct/dev.openiptv.tv.MainActivity",
    ],
    env,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
