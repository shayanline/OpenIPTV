import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connect, findChrome } from "./tv/cdp.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = join(root, "build/google-play");
mkdirSync(out, { recursive: true });
for (const density of ["xhdpi", "xxxhdpi"]) {
  mkdirSync(join(root, `android/app/src/main/res/drawable-${density}`), { recursive: true });
}
const profile = mkdtempSync(join(out, "chrome-"));
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face {font-family:Brand;src:url("/fonts/GoogleSans-Latin-SemiBold.woff2");font-weight:600;}
* {box-sizing:border-box;}
html,body {margin:0;width:100%;height:100%;overflow:hidden;}
body {background:radial-gradient(ellipse at 4% 0%,#163d43 0%,transparent 64%),radial-gradient(ellipse at 100% 110%,#172641 0%,transparent 60%),#0a0a0b;color:#f5f5f7;font-family:Brand,sans-serif;font-weight:600;}
main {width:100%;height:100%;display:flex;align-items:center;justify-content:center;gap:4vw;padding:7vw;}
img {width:21.5vw;height:21.5vw;flex:none;}
h1 {margin:0;font-size:10.5vw;line-height:1;letter-spacing:-0.04em;white-space:nowrap;}
</style></head><body><main><img src="/icon.png" alt=""><h1>OpenIPTV</h1></main></body></html>`;
const files = new Map([
  ["/icon.png", ["public/icon.png", "image/png"]],
  ["/fonts/GoogleSans-Latin-SemiBold.woff2", [
    "public/fonts/GoogleSans-Latin-SemiBold.woff2",
    "font/woff2",
  ]],
]);
const server = createServer(async (request, response) => {
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html);
    return;
  }
  const file = files.get(request.url);
  if (!file) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": file[1] });
  response.end(await readFile(join(root, file[0])));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const child = spawn(findChrome(), [
  "--headless=new",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "--hide-scrollbars",
  "--no-first-run",
  "--no-default-browser-check",
  "about:blank",
], { stdio: "ignore" });
let cdp;
try {
  const portFile = join(profile, "DevToolsActivePort");
  for (let attempt = 0; !existsSync(portFile) && attempt < 200; attempt++) {
    await setTimeout(50);
  }
  const port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
  cdp = await connect(port);
  await cdp.send("Page.enable");
  const loaded = new Promise((resolve) => cdp.on("Page.loadEventFired", resolve));
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });
  await loaded;
  await cdp.send("Runtime.evaluate", {
    expression: "(async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images,image=>image.decode()));return true;})()",
    awaitPromise: true,
  });
  async function capture(width, height, file, scale = 1) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width, height, deviceScaleFactor: 1, mobile: false,
    });
    const { data } = await cdp.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width, height, scale },
    });
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log(`${file}: ${width * scale}x${height * scale}`);
  }
  await capture(1024, 500, join(out, "feature-graphic.png"));
  await capture(1280, 720, join(out, "tv-banner.png"));
  await capture(1280, 720, join(root, "android/app/src/main/res/drawable-xhdpi/tv_banner_artwork.png"), 0.25);
  await capture(1280, 720, join(root, "android/app/src/main/res/drawable-xxxhdpi/tv_banner_artwork.png"), 0.5);
} finally {
  cdp?.close();
  child.kill();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
