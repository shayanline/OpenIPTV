import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createGuideProcessor, type GuideRequest } from "../src/services/guideBuilder";

const PLAYLIST = "http://list.example/a.m3u";
const GUIDE = "http://guide.example/epg.xml.gz";
const NOW = new Date("2026-12-25T12:00:00Z");
const at = (hours: number) => NOW.getTime() / 1000 + hours * 3600;
const stamp = (seconds: number) =>
  `${new Date(seconds * 1000).toISOString().replace(/[-:T]/g, "").slice(0, 14)} +0000`;
const show = (channel: string, from: number, to: number, title: string) =>
  `<programme start="${stamp(at(from))}" stop="${stamp(at(to))}" channel="${channel}"><title>${title}</title></programme>`;

const M3U = (days = 3) =>
  [
    `#EXTM3U x-tvg-url="${GUIDE}"`,
    `#EXTINF:-1 tvg-id="one" group-title="News" catchup="flussonic" catchup-days="${days}",One`,
    "http://tv.example/one/index.m3u8?token=secret",
    '#EXTINF:-1 group-title="News",Two',
    "http://tv.example/two/index.m3u8?token=secret",
    '#EXTINF:-1 tvg-id="missing" group-title="News",Three',
    "http://tv.example/three/index.m3u8",
  ].join("\n");
const XML = `<tv><channel id="one"/><channel id="2"><display-name>two</display-name></channel>${[
  show("one", -80, -79, "Before the archive"),
  show("one", -5, -4, "Morning film"),
  show("one", -1, 1, "On now"),
  show("one", 1, 2, "Next"),
  show("2", -3, -2, "Not recorded"),
].join("")}</tv>`;

let disk = new Map<string, Blob | string>();
let diskWorks = true;
let requests: string[] = [];
let guideAnswer: (url: string, init?: RequestInit) => Response | Promise<Response>;
let playlistText = M3U();

async function start() {
  vi.resetModules();
  // An app from an earlier test may still be saving, and it saves to its own.
  const kept = disk;
  vi.doMock("../src/services/personalDisk", () => ({
    readLineup: async () => null,
    writeLineup: async () => {},
  }));
  vi.doMock("../src/services/disk", () => ({
    read: async (key: string) => kept.get(key) ?? null,
    write: async (key: string, value: Blob | string) => {
      if (!diskWorks) return false;
      kept.set(key, value);
      return true;
    },
    forget: async (doomed: (key: string) => boolean) => {
      for (const key of [...kept.keys()]) if (doomed(key)) kept.delete(key);
      return 0;
    },
    forgetAll: async () => kept.clear(),
  }));
  const { useSettings } = await import("../src/stores/settings");
  const { useChannels } = await import("../src/stores/channels");
  const { useLibrary } = await import("../src/stores/library");
  const { useLineup } = await import("../src/stores/lineup");
  if (!useSettings.getState().playlists.length) {
    useSettings.getState().addPlaylist("Test", { kind: "m3u", url: PLAYLIST });
  }
  const playlist = useSettings.getState().playlists[0];
  useLibrary.getState().selectPlaylist(playlist);
  await useChannels.getState().load();
  const guide = async (index: number) => {
    const channel = useLineup.getState().channels[index];
    await useLibrary.getState().loadGuide(channel);
    return useLibrary.getState().guideFor(channel.id);
  };
  return { guide, useLibrary, useLineup, useChannels, useSettings, playlist };
}

const saved = () =>
  vi.waitFor(() =>
    expect([...disk.keys()].some((key) => /^guide:.*:index$/.test(key))).toBe(true),
  );
const fetched = (part: string) => requests.filter((url) => url.includes(part)).length;

beforeEach(() => {
  vi.setSystemTime(NOW);
  localStorage.clear();
  disk = new Map();
  diskWorks = true;
  requests = [];
  playlistText = M3U();
  guideAnswer = () => new Response(gzipSync(XML));
  vi.stubGlobal("requestIdleCallback", (work: () => void) => setTimeout(work, 0));
  vi.stubGlobal("cancelIdleCallback", clearTimeout);
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    requests.push(String(input));
    return String(input) === PLAYLIST
      ? new Response(playlistText)
      : guideAnswer(String(input), init);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a playlist channel shows its programmes and plays the ones recorded", async () => {
  const app = await start();
  const guide = await app.guide(0);
  expect(guide.state).toBe("loaded");
  expect(guide.items.map((item) => [item.title, !!item.target])).toEqual([
    ["Morning film", true],
    ["On now", false],
    ["Next", false],
  ]);
  expect(guide.current?.title).toBe("On now");
  expect(guide.next?.title).toBe("Next");
  const target = guide.items[0].target;
  expect(target).toMatchObject({
    mode: "finite",
    kind: "catchup",
    name: "Morning film",
    group: "One",
    url: `http://tv.example/one/index-${at(-5)}-3600.m3u8?token=secret`,
    fallbackUrl: `http://tv.example/one/timeshift_abs-${at(-5)}.m3u8?token=secret`,
  });
  expect(JSON.stringify(target?.progress)).not.toContain("secret");
  expect(target?.id).not.toContain("tv.example");
});

test("a channel without an id is found by name, and one the guide lacks is empty", async () => {
  const app = await start();
  expect((await app.guide(1)).items.map((item) => [item.title, !!item.target])).toEqual([
    ["Not recorded", false],
  ]);
  expect((await app.guide(2)).state).toBe("empty");
  expect(fetched("guide.example")).toBe(1);
});

test("the next launch reads the guide from disk", async () => {
  await (await start()).guide(0);
  await saved();
  const app = await start();
  expect((await app.guide(0)).items).toHaveLength(3);
  expect(fetched("guide.example")).toBe(1);
});

test("an old guide is shown while a newer one is fetched", async () => {
  await (await start()).guide(0);
  await saved();
  vi.setSystemTime(NOW.getTime() + 13 * 3600 * 1000);
  const app = await start();
  expect((await app.guide(0)).state).toBe("loaded");
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(2));
});

test("without room on disk the guide lasts for the session only", async () => {
  diskWorks = false;
  const app = await start();
  expect((await app.guide(0)).items).toHaveLength(3);
  await (await start()).guide(0);
  expect(fetched("guide.example")).toBe(2);
});

test("a guide that fails says so without its address, and can be tried again", async () => {
  guideAnswer = () => new Response("<html>gone</html>");
  const app = await start();
  const guide = await app.guide(0);
  expect(guide).toEqual({ state: "failed", items: [] });
  guideAnswer = () => new Response(gzipSync(XML));
  // Browsing past it does not ask at once, and a viewer pressing Retry does.
  expect((await app.guide(0)).state).toBe("failed");
  expect(fetched("guide.example")).toBe(1);
  const channel = app.useLineup.getState().channels[0];
  await app.useLibrary.getState().loadGuide(channel, true);
  expect(app.useLibrary.getState().guideFor(channel.id).state).toBe("loaded");
});

/** Have the guide server answer when told to, and as it would at that time. */
function heldGuide() {
  const waiting: (() => void)[] = [];
  const answer = guideAnswer;
  guideAnswer = (url, init) =>
    new Promise<Response>((resolve, reject) => {
      waiting.push(() => resolve(answer(url, init)));
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  return () => {
    for (const release of waiting.splice(0)) release();
  };
}

test("channels asked for during the download all get their guide from it", async () => {
  const release = heldGuide();
  const app = await start();
  const [one, two] = app.useLineup.getState().channels;
  const load = app.useLibrary.getState().loadGuide;
  const both = [load(one), load(two)];
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  expect(app.useLibrary.getState().guideFor(one.id).state).toBe("loading");
  release();
  await Promise.all(both);
  expect(app.useLibrary.getState().guideFor(one.id).state).toBe("loaded");
  expect(app.useLibrary.getState().guideFor(two.id).state).toBe("loaded");
  expect(fetched("guide.example")).toBe(1);
});

test("a guide that ended before today is not shown in place of a new one", async () => {
  await (await start()).guide(0);
  await saved();
  vi.setSystemTime(NOW.getTime() + 72 * 3600 * 1000);
  guideAnswer = () => new Response(gzipSync(`<tv>${show("one", 71, 73, "Days later")}</tv>`));
  const guide = await (await start()).guide(0);
  expect(guide.current?.title).toBe("Days later");
});

test("a newer guide replaces the one on screen when it arrives", async () => {
  const guideOf = (...shows: string[]) => new Response(gzipSync(`<tv>${shows.join("")}</tv>`));
  guideAnswer = () => guideOf(show("one", 2, 30, "Long night"));
  await (await start()).guide(0);
  await saved();
  vi.setSystemTime(NOW.getTime() + 13 * 3600 * 1000);
  guideAnswer = () => guideOf(show("one", 12, 20, "New"));
  const app = await start();
  expect((await app.guide(0)).current?.title).toBe("Long night");
  await vi.waitFor(() => expect(app.useLibrary.getState().guideRevision).toBe(1));
  expect((await app.guide(0)).current?.title).toBe("New");
});

test("half a guide does not replace yesterday's whole one", async () => {
  let broken = false;
  twoFiles((file) => {
    if (!file && broken) return new Response("", { status: 503 });
    const two = `<channel id="2"><display-name>Two</display-name></channel>`;
    return new Response(
      `<tv>${file ? two + show("2", 2, 40, "B") : show("one", 2, 40, "Long")}</tv>`,
    );
  });
  expect((await (await start()).guide(0)).state).toBe("loaded");
  await saved();
  broken = true;
  vi.setSystemTime(NOW.getTime() + 13 * 3600 * 1000);
  const app = await start();
  await app.guide(0);
  await vi.waitFor(() => expect(fetched(FILES[1])).toBe(2));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect((await app.guide(0)).items.map((item) => item.title)).toEqual(["Long"]);
  expect((await app.guide(1)).items.map((item) => item.title)).toEqual(["B"]);
});

test("a viewer's own name for a channel leaves its guide alone", async () => {
  const app = await start();
  await app.guide(1);
  const { applyLineupMutation } = await import("../src/stores/lineup");
  const { channelRef } = await import("../src/services/lineup");
  const { channels, revision } = app.useLineup.getState();
  const result = await applyLineupMutation(revision, {
    type: "channel.rename",
    channel: channelRef(channels[1]),
    name: "My channel",
  });
  expect(result.ok).toBe(true);
  expect(app.useLineup.getState().channels[1].name).toBe("My channel");
  app.useLibrary.getState().outdateGuides();
  expect((await app.guide(1)).items).toHaveLength(1);
  expect(fetched("guide.example")).toBe(1);
});

test("a removed playlist takes its guide with it", async () => {
  const app = await start();
  await app.guide(0);
  await saved();
  const { clearPlaylistCache } = await import("../src/stores/channels");
  await clearPlaylistCache(app.playlist);
  expect([...disk.keys()].filter((key) => key.startsWith("guide:"))).toEqual([]);
});

test("a worker does the reading where there is one, and is let go", async () => {
  let running = 0;
  vi.doMock("../src/services/guide-worker?worker", () => ({
    default: class {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      private readonly process = createGuideProcessor();
      constructor() {
        running += 1;
      }
      postMessage(request: GuideRequest) {
        const result = structuredClone(this.process(structuredClone(request)));
        queueMicrotask(() => this.onmessage?.({ data: { result } }));
      }
      terminate() {
        running -= 1;
      }
    },
  }));
  const app = await start();
  expect((await app.guide(0)).items).toHaveLength(3);
  expect(running).toBe(0);
  vi.doUnmock("../src/services/guide-worker?worker");
});

const FILES = ["http://guide.example/1", "http://guide.example/2"];
const fileOf = (...shows: string[]) => `<tv><channel id="one"/>${shows.join("")}</tv>`;
/** Two guide files, each answering as told at the time it is asked. */
function twoFiles(answer: (file: number) => Response) {
  playlistText = M3U().replace(GUIDE, FILES.join(","));
  guideAnswer = (url) => answer(FILES.indexOf(url));
}
const HOUR = 3600 * 1000;

test("one dead address does not have the other file fetched over and over", async () => {
  twoFiles((file) =>
    file
      ? new Response("", { status: 404 })
      : new Response(fileOf(show("one", -1, 47, "Long"))),
  );
  for (let launch = 0; launch < 3; launch++) {
    const app = await start();
    for (let look = 0; look < 3; look++) {
      vi.setSystemTime(Date.now() + 21 * 60 * 1000);
      app.useLibrary.getState().outdateGuides();
      expect((await app.guide(0)).items).toHaveLength(1);
    }
    await saved();
  }
  expect(fetched(FILES[0])).toBe(1);
  vi.setSystemTime(Date.now() + 5 * HOUR);
  await (await start()).guide(0);
  await vi.waitFor(() => expect(fetched(FILES[0])).toBe(2));
});

test("a refresh the viewer asks for keeps the whole guide when half of one comes in", async () => {
  let title = "Whole";
  let cut = false;
  guideAnswer = () => {
    const text = `<tv><channel id="2"><display-name>Two</display-name></channel>${show("one", -1, 40, title)}${show("2", -1, 40, title)}</tv>`;
    return new Response(cut ? text.slice(0, text.length - 60) : text);
  };
  const app = await start();
  await app.guide(0);
  cut = true;
  title = "Half";
  vi.setSystemTime(NOW.getTime() + 6 * 60 * 1000);
  await app.useChannels.getState().load(true);
  await app.guide(0);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(2));
  await new Promise((resolve) => setTimeout(resolve, 50));
  app.useLibrary.getState().outdateGuides();
  expect((await app.guide(1)).items.map((item) => item.title)).toEqual(["Whole"]);
});

test("a bucket the disk dropped is fetched again once, and not on every visit", async () => {
  await (await start()).guide(0);
  await saved();
  const { guideBucket } = await import("../src/services/guideBuilder");
  const drop = () => {
    for (const key of [...disk.keys()]) {
      if (key.startsWith("guide:") && key.endsWith(`:${guideBucket("one")}`)) disk.delete(key);
    }
  };
  drop();
  const app = await start();
  expect((await app.guide(0)).items).toHaveLength(3);
  expect(fetched("guide.example")).toBe(2);
  for (let visit = 0; visit < 3; visit++) {
    await vi.waitFor(() => {
      drop();
      app.useLibrary.getState().outdateGuides();
      return app.guide(0).then((guide) => expect(guide.state).toBe("failed"));
    });
  }
  expect(fetched("guide.example")).toBe(2);
});

/** Have the guide server send the beginning and then nothing, until it is hung up on. */
function stalledGuide() {
  guideAnswer = (_url, init) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(XML.replace("</tv>", "")));
          init?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
        },
      }),
    );
}

test("a download that takes too long is ended, and what came in is used", async () => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  stalledGuide();
  const app = await start();
  const waiting = app.guide(0);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
  expect((await waiting).items.map((item) => item.title)).toContain("On now");
  app.useLibrary.getState().outdateGuides();
  await app.guide(0);
  expect(fetched("guide.example")).toBe(1);
});

test("a guide called off is started again for whoever asks next", async () => {
  const release = heldGuide();
  const app = await start();
  const { loadPlaylistGuide, cancelPlaylistGuides } = await import(
    "../src/services/playlistGuide"
  );
  const { channels } = app.useLineup.getState();
  const ask = () =>
    loadPlaylistGuide({ playlistId: app.playlist.id, channel: channels[0], channels });
  const first = ask().catch(() => "called off");
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  cancelPlaylistGuides();
  await Promise.resolve();
  const second = ask();
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(2));
  release();
  expect(await second).toHaveLength(3);
  expect(await first).toBe("called off");
});

test("a guide forgotten while it is saved does not come back", async () => {
  const work: (() => void)[] = [];
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => work.push(callback));
  const app = await start();
  await app.guide(0);
  await vi.waitFor(() => expect(work.length).toBeGreaterThan(0));
  const { forgetPlaylistGuides } = await import("../src/services/playlistGuide");
  await forgetPlaylistGuides();
  for (let i = 0; i < 80; i++) {
    for (const callback of work.splice(0)) callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect([...disk.keys()].filter((key) => key.startsWith("guide:"))).toEqual([]);
});

test("a worker that never answers is stopped in the end", async () => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  let stopped = 0;
  vi.doMock("../src/services/guide-worker?worker", () => ({
    default: class {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      postMessage(request: GuideRequest) {
        if (request.kind === "start") queueMicrotask(() => this.onmessage?.({ data: {} }));
      }
      terminate() {
        stopped += 1;
      }
    },
  }));
  const app = await start();
  const waiting = app.guide(0);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  await vi.advanceTimersByTimeAsync(16 * 60 * 1000);
  expect((await waiting).state).toBe("failed");
  expect(stopped).toBeGreaterThan(0);
  vi.doUnmock("../src/services/guide-worker?worker");
});

/** A playlist of forty channels with one programme each, and ids that may be bare numbers. */
function fortyChannels(prefix = "") {
  const ids = Array.from({ length: 40 }, (_, i) => `${prefix}${i + 1}`);
  playlistText = [
    `#EXTM3U x-tvg-url="${GUIDE}"`,
    ...ids.map((id) => `#EXTINF:-1 tvg-id="${id}",Channel ${id}\nhttp://tv.example/${id}.m3u8`),
  ].join("\n");
  guideAnswer = () =>
    new Response(`<tv>${ids.map((id) => show(id, -1, 1, "On")).join("")}</tv>`);
}

test("the guides held are the last ones loaded, also where ids are numbers", async () => {
  fortyChannels();
  const app = await start();
  for (let i = 39; i >= 0; i--) await app.guide(i);
  const held = Object.keys(app.useLibrary.getState().guides);
  expect(held).toHaveLength(24);
  const { channels } = app.useLineup.getState();
  expect(held.sort()).toEqual(
    channels
      .slice(0, 24)
      .map(({ id }) => id)
      .sort(),
  );
});

test("a channel of the playlist just left has nothing fetched for the new one", async () => {
  const app = await start();
  const [channel] = app.useLineup.getState().channels;
  app.useSettings.getState().addPlaylist("Other", { kind: "m3u", url: `${PLAYLIST}?other` });
  const other = app.useSettings.getState().playlists[1];
  app.useLibrary.getState().selectPlaylist(other);
  await app.useLibrary.getState().loadGuide(channel, true);
  expect(fetched("guide.example")).toBe(0);
});

test("a recording counted back from now is counted from when it is chosen", async () => {
  playlistText = M3U().replace(
    'catchup="flussonic"',
    'catchup="default" catchup-source="http://tv.example/one/rel-{offset:1}.m3u8"',
  );
  const app = await start();
  const guide = await app.guide(0);
  expect(guide.items[0].target?.url).toBe("http://tv.example/one/rel-18000.m3u8");
  vi.setSystemTime(NOW.getTime() + 290 * 1000);
  const { currentRecording } = await import("../src/stores/library");
  const channel = app.useLineup.getState().channels[0];
  const chosen = currentRecording(channel, guide.items[0]);
  expect(chosen?.url).toBe("http://tv.example/one/rel-18290.m3u8");
  expect(chosen?.id).toBe(guide.items[0].target?.id);
});

test("a refresh has the guide fetched after the playlist, for the channels it brings", async () => {
  const app = await start();
  await app.guide(0);
  let release = () => {};
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (String(input) === PLAYLIST) await new Promise<void>((resolve) => (release = resolve));
    return answer(input, init);
  });
  playlistText += '\n#EXTINF:-1 tvg-id="new",New\nhttp://tv.example/new/index.m3u8';
  guideAnswer = () =>
    new Response(`<tv>${show("one", -1, 1, "Later")}${show("new", -1, 1, "Added")}</tv>`);
  const loading = app.useChannels.getState().load(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  app.useLibrary.getState().outdateGuides();
  await app.guide(0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(fetched("guide.example")).toBe(1);
  release();
  await loading;
  const added = app.useLineup.getState().channels.findIndex(({ name }) => name === "New");
  expect((await app.guide(added)).current?.title).toBe("Added");
  expect(fetched("guide.example")).toBe(2);
});

test("a refresh brings a new guide for a screen that asks as soon as the channels arrive", async () => {
  guideAnswer = () => new Response(`<tv>${show("one", -1, 40, "Old")}</tv>`);
  const app = await start();
  await app.guide(0);
  vi.setSystemTime(NOW.getTime() + 6 * 60 * 1000);
  guideAnswer = () => new Response(`<tv>${show("one", -1, 40, "New")}</tv>`);
  // What the live screen does for the channel that is playing.
  const ask = () => {
    const [channel] = app.useLineup.getState().channels;
    if (channel) void app.useLibrary.getState().loadGuide(channel);
  };
  app.useLineup.subscribe((state, before) => state.channels !== before.channels && ask());
  app.useLibrary.subscribe(
    (state, before) => state.guideRevision !== before.guideRevision && ask(),
  );
  await app.useChannels.getState().load(true);
  const { id } = app.useLineup.getState().channels[0];
  await vi.waitFor(() =>
    expect(app.useLibrary.getState().guideFor(id).current?.title).toBe("New"),
  );
  expect(fetched("guide.example")).toBe(2);
});

/** Forget what the disk holds of the guides and leave the list of what there should be. */
const dropBuckets = () => {
  for (const key of [...disk.keys()]) {
    if (/^guide:.*:\d+$/.test(key)) disk.delete(key);
  }
};

test("channels whose buckets are gone all wait for the one download", async () => {
  guideAnswer = () =>
    new Response(
      `<tv>${show("one", -1, 1, "A")}<channel id="2"><display-name>Two</display-name></channel>${show("2", -1, 1, "B")}</tv>`,
    );
  await (await start()).guide(0);
  await saved();
  dropBuckets();
  const release = heldGuide();
  const app = await start();
  const [one, two] = app.useLineup.getState().channels;
  const { loadGuide, guideFor } = app.useLibrary.getState();
  const first = loadGuide(one);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(2));
  const second = loadGuide(two);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(guideFor(two.id).state).toBe("loading");
  release();
  await Promise.all([first, second]);
  expect([guideFor(one.id).state, guideFor(two.id).state]).toEqual(["loaded", "loaded"]);
  expect(fetched("guide.example")).toBe(2);
});

test("a guide with a bucket gone gives way to one that came in short", async () => {
  await (await start()).guide(0);
  await saved();
  dropBuckets();
  guideAnswer = () => new Response(XML.replace("</tv>", ""));
  expect((await (await start()).guide(0)).items).toHaveLength(3);
});

test("a damaged file does not take the good ones with it", async () => {
  twoFiles((file) =>
    file
      ? new Response(`<tv><channel id="x">${"<programme>".repeat(120_000)}`)
      : new Response(fileOf(show("one", -1, 47, "Long"))),
  );
  expect((await (await start()).guide(0)).items).toHaveLength(1);
});

test("a channel let go of during the download shows that it is on its way", async () => {
  fortyChannels("c");
  const release = heldGuide();
  const app = await start();
  const { channels } = app.useLineup.getState();
  const { loadGuide } = app.useLibrary.getState();
  const state = (i: number) => app.useLibrary.getState().guides[channels[i].id]?.state;
  const all = channels.map((channel) => loadGuide(channel));
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  expect(state(3)).toBeUndefined();
  void loadGuide(channels[3]);
  expect(state(3)).toBe("loading");
  release();
  await Promise.all(all);
  expect(state(3)).toBe("loaded");
  expect(Object.keys(app.useLibrary.getState().guides)).toHaveLength(24);
});

test("every guide a playlist names is read, however many", async () => {
  const urls = Array.from({ length: 9 }, (_, i) => `http://guide.example/${i}`);
  playlistText = M3U().replace(GUIDE, urls.join(","));
  guideAnswer = (url) =>
    new Response(url === urls[8] ? fileOf(show("one", -1, 1, "In the last one")) : "<tv></tv>");
  expect((await (await start()).guide(0)).current?.title).toBe("In the last one");
});

test("a file of a few bytes costs only itself", async () => {
  twoFiles((file) => new Response(file ? "PK" : fileOf(show("one", -1, 47, "Long"))));
  expect((await (await start()).guide(0)).items).toHaveLength(1);
});

test("two channels do not share a guide because their names run together", async () => {
  playlistText = [
    `#EXTM3U x-tvg-url="${GUIDE}"`,
    '#EXTINF:-1 tvg-id="a" tvg-name="b",c',
    "http://tv.example/1.m3u8",
    '#EXTINF:-1 tvg-id="a|b",c',
    "http://tv.example/2.m3u8",
  ].join("\n");
  guideAnswer = () =>
    new Response(`<tv>${show("a", -1, 1, "First")}${show("a|b", -1, 1, "Second")}</tv>`);
  const app = await start();
  expect((await app.guide(0)).current?.title).toBe("First");
  expect((await app.guide(1)).current?.title).toBe("Second");
});

test("a guide wanted while the playlist is left is not fetched after that", async () => {
  const app = await start();
  const { loadPlaylistGuide, cancelPlaylistGuides } = await import(
    "../src/services/playlistGuide"
  );
  const { channels } = app.useLineup.getState();
  // Still asking the disk, so there is no download yet to stop.
  const asked = loadPlaylistGuide({
    playlistId: app.playlist.id,
    channel: channels[0],
    channels,
  }).catch(() => "called off");
  cancelPlaylistGuides();
  expect(await asked).toBe("called off");
  expect(fetched("guide.example")).toBe(0);
});

test("a playlist refreshed before its guide was looked at has it fetched again", async () => {
  await (await start()).guide(0);
  await saved();
  vi.setSystemTime(NOW.getTime() + HOUR);
  const app = await start();
  await app.useChannels.getState().refreshPlaylist(app.playlist, true);
  guideAnswer = () => new Response(fileOf(show("one", -1, 47, "New")));
  await app.guide(0);
  await vi.waitFor(() => expect(app.useLibrary.getState().guideRevision).toBeGreaterThan(0));
  expect((await app.guide(0)).current?.title).toBe("New");
  expect(fetched("guide.example")).toBe(2);
});

test("a playlist that names another guide during the download gets its programmes", async () => {
  guideAnswer = (url) =>
    new Response(fileOf(show("one", -1, 1, url.includes("other") ? "New" : "Old")));
  const answer = guideAnswer;
  const release = heldGuide();
  const held = guideAnswer;
  let old: AbortSignal | null | undefined;
  guideAnswer = (url, init) => {
    old = init?.signal;
    return held(url, init);
  };
  const app = await start();
  const [before] = app.useLineup.getState().channels;
  const asked = app.useLibrary.getState().loadGuide(before);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  playlistText = playlistText.replace(GUIDE, "http://other.example/epg.xml");
  await app.useChannels.getState().load(true);
  guideAnswer = answer;
  // Without waiting for the one it named before, which may never answer.
  expect((await app.guide(0)).current?.title).toBe("New");
  expect(old?.aborted).toBe(true);
  release();
  await asked;
  expect(app.useLibrary.getState().guideFor(before.id).current?.title).toBe("New");
});

test("an answer from before the playlist was refreshed does not count as fresh", async () => {
  guideAnswer = (url) =>
    new Response(fileOf(show("one", -1, 1, url.includes("other") ? "New" : "Old")));
  const release = heldGuide();
  const app = await start();
  const asked = app.guide(0);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  playlistText = playlistText.replace(GUIDE, "http://other.example/epg.xml");
  await app.useChannels.getState().load(true);
  release();
  expect((await asked).current?.title).toBe("Old");
  const next = app.guide(0);
  await vi.waitFor(() => expect(fetched("other.example")).toBe(1));
  release();
  expect((await next).current?.title).toBe("New");
});

test("a write still under way does not take a newer guide out of memory", async () => {
  const app = await start();
  const { guideBucket } = await import("../src/services/guideBuilder");
  const disks = await import("../src/services/disk");
  const { write } = disks;
  const waiting: (() => void)[] = [];
  vi.spyOn(disks, "write").mockImplementation(async (key, ...rest) => {
    if (key.endsWith(`:${guideBucket("one")}`)) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    return write(key, ...rest);
  });
  await app.guide(0);
  await vi.waitFor(() => expect(waiting).toHaveLength(1));
  vi.setSystemTime(NOW.getTime() + 6 * 60 * 1000);
  guideAnswer = () => new Response(fileOf(show("one", -1, 47, "New")));
  await app.useChannels.getState().load(true);
  await app.guide(0);
  await vi.waitFor(() => expect(waiting).toHaveLength(2));
  // The first guide's write ends only now, when the second one is in its place.
  waiting[0]();
  await new Promise((resolve) => setTimeout(resolve, 20));
  app.useLibrary.getState().outdateGuides();
  expect((await app.guide(0)).current?.title).toBe("New");
});

test("a playlist that changed its guide in the background shows the new one", async () => {
  const app = await start();
  await app.guide(0);
  playlistText = playlistText.replace(GUIDE, "http://other.example/epg.xml");
  guideAnswer = () => new Response(fileOf(show("one", -1, 1, "New")));
  await app.useChannels.getState().load(false, true);
  await vi.waitFor(() =>
    expect(app.useLineup.getState().channels[0].epg?.guideUrls[0]).toContain("other"),
  );
  expect((await app.guide(0)).current?.title).toBe("New");
});

test("asking for a refresh does not make a whole guide older than it is", async () => {
  const two = `<channel id="2"><display-name>Two</display-name></channel>`;
  const both = (title: string) =>
    `<tv>${two}${show("one", -1, 60, title)}${show("2", -1, 60, title)}</tv>`;
  guideAnswer = () => new Response(both("Whole"));
  const app = await start();
  await app.guide(0);
  vi.setSystemTime(NOW.getTime() + HOUR);
  guideAnswer = () => new Response("", { status: 503 });
  await app.useChannels.getState().load(true);
  await app.guide(0);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(2));
  vi.setSystemTime(NOW.getTime() + 26 * HOUR);
  guideAnswer = () => new Response(both("Half").slice(0, -60));
  app.useLibrary.getState().outdateGuides();
  await app.guide(0);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(3));
  await new Promise((resolve) => setTimeout(resolve, 50));
  app.useLibrary.getState().outdateGuides();
  expect((await app.guide(1)).items.map((item) => item.title)).toEqual(["Whole"]);
});

test("an address that sends nothing leaves time for the next one", async () => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  stalledGuide();
  const stalled = guideAnswer;
  twoFiles(() => new Response(fileOf(show("one", -5, -4, "From the second"))));
  const second = guideAnswer;
  guideAnswer = (url, init) => (url === FILES[0] ? stalled(url, init) : second(url, init));
  const app = await start();
  const waiting = app.guide(1);
  await vi.waitFor(() => expect(fetched(FILES[0])).toBe(1));
  await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
  await waiting;
  expect(fetched(FILES[1])).toBe(1);
});

test("the only address a guide has may take its time", async () => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  const release = heldGuide();
  const app = await start();
  const waiting = app.guide(0);
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
  release();
  expect((await waiting).current?.title).toBe("On now");
});

test("a guide removed during a write waits for it, so that nothing is left behind", async () => {
  const app = await start();
  const disks = await import("../src/services/disk");
  const { write } = disks;
  let finish: (() => void) | undefined;
  vi.spyOn(disks, "write").mockImplementation(async (key, ...rest) => {
    if (key.startsWith("guide:")) await new Promise<void>((resolve) => (finish = resolve));
    return write(key, ...rest);
  });
  await app.guide(0);
  await vi.waitFor(() => expect(finish).toBeDefined());
  const { forgetPlaylistGuides } = await import("../src/services/playlistGuide");
  const forgotten = forgetPlaylistGuides();
  await new Promise((resolve) => setTimeout(resolve, 10));
  finish?.();
  await forgotten;
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect([...disk.keys()].filter((key) => key.startsWith("guide:"))).toEqual([]);
});

test("a programme that has just ended can be played without waiting for a newer guide", async () => {
  vi.setSystemTime(NOW.getTime() + HOUR - 60 * 1000);
  const app = await start();
  expect((await app.guide(0)).current?.title).toBe("On now");
  vi.setSystemTime(NOW.getTime() + HOUR + 60 * 1000);
  const guide = await app.guide(0);
  expect(guide.current?.title).toBe("Next");
  expect(guide.items.find(({ title }) => title === "On now")?.target).toBeDefined();
  expect(fetched("guide.example")).toBe(1);
});

test("channels passed by during a download are not unpacked after it", async () => {
  fortyChannels();
  const release = heldGuide();
  const app = await start();
  const builder = await import("../src/services/guideBuilder");
  const unpacked = vi.spyOn(builder, "rowsFrom");
  const all = app.useLineup.getState().channels.map((_, index) => app.guide(index));
  await vi.waitFor(() => expect(fetched("guide.example")).toBe(1));
  release();
  await Promise.all(all);
  expect(unpacked).toHaveBeenCalledTimes(24);
});

test("without room on disk one guide is held in memory, and not every one there was", async () => {
  diskWorks = false;
  const app = await start();
  await app.guide(0);
  const named = playlistText;
  playlistText = named.replace(GUIDE, "http://other.example/epg.xml");
  await app.useChannels.getState().load(true);
  await app.guide(0);
  playlistText = named;
  await app.useChannels.getState().load(true);
  expect((await app.guide(0)).current?.title).toBe("On now");
  expect(fetched("guide.example")).toBe(2);
});

test("a channel called what every object already has shows its programmes", async () => {
  for (const id of ["constructor", "__proto__"]) {
    playlistText = `#EXTM3U x-tvg-url="${GUIDE}"\n#EXTINF:-1 tvg-id="${id}",Name\nhttp://tv.example/a.m3u8`;
    guideAnswer = () => new Response(`<tv>${show(id, -1, 1, "On now")}</tv>`);
    localStorage.clear();
    disk = new Map();
    const app = await start();
    const [channel] = app.useLineup.getState().channels;
    expect(app.useLibrary.getState().guideFor(channel.id).state).toBe("empty");
    expect((await app.guide(0)).current?.title).toBe("On now");
  }
});
