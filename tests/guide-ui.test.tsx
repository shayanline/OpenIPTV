import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GuideList } from "../src/components/GuideList";
import { KEY } from "../src/hooks/useRemote";
import { formatTime, translate } from "../src/services/locale";
import type { ChannelGuide } from "../src/stores/library";
import type { Channel, MediaTrack, PlaybackTarget } from "../src/types";
import {
  finishPlayback,
  mountApp,
  panelOpen,
  played,
  press,
  settle,
  XTREAM_SOURCE,
} from "./support/app";

const GUIDE_CHANNEL: Channel = {
  id: "xtream:pl-1:live:1",
  name: "Provider One",
  group: "News",
  url: "http://provider.example/live/viewer/secret/1.m3u8",
  quality: "",
  number: 1,
};

const target: PlaybackTarget = {
  id: "xtream:pl-1:catchup:1:past",
  playlistId: "pl-1",
  mode: "finite",
  kind: "catchup",
  name: "Morning News",
  group: "Provider One",
  logo: "",
  url: "http://provider.example/timeshift/viewer/secret/60/2026-10-02:10-00/1.ts",
};

const loadedGuide: ChannelGuide = {
  state: "loaded",
  items: [
    {
      id: "past",
      title: "Morning News",
      description: "The morning headlines",
      start: "2026-10-02 10:00:00",
      end: "2026-10-02 11:00:00",
      startTimestamp: 1790935200,
      stopTimestamp: 1790938800,
      archived: true,
      target,
    },
    {
      id: "future",
      title: "Evening News",
      description: "Tonight's headlines",
      start: "2026-10-02 18:00:00",
      end: "2026-10-02 19:00:00",
      startTimestamp: 1790964000,
      stopTimestamp: 1790967600,
      archived: false,
    },
  ],
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("GuideList formats programme timestamps in the viewer locale and timezone", () => {
  const startTimestamp = 0;
  const stopTimestamp = 3600;
  vi.setSystemTime(startTimestamp * 1000);
  render(
    <GuideList
      channel={GUIDE_CHANNEL}
      guide={{
        state: "loaded",
        items: [
          {
            id: "timezone",
            title: "Timezone News",
            description: "",
            start: "2099-01-01 23:15:00",
            end: "2099-01-02 23:45:00",
            startTimestamp,
            stopTimestamp,
            archived: false,
          },
        ],
      }}
      index={0}
      focused
      scale={1}
      onMove={() => {}}
      onPlay={() => {}}
      onRetry={() => {}}
      onWheel={() => {}}
    />,
  );

  expect(
    screen.getByText(
      `${formatTime("en", new Date(startTimestamp * 1000))} – ${formatTime("en", new Date(stopTimestamp * 1000))}`,
    ),
  ).toBeTruthy();
  expect(document.body.textContent).not.toContain("23:15");
});

test("GuideList names the day of a programme from another day, and not of today's", () => {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const noon = today.getTime() / 1000;
  const items = [noon - 2 * 86400, noon].map((startTimestamp, index) => ({
    id: String(index),
    title: `Show ${index}`,
    description: "",
    start: "",
    end: "",
    startTimestamp,
    stopTimestamp: startTimestamp + 60,
    archived: false,
  }));
  const { container } = render(
    <GuideList
      channel={GUIDE_CHANNEL}
      guide={{ state: "loaded", items }}
      index={0}
      focused
      scale={1}
      onMove={() => {}}
      onPlay={() => {}}
      onRetry={() => {}}
      onWheel={() => {}}
    />,
  );
  const days = [...container.querySelectorAll(".guide-row")].map(
    (row) => row.querySelector(".guide-day")?.textContent ?? "",
  );
  expect(days[0]).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/);
  expect(days[1]).toBe("");
});

test("GuideList keeps every programme readable and only offers valid catchup", () => {
  const onPlay = vi.fn();
  render(
    <GuideList
      channel={GUIDE_CHANNEL}
      guide={loadedGuide}
      index={0}
      focused
      scale={1}
      onMove={() => {}}
      onPlay={onPlay}
      onRetry={() => {}}
      onWheel={() => {}}
    />,
  );

  expect(screen.getByText("Morning News")).toBeTruthy();
  expect(screen.getByText("The morning headlines")).toBeTruthy();
  expect(screen.getByText("Evening News")).toBeTruthy();
  expect(screen.getByText("Tonight's headlines")).toBeTruthy();
  const playButtons = screen.getAllByRole("button", { name: "Play from start" });
  expect(playButtons).toHaveLength(1);
  fireEvent.click(playButtons[0]);
  expect(onPlay).toHaveBeenCalledWith(0);
});

test("GuideList visibly selects programmes without catchup", () => {
  render(
    <GuideList
      channel={GUIDE_CHANNEL}
      guide={loadedGuide}
      index={1}
      focused
      scale={1}
      onMove={() => {}}
      onPlay={() => {}}
      onRetry={() => {}}
      onWheel={() => {}}
    />,
  );

  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(
    "Evening News",
  );
});

test("GuideList moves focus to the viewport edge before scrolling", () => {
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(304);
  const guide: ChannelGuide = {
    state: "loaded",
    items: Array.from({ length: 8 }, (_, index) => ({
      id: `programme-${index}`,
      title: `Programme ${index}`,
      description: "",
      start: "",
      end: "",
      archived: false,
    })),
  };
  const props = {
    channel: GUIDE_CHANNEL,
    guide,
    focused: true,
    scale: 1,
    onMove: () => {},
    onPlay: () => {},
    onRetry: () => {},
    onWheel: () => {},
  };

  try {
    const { rerender } = render(<GuideList {...props} index={0} />);
    expect((document.querySelector(".guide-list .window") as HTMLElement).style.transform).toBe(
      "translateY(0px)",
    );

    rerender(<GuideList {...props} index={3} />);
    expect((document.querySelector(".guide-list .window") as HTMLElement).style.transform).toBe(
      "translateY(0px)",
    );

    rerender(<GuideList {...props} index={4} />);
    expect((document.querySelector(".guide-list .window") as HTMLElement).style.transform).toBe(
      "translateY(-76px)",
    );
  } finally {
    height.mockRestore();
  }
});

test.each([
  ["loading", "Loading…"],
  ["empty", "No programme information is available."],
  ["failed", "Retry"],
] as const)("GuideList renders its %s state", (state, text) => {
  const retry = vi.fn();
  render(
    <GuideList
      channel={GUIDE_CHANNEL}
      guide={{ state, items: [], ...(state === "failed" ? { error: "Guide failed" } : {}) }}
      index={0}
      focused
      scale={1}
      onMove={() => {}}
      onPlay={() => {}}
      onRetry={retry}
    />,
  );
  expect(screen.getByText(text)).toBeTruthy();
  if (state === "failed") {
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
  }
});

const xtreamFetch = async (input: string | URL) => {
  const url = new URL(String(input));
  const action = url.searchParams.get("action") ?? "authenticate";
  const now = Math.floor(Date.now() / 1000);
  const body: Record<string, unknown> = {
    authenticate: {
      user_info: { auth: 1, status: "Active" },
      server_info: { server_protocol: "http", url: "provider.example" },
    },
    get_live_categories: [{ category_id: "10", category_name: "News" }],
    get_vod_categories: [],
    get_series_categories: [],
    get_live_streams: [
      {
        stream_id: "1",
        name: "Provider One",
        category_id: "10",
        tv_archive_duration: 7,
      },
    ],
    get_short_epg: {
      epg_listings: [
        {
          id: "past",
          title: btoa("Morning News"),
          description: btoa("Headlines"),
          start: new Date((now - 7200) * 1000).toISOString().slice(0, 19).replace("T", " "),
          end: new Date((now - 3600) * 1000).toISOString().slice(0, 19).replace("T", " "),
          start_timestamp: now - 7200,
          stop_timestamp: now - 3600,
          has_archive: 1,
        },
        {
          id: "current",
          title: btoa("News at Noon"),
          description: btoa("Current headlines"),
          start: "2026-10-02 11:30:00",
          end: "2026-10-02 12:30:00",
          start_timestamp: now - 1800,
          stop_timestamp: now + 1800,
          has_archive: 0,
        },
        {
          id: "next",
          title: btoa("Weather"),
          description: btoa("The forecast"),
          start: "2026-10-02 12:30:00",
          end: "2026-10-02 13:00:00",
          start_timestamp: now + 1800,
          stop_timestamp: now + 3600,
          has_archive: 0,
        },
      ],
    },
  };
  return new Response(JSON.stringify(body[action]), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

/* Right opens the deck, then moves to Guide in the trailing programme card. */
async function openGuideViaDeck() {
  press(KEY.RIGHT);
  press(KEY.RIGHT);
  press(KEY.ENTER);
  await settle(0);
}

test("the live Guide shows its channel header and truthful hints for the selected programme", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  press(KEY.ENTER);
  await settle(0);
  await openGuideViaDeck();

  const drawer = screen.getByRole("complementary", {
    name: "Programme guide: Provider One",
  });
  expect(screen.getByRole("heading", { level: 2, name: "Provider One" })).toBeTruthy();
  expect(screen.getByText("Programme Guide")).toBeTruthy();
  expect(drawer.querySelector(".playback-drawer-head .icon-guide")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Programme guide: Provider One" })).toBeTruthy();
  const hints = () => drawer.querySelector(".guide-drawer-hints")?.textContent;
  expect(hints()).toBe("\u2190RETURNClose");
  expect(drawer.querySelector(".playback-drawer-body")?.nextElementSibling).toBe(
    drawer.querySelector(".playback-drawer-footer"),
  );

  press(KEY.UP);
  expect(hints()).toBe("OKSelect\u2190RETURNClose");
  press(KEY.DOWN);
  press(KEY.DOWN);
  expect(hints()).toBe("\u2190RETURNClose");
  const before = played.length;
  press(KEY.ENTER);
  expect(played).toHaveLength(before);
  expect(drawer.querySelector(".guide-drawer-hints button")).toBeNull();

  press(KEY.BACK);
  await settle(180);
  expect(document.querySelector(".guide-drawer")).toBeNull();
  expect(document.querySelector(".deck-programme-panel")?.hasAttribute("data-selected")).toBe(
    true,
  );
});

test("the live Guide translates its RTL header while preserving the provider channel name", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  press(KEY.ENTER);
  await settle(0);
  await openGuideViaDeck();
  const { useSettings } = await import("../src/stores/settings");
  const locale = useSettings.getState().locale;
  try {
    act(() => useSettings.setState({ locale: "fa" }));
    const drawer = screen.getByRole("complementary", {
      name: translate("fa", "guide.title", { category: "Provider One" }),
    });
    expect(screen.getByRole("heading", { level: 2, name: "Provider One" })).toBeTruthy();
    expect(screen.getByText(translate("fa", "guide.subtitle"))).toBeTruthy();
    expect(document.documentElement.dir).toBe("rtl");
    expect(drawer.querySelector(".guide-drawer-hints")?.textContent).toContain(
      translate("fa", "common.close"),
    );
    expect(drawer.querySelector(".playback-drawer-body")?.nextElementSibling).toBe(
      drawer.querySelector(".playback-drawer-footer"),
    );
  } finally {
    act(() => useSettings.setState({ locale }));
  }
});

test.each(["loading", "empty", "failed"] as const)(
  "the live Guide keeps its header and only actionable hints while %s",
  async (state) => {
    await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
    press(KEY.ENTER);
    await settle(0);
    await openGuideViaDeck();
    const { useLibrary } = await import("../src/stores/library");
    const channelId = "xtream:pl-1:live:1";
    act(() => {
      useLibrary.setState({
        guides: {
          ...useLibrary.getState().guides,
          [channelId]: {
            state,
            items: [],
            ...(state === "failed" ? { error: "Guide failed" } : {}),
          },
        },
      });
    });
    const drawer = screen.getByRole("complementary", {
      name: "Programme guide: Provider One",
    });
    expect(screen.getByRole("heading", { level: 2, name: "Provider One" })).toBeTruthy();
    expect(screen.getByText("Programme Guide")).toBeTruthy();
    expect(drawer.querySelector(".guide-drawer-hints")?.textContent).toBe(
      state === "failed" ? "OKSelect\u2190RETURNClose" : "\u2190RETURNClose",
    );
    if (state === "loading") expect(within(drawer).getByRole("status")).toBeTruthy();
    if (state === "empty") {
      expect(screen.getByText("No programme information is available.")).toBeTruthy();
    }
    if (state === "failed") {
      const retry = vi.spyOn(useLibrary.getState(), "loadGuide").mockResolvedValue();
      try {
        press(KEY.ENTER);
        expect(retry).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ id: channelId }),
          true,
        );
      } finally {
        retry.mockRestore();
      }
    }
  },
);

test("Guide opens from live playback and starts archived playback", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  expect(document.querySelector(".guide-drawer")).toBeNull();

  press(KEY.ENTER);
  await settle(0);
  await openGuideViaDeck();
  expect(document.querySelector(".guide-drawer")).toBeTruthy();
  expect(document.querySelector(".guide-row.current .row-label")?.textContent).toBe(
    "News at Noon",
  );
  press(KEY.UP);
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(
    "Morning News",
  );
  press(KEY.DOWN);
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(
    "News at Noon",
  );
  fireEvent.mouseEnter(document.querySelectorAll(".guide-row")[2]);
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(
    "News at Noon",
  );
  fireEvent.click(document.querySelectorAll(".guide-row")[2]);
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe("Weather");
  fireEvent.mouseEnter(document.querySelectorAll(".guide-row")[0]);
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe("Weather");
  fireEvent.click(document.querySelectorAll(".guide-row")[0]);
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(
    "Morning News",
  );

  press(KEY.ENTER);
  await settle(0);
  expect(played[played.length - 1]).toContain("/timeshift/");

  press(KEY.STOP);
  expect(screen.getByText("Morning News")).toBeTruthy();

  press(KEY.ENTER);
  finishPlayback();
  await settle(0);
  expect(screen.getByText("Morning News")).toBeTruthy();
});

test("mouse wheel scrolls the programme guide without moving remote selection", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  press(KEY.ENTER);
  await settle(0);
  await openGuideViaDeck();
  const viewport = document.querySelector(".guide-list .viewport");
  assert.ok(viewport);

  const selected = document.querySelector(".guide-row.cursor .row-label")?.textContent;
  fireEvent.wheel(viewport, { deltaY: 100 });
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(selected);

  await settle(120);
  fireEvent.wheel(viewport, { deltaY: -100 });
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(selected);
});

test("Guide clamps its cursor when refreshed programmes become shorter", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  press(KEY.ENTER);
  await settle(0);
  await openGuideViaDeck();
  press(KEY.DOWN);
  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe("Weather");

  const { useLibrary } = await import("../src/stores/library");
  act(() => {
    const state = useLibrary.getState();
    const entry = Object.entries(state.guides).find(([, guide]) => guide.items.length);
    assert.ok(entry);
    const [channelId, held] = entry;
    useLibrary.setState({
      guides: {
        ...state.guides,
        [channelId]: { ...held, items: held.items.slice(0, 1) },
      },
    });
  });
  await settle(0);

  expect(document.querySelector(".guide-row.cursor .row-label")?.textContent).toBe(
    "Morning News",
  );
});

test("GREEN in Guide favourites its guide channel instead of the programme row index", async () => {
  const fetchImplementation = async (input: string | URL) => {
    const url = new URL(String(input));
    const action = url.searchParams.get("action") ?? "authenticate";
    const body: Record<string, unknown> = {
      authenticate: {
        user_info: { auth: 1, status: "Active" },
        server_info: { server_protocol: "http", url: "provider.example" },
      },
      get_live_categories: [{ category_id: "10", category_name: "News" }],
      get_vod_categories: [],
      get_series_categories: [],
      get_live_streams: [
        { stream_id: "1", name: "Provider One", category_id: "10" },
        { stream_id: "2", name: "Provider Two", category_id: "10" },
      ],
      get_short_epg: { epg_listings: [] },
    };
    return new Response(JSON.stringify(body[action]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation });
  press(KEY.DOWN);
  press(KEY.ENTER);
  await settle(0);
  await openGuideViaDeck();

  press(KEY.GREEN);

  const personal = JSON.parse(localStorage.getItem("openiptv.personal") ?? "{}");
  expect(personal.favourites.map((item: { itemKey: string }) => item.itemKey)).toEqual([
    "xtream:pl-1:live:2",
  ]);
});

test("focused live guide loading waits for the row to settle", async () => {
  const requested: string[] = [];
  const fetchImplementation = async (input: string | URL) => {
    const url = new URL(String(input));
    const action = url.searchParams.get("action") ?? "authenticate";
    if (action === "get_short_epg") {
      requested.push(url.searchParams.get("stream_id") ?? "");
      return new Response(JSON.stringify({ epg_listings: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const body: Record<string, unknown> = {
      authenticate: {
        user_info: { auth: 1, status: "Active" },
        server_info: { server_protocol: "http", url: "provider.example" },
      },
      get_live_categories: [{ category_id: "10", category_name: "News" }],
      get_vod_categories: [],
      get_series_categories: [],
      get_live_streams: [
        { stream_id: "1", name: "One", category_id: "10" },
        { stream_id: "2", name: "Two", category_id: "10" },
      ],
    };
    return new Response(JSON.stringify(body[action]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation });

  press(KEY.DOWN);
  await settle(149);
  expect(requested).toEqual([]);
  await settle(1);
  expect(requested).toEqual(["2"]);
});

test("playing an Xtream live channel loads now into the banner and now and next into the deck", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  press(KEY.ENTER);
  await settle(0);

  expect(screen.getByText("Now: News at Noon")).toBeTruthy();
  expect(screen.queryByText("Next: Weather")).toBeNull();

  press(KEY.RIGHT);
  await settle(0);
  const panel = document.querySelector(".deck-programme-panel");
  expect(panel?.textContent).toContain("News at Noon");
  expect(panel?.textContent).toContain("Weather");
  expect(panel?.textContent).not.toContain("Now:");
  expect(panel?.textContent).not.toContain("Next:");
});

test("Guide disappears outside Xtream live", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  fireEvent.click(screen.getByRole("button", { name: "Movies" }));
  expect(screen.queryByRole("button", { name: "Guide" })).toBeNull();
});

test("opening and returning from Guide preserves the live row", async () => {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  const selected = () => document.querySelector(".list .row.cursor .row-label")?.textContent;
  assert.equal(selected(), "Provider One");

  press(KEY.ENTER);
  await settle(0);
  await openGuideViaDeck();
  expect(document.querySelector(".guide-drawer")).toBeTruthy();
  press(KEY.BACK);
  await settle(180);

  assert.equal(selected(), "Provider One");
});

describe.each([
  ["Guide", KEY.GUIDE],
  ["ChannelList", KEY.CHANNEL_LIST],
])("the %s key", (_name, key) => {
  const drawer = () => document.querySelector(".guide-drawer");

  test("opens the programmes of the channel on screen, and puts them away", async () => {
    await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
    press(KEY.ENTER);
    await settle(0);
    press(key);
    await settle(0);
    expect(drawer()?.textContent).toContain("Morning News");
    press(key);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(document.querySelector(".panel:not(.away)")).toBeNull();
    expect(document.querySelector(".playback-deck")).toBeNull();
  });

  test("reaches a recording in three presses, and its list again from there", async () => {
    await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
    press(KEY.ENTER);
    await settle(0);
    press(key);
    await settle(0);
    press(KEY.UP);
    press(KEY.ENTER);
    await settle(0);
    expect(played[played.length - 1]).toContain("/timeshift/");
    expect(drawer()).toBeNull();
    const plays = played.length;
    press(key);
    await settle(0);
    expect(drawer()?.textContent).toContain("Morning News");
    press(KEY.BACK);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(played).toHaveLength(plays);
  });

  test("in the channel list shows the channel under the cursor", async () => {
    await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
    press(key);
    await settle(0);
    expect(drawer()?.textContent).toContain("Provider One");
    press(KEY.BACK);
    await settle(180);
    expect(document.querySelector(".list .row.cursor .row-label")?.textContent).toBe(
      "Provider One",
    );
  });

  test("says so where a channel has no guide", async () => {
    await mountApp("#EXTM3U\n#EXTINF:-1,Plain\nhttp://tv.example/plain.m3u8");
    press(KEY.ENTER);
    await settle(0);
    press(key);
    await settle(0);
    expect(drawer()).toBeNull();
    expect(document.body.textContent).toContain("No programme information is available.");
  });
});

describe("around the guide key", () => {
  const drawer = () => document.querySelector(".guide-drawer");
  const listCursor = () =>
    document.querySelector(".panel .list:not(.guide-list) .row.cursor .row-label")?.textContent;

  /** Two categories of two channels, each with the programmes above. */
  const mountTwoCategories = (answer: typeof xtreamFetch = xtreamFetch) =>
    mountApp("", {
      source: XTREAM_SOURCE,
      fetchImplementation: async (input) => {
        const action = new URL(String(input)).searchParams.get("action");
        const channel = (stream_id: string, name: string, category_id: string) => ({
          stream_id,
          name,
          category_id,
          tv_archive_duration: 7,
        });
        const body =
          action === "get_live_categories"
            ? [
                { category_id: "10", category_name: "News" },
                { category_id: "11", category_name: "Sport" },
              ]
            : action === "get_live_streams"
              ? [
                  channel("1", "News One", "10"),
                  channel("2", "News Two", "10"),
                  channel("3", "Sport One", "11"),
                  channel("4", "Sport Two", "11"),
                ]
              : null;
        return body ? new Response(JSON.stringify(body)) : answer(input);
      },
    });

  async function startRecording() {
    await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
    press(KEY.ENTER);
    await settle(0);
    press(KEY.GUIDE);
    await settle(0);
    press(KEY.UP);
    press(KEY.ENTER);
    await settle(0);
    expect(played[played.length - 1]).toContain("/timeshift/");
    expect(drawer()).toBeNull();
  }

  test("a recording that plays to its end brings its programmes back", async () => {
    await startRecording();
    finishPlayback();
    await settle(0);
    expect(drawer()?.textContent).toContain("Morning News");
    press(KEY.BACK);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(panelOpen()).toBe(true);
    expect(listCursor()).toBe("Provider One");
  });

  test("a recording that ends under its open programmes leaves the cursor where it is", async () => {
    await startRecording();
    press(KEY.GUIDE);
    await settle(0);
    press(KEY.DOWN);
    const cursor = () => document.querySelector(".guide-row.cursor .row-label")?.textContent;
    expect(cursor()).toBe("Weather");
    finishPlayback();
    await settle(0);
    expect(cursor()).toBe("Weather");
    press(KEY.BACK);
    await settle(180);
    expect(panelOpen()).toBe(true);
  });

  test("the first Back after a recording starts returns to its programmes", async () => {
    await startRecording();
    press(KEY.BACK);
    await settle(0);
    expect(drawer()?.textContent).toContain("Morning News");
  });

  test("Green adds the channel whose programmes are open over a recording", async () => {
    await startRecording();
    press(KEY.GUIDE);
    await settle(0);
    press(KEY.GREEN);
    const personal = JSON.parse(localStorage.getItem("openiptv.personal") ?? "{}");
    expect(personal.favourites).toHaveLength(1);
  });

  test("the guide leaves a search beneath it as it was, and has the only cursor", async () => {
    await mountTwoCategories();
    press(KEY.BLUE);
    await settle(0);
    const search = () => document.querySelector<HTMLInputElement>(".live-search-bar input");
    fireEvent.change(search() as HTMLInputElement, { target: { value: "Sport" } });
    await settle(300);
    press(KEY.DOWN);
    press(KEY.DOWN);
    await settle(0);
    expect(listCursor()).toBe("Sport Two");
    press(KEY.GUIDE);
    await settle(0);
    expect(drawer()?.textContent).toContain("Sport Two");
    expect(document.querySelectorAll(".list.focused")).toHaveLength(1);
    press(KEY.GUIDE);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(search()?.value).toBe("Sport");
    expect(listCursor()).toBe("Sport Two");
  });

  test("the guide opened in Favourites closes to Favourites", async () => {
    await mountTwoCategories();
    press(KEY.GREEN);
    press(KEY.DOWN);
    press(KEY.GREEN);
    await settle(0);
    press(KEY.LEFT);
    press(KEY.UP);
    await settle(200);
    press(KEY.RIGHT);
    press(KEY.DOWN);
    await settle(0);
    const heading = () => document.querySelector(".panel .list .panel-title")?.textContent;
    expect([heading(), listCursor()]).toEqual(["Favourites", "News Two"]);
    press(KEY.GUIDE);
    await settle(0);
    press(KEY.GUIDE);
    await settle(180);
    expect([heading(), listCursor()]).toEqual(["Favourites", "News Two"]);
  });

  test("the guide opened over the controls closes to them", async () => {
    await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
    press(KEY.ENTER);
    await settle(0);
    press(KEY.RIGHT);
    expect(document.querySelector(".playback-deck")).toBeTruthy();
    press(KEY.GUIDE);
    await settle(0);
    expect(drawer()).toBeTruthy();
    press(KEY.BACK);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(document.querySelector(".playback-deck")).toBeTruthy();
    expect(
      document.querySelector(".playback-deck [data-selected]")?.getAttribute("data-control"),
    ).toBe("play-pause");
  });

  test("the guide opened from the category rail closes to it", async () => {
    await mountTwoCategories();
    press(KEY.ENTER);
    await settle(0);
    press(KEY.ENTER);
    press(KEY.LEFT);
    const railCursor = () =>
      document.querySelector(".rail .row.cursor .row-label")?.textContent;
    expect(railCursor()).toBe("News");
    press(KEY.GUIDE);
    await settle(0);
    expect(drawer()?.textContent).toContain("News One");
    expect(document.querySelectorAll(".rail.focused, .list.focused")).toHaveLength(1);
    press(KEY.BACK);
    await settle(180);
    expect(drawer()).toBeNull();
    press(KEY.DOWN);
    expect(railCursor()).toBe("Sport");
  });

  test("the guide opened from the search field closes to it", async () => {
    await mountTwoCategories();
    press(KEY.ENTER);
    await settle(0);
    press(KEY.ENTER);
    press(KEY.BLUE);
    await settle(0);
    const search = document.querySelector<HTMLInputElement>(".live-search-bar input");
    fireEvent.change(search as HTMLInputElement, { target: { value: "Sport" } });
    await settle(300);
    expect(document.activeElement === search).toBe(true);
    press(KEY.GUIDE);
    await settle(0);
    expect(drawer()?.textContent).toContain("News One");
    expect(document.activeElement === search).toBe(false);
    press(KEY.BACK);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(search?.value).toBe("Sport");
    expect(document.activeElement === search).toBe(true);
    expect(listCursor()).toBeUndefined();
  });

  test.each([
    ["field", 0],
    ["categories", 1],
  ])("Green adds the guide's channel over the search %s", async (_origin, lefts) => {
    await mountTwoCategories();
    press(KEY.ENTER);
    await settle(0);
    press(KEY.ENTER);
    press(KEY.BLUE);
    await settle(0);
    const search = document.querySelector(".live-search-bar input") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "Sport" } });
    await settle(300);
    if (lefts) {
      press(KEY.DOWN);
      press(KEY.LEFT);
    }
    press(KEY.GUIDE);
    await settle(0);
    expect(drawer()?.textContent).toContain("News One");
    press(KEY.GREEN);
    const personal = JSON.parse(localStorage.getItem("openiptv.personal") ?? "{}");
    expect(personal.favourites).toHaveLength(1);
    press(KEY.BACK);
    await settle(180);
    const cursors = document.querySelectorAll(
      ".rail.focused .row.cursor, .list.focused .row.cursor",
    );
    expect(cursors).toHaveLength(1);
  });

  const options = () => document.querySelector(".playback-options");
  /** Playing, with the guide opened over the choice of audio tracks. */
  const openOverOptions = async () => {
    const track = (engineIndex: number, language: string): MediaTrack => ({
      id: language,
      identity: language,
      engineIndex,
      kind: "audio",
      label: language,
      language,
      selected: engineIndex === 0,
    });
    await mountApp("", {
      source: XTREAM_SOURCE,
      fetchImplementation: xtreamFetch,
      playerTracks: [track(0, "en"), track(1, "de")],
    });
    press(KEY.ENTER);
    await settle(0);
    press(KEY.RIGHT);
    fireEvent.click(document.querySelector('[data-control="options"]') as Element);
    await settle(0);
    expect(options()).toBeTruthy();
    press(KEY.GUIDE);
    await settle(0);
  };

  test("Stop under the guide also closes the playback drawer beneath it", async () => {
    await openOverOptions();
    press(KEY.STOP);
    await settle(0);
    if (drawer()) press(KEY.BACK);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(options()).toBeNull();
    expect(document.querySelector(".panel")).toBeTruthy();
  });

  test("the guide opened over a playback drawer closes to it", async () => {
    await openOverOptions();
    expect(drawer()).toBeTruthy();
    expect(options()).toBeNull();
    press(KEY.BACK);
    await settle(180);
    expect(drawer()).toBeNull();
    expect(options()).toBeTruthy();
    // Pressed while that drawer is on its way out, there is only the deck to close to.
    press(KEY.BACK);
    press(KEY.GUIDE);
    await settle(180);
    press(KEY.BACK);
    await settle(180);
    expect(options()).toBeNull();
    expect(document.querySelector(".playback-deck")).toBeTruthy();
    // A recording started from the guide leaves nothing open over its picture.
    fireEvent.click(document.querySelector('[data-control="options"]') as Element);
    press(KEY.GUIDE);
    await settle(0);
    press(KEY.UP);
    press(KEY.ENTER);
    await settle(0);
    expect(played[played.length - 1]).toContain("/timeshift/");
    expect(document.querySelector(".playback-drawer")).toBeNull();
  });

  test("the category of a recording found by search has the cursor on the way back", async () => {
    await mountTwoCategories();
    press(KEY.BLUE);
    await settle(0);
    const search = document.querySelector(".live-search-bar input") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "Sport" } });
    await settle(300);
    press(KEY.DOWN);
    press(KEY.DOWN);
    press(KEY.GUIDE);
    await settle(0);
    press(KEY.UP);
    press(KEY.ENTER);
    await settle(0);
    expect(played[played.length - 1]).toContain("/timeshift/");
    press(KEY.STOP);
    await settle(0);
    expect(drawer()?.textContent).toContain("Sport Two");
    press(KEY.BACK);
    await settle(180);
    expect(listCursor()).toBe("Sport Two");
    press(KEY.LEFT);
    expect(document.querySelector(".rail .row.cursor .row-label")?.textContent).toBe("Sport");
  });

  test("the pointer cannot reach the channels or the menu beneath the guide", async () => {
    const style = document.createElement("style");
    style.textContent = readFileSync("src/styles/app.css", "utf8");
    document.head.append(style);
    try {
      await mountTwoCategories();
      const reached = () =>
        [".panel .list .row", ".panel .rail .row", ".app-navigation-action"].map(
          (part) => getComputedStyle(document.querySelector(part) as Element).pointerEvents,
        );
      expect(reached()).toEqual(["auto", "auto", "auto"]);
      press(KEY.GUIDE);
      await settle(0);
      expect(reached()).toEqual(["none", "none", "none"]);
      expect(
        getComputedStyle(document.querySelector(".guide-row") as Element).pointerEvents,
      ).toBe("auto");
      press(KEY.BACK);
      await settle(180);
      expect(reached()).toEqual(["auto", "auto", "auto"]);
    } finally {
      style.remove();
    }
  });

  test("a channel change leaves the open guide's request alone", async () => {
    let answer = () => {};
    await mountTwoCategories(async (input) => {
      if (new URL(String(input)).searchParams.get("stream_id") === "4")
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
      return xtreamFetch(input);
    });
    press(KEY.ENTER);
    await settle(0);
    press(KEY.ENTER);
    press(KEY.BLUE);
    await settle(0);
    const search = document.querySelector(".live-search-bar input") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "Sport" } });
    await settle(300);
    press(KEY.DOWN);
    press(KEY.DOWN);
    press(KEY.GUIDE);
    await settle(0);
    press(KEY.NEXT);
    await settle();
    expect(played[played.length - 1]).toContain("/2.m3u8");
    await act(async () => answer());
    await settle(0);
    expect(drawer()?.textContent).toContain("Morning News");
    const { useLibrary } = await import("../src/stores/library");
    const playing = () => useLibrary.getState().guideFor("xtream:pl-1:live:2").state;
    expect(playing()).toBe("empty");
    press(KEY.BACK);
    await settle(180);
    expect(playing()).toBe("loaded");
  });
});

/*
 * Catchup started from the Guide has no finite return route, so leaving it must still
 * release the playback drawer it was reading through: the information dialog goes, the
 * Guide it came from takes the screen back, and no stale Details owner is left holding
 * the keys afterwards.
 */
test.each(["stop", "ended"] as const)(
  "details over Guide catchup releases its owner on %s",
  async (exit) => {
    await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
    press(KEY.ENTER);
    await settle(0);
    await openGuideViaDeck();

    /* Into the archived programme, which leaves the picture clear, then to its deck. */
    press(KEY.UP);
    press(KEY.ENTER);
    await settle(0);
    expect(played[played.length - 1]).toContain("/timeshift/");
    expect(document.querySelector(".guide-drawer")).toBeNull();
    press(KEY.ENTER);
    await settle(180);
    expect(document.querySelector(".playback-deck")).toBeTruthy();

    /* Deck to Details over the finite catchup picture. */
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    await settle(0);
    const details = document.querySelector(".playback-details");
    expect(details).toBeTruthy();
    expect(details?.textContent).toContain("Morning News");

    if (exit === "stop") press(KEY.STOP);
    else finishPlayback();
    await settle(0);

    /* The reading surface is gone and the Guide it was started from takes the screen
       back, still answering the keys. */
    expect(document.querySelector(".playback-details")).toBeNull();
    const drawer = document.querySelector(".guide-drawer");
    expect(drawer?.textContent).toContain("Morning News");
    const cursor = () => drawer?.querySelector(".guide-row.cursor .row-label")?.textContent;
    expect(cursor()).toBe("News at Noon");
    press(KEY.UP);
    expect(cursor()).toBe("Morning News");

    /* Closing the Guide lands on the browser, whose Enter reaches a channel rather than
       a stale Details surface that no longer has a target. */
    press(KEY.BACK);
    await settle(180);
    expect(document.querySelector(".guide-drawer")).toBeNull();
    const plays = played.length;
    press(KEY.ENTER);
    await settle(0);
    expect(played).toHaveLength(plays + 1);
    expect(played[played.length - 1]).not.toContain("/timeshift/");
  },
);

const programmesAt = (offsets: number[]) => {
  const now = Math.floor(Date.now() / 1000);
  return offsets.map((offset) => ({
    id: String(offset),
    title: `At ${offset}`,
    description: "",
    start: "",
    end: "",
    startTimestamp: now + offset,
    stopTimestamp: now + offset + 1800,
    archived: false,
  }));
};
const rowOnCursor = () => document.querySelector(".guide-row.cursor .row-label")?.textContent;

/** The app with a channel on, and a way to put programmes that far from now into its guide. */
async function mountWithGuide() {
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation: xtreamFetch });
  press(KEY.ENTER);
  await settle(0);
  const { useLibrary } = await import("../src/stores/library");
  return (offsets: number[]) =>
    act(() => {
      useLibrary.setState({
        guides: { "xtream:pl-1:live:1": { state: "loaded", items: programmesAt(offsets) } },
        loadGuide: async () => {},
      });
    });
}

test("a guide with nothing on opens at what comes next, not at its oldest programme", async () => {
  const show = await mountWithGuide();
  show([-7200, -3600, 600, 4200]);
  press(KEY.GUIDE);
  await settle(0);
  expect(rowOnCursor()).toBe("At 600");
});

test("a newer guide moves the cursor to what is on, unless the viewer has moved it", async () => {
  const show = await mountWithGuide();
  // Last night's guide, which ended before now.
  show([-9000, -7200, -5400]);
  press(KEY.GUIDE);
  await settle(0);
  expect(rowOnCursor()).toBe("At -5400");
  show([-7200, -5400, -600, 1200]);
  expect(rowOnCursor()).toBe("At -600");
  press(KEY.UP);
  expect(rowOnCursor()).toBe("At -5400");
  show([-5400, -600, 1200, 3000]);
  expect(rowOnCursor()).toBe("At -5400");
});

test("leaving a recording whose channel lost its guide opens the channel list", async () => {
  await mountWithGuide();
  press(KEY.GUIDE);
  await settle(0);
  const { useLibrary } = await import("../src/stores/library");
  const { useLineup } = await import("../src/stores/lineup");
  const [channel] = useLineup.getState().channels;
  const [programme] = programmesAt([-3600]);
  const recording = { ...target, id: "recording", url: "http://provider.example/rec.m3u8" };
  act(() =>
    useLibrary.setState({
      guides: { [channel.id]: { state: "loaded", items: [{ ...programme, target: recording }] } },
    }),
  );
  await settle(0);
  press(KEY.ENTER);
  await settle(0);
  expect(played[played.length - 1]).toBe(recording.url);
  act(() => useLineup.setState({ channels: [{ ...channel, xtream: undefined }] }));
  press(KEY.STOP);
  await settle(0);
  expect(document.querySelector(".guide-drawer")).toBeNull();
  expect(panelOpen()).toBe(true);
});

test("choosing a recording that failed asks for it again", async () => {
  await mountApp("", {
    source: XTREAM_SOURCE,
    fetchImplementation: xtreamFetch,
    faultPicture: true,
  });
  press(KEY.ENTER);
  await settle(0);
  const choose = async () => {
    press(KEY.GUIDE);
    await settle(0);
    if (rowOnCursor() !== "Morning News") press(KEY.UP);
    expect(rowOnCursor()).toBe("Morning News");
    press(KEY.ENTER);
    await settle(0);
    return played.filter((url) => url.includes("/timeshift/")).length;
  };
  const first = await choose();
  expect(first).toBeGreaterThan(0);
  expect(await choose()).toBeGreaterThan(first);
});

test("opening the controls does not ask an Xtream provider for a failed guide again", async () => {
  let asked = 0;
  const fetchImplementation = async (input: string | URL) => {
    if (!String(input).includes("get_short_epg")) return xtreamFetch(input);
    asked += 1;
    return new Response("", { status: 500 });
  };
  await mountApp("", { source: XTREAM_SOURCE, fetchImplementation });
  press(KEY.ENTER);
  await settle(200);
  const before = asked;
  expect(before).toBeGreaterThan(0);
  for (let i = 0; i < 3; i++) {
    press(KEY.RIGHT);
    await settle(200);
    press(KEY.BACK);
    await settle(200);
  }
  expect(asked).toBe(before);
});

test("an open M3U guide is asked for again when a newer one has come in", async () => {
  await mountApp(
    `#EXTM3U x-tvg-url="http://guide.example/tv.xml"\n#EXTINF:-1 tvg-id="one",One\nhttp://tv.example/one.m3u8`,
  );
  const { useLibrary } = await import("../src/stores/library");
  const loadGuide = vi.fn(async () => {});
  act(() => useLibrary.setState({ loadGuide }));
  press(KEY.GUIDE);
  await settle(0);
  expect(document.querySelector(".guide-drawer")).toBeTruthy();
  loadGuide.mockClear();
  act(() => useLibrary.setState((state) => ({ guideRevision: state.guideRevision + 1 })));
  expect(loadGuide).toHaveBeenCalledWith(expect.objectContaining({ name: "One" }));
});

test("the guide of a channel called what every object already has survives Settings", async () => {
  await mountApp(
    `#EXTM3U x-tvg-url="http://guide.example/tv.xml"\n#EXTINF:-1 tvg-id="constructor",One\nhttp://tv.example/one.m3u8`,
  );
  press(KEY.GUIDE);
  await settle(0);
  expect(document.querySelector(".guide-drawer")).toBeTruthy();
  press(KEY.YELLOW);
  await settle(200);
  expect(document.querySelector(".settings-host:not(.hidden) .sheet")).toBeTruthy();
  press(KEY.BACK);
  await settle(200);
  expect(document.querySelector(".guide-drawer")).toBeTruthy();
});
