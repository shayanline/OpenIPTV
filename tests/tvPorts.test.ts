import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { packagePorts, stageTVApp } from "../scripts/tv-ports.mjs";

let directory: string;
let source: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "openiptv-port-test-"));
  source = join(directory, "dist");
  mkdirSync(source);
  writeFileSync(
    join(source, "index.html"),
    '<html><head><meta name="openiptv-build-version" content="1.2.3">' +
      '<script src="$WEBAPIS/webapis/webapis.js"></script>' +
      '<script defer src="./assets/app.js"></script></head><body></body></html>',
  );
  for (const name of ["assets", "fonts", "licenses", "$WEBAPIS", "wasm", "remote", "demo"]) {
    mkdirSync(join(source, name));
    writeFileSync(join(source, name, "fixture.txt"), name);
  }
  writeFileSync(join(source, "config.xml"), "<widget/>");
  writeFileSync(join(source, "author-signature.xml"), "<signature/>");
  writeFileSync(join(source, "THIRD-PARTY-NOTICES.md"), "Notices.");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function stage(target: string, version = "1.2.3") {
  const destination = join(directory, target);
  stageTVApp({ source, destination, target, version });
  return destination;
}

test("LG metadata takes the release version and preserves mandatory licence and asset files", () => {
  const destination = stage("webos");
  const appinfo = JSON.parse(readFileSync(join(destination, "appinfo.json"), "utf8"));
  expect(appinfo).toMatchObject({
    id: "io.github.shayanline.openiptv",
    version: "1.2.3",
    requiredACG: [],
    main: "index.html",
    disableBackHistoryAPI: true,
    icon: "icon-80.png",
  });
  expect(readFileSync(join(destination, "licenses/fixture.txt"), "utf8")).toBe("licenses");
  expect(readFileSync(join(destination, "fonts/fixture.txt"), "utf8")).toBe("fonts");
  expect(readFileSync(join(destination, "THIRD-PARTY-NOTICES.md"), "utf8")).toBe("Notices.");
  const html = readFileSync(join(destination, "index.html"), "utf8");
  expect(html).not.toContain("$WEBAPIS");
  const page = new DOMParser().parseFromString(html, "text/html");
  const entry = page.querySelector('script[src="./assets/app.js"]');
  expect(entry?.hasAttribute("defer")).toBe(true);
  expect(entry?.getAttribute("type")).not.toBe("module");
});

test.each([
  '<script data-note="a > b" src="./$WEBAPIS/webapis/webapis.js"></script>',
  "<SCRIPT SRC='$WEBAPIS/webapis/webapis.js'></SCRIPT>",
  '<script src = "$WEBAPIS/webapis/webapis.js"></script>',
])("removes the Samsung bootstrap with valid HTML syntax: %s", (bootstrap) => {
  const file = join(source, "index.html");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      '<script src="$WEBAPIS/webapis/webapis.js"></script>',
      bootstrap,
    ),
  );
  const html = readFileSync(join(stage("webos"), "index.html"), "utf8");
  expect(html).not.toContain("$WEBAPIS");
});

test("bootstrap removal cannot assemble a new script from malformed markup", () => {
  const file = join(source, "index.html");
  const malformed =
    '<scr<script src="$WEBAPIS/webapis/webapis.js"></script>' +
    'ipt id="injected">window.injected = true;</script>';
  writeFileSync(file, readFileSync(file, "utf8").replace("</body>", `${malformed}</body>`));
  const html = readFileSync(join(stage("webos"), "index.html"), "utf8");
  const page = new DOMParser().parseFromString(html, "text/html");
  expect(page.querySelector("script#injected") === null).toBe(true);
  expect(Array.from(page.scripts, (script) => script.getAttribute("src"))).toEqual([
    "./assets/app.js",
  ]);
});

test.each(["webos", "titan", "vidaa", "vizio", "vega"])(
  "%s has explicit candidate identity without Samsung sockets, signatures or demo content",
  (target) => {
    const destination = stage(target);
    expect(readFileSync(join(destination, "index.html"), "utf8")).toContain(
      `<meta name="openiptv-platform" content="${target}">`,
    );
    const identity = JSON.parse(
      readFileSync(join(destination, "platform-release.json"), "utf8"),
    );
    expect(identity).toMatchObject({
      target,
      version: "1.2.3",
      status: "candidate",
      experimental: true,
      hardwareVerified: false,
      storePublished: false,
    });
    for (const excluded of [
      "config.xml",
      "$WEBAPIS",
      "wasm",
      "remote",
      "demo",
      "author-signature.xml",
    ]) {
      expect(existsSync(join(destination, excluded))).toBe(false);
    }
  },
);

test("stale builds and unknown targets fail before creating a package", () => {
  expect(() => stage("webos", "2.0.0")).toThrow("missing or stale");
  expect(() => stage("__proto__")).toThrow("Unknown TV target");
});

test("staging refuses an existing output instead of mixing releases", () => {
  stage("titan");
  expect(() => stage("titan")).toThrow("already exists");
});

test("a platform package cannot become the source of another package", () => {
  const first = stage("titan");
  expect(() =>
    stageTVApp({
      source: first,
      destination: join(directory, "second"),
      target: "webos",
      version: "1.2.3",
    }),
  ).toThrow("shared browser build");
});

test.each([
  ["titan", "OpenIPTV-titan-experimental.zip"],
  ["vidaa", "OpenIPTV-vidaa-experimental.zip"],
  ["vizio", "OpenIPTV-vizio-experimental.zip"],
  ["vega", "OpenIPTV-vega-experimental-kit.zip"],
])(
  "%s downloads retain experimental labels through the archive and checksum boundary",
  async (target, name) => {
    mkdirSync(join(directory, "docs"));
    mkdirSync(join(directory, "platforms/vega"), { recursive: true });
    writeFileSync(join(directory, "package.json"), JSON.stringify({ version: "1.2.3" }));
    writeFileSync(join(directory, "LICENSE"), "Fixture licence.");
    writeFileSync(join(directory, "docs/tv-platforms.md"), "Fixture installation guide.");
    writeFileSync(join(directory, "platforms/vega/README.md"), "Fixture SDK wrapper.");
    const output = join(directory, "release");
    const entries = await packagePorts({ targets: [target], source, output, root: directory });
    const bytes = readFileSync(join(output, name));
    const checksum = createHash("sha256").update(bytes).digest("hex");
    expect(entries).toEqual([
      {
        target,
        name,
        installable: false,
        experimental: true,
        bytes: bytes.length,
        sha256: checksum,
      },
    ]);
    expect(readFileSync(join(output, `${name}.sha256`), "utf8")).toBe(`${checksum}  ${name}\n`);
    expect(JSON.parse(readFileSync(join(output, "OpenIPTV-ports.json"), "utf8"))).toMatchObject(
      {
        version: "1.2.3",
        experimental: true,
        artifacts: entries,
      },
    );
    const identity = JSON.parse(
      execFileSync("unzip", ["-p", join(output, name), "platform-release.json"], {
        encoding: "utf8",
      }),
    );
    expect(identity).toMatchObject({ target, version: "1.2.3", experimental: true });
  },
);
