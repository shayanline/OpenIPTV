import { afterEach, beforeEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { KEY } from "../src/hooks/useRemote";
import { groupByCategory } from "../src/services/m3u";
import {
  mountApp,
  panelOpen,
  played,
  press,
  settle,
  XTREAM_SOURCE,
  xtreamFetch,
} from "./support/app";

/**
 * Coming back to what was on last time.
 *
 * A television that is switched on shows a picture. This used to show the channel list
 * instead: the panel opened on every launch, and only once the playlist had arrived and the
 * remembered channel had been found in it was the panel closed again, so the viewer watched
 * a menu appear, wait, and slide away from a channel they had not chosen.
 *
 * The part worth asserting is the timing rather than the outcome. Deciding to start at the
 * picture has to happen on the very first render, because anything later is visible, and
 * "eventually the panel closed" is what the old behaviour did too.
 */

const PLAYLIST = `#EXTM3U
#EXTINF:-1 tvg-id="a" group-title="News",Alpha
http://example.invalid/a.m3u8
#EXTINF:-1 tvg-id="b" group-title="News",Beta
http://example.invalid/b.m3u8
#EXTINF:-1 tvg-id="c" group-title="Sport",Gamma
http://example.invalid/c.m3u8`;

const LONG_PLAYLIST = `#EXTM3U\n${Array.from(
  { length: 32 },
  (_, i) =>
    `#EXTINF:-1 tvg-id="long-${i}" group-title="News",Channel ${i}\nhttp://example.invalid/${i}.m3u8`,
).join("\n")}`;

/** The rail row whose channels are showing when the resumed channel list opens. */
const displayedCategory = () =>
  document.querySelector(".rail .row.showing .row-label")?.textContent ?? "";

beforeEach(() => {
  localStorage.clear();
  const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!.get!;
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function () {
    return this.matches(".list .viewport") ? 400 : clientHeight.call(this);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.doUnmock("../src/services/player");
});

test("with resuming off, a launch opens the channel list as it always did", async () => {
  await mountApp(PLAYLIST);
  assert.ok(panelOpen(), "nothing is playing, so the list is the only useful thing to show");
  assert.deepEqual(played, []);
});

test.each(["TV", "remote"])(
  "first playlist setup from %s starts its first channel with launch resume disabled",
  async (origin) => {
    await mountApp(PLAYLIST, { emptyPlaylists: true });
    if (origin === "TV") {
      fireEvent.change(screen.getByLabelText("Playlist address"), {
        target: { value: "http://list.invalid/a.m3u" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add a playlist" }));
    } else {
      const { applyRemoteCommand, remoteSnapshot } = await import(
        "../src/services/remoteProtocol"
      );
      await act(async () => {
        const result = await applyRemoteCommand({
          id: "first-remote-setup",
          revision: remoteSnapshot().revision,
          command: {
            type: "setup",
            locale: "en",
            name: "First",
            source: { kind: "m3u", url: "http://list.invalid/a.m3u" },
          },
        });
        assert.equal(result.ok, true);
      });
    }
    await settle(0);
    assert.deepEqual(played, ["http://example.invalid/a.m3u8"]);
    assert.equal(
      document.querySelector(".panel .list .row.cursor .row-label")?.textContent,
      "Alpha",
    );
  },
);

test("activating a playlist in Settings starts its first channel when Live becomes visible", async () => {
  const second = "#EXTM3U\n#EXTINF:-1,First in Second\nhttp://second.invalid/live.m3u8";
  await mountApp(PLAYLIST, {
    savedPlaylists: [
      {
        id: "pl-1",
        name: "First",
        source: { kind: "m3u", url: "http://list.invalid/a.m3u" },
        sourceVersion: 1,
      },
      {
        id: "pl-2",
        name: "Second",
        source: { kind: "m3u", url: "http://second.invalid/list.m3u" },
        sourceVersion: 1,
      },
    ],
    fetchImplementation: async (input) =>
      new Response(String(input).includes("second.invalid") ? second : PLAYLIST, {
        status: 200,
      }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await settle(0);
  fireEvent.click(screen.getByRole("button", { name: "Content & playlists" }));
  fireEvent.click(screen.getByRole("button", { name: "Open, Manage playlists" }));
  fireEvent.click(
    document.querySelector('[data-playlist-activate="pl-2"]') as HTMLButtonElement,
  );
  await settle(0);
  assert.deepEqual(played, []);
  for (let level = 0; level < 5; level += 1) {
    if (!document.querySelector(".settings-host:not(.hidden) .sheet")) break;
    press(KEY.BACK);
    await settle(0);
  }
  assert.equal(!!document.querySelector(".settings-host:not(.hidden) .sheet"), false);
  assert.deepEqual(played, ["http://second.invalid/live.m3u8"]);
  assert.equal(
    document.querySelector(".panel .list .row.cursor .row-label")?.textContent,
    "First in Second",
  );
});

test("the remembered channel plays and the panel never opens", async () => {
  await mountApp(PLAYLIST, { resume: "c" });

  assert.deepEqual(played, ["http://example.invalid/c.m3u8"]);
  assert.ok(!panelOpen(), "the channel list was shown over a channel the viewer chose");
  const { usePersonal } = await import("../src/stores/personal");
  assert.deepEqual(usePersonal.getState().lastPlayed, {
    playlistId: "pl-1",
    kind: "live",
    itemKey: "c",
    categoryKey: "Sport",
  });
  assert.equal(localStorage.getItem("openiptv.last"), null);
});

test("restoring VOD mode cannot replace Movie playback with remembered Live", async () => {
  localStorage.setItem("app:last-mode:pl-1", "movie");
  await mountApp("", {
    source: XTREAM_SOURCE,
    resume: "xtream:pl-1:live:1",
    playbackUrl: async () => "http://example.invalid/movie.mp4",
    fetchImplementation: async (input) => {
      const action = new URL(String(input)).searchParams.get("action") ?? "authenticate";
      const bodies: Record<string, unknown> = {
        authenticate: {
          user_info: { auth: 1, status: "Active" },
          server_info: { server_protocol: "http", url: "provider.example" },
        },
        get_live_categories: [{ category_id: "first", category_name: "First" }],
        get_live_streams: [
          { stream_id: 1, name: "First channel", category_id: "first", num: 1 },
        ],
        get_vod_categories: [{ category_id: "10", category_name: "Movies" }],
        get_vod_streams: [
          {
            stream_id: "100",
            category_id: "10",
            name: "Restart film",
            container_extension: "mp4",
          },
        ],
        get_vod_info: {
          info: { name: "Restart film" },
          movie_data: { stream_id: "100", category_id: "10", container_extension: "mp4" },
        },
        get_series_categories: [],
      };
      return new Response(JSON.stringify(bodies[action] ?? []), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  assert.deepEqual(played, []);
  await settle(300);
  fireEvent.click(screen.getByRole("button", { name: /Restart film/ }));
  await settle(0);
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  await settle(0);

  assert.deepEqual(played, ["http://example.invalid/movie.mp4"]);
});

test("an Xtream channel outside the first provider category resumes", async () => {
  await mountApp("", {
    source: XTREAM_SOURCE,
    resume: "xtream:pl-1:live:2",
    fetchImplementation: xtreamFetch(
      [
        { category_id: "first", category_name: "First" },
        { category_id: "second", category_name: "Second" },
      ],
      [
        { stream_id: 1, name: "First channel", category_id: "first", num: 1 },
        { stream_id: 2, name: "Second channel", category_id: "second", num: 22 },
      ],
    ),
  });

  assert.deepEqual(played, ["http://provider.example/live/viewer/secret/2.m3u8"]);
  assert.equal(panelOpen(), false);
});

test("a hidden remembered channel does not resume", async () => {
  await mountApp(PLAYLIST, { resume: "a", hiddenCategories: ["News"] });

  assert.deepEqual(played, []);
  assert.ok(
    panelOpen(),
    "the viewer was left at the picture with the remembered channel hidden",
  );
  assert.equal(document.body.textContent?.includes("Alpha"), false);
  assert.equal(document.body.textContent?.includes("Gamma"), true);
});

test("the panel is closed from the very first render, not closed afterwards", async () => {
  /*
   * The distinction this whole change is about, and the only assertion here that the old
   * behaviour fails.
   *
   * Before the playlist has arrived there is nothing to resume yet, and the panel still has
   * to be shut, because the decision is made from what localStorage already knows rather
   * than from the playlist. Checking the end state instead would pass either way: the old
   * code also ended up closed, having opened, waited out the download, and slid away.
   */
  await mountApp(PLAYLIST, { resume: "a", awaitPlaylist: false });
  assert.ok(!panelOpen(), "the panel was drawn open before the playlist had even arrived");

  await settle();
  assert.ok(!panelOpen(), "and it must still be closed once the channel is playing");
});

test("resume keeps the rail and panel motion hidden while a playlist is loading", async () => {
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  await mountApp(PLAYLIST, {
    resume: "a",
    awaitPlaylist: false,
    fetchImplementation: () => response,
  });

  const assertHidden = () => {
    assert.equal(
      document.querySelector(".app-navigation")?.getAttribute("aria-hidden"),
      "true",
    );
    assert.ok(!panelOpen());
  };
  assert.ok(document.querySelector(".splash"));
  assert.ok(document.querySelector(".app")?.classList.contains("full-screen-page"));
  assert.ok(!document.querySelector(".app")?.classList.contains("live-panel-motion"));
  assertHidden();

  await act(async () => finish(new Response(PLAYLIST, { status: 200 })));
  await settle();
  assert.ok(document.querySelector(".app")?.classList.contains("live-panel-motion"));
  assertHidden();
  assert.deepEqual(played, ["http://example.invalid/a.m3u8"]);
});

test("the cursor is left on the resumed channel, so opening the list lands on it", async () => {
  await mountApp(PLAYLIST, { resume: "c" });
  // Gamma is the only channel in Sport, so the rail has to be on Sport rather than on the
  // first category. This was the useful half of what reopening the panel used to do.
  press(KEY.LEFT);
  assert.ok(panelOpen());
  assert.equal(displayedCategory(), "Sport");
  assert.equal(screen.getByText("Gamma").closest(".row")?.classList.contains("cursor"), true);
});

test("a resumed channel beyond the first screen is selected when the panel opens", async () => {
  await mountApp(LONG_PLAYLIST, { resume: "long-31" });

  press(KEY.LEFT);

  assert.equal(
    screen.getByText("Channel 31").closest(".row")?.classList.contains("cursor"),
    true,
  );
});

test("a playlist refresh keeps the resumed channel selected", async () => {
  await mountApp(LONG_PLAYLIST, { resume: "long-31" });
  const { useChannels } = await import("../src/stores/channels");
  const refreshed = useChannels.getState().channels.map((channel) => ({ ...channel }));
  await act(async () => {
    useChannels.setState({
      channels: refreshed,
      categories: groupByCategory(refreshed).map((item) => ({ key: item.name, ...item })),
    });
    await Promise.resolve();
  });

  press(KEY.LEFT);

  assert.equal(
    screen.getByText("Channel 31").closest(".row")?.classList.contains("cursor"),
    true,
  );
});

test("a remembered channel that has gone from the playlist opens the list instead", async () => {
  /*
   * Which happens whenever a playlist is edited, and the alternative is worse than opening a
   * menu: a television that comes on to a black screen, having quietly decided there was
   * nothing to play and nothing to say about it.
   */
  await mountApp(PLAYLIST, { resume: "no-longer-in-the-playlist" });

  assert.deepEqual(played, [], "something was played that is not in the playlist");
  assert.ok(panelOpen(), "the viewer was left at a black screen with no way in");
});
