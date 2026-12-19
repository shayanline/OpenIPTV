import { afterEach, expect, test, vi } from "vitest";
import assert from "node:assert/strict";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { KEY } from "../src/hooks/useRemote";
import {
  mountApp,
  panelOpen,
  played,
  press,
  pressDown,
  release,
  settle,
  XTREAM_SOURCE,
  xtreamFetch,
} from "./support/app";

const PLAYLIST = `#EXTM3U
#EXTINF:-1 group-title="News",First Channel
http://example.invalid/1.m3u8
#EXTINF:-1 group-title="News",Second Channel
http://example.invalid/2.m3u8
#EXTINF:-1 group-title="Sport",Third Channel
http://example.invalid/3.m3u8
`;

const SCROLL_PLAYLIST = `${PLAYLIST}${Array.from(
  { length: 12 },
  (_, i) => `#EXTINF:-1 group-title="Group ${i + 1}",Group Channel ${i + 1}
http://example.invalid/group-${i + 1}.m3u8
#EXTINF:-1 group-title="News",News Channel ${i + 1}
http://example.invalid/news-${i + 1}.m3u8
`,
).join("")}`;
const TOUCH = { pointerType: "touch", pointerId: 1, isPrimary: true };

/**
 * The channel the cursor is on, by name, and the category likewise.
 *
 * Both columns render `.row.cursor` with the text in `.row-label`, which is what makes them one
 * pattern rather than two: `.list` is the channels and `.rail` is the categories.
 */
const channelUnderCursor = () =>
  document.querySelector(".list .row.cursor .row-label")?.textContent ?? "";

const categoryUnderCursor = () =>
  document.querySelector(".rail .row.cursor .row-label")?.textContent ?? "";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.style.removeProperty("--t-navigation");
  vi.useRealTimers();
});

test("the panel owns directions while it is open", async () => {
  await mountApp(PLAYLIST);
  const started = played.length;

  press(KEY.DOWN);
  await settle();

  expect(played).toHaveLength(started);
  expect(channelUnderCursor()).toBe("Second Channel");
});

test("the clock follows the enabled setting across the Live list and playback overlays", async () => {
  await mountApp(PLAYLIST);
  const { useSettings } = await import("../src/stores/settings");
  const clock = () => document.querySelector(".top-strip .clock");
  expect(panelOpen()).toBe(true);
  expect(clock()).toBeTruthy();

  act(() => useSettings.getState().set("clockMode", "off"));
  expect(clock()).toBeNull();
  act(() => useSettings.getState().set("clockMode", "menus"));
  expect(clock()).toBeTruthy();

  press(KEY.ENTER);
  expect(panelOpen()).toBe(false);
  expect(clock()).toBeTruthy();
  press(KEY.RIGHT);
  expect(document.querySelector(".playback-deck")).toBeTruthy();
  expect(clock()).toBeTruthy();
  act(() => useSettings.getState().set("clockMode", "off"));
  expect(clock()).toBeNull();
  act(() => useSettings.getState().set("clockMode", "menus"));
  expect(clock()).toBeTruthy();
  press(KEY.BACK);
  expect(clock()).toBeNull();

  press(KEY.LEFT);
  expect(panelOpen()).toBe(true);
  expect(clock()).toBeTruthy();
  press(KEY.YELLOW);
  expect(document.querySelector(".sheet")).toBeTruthy();
  expect(clock()).toBeNull();
  press(KEY.BACK);
  expect(clock()).toBeTruthy();

  act(() => useSettings.getState().set("clockMode", "off"));
  press(KEY.BACK);
  press(KEY.LEFT);
  expect(panelOpen()).toBe(true);
  expect(clock()).toBeNull();
});

test("pointer hover becomes the Live arrow origin without activating", async () => {
  await mountApp(PLAYLIST);
  const second = screen.getByRole("button", { name: /Second Channel/ });
  fireEvent.pointerMove(second);
  fireEvent.pointerEnter(second);

  expect(channelUnderCursor()).toBe("Second Channel");
  expect(played).toHaveLength(0);
  expect(panelOpen()).toBe(true);

  press(KEY.UP);
  expect(channelUnderCursor()).toBe("First Channel");
  expect(played).toHaveLength(0);

  fireEvent.click(second);
  expect(played).toEqual(["http://example.invalid/2.m3u8"]);
  expect(panelOpen()).toBe(false);
});

test("a swipe scrolls the Live categories without selecting until a tap", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(240);
  await mountApp(SCROLL_PLAYLIST);
  const sport = screen.getByRole("button", { name: /^Sport\b/ });
  const rail = sport.closest(".viewport");
  assert.ok(rail);
  const channelHeading = () => document.querySelector(".list .panel-title")?.textContent;

  fireEvent.pointerDown(sport, { ...TOUCH, clientY: 500 });
  fireEvent.pointerMove(sport, { ...TOUCH, clientY: 100 });
  fireEvent.pointerUp(rail, { ...TOUCH, clientY: 100 });
  fireEvent.click(sport, { detail: 1 });

  expect(rail.querySelector<HTMLElement>(".window")?.style.transform).toBe("translateY(-400px)");
  expect(channelHeading()).toBe("News");
  expect(document.querySelector<HTMLElement>(".list .window")?.style.transform).toBe(
    "translateY(0px)",
  );

  const group = screen.getByRole("button", { name: /^Group 5\b/ });
  fireEvent.pointerDown(group, { ...TOUCH, clientY: 150 });
  fireEvent.pointerMove(group, { ...TOUCH, clientY: 147 });
  fireEvent.pointerUp(group, { ...TOUCH, clientY: 147 });
  fireEvent.click(group, { detail: 1 });

  expect(channelHeading()).toBe("Group 5");
  expect(played).toHaveLength(0);
});

test("a swipe scrolls Live channels without tuning or changing the D-pad origin", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(240);
  await mountApp(SCROLL_PLAYLIST);
  const first = screen.getByRole("button", { name: /First Channel/ });
  const list = first.closest(".viewport");
  assert.ok(list);
  const offset = () => list.querySelector<HTMLElement>(".window")?.style.transform;

  fireEvent.pointerDown(first, { ...TOUCH, clientY: 500 });
  fireEvent.pointerMove(first, { ...TOUCH, clientY: 100 });
  expect(offset()).toBe("translateY(-400px)");

  fireEvent.pointerMove(list, { ...TOUCH, clientY: 150 });
  fireEvent.pointerCancel(list, { ...TOUCH, clientY: 150 });
  fireEvent.pointerMove(list, { ...TOUCH, clientY: 100 });
  expect(offset()).toBe("translateY(-350px)");
  expect(played).toHaveLength(0);
  expect(panelOpen()).toBe(true);

  const channel = screen.getByRole("button", { name: /News Channel 6\b/ });
  fireEvent.pointerOver(channel, TOUCH);
  press(KEY.DOWN);
  expect(offset()).toBe("translateY(0px)");
  expect(channelUnderCursor()).toBe("Second Channel");
  expect(played).toHaveLength(0);

  const second = screen.getByRole("button", { name: /Second Channel/ });
  fireEvent.pointerDown(second, TOUCH);
  fireEvent.pointerUp(second, TOUCH);
  fireEvent.click(second, { detail: 1 });
  expect(played).toEqual(["http://example.invalid/2.m3u8"]);
  expect(panelOpen()).toBe(false);
});

test("Enter selects a different highlighted channel and closes the panel", async () => {
  await mountApp(PLAYLIST);
  press(KEY.DOWN);

  press(KEY.ENTER);

  expect(played).toEqual(["http://example.invalid/2.m3u8"]);
  expect(panelOpen()).toBe(false);
});

test("Enter closes the panel without restarting the channel already playing", async () => {
  await mountApp(PLAYLIST);
  fireEvent.click(screen.getByRole("button", { name: /First Channel/ }));
  expect(played).toHaveLength(1);
  press(KEY.LEFT);

  press(KEY.ENTER);

  expect(played).toHaveLength(1);
  expect(panelOpen()).toBe(false);
});

test("Enter selects the highlighted Live search result", async () => {
  await mountApp(PLAYLIST);
  fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
  const field = screen.getByRole("textbox", { name: /Search channels/ });
  fireEvent.change(field, { target: { value: "Third" } });
  await settle();
  fireEvent.keyDown(field, { keyCode: KEY.DOWN });

  press(KEY.ENTER);

  expect(played).toEqual(["http://example.invalid/3.m3u8"]);
  expect(panelOpen()).toBe(false);
});

test("category keydown changes the channel list before release without starting playback", async () => {
  await mountApp(PLAYLIST);
  const started = played.length;
  press(KEY.LEFT);
  await settle();
  expect(document.querySelector(".rail .row.showing .row-label")?.textContent).toBe("News");

  pressDown(KEY.DOWN);
  expect(categoryUnderCursor()).toBe("Sport");
  expect(document.querySelector(".rail .row.showing .row-label")?.textContent).toBe("Sport");
  expect(document.querySelector(".list .row-label")?.textContent).toBe("Third Channel");
  expect(played).toHaveLength(started);
  release(KEY.DOWN);
  pressDown(KEY.UP);
  expect(document.querySelector(".rail .row.showing .row-label")?.textContent).toBe("News");
  expect(document.querySelector(".list .row-label")?.textContent).toBe("First Channel");
  release(KEY.UP);
  pressDown(KEY.DOWN);
  expect(document.querySelector(".rail .row.showing .row-label")?.textContent).toBe("Sport");
  release(KEY.DOWN);

  press(KEY.RIGHT);
  await settle();
  expect(document.querySelector(".rail .row.showing .row-label")?.textContent).toBe("Sport");
  expect(channelUnderCursor()).toBe("Third Channel");
  expect(played).toHaveLength(started);
});

test("held category commands refresh the channel list before release without rebuilding every repeat", async () => {
  await mountApp(`${PLAYLIST}
#EXTINF:-1 group-title="Culture",Culture Channel
http://example.invalid/4.m3u8
#EXTINF:-1 group-title="Music",Music Channel
http://example.invalid/5.m3u8
`);
  press(KEY.LEFT);
  await settle();
  const started = played.length;
  const showing = () => document.querySelector(".rail .row.showing .row-label")?.textContent;

  pressDown(KEY.DOWN);
  expect(showing()).toBe("Sport");
  await settle(40);
  pressDown(KEY.DOWN, true);
  await settle(40);
  pressDown(KEY.DOWN, true);
  await settle(40);
  pressDown(KEY.DOWN, true);
  expect(categoryUnderCursor()).toBe("Culture");
  await settle(29);
  expect(showing()).toBe("Sport");
  await settle(1);
  expect(showing()).toBe("Culture");
  expect(document.querySelector(".list .row-label")?.textContent).toBe("Culture Channel");

  await settle(10);
  pressDown(KEY.DOWN, true);
  await settle(40);
  pressDown(KEY.DOWN, true);
  await settle(100);
  expect(showing()).toBe("Music");
  expect(document.querySelector(".list .row-label")?.textContent).toBe("Music Channel");
  release(KEY.DOWN);
  await settle();
  expect(showing()).toBe("Music");
  expect(played).toHaveLength(started);
});

test("left and right switch between lists without losing either cursor", async () => {
  await mountApp(PLAYLIST);
  const wasOn = channelUnderCursor();

  press(KEY.LEFT);
  await settle();
  const category = categoryUnderCursor();
  assert.notEqual(category, "", "left did not enter the category list");

  press(KEY.RIGHT);
  await settle();
  assert.equal(channelUnderCursor(), wasOn, "right did not restore the channel cursor");
});

test("selecting the displayed category restores its channel cursor", async () => {
  await mountApp(PLAYLIST);
  press(KEY.DOWN);
  await settle();
  expect(channelUnderCursor()).toBe("Second Channel");

  press(KEY.LEFT);
  await settle();
  expect(categoryUnderCursor()).toBe("News");
  press(KEY.ENTER);
  await settle();

  expect(channelUnderCursor()).toBe("Second Channel");
});

test("left on categories enters application navigation and restores the category cursor", async () => {
  await mountApp(PLAYLIST);
  press(KEY.LEFT);
  await settle();
  const wasOn = categoryUnderCursor();

  press(KEY.LEFT);
  await settle(0);
  expect(document.querySelector(".app-navigation.expanded")).toBeTruthy();
  expect(document.querySelector(".panel .row.cursor")).toBeNull();

  press(KEY.RIGHT);
  await settle(0);
  assert.equal(categoryUnderCursor(), wasOn, "the category cursor was not restored");
  assert.ok(document.querySelector(".rail.focused"), "focus did not return to categories");
});

test("switching back to categories restores the latest category row", async () => {
  await mountApp(PLAYLIST);
  press(KEY.LEFT);
  await settle();
  press(KEY.DOWN);
  await settle();
  assert.equal(categoryUnderCursor(), "Sport");

  press(KEY.RIGHT);
  await settle();
  assert.equal(channelUnderCursor(), "Third Channel");
  press(KEY.LEFT);
  await settle();
  assert.equal(categoryUnderCursor(), "Sport", "left reset the category cursor");
});

test("Live channel and category lists cycle at their vertical boundaries", async () => {
  await mountApp(PLAYLIST);

  press(KEY.UP);
  await settle();
  expect(document.querySelector(".section-search.cursor")).toBeTruthy();
  press(KEY.UP);
  await settle();
  expect(channelUnderCursor()).toBe("Second Channel");
  press(KEY.DOWN);
  await settle();
  expect(channelUnderCursor()).toBe("First Channel");

  press(KEY.LEFT);
  await settle();
  press(KEY.UP);
  await settle();
  expect(document.querySelector(".section-search.cursor")).toBeTruthy();
  press(KEY.UP);
  await settle();
  expect(categoryUnderCursor()).toBe("Sport");
  press(KEY.DOWN);
  await settle();
  expect(document.querySelector(".section-search.cursor")).toBeTruthy();
  press(KEY.DOWN);
  await settle();
  expect(categoryUnderCursor()).toBe("News");
});

test("a picked search result keeps its presentation through the panel exit", async () => {
  await mountApp(PLAYLIST);
  fireEvent.click(screen.getByRole("button", { name: /First Channel/ }));
  expect(played).toHaveLength(1);
  press(KEY.LEFT);
  await settle();

  fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
  const field = screen.getByRole("textbox", { name: /Search channels/ });
  fireEvent.change(field, { target: { value: "First" } });
  await settle();
  expect(document.querySelector(".list")?.textContent).toContain("First Channel");

  document.documentElement.style.setProperty("--t-navigation", "180ms");
  const result = [...document.querySelectorAll(".list .row")].find((row) =>
    row.querySelector(".playing-dot"),
  );
  assert.ok(result);
  fireEvent.click(result);

  expect(panelOpen()).toBe(false);
  expect(played).toHaveLength(1);
  expect(document.querySelector(".panel-cols.searching")).toBeTruthy();
  expect((document.querySelector(".search-field") as HTMLInputElement).value).toBe("First");
  expect(document.querySelector(".list")?.textContent).toContain("First Channel");
  expect(document.querySelector(".list")?.textContent).not.toContain("Second Channel");
  expect(document.querySelector(".panel .rail.search-categories")).toBeTruthy();

  await settle(179);
  expect(document.querySelector(".panel-cols.searching")).toBeTruthy();
  expect(document.querySelector(".search-field")).toBeTruthy();
  expect(document.querySelector(".list")?.textContent).toContain("First Channel");
  expect(document.querySelector(".panel .rail.search-categories")).toBeTruthy();

  await settle(1);
  expect(document.querySelector(".search-field")).toBeNull();
  expect(document.querySelector(".panel-cols.searching")).toBeNull();
  expect(document.querySelector(".panel .rail")).toBeTruthy();
  expect(document.querySelector(".list")?.textContent).toContain("Second Channel");
});

test("a fresh search survives the deadline of the exit it interrupted", async () => {
  await mountApp(PLAYLIST);
  fireEvent.click(screen.getByRole("button", { name: /First Channel/ }));
  press(KEY.LEFT);
  await settle();

  fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
  const field = screen.getByRole("textbox", { name: /Search channels/ });
  fireEvent.change(field, { target: { value: "First" } });
  await settle();

  document.documentElement.style.setProperty("--t-navigation", "180ms");
  const result = [...document.querySelectorAll(".list .row")].find((row) =>
    row.querySelector(".playing-dot"),
  );
  assert.ok(result);
  fireEvent.click(result);
  expect(panelOpen()).toBe(false);

  await settle(50);
  press(KEY.LEFT);
  await settle(0);
  expect(panelOpen()).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Live" }));
  await settle(0);
  fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
  await settle(300);
  const nextField = screen.getByRole("textbox", { name: /Search channels/ });
  fireEvent.change(nextField, { target: { value: "Second" } });
  await settle(200);

  expect(panelOpen()).toBe(true);
  expect((document.querySelector(".search-field") as HTMLInputElement).value).toBe("Second");
  expect(document.querySelector(".panel-cols.searching")).toBeTruthy();
  expect(document.querySelector(".panel .rail.search-categories")).toBeTruthy();
  expect(document.querySelector(".list")?.textContent).toContain("Second Channel");
  expect(document.querySelector(".list")?.textContent).not.toContain("First Channel");

  await settle(200);
  press(KEY.BACK);
  await settle(0);
  press(KEY.BACK);
  await settle(0);
  press(KEY.BACK);
  await settle(0);
  expect(panelOpen()).toBe(false);
  await settle(180);
  expect(document.querySelector(".search-field")).toBeNull();
  expect(document.querySelector(".panel .rail")).toBeTruthy();
});

test("dialling after a genuine Live reentry does not replay the entry", async () => {
  localStorage.removeItem("app:last-mode:pl-1");
  await mountApp("", {
    source: XTREAM_SOURCE,
    fetchImplementation: xtreamFetch(
      [
        { category_id: "10", category_name: "News" },
        { category_id: "20", category_name: "Sport" },
      ],
      [
        { stream_id: "1", name: "Alpha One", category_id: "10", stream_type: "live" },
        { stream_id: "2", name: "Beta Two", category_id: "20", stream_type: "live" },
      ],
    ),
  });

  fireEvent.click(screen.getByRole("button", { name: "Movies" }));
  await settle(400);
  fireEvent.click(screen.getByRole("button", { name: "Live" }));
  await settle(400);
  expect(panelOpen()).toBe(true);

  for (let attempt = 0; attempt < 3 && panelOpen(); attempt += 1) {
    press(KEY.BACK);
    await settle(0);
  }
  expect(panelOpen()).toBe(false);

  const before = played.length;
  press(50);
  press(KEY.ENTER);
  await settle(0);

  expect(played.length).toBe(before + 1);
  expect(played[played.length - 1]).toContain("/2.m3u8");
  expect(panelOpen()).toBe(false);
  expect(document.querySelector(".panel:not(.away)")).toBeNull();
  expect(document.querySelector(".search-field")).toBeNull();
});
