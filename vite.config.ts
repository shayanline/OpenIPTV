/// <reference types="vitest/config" />

import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { devRemoteBridge } from "./scripts/dev-remote-bridge.mjs";
import { handleHttpRelay } from "./scripts/http-relay.mjs";
import { changelogHistory } from "./scripts/update-manifest.mjs";

const pkg = JSON.parse(readFileSync("./package.json", "utf8"));
const releaseHistory = changelogHistory(readFileSync("./CHANGELOG.md", "utf8"), pkg.version);

export default defineConfig({
  plugins: [
    react(),
    {
      name: "openiptv-build-identity",
      transformIndexHtml() {
        return [
          {
            tag: "meta",
            attrs: { name: "openiptv-build-version", content: pkg.version },
            injectTo: "head",
          },
        ];
      },
    },
    devRemoteBridge(),
    {
      // The widget runs its bundle from the filesystem, where a Tizen 5.5 set reports no MIME
      // type and Chromium will not run an ES module without one. A classic script, deferred so
      // it still runs after the document is parsed, has no such requirement.
      name: "openiptv-classic-script",
      apply: "build",
      // In a build the bare "hls.js" import is never used, so it resolves to nothing rather
      // than being inlined; the library ships as its own file. See services/hlsLoader.
      config: () => ({
        resolve: { alias: [{ find: /^hls\.js$/, replacement: "/src/services/hlsStub.ts" }] },
      }),
      transformIndexHtml: {
        order: "post",
        handler: (html: string) =>
          html
            .replace(/<script type="module" crossorigin src=/g, "<script defer src=")
            .replace(/<link rel="stylesheet" crossorigin /g, '<link rel="stylesheet" '),
      },
    },
    {
      name: "openiptv-http-relay",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (!handleHttpRelay(request, response)) next();
        });
      },
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          if (!handleHttpRelay(request, response)) next();
        });
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_CHANGELOG_HISTORY__: JSON.stringify(releaseHistory),
  },
  // The TV loads the app from the filesystem inside the widget, so every asset
  // reference has to be relative. An absolute /assets/... path resolves to the
  // device root and 404s.
  base: "./",
  experimental: {
    // Classic script assets are requested after startup, when currentScript is null.
    renderBuiltUrl: (_filename, { hostType }) => ({ relative: hostType !== "js" }),
  },
  build: {
    outDir: "dist",
    // The oldest engine a supported set runs is Chromium 69, on the 2020 models. 2021 is
    // 76, and optional chaining and nullish coalescing did not arrive until 80, so es2019
    // is what keeps the bundle parseable on both. scripts/tv/platforms.json holds the whole
    // matrix and is the only place it is written down; this comment used to say 76 was the
    // oldest, which was a year and one engine wrong.
    //
    // Syntax only. esbuild lowers `?.` and `??`, and leaves Array.at and Object.hasOwn
    // exactly where they are, so a method the old engine lacks still ships and still
    // throws. scripts/tv/engine-parity.mjs is what catches those, by running the built app
    // in a real Chromium 69.
    target: "es2019",
    // The stylesheet needs the same treatment and does not inherit it: `target` above
    // governs JavaScript only, and left unset the CSS is minified for a modern browser.
    // This lowers what can be lowered, such as modern colour syntax and nesting.
    //
    // It does not, and cannot, do anything about flex gap, which is a layout behaviour
    // rather than a syntax: nothing can rewrite it into something Chromium 76 understands.
    // That is handled at the foot of styles/app.css against a measured capability class.
    cssTarget: "chrome69",
    assetsInlineLimit: 0,
    modulePreload: false,
    rolldownOptions: {
      transform: {
        define: {
          "import.meta.url": "__openiptvScriptUrl",
          "import.meta.resolve": "undefined",
        },
      },
      output: {
        format: "iife",
        codeSplitting: false,
        intro:
          "const __openiptvScriptUrl = document.currentScript ? document.currentScript.src : document.baseURI;",
      },
    },
    // One stylesheet file beside the script, as before, rather than CSS injected by it.
    cssCodeSplit: false,
    chunkSizeWarningLimit: 1500,
  },
  server: { port: 5173, host: true },

  /*
   * Tests run through Vite rather than through node --test.
   *
   * The previous arrangement leaned on Node's own type stripping and on Node resolving the
   * imports, and the second of those quietly decided what could be tested at all: everything
   * under src/ imports its neighbours without a file extension, which Node's ESM resolver
   * refuses, so only modules whose every relative import was a type import could be loaded.
   * The four that had tests qualified by luck rather than by design, and player.ts, the
   * stores and the logo cache could not have been tested without rewriting their imports.
   *
   * Vite resolves the same way the application does, so a test can import anything the app
   * can. jsdom is there for the modules that touch the document, which on a browser and a
   * television is most of the interesting ones.
   */
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
  },
});
