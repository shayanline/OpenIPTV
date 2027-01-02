import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseM3U } from "../src/services/m3u";
import type { XmltvRequest, XmltvResult } from "../src/services/xmltv";
import { useLibrary } from "../src/stores/library";
import type { Playlist } from "../src/stores/settings";

vi.mock("../src/services/xmltv-worker?worker", async () => {
  const { readXmltvIndex } = await import("../src/services/xmltv");
  return {
    default: class {
      onmessage: ((event: { data: XmltvResult | null }) => void) | null = null;
      postMessage(request: XmltvRequest) {
        void readXmltvIndex(request).then(
          (data) => this.onmessage?.({ data }),
          () => this.onmessage?.({ data: null }),
        );
      }
      terminate() {
        this.onmessage = null;
      }
    },
  };
});

const address = "https://review.example/playlist.m3u";
const primary = "https://review.example/primary.xml";
const secondary = "https://review.example/secondary.xml";
const playlist: Playlist = {
  id: "review",
  name: "Review fixture",
  source: { kind: "m3u", url: address },
  sourceVersion: 1,
  hiddenCategories: [],
};

const programme = (id: string) =>
  `<programme channel="${id}" start="20270101210000 +0000" stop="20270101230000 +0000"><title>Schedule for ${id}</title></programme>`;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-01T22:00:00Z"));
  useLibrary.getState().clear();
  useLibrary.getState().selectPlaylist(playlist);
});

afterEach(() => {
  useLibrary.getState().clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("a channel beyond the shared index cap can still open its own schedule", async () => {
  const ids = Array.from({ length: 1025 }, (_, index) => `channel-${index}`);
  const channels = parseM3U(
    `#EXTM3U url-tvg="${primary}"\n${ids
      .map((id) => `#EXTINF:-1 tvg-id="${id}",${id}\nhttps://review.example/${id}.m3u8`)
      .join("\n")}`,
    address,
  );
  const fetchGuide = vi.fn(async () => new Response(`<tv>${ids.map(programme).join("")}</tv>`));
  vi.stubGlobal("fetch", fetchGuide);

  const selected = channels[1024];
  await useLibrary.getState().loadGuide(channels[0]);
  await useLibrary.getState().loadGuide(selected);

  expect(useLibrary.getState().guideFor(selected.id).current?.title).toBe(
    "Schedule for channel-1024",
  );
  expect(fetchGuide).toHaveBeenCalledTimes(2);
});

test("a failed feed remains retryable when another feed has no matching programmes", async () => {
  const [channel] = parseM3U(
    `#EXTM3U url-tvg="${primary},${secondary}"\n#EXTINF:-1 tvg-id="news",News\nhttps://review.example/news.m3u8`,
    address,
  );
  let primaryCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) => {
      if (input === primary) {
        primaryCalls += 1;
        return primaryCalls === 1
          ? new Response("", { status: 503 })
          : new Response(`<tv>${programme("news")}</tv>`);
      }
      return new Response(`<tv>${programme("unrelated")}</tv>`);
    }),
  );

  await useLibrary.getState().loadGuide(channel);
  expect(useLibrary.getState().guideFor(channel.id).state).toBe("failed");

  await useLibrary.getState().loadGuide(channel);
  expect(primaryCalls).toBe(2);
  expect(useLibrary.getState().guideFor(channel.id).current?.title).toBe("Schedule for news");
});

test("variants share the index while different time shifts keep separate schedules", async () => {
  const channels = parseM3U(
    `#EXTM3U url-tvg="${primary}"
#EXTINF:-1 tvg-id="news",News
https://review.example/news.m3u8
#EXTINF:-1 tvg-id="news",News SD
https://review.example/news-sd.m3u8
#EXTINF:-1 tvg-id="news" tvg-shift="1",News delayed
https://review.example/news-delayed.m3u8`,
    address,
  );
  const fetchGuide = vi.fn(async () => new Response(`<tv>${programme("news")}</tv>`));
  vi.stubGlobal("fetch", fetchGuide);

  await Promise.all(channels.map((channel) => useLibrary.getState().loadGuide(channel)));

  const guides = channels.map((channel) => useLibrary.getState().guideFor(channel.id));
  expect(fetchGuide).toHaveBeenCalledTimes(1);
  expect(guides.map((guide) => guide.state)).toEqual(["loaded", "loaded", "loaded"]);
  expect(guides[0].current?.startTimestamp).toBe(guides[1].current?.startTimestamp);
  expect(guides[2].current?.startTimestamp).toBe(
    (guides[0].current?.startTimestamp ?? 0) + 3600,
  );
});

test("channel guide overrides retain independent cached indices", async () => {
  const channels = parseM3U(
    `#EXTM3U url-tvg="${primary}"
#EXTINF:-1 tvg-id="news",News
https://review.example/news.m3u8
#EXTINF:-1 tvg-id="other" url-tvg="${secondary}",Other
https://review.example/other.m3u8`,
    address,
  );
  const fetchGuide = vi.fn(async (url) =>
    new Response(`<tv>${programme(url === primary ? "news" : "other")}</tv>`),
  );
  vi.stubGlobal("fetch", fetchGuide);

  await useLibrary.getState().loadGuide(channels[0]);
  await useLibrary.getState().loadGuide(channels[1]);
  await useLibrary.getState().loadGuide(channels[0]);

  expect(fetchGuide).toHaveBeenCalledTimes(2);
  expect(useLibrary.getState().guideFor(channels[0].id).current?.title).toBe(
    "Schedule for news",
  );
  expect(useLibrary.getState().guideFor(channels[1].id).current?.title).toBe(
    "Schedule for other",
  );
});

test("switching playlists cancels pending guide ownership", async () => {
  const [channel] = parseM3U(
    `#EXTM3U url-tvg="${primary}"\n#EXTINF:-1 tvg-id="news",News\nhttps://review.example/news.m3u8`,
    address,
  );
  let finish: ((response: Response) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    ),
  );
  const pending = useLibrary.getState().loadGuide(channel);
  useLibrary.getState().selectPlaylist({ ...playlist, id: "replacement" });
  finish?.(new Response(`<tv>${programme("news")}</tv>`));
  await pending;

  expect(useLibrary.getState().guideFor(channel.id).state).toBe("empty");
  expect(useLibrary.getState().guides).toEqual({});
});

test("expired guide data refreshes through a new shared index", async () => {
  const [channel] = parseM3U(
    `#EXTM3U url-tvg="${primary}"\n#EXTINF:-1 tvg-id="news",News\nhttps://review.example/news.m3u8`,
    address,
  );
  const fetchGuide = vi.fn(async () => new Response(`<tv>${programme("news")}</tv>`));
  vi.stubGlobal("fetch", fetchGuide);

  await useLibrary.getState().loadGuide(channel);
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
  await useLibrary.getState().loadGuide(channel);

  expect(fetchGuide).toHaveBeenCalledTimes(2);
  expect(useLibrary.getState().guideFor(channel.id).state).toBe("loaded");
});
