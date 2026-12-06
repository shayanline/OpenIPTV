#!/usr/bin/env node
/**
 * The fifteen README images, captured from the running application.
 *
 * A README that describes an interface in prose asks the reader to imagine it. These captures let
 * somebody decide quickly whether this is the application they want. They cover Live TV, Movies,
 * Series, Continue watching, setup, settings and the phone dashboard.
 *
 * They are captured rather than drawn, from the built application walking its real screens, so they
 * cannot quietly stop matching the way a hand made mockup does. Rerun after any interface change:
 *
 *   npm run build && npm run screenshots
 *
 * The playlist is the invented one in present.mjs, shared with the store assets so the pictures in
 * the README and the pictures in Samsung's listing show the same application. No real broadcaster
 * appears in either.
 *
 * One honest limitation, the same one docs/publishing.md records for the store. On a television the
 * video is on a hardware plane underneath the page, and here in a headless browser there is no
 * stream at all, so there is no picture to photograph behind the interface. The README discloses
 * this and identifies the fictional content and example playback reports.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { connect, findChrome } from "./tv/cdp.mjs";
import { driver } from "./tv/harness.mjs";
import { SEED, host } from "./present.mjs";
import { screenshotResponse, screenshotSeed } from "./screenshots-fixture.mjs";

const OUT = "docs/screenshots";
const PORT = 4600; // not store-assets' 4599, so both can run at once
const CHROME_PORT = 9334;
const WIDTH = 1920;
const HEIGHT = 1080;
const VERSION = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
const TV_REMOTE_SHIM = `(() => {
  window.webapis = { avplay: {}, network: { getIp: () => "192.168.1.42" } };
  let random = 1;
  crypto.getRandomValues = (values) => {
    for (let index = 0; index < values.length; index += 1) values[index] = random++;
    return values;
  };
  window.Worker = class {
    postMessage(message) {
      if (message.type !== "start") return;
      setTimeout(() => this.onmessage?.({
        data: { type: "listening", address: message.address, port: message.port },
      }), 0);
    }
    terminate() {}
  };
})()`;
const PLAYBACK_SHIM = `(() => {
  let state = "NONE";
  document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "html,body{background:#000!important}#avplay-surface{visibility:hidden!important}";
    document.head.appendChild(style);
  });
  window.webapis = {
    avplay: {
      getState: () => state,
      open: () => { state = "IDLE"; },
      stop: () => { state = "IDLE"; },
      close: () => { state = "NONE"; },
      setDisplayRect() {},
      setDisplayMethod() {},
      setStreamingProperty() {},
      setBufferingParam() {},
      setTimeoutForBuffering() {},
      setListener() {},
      prepareAsync: (ok) => { state = "READY"; setTimeout(ok, 0); },
      play: () => { state = "PLAYING"; },
      getCurrentTime: () => 1000,
      getCurrentStreamInfo: () => [
        { index: 0, type: "VIDEO", extra_info: JSON.stringify({
          Width: 1920, Height: 1080, FourCC: "H264", Bit_rate: 4500000, Frame_rate: 50,
        }) },
        { index: 1, type: "AUDIO", extra_info: JSON.stringify({ FourCC: "AAC" }) },
      ],
      getStreamingProperty: (key) => key === "CURRENT_BANDWIDTH"
        ? "4500000" : key === "AVAILABLE_BITRATE" ? "1500000|3000000|4500000" : "",
      getVideoSeamlessInfo: () => ({ scan_type: 1, rotation_degree: 0 }),
    },
    network: { getIp: () => "192.168.1.42" },
  };
})()`;

const chrome = findChrome();
if (!chrome) {
  console.error("No Chrome or Chromium was found, and this needs one to draw with.");
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });
const server = await host("dist", PORT);

const browser = spawn(
  chrome,
  [
    `--remote-debugging-port=${CHROME_PORT}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    "--headless=new",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-sandbox",
    // A fresh profile every run, so nothing is photographed out of last run's disk cache and the
    // first shot really is a first run.
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "openiptv-shots-"))}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
await sleep(1500);

const cdp = await connect(CHROME_PORT);
await cdp.send("Page.enable");
await cdp.send("Runtime.enable");
await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    const RealDate = Date;
    const fixed = new RealDate("2026-10-02T10:00:00").valueOf();
    window.Date = class extends RealDate {
      constructor(...values) { super(...(values.length ? values : [fixed])); }
      static now() { return fixed; }
    };
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
      document.head.appendChild(style);
    });
  })()`,
});
await cdp.send("Emulation.setDeviceMetricsOverride", {
  width: WIDTH,
  height: HEIGHT,
  deviceScaleFactor: 1,
  mobile: false,
});

const app = driver(cdp, PORT);
const renderedArtwork = new Map();

// Rasterize original SVG art so the app receives ordinary provider image bitmaps.
function renderArtwork(svg) {
  if (!renderedArtwork.has(svg)) {
    const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
    renderedArtwork.set(
      svg,
      app.evaluate(`new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext("2d").drawImage(image, 0, 0);
        resolve(canvas.toDataURL("image/png").split(",")[1]);
      };
      image.onerror = () => reject(new Error("The original demo artwork could not render."));
      image.src = ${JSON.stringify(source)};
    })`),
    );
  }
  return renderedArtwork.get(svg);
}

/**
 * Capture the screen, having first checked it is the screen that was asked for.
 *
 * The check is the point. A walk that misses a key press carries on and photographs whatever was
 * still open, and plausible pictures of the wrong screens are worse than a failure, because
 * nobody looks twice at a README image. `expect` is text, or a list of texts, that must be on
 * screen.
 */
async function shoot(name, expect, width = WIDTH, height = HEIGHT) {
  await app.evaluate("document.fonts ? document.fonts.ready.then(() => true) : true");
  await sleep(600);
  const expected = Array.isArray(expect) ? expect : [expect];
  for (const text of expected) {
    const showing = await app.evaluate(
      `document.body.innerText.includes(${JSON.stringify(text)})`,
    );
    if (!showing) {
      throw new Error(`Expected "${text}" on screen for ${name}.`);
    }
  }
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  const bytes = Buffer.from(data, "base64");
  writeFileSync(`${OUT}/${name}.png`, bytes);
  console.log(`  ${name}.png  ${width}x${height}  ${Math.round(bytes.length / 1024)}KB`);
}

/** Activate an application control by its accessible label. */
const keyed = async (label) => {
  const selector =
    label === "Search" ? ".section-search" : `[aria-label=${JSON.stringify(label)}]`;
  const hit = await app.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find(element => element.matches("button") && element.getClientRects().length);
    if (!el || el.disabled) return false;
    el.click();
    return true;
  })()`);
  if (!hit) throw new Error(`No visible control labelled "${label}".`);
};

const clickControl = async (selector) => {
  await app.waitFor(`(() => {
    const control = document.querySelector(${JSON.stringify(selector)});
    return !!control && !control.disabled;
  })()`);
  await app.evaluate(`(() => {
    const control = document.querySelector(${JSON.stringify(selector)});
    control.focus();
    return true;
  })()`);
  await app.frame();
  await app.evaluate(`(() => {
    const control = document.querySelector(${JSON.stringify(selector)});
    control.click();
    return true;
  })()`);
  await app.frame();
};

const selectCategory = async (name) => {
  const found = await app.evaluate(`(() => {
    const button = [...document.querySelectorAll(".vod-category")]
      .find((item) => item.querySelector(".vod-category-name")?.textContent.trim() === ${JSON.stringify(name)});
    if (!button) return false;
    button.focus();
    button.click();
    return true;
  })()`);
  if (!found) throw new Error(`No VOD category named "${name}".`);
  await app.frame();
};

console.log(`\nFifteen screenshots, from the built application on port ${PORT}:`);

/*
 * Everything below runs inside a try, and the reason is a failure that wasted a run rather than
 * reporting itself.
 *
 * A shot whose assertion fails throws, and when the cleanup sat at the end of the file the throw
 * skipped it, leaving Chrome alive and still holding the debugging port. The next run connected to
 * that survivor instead of starting a browser: it inherited the previous run's seeded localStorage
 * and whatever screen it had been left on, so the first shot failed claiming the first run screen
 * was missing, which was true and had nothing to do with the code that had just been changed.
 */
try {
  // 1. What a viewer sees on a television before the seed exists, including local Remote access.
  const { identifier: onboardingShim } = await cdp.send(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source: TV_REMOTE_SHIM,
    },
  );
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/` });
  await sleep(2000);
  await shoot("01-first-run", "playlist");
  await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: onboardingShim });

  // From here on, a playlist exists.
  await app.evaluate(SEED);
  await cdp.send("Page.reload");
  await sleep(5000);
  await app.waitFor(
    "document.querySelector('.panel:not(.away) .list .row-label')?.textContent === 'News One'",
  );

  // 2. The channel list, which is the screen the application opens on and the one used most.
  await shoot("02-channels", "News One");

  // 3. The categories the playlist declared, which is the rail rather than a claim in the README.
  await app.press("ArrowLeft", 37);
  await app.press("ArrowDown", 40);
  await shoot("03-categories", "Sport One");

  /*
   * 4. Search, the feature least likely to be found on its own.
   *
   * The query goes in as character events rather than by setting the field's value, because React
   * tracks the value it last wrote and an assignment leaves its tracker thinking nothing changed, so
   * no results ever appear. The store script learnt this the same way.
   */
  await app.press("ArrowRight", 39);
  await keyed("Search");
  await app.waitFor("!!document.querySelector('.search-field')");
  for (const character of "news") {
    await cdp.send("Input.dispatchKeyEvent", { type: "char", text: character });
  }
  await sleep(600);
  await shoot("04-search", ["Search", "News"]);

  // 5. Favourites, which only exists as a category once something is in it, so the green key has to
  //    be pressed on a channel before there is anything to photograph.
  await app.evaluate(SEED);
  await cdp.send("Page.reload");
  await app.waitFor(
    "document.querySelector('.panel:not(.away) .list .row-label')?.textContent === 'News One'",
  );
  await app.press("Green", 404);
  await sleep(4200);
  const openedFavourites = await app.evaluate(`(() => {
    const row = [...document.querySelectorAll('.rail .row')]
      .find((element) => element.textContent.includes('Favourites'));
    if (!row) return false;
    row.click();
    return true;
  })()`);
  if (!openedFavourites) throw new Error("No Favourites category after saving News One.");
  await shoot("05-favourites", ["Favourites", "News One"]);

  // 6. Settings, on the section carrying compatibility mode. Asserted on the label the interface
  //    actually shows, so the screenshot follows the same visible wording as the TV walk.
  //
  //    The wait is for the "Added to favourites" message from the shot above, which outlives the
  //    screen that raised it and otherwise sits in the middle of this one looking like a caption to
  //    a settings page it has nothing to do with.
  await sleep(4000);
  const { identifier: settingsShim } = await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: TV_REMOTE_SHIM,
  });
  await cdp.send("Page.reload");
  await sleep(2600);
  await keyed("Settings");
  await sleep(500);
  if (!(await app.clickText("Playback"))) {
    throw new Error("No Playback section in Settings, so the section it moved to is unknown.");
  }
  await shoot("06-settings", ["Compatibility mode", "Auto", "Fit", "Fill", "Stretch"]);

  // 7. Category management, where every playlist owns its own visibility and search controls.
  if (!(await app.clickText("Content & playlists"))) {
    throw new Error(
      "No Playlists section in Settings, so category management cannot be shown.",
    );
  }
  await sleep(400);
  await app.press("ArrowRight", 39);
  await app.waitFor("!document.querySelector('.sheet-rail.focused')");
  await clickControl('[data-settings-focus="manage-playlists"]');
  await clickControl('[data-settings-focus="playlist-open-pl-1"]');
  await app.waitFor("!!document.querySelector('.lineup-manager')");
  await shoot("07-category-management", [
    "Content management (Live)",
    "Categories",
    "News",
    "Sport",
  ]);
  await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: settingsShim });

  // 8. Playback information, enabled before the reload so it appears as soon as a channel is chosen.
  await app.evaluate(`(() => {
  const key = "openiptv.settings";
  const settings = JSON.parse(localStorage.getItem(key) || "{}");
  settings.showPlaybackStats = true;
  localStorage.setItem(key, JSON.stringify(settings));
})()`);
  const { identifier: playbackShim } = await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: PLAYBACK_SHIM,
  });
  await cdp.send("Page.reload");
  await app.waitFor(
    "document.querySelector('.panel:not(.away) .list .row-label')?.textContent === 'News One'",
  );
  const playbackReports = await app.evaluate(
    `window.webapis?.avplay?.getCurrentStreamInfo?.()[0]?.extra_info || ""`,
  );
  if (!playbackReports) throw new Error("The playback screenshot has no engine reports.");
  await app.press("Enter", 13);
  await app.waitFor("window.webapis?.avplay?.getState?.() === 'PLAYING'");
  await sleep(1500);
  await shoot("08-playback-information", "1920 × 1080");
  await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: playbackShim });

  // 9 and 10. The phone sized Remote access page, with its management view and Smart Remote.
  const remoteState = {
    revision: 4,
    locale: "en",
    direction: "ltr",
    labels: {},
    localeOptions: [{ id: "en", label: "English" }],
    settings: {
      locale: "en",
      fontSizeId: "m",
      showNumbers: true,
      showLogos: true,
      aspectId: "auto",
      showClock: true,
      resumeLast: true,
      sortAlphabetically: false,
      compatibility: false,
      showPlaybackStats: false,
    },
    playlists: [
      {
        id: "example",
        name: "Example",
        source: { kind: "m3u", url: "https://example.com/playlist.m3u" },
        sourceVersion: 1,
      },
      {
        id: "family",
        name: "Family channels",
        source: { kind: "m3u", url: "https://example.com/family.m3u" },
        sourceVersion: 1,
      },
    ],
    activePlaylistId: "example",
    setup: { name: "", source: { kind: "m3u", url: "" } },
    devices: [
      { id: "readme-device", name: "Living room phone", createdAt: 1, lastUsedAt: Date.now() },
    ],
    about: { version: VERSION, repository: "https://github.com/shayanline/OpenIPTV" },
    operation: { loading: false, error: "", errorKey: "", errorDetail: "" },
  };
  cdp.on("Fetch.requestPaused", async ({ requestId, request }) => {
    const fixture = screenshotResponse(request.url);
    const artwork = fixture?.type === "image/svg+xml";
    const body = artwork
      ? await renderArtwork(fixture.body)
      : Buffer.from(fixture ? fixture.body : JSON.stringify(remoteState)).toString("base64");
    await cdp.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [
        {
          name: "Content-Type",
          value: artwork ? "image/png" : (fixture?.type ?? "application/json"),
        },
      ],
      body,
    });
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/state" }] });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 430,
    height: 900,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/remote/index.html` });
  await sleep(800);
  await app.evaluate(
    `localStorage.setItem("openiptv.remote", JSON.stringify({ deviceId: "readme-device", credential: "readme" }))`,
  );
  await cdp.send("Page.reload");
  await sleep(1200);
  await app.evaluate('location.hash = "#playlists/list"');
  await app.waitFor("!!document.querySelector('.manage-page[data-page=\"playlists\"]')");
  await shoot("09-remote-access", ["Saved playlists", "Family channels"], 430, 900);
  await clickControl('[data-action="open-remote"]');
  await app.waitFor("!document.querySelector('[data-remote-overlay]').hidden");
  await shoot("10-smart-remote", "Smart Remote", 430, 900);

  // Capture the real VOD surfaces with a separate local catalogue, leaving shared test data intact.
  await cdp.send("Fetch.enable", {
    patterns: [{ urlPattern: "*/readme/player_api.php*" }, { urlPattern: "*/readme/art/*" }],
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/` });
  await app.waitFor("!!document.querySelector('.app-navigation')");
  await app.evaluate(screenshotSeed(PORT));
  await cdp.send("Page.reload");
  await app.waitFor("!!document.querySelector('[aria-label=\"Movies\"]')");
  await keyed("Movies");
  await app.waitFor("!!document.querySelector('.vod-category')");
  await selectCategory("Adventure");
  await app.waitFor("document.querySelectorAll('.poster-art > canvas').length >= 12");
  await shoot("11-movies", ["Tideglass", "The Quiet Meridian", "Adventure"]);

  await clickControl(".poster-card");
  await app.waitFor("!!document.querySelector('.vod-details.loaded')");
  await shoot("12-movie-details", ["Tideglass", "Resume", "cartographer"]);
  await app.press("Escape", 27);

  await keyed("Series");
  await app.waitFor("document.querySelectorAll('.poster-art > canvas').length >= 12");
  await shoot("13-series", ["Series", "The Glass Harbour"]);
  await clickControl(".poster-card");
  await app.waitFor("!!document.querySelector('.series-details.loaded')");
  if (!(await app.clickText("Episodes"))) throw new Error("No Episodes action in Series.");
  await app.waitFor("document.querySelectorAll('.episode-row').length >= 4");
  await shoot("14-series-episodes", ["The Glass Harbour", "New Coordinates", "Season 1"]);
  await app.press("Escape", 27);
  await app.press("Escape", 27);

  await keyed("Movies");
  await app.waitFor(`Array.from(document.querySelectorAll(".vod-category-name"))
    .some((item) => item.textContent.trim() === "Continue watching")`);
  await selectCategory("Continue watching");
  await app.waitFor("!!document.querySelector('.poster-progress')");
  await shoot("15-continue-watching", ["Continue watching", "Tideglass"]);

  console.log(`\nAll fifteen are in ${OUT}/, and the README shows them.\n`);
} finally {
  cdp.close();
  browser.kill();
  server.close();
}
