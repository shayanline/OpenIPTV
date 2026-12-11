import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = path.join(root, ".signing");
const store = path.join(directory, "android-release.p12");
const settings = path.join(directory, "android-release.json");

if (existsSync(store) || existsSync(settings)) {
  throw new Error("Android signing material already exists. Preserve it for future updates.");
}

const bundledJava = "/Applications/Android Studio.app/Contents/jbr/Contents/Home";
const javaHome = process.env.JAVA_HOME ?? (existsSync(bundledJava) ? bundledJava : null);
const keytool = javaHome
  ? path.join(javaHome, "bin", process.platform === "win32" ? "keytool.exe" : "keytool")
  : "keytool";
const available = spawnSync(keytool, ["-help"], { stdio: "ignore" });
if (available.error || available.status !== 0) {
  throw new Error("Install JDK 17 or newer and set JAVA_HOME before creating a signing key.");
}

mkdirSync(directory, { recursive: true, mode: 0o700 });
const password = randomBytes(32).toString("hex");
const credentials = { storePassword: password, keyAlias: "openiptv", keyPassword: password };
// Persist credentials first so a failed or interrupted key generation never loses its password.
writeFileSync(settings, `${JSON.stringify(credentials)}\n`, { mode: 0o600, flag: "wx" });
const generated = spawnSync(
  keytool,
  [
    "-genkeypair", "-storetype", "PKCS12", "-keystore", store,
    "-storepass:env", "OPENIPTV_KEY_PASSWORD", "-keypass:env", "OPENIPTV_KEY_PASSWORD",
    "-alias", credentials.keyAlias, "-keyalg", "RSA", "-keysize", "4096",
    "-validity", "10000", "-dname", "CN=OpenIPTV, O=OpenIPTV",
  ],
  { env: { ...process.env, OPENIPTV_KEY_PASSWORD: password }, stdio: "ignore" },
);
if (generated.error || generated.status !== 0) {
  throw new Error("Key generation failed. Retain .signing/android-release.json before recovery.");
}
chmodSync(store, 0o600);
console.log("Created a permanent Android release identity in the ignored .signing directory.");
console.log("Back up both files securely outside this checkout before distributing an APK.");
console.log("Signing credentials are never printed. See docs/android.md for CI configuration.");
