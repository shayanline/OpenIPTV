import { afterEach, beforeEach, expect, test, vi } from "vitest";
import assert from "node:assert/strict";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { KEY } from "../src/hooks/useRemote";
import { SubtitleLayer } from "../src/components/playback/SubtitleLayer";
import { TrackPicker } from "../src/components/playback/TrackPicker";
import type { MediaTrack } from "../src/types";
import {
  emitPlayback,
  emitSubtitle,
  finishPageEntry,
  mountApp,
  pauseCalls,
  playCalls,
  press,
  seekChanges,
  settle,
  stopCalls,
} from "./support/app";

/**
 * Subtitle text and the track drawers behind it.
 *
 * The layer is the application's own caption surface, which allows subtitle formatting
 * without provider attributes or executable content. The drawers are option lists
 * that apply immediately, keep every direction inside themselves, and restore the row that
 * is actually selected when the engine refuses a choice.
 */

const PLAYLIST = `#EXTM3U
#EXTINF:-1 group-title="News",First Channel
http://example.invalid/1.m3u8
#EXTINF:-1 group-title="News",Second Channel
http://example.invalid/2.m3u8
`;

const track = (
  kind: "audio" | "subtitle",
  engineIndex: number,
  language: string,
  label = "",
  selected = false,
): MediaTrack => ({
  id: `${kind}|${language}|${engineIndex}`,
  identity: `${kind}|${language}|${label}`,
  engineIndex,
  kind,
  label,
  language,
  selected,
});

const subtitleText = () => document.querySelector(".subtitle-cue")?.textContent ?? "";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock("../src/services/player");
});

// ---- the subtitle layer ----------------------------------------------------------------

test("subtitles render line breaks, formatting and entities without provider attributes", () => {
  render(
    <SubtitleLayer
      cue={
        '<b class="provider" onclick="alert(1)">First &amp; second</b><br><i>Next</i><BR /><u>Last</u>\nPlain'
      }
      hidden={false}
    />,
  );
  expect(screen.getByText("First & second").tagName).toBe("B");
  expect(screen.getByText("Next").tagName).toBe("I");
  expect(screen.getByText("Last").tagName).toBe("U");
  expect(document.querySelectorAll(".subtitle-cue br")).toHaveLength(2);
  expect(document.querySelector(".subtitle-cue b")?.attributes).toHaveLength(0);
  expect(subtitleText()).toContain("Last\nPlain");
});

test("subtitle content cannot introduce scripts, resources, links or direction overrides", () => {
  render(
    <SubtitleLayer
      cue={
        '<script>alert(1)</script><style>body{display:none}</style><img src="/unwanted"><svg onload="alert(1)"><text>Hidden</text></svg><a href="javascript:alert(1)"><span dir="rtl">Caption</span></a>'
      }
      hidden={false}
    />,
  );
  expect(subtitleText()).toBe("Caption");
  expect(document.querySelector(".subtitle-cue")?.children).toHaveLength(0);
});

test("an empty or hidden cue renders nothing", () => {
  const { rerender } = render(<SubtitleLayer cue="" hidden={false} />);
  assert.equal(subtitleText(), "");
  rerender(<SubtitleLayer cue="Words" hidden />);
  assert.equal(subtitleText(), "");
});

test("a cue carries its own direction", () => {
  render(<SubtitleLayer cue="مرحبا" hidden={false} />);
  assert.equal(document.querySelector(".subtitle-cue")?.getAttribute("dir"), null);
});

const subtitleOn = [track("subtitle", 3, "en", "English", true)];

test("the complete controls own the cue while open and return it to the picture when closed", async () => {
  await mountApp(PLAYLIST, { playerTracks: subtitleOn });
  press(KEY.ENTER);
  emitSubtitle("A caption that stays above the entire panel", 0);
  expect(document.querySelector(".subtitle-layer")?.closest(".playback-deck")).toBeNull();

  press(KEY.RIGHT);
  expect(document.querySelector(".playback-deck > .subtitle-layer")).toBeTruthy();
  expect(document.querySelectorAll(".subtitle-layer")).toHaveLength(1);
  expect(subtitleText()).toBe("A caption that stays above the entire panel");

  press(KEY.BACK);
  expect(document.querySelector(".playback-deck")).toBeNull();
  expect(document.querySelector(".subtitle-layer")).toBeTruthy();
  expect(subtitleText()).toBe("A caption that stays above the entire panel");
});

test("AVPlay subtitle markup is formatted and clears at its duration", async () => {
  await mountApp(PLAYLIST, { playerTracks: subtitleOn });
  press(KEY.ENTER);

  emitSubtitle("<b>Provider words</b><br>Second line", 2_000);
  expect(screen.getByText("Provider words").tagName).toBe("B");
  expect(document.querySelector(".subtitle-cue br")).toBeTruthy();

  await settle(2_100);
  assert.equal(subtitleText(), "");
});

test("modal settings take visual ownership from an active subtitle cue", async () => {
  await mountApp(PLAYLIST, { playerTracks: subtitleOn });
  press(KEY.ENTER);
  emitSubtitle("Provider words", 0);
  expect(screen.getByText("Provider words")).toBeTruthy();

  press(KEY.YELLOW);
  expect(document.querySelector(".sheet")).toBeTruthy();
  expect(document.querySelector(".subtitle-layer")).toBeNull();
});

test("top subtitles keep their screen position while playback controls are open", async () => {
  await mountApp(PLAYLIST, { playerTracks: subtitleOn });
  press(KEY.ENTER);
  const { useSettings } = await import("../src/stores/settings");
  act(() => useSettings.getState().set("subtitleAppearance", {
    size: "xl",
    colour: "yellow",
    background: "none",
    position: "top",
  }));
  emitSubtitle("A caption at the top", 0);
  press(KEY.RIGHT);
  const layer = document.querySelector<HTMLElement>(".subtitle-layer");
  expect(layer?.classList.contains("subtitle-top")).toBe(true);
  expect(layer?.closest(".playback-deck")).toBeNull();
  expect(layer?.style.getPropertyValue("--subtitle-size")).toBe("44px");
  expect(layer?.getAttribute("data-background")).toBe("none");
  expect(document.querySelectorAll(".subtitle-layer")).toHaveLength(1);
  expect(subtitleText()).toBe("A caption at the top");
});

test("appearance and its image preview preserve playback, subtitle Off and drawer focus", async () => {
  await mountApp(PLAYLIST, { playerTracks: subtitleOn.map((track) => ({ ...track })) });
  press(KEY.ENTER);
  press(KEY.RIGHT);
  fireEvent.click(screen.getByRole("button", { name: "Subtitles", exact: true }));
  fireEvent.click(screen.getByRole("option", { name: "Off", exact: true }));
  const before = {
    plays: playCalls.length,
    stops: stopCalls,
    pauses: pauseCalls,
    seeks: [...seekChanges],
  };
  fireEvent.click(screen.getByRole("button", { name: "Subtitle appearance", exact: true }));
  await finishPageEntry();
  expect(screen.getByRole("heading", { name: "Subtitle appearance" })).toBeTruthy();
  const preview = screen.getByRole("button", { name: "Preview", exact: true });
  const inline = screen.getByRole("region", { name: "Subtitle preview" });
  expect(inline.contains(preview)).toBe(true);
  expect(inline.querySelectorAll("button")).toHaveLength(1);
  expect(document.activeElement).toBe(preview);
  fireEvent.click(screen.getByRole("button", { name: "Text size, Extra large" }));
  fireEvent.click(screen.getByRole("button", { name: "Position, Top" }));
  const sample = document.querySelector<HTMLElement>(".subtitle-style-sample .subtitle-layer");
  expect(sample?.style.getPropertyValue("--subtitle-size")).toBe("44px");
  expect(sample?.classList.contains("subtitle-top")).toBe(true);

  act(() => preview.focus());
  press(KEY.ENTER);
  const dialog = screen.getByRole("dialog", { name: "Subtitle preview" });
  expect(dialog.querySelector("video")).toBeNull();
  expect(dialog.querySelector(".subtitle-top")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  press(KEY.BACK);
  expect(screen.queryByRole("dialog", { name: "Subtitle preview" })).toBeNull();
  expect(document.activeElement).toBe(preview);

  press(KEY.BACK);
  await finishPageEntry();
  expect(screen.getByRole("complementary", { name: "Subtitles" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Subtitle appearance", exact: true }),
  );
  expect(screen.getByRole("option", { name: "Off", exact: true }).getAttribute("aria-selected")).toBe("true");
  expect({
    plays: playCalls.length,
    stops: stopCalls,
    pauses: pauseCalls,
    seeks: [...seekChanges],
  }).toEqual(before);
});

test("a new cue replaces the old and clears on target change", async () => {
  await mountApp(PLAYLIST, { playerTracks: subtitleOn });
  press(KEY.ENTER);

  emitSubtitle("First", 0);
  assert.equal(subtitleText(), "First");
  emitSubtitle("Second", 0);
  assert.equal(subtitleText(), "Second");

  press(KEY.UP);
  await settle(600);
  assert.equal(subtitleText(), "", "the cue survived a channel change");
});

// ---- the track drawers -----------------------------------------------------------------

const renderPicker = (
  props: Partial<Parameters<typeof TrackPicker>[0]> = {},
  tracks: MediaTrack[] = [
    track("audio", 0, "en", "English", true),
    track("audio", 1, "de", "Deutsch"),
  ],
) =>
  render(
    <TrackPicker
      kind="audio"
      tracks={tracks}
      selectedIdentity={tracks.find((item) => item.selected)?.identity ?? null}
      deviceLanguage="en-US"
      onSelect={vi.fn(() => true)}
      {...props}
    />,
  );

test("audio options are the tracks, with the selected one marked", () => {
  renderPicker();
  const options = document.querySelectorAll(".track-option");
  assert.equal(options.length, 2);
  assert.equal(options[0].textContent, "English");
  assert.equal(options[0].getAttribute("aria-selected"), "true");
});

test("subtitle options begin with Off and add Automatic for one language match", () => {
  render(
    <TrackPicker
      kind="subtitle"
      tracks={[track("subtitle", 2, "en", "English"), track("subtitle", 3, "de", "Deutsch")]}
      selectedIdentity={null}
      deviceLanguage="en-US"
      onSelect={vi.fn(() => true)}
    />,
  );
  const labels = [...document.querySelectorAll(".track-option")].map((row) => row.textContent);
  assert.deepEqual(labels, ["Off", "Automatic", "English", "German (Deutsch)"]);
});

test.each(["audio", "subtitle"] as const)(
  "%s duplicate metadata marks only the actual selected track and labels each choice",
  (kind) => {
    const first = track(kind, 2, "en", "English");
    const second = track(kind, 7, "en", "English", true);
    const onSelect = vi.fn(() => true);
    const { rerender } = renderPicker({ kind, onSelect }, [first, second]);
    expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
    expect(screen.getByRole("option", { name: "English (2)" }).getAttribute("aria-selected"))
      .toBe("true");
    fireEvent.click(screen.getByRole("option", { name: "English (1)" }));
    expect(onSelect).toHaveBeenCalledWith(2, first.identity, undefined);
    rerender(
      <TrackPicker
        kind={kind}
        tracks={[{ ...first, selected: true }, { ...second, selected: false }]}
        selectedIdentity={first.identity}
        deviceLanguage="en"
        onSelect={onSelect}
      />,
    );
    expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
    expect(screen.getByRole("option", { name: "English (1)" }).getAttribute("aria-selected"))
      .toBe("true");
  },
);

test("a remembered duplicate breaks stale selection flag ties without checking both rows", () => {
  const tracks = [
    track("audio", 2, "en", "English", true),
    track("audio", 7, "en", "English", true),
  ];
  renderPicker({ selectedTrackId: tracks[1].id }, tracks);
  expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "English (2)" }).getAttribute("aria-selected"))
    .toBe("true");
});

test("Automatic and the matching manual subtitle never appear selected together", () => {
  const selected = track("subtitle", 2, "en", "English", true);
  const props = {
    kind: "subtitle" as const,
    tracks: [selected],
    selectedIdentity: selected.identity,
    deviceLanguage: "en",
    onSelect: vi.fn(() => true),
  };
  const { rerender } = render(<TrackPicker {...props} automaticSelected />);
  expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "Automatic" }).getAttribute("aria-selected"))
    .toBe("true");
  rerender(<TrackPicker {...props} automaticSelected={false} />);
  expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "English" }).getAttribute("aria-selected"))
    .toBe("true");
});

test("a queued duplicate marks the requested row without marking the still active decoder track", () => {
  const tracks = [
    track("audio", 2, "en", "English", true),
    track("audio", 7, "en", "English", false),
  ];
  renderPicker({
    queuedSelection: { identity: tracks[1].identity, trackId: tracks[1].id },
  }, tracks);
  expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "English (2)" }).getAttribute("aria-selected"))
    .toBe("true");
  expect(tracks[0].selected).toBe(true);
  expect(tracks[1].selected).toBe(false);
});

test("queued Off excludes the active manual subtitle until playback resumes", () => {
  renderPicker({
    kind: "subtitle",
    queuedSelection: { identity: null },
  }, [track("subtitle", 3, "en", "English", true)]);
  expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "Off" }).getAttribute("aria-selected"))
    .toBe("true");
});

test.each(["audio", "subtitle", "automatic", "off"] as const)(
  "the selected %s row stays focusable without repeating its selection",
  (mode) => {
    const kind = mode === "audio" ? "audio" : "subtitle";
    const onSelect = vi.fn(() => true);
    renderPicker({
      kind,
      automaticSelected: mode === "automatic",
      onSelect,
    }, [
      track(kind, 2, "en", "English", mode !== "off"),
      track(kind, 3, "de", "Deutsch"),
    ]);
    const selected = screen.getByRole("option", { selected: true });
    expect(document.activeElement).toBe(selected);
    fireEvent.click(selected);
    press(KEY.ENTER);
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(selected);
  },
);

test.each(["off", "subtitle"] as const)(
  "the queued %s row does not submit the same pending choice again",
  (mode) => {
    const tracks = [
      track("subtitle", 2, "en", "English", true),
      track("subtitle", 3, "de", "Deutsch"),
    ];
    const onSelect = vi.fn(() => true);
    renderPicker({
      kind: "subtitle",
      queuedSelection: { identity: mode === "off" ? null : tracks[1].identity },
      onSelect,
    }, tracks);
    const selected = screen.getByRole("option", { selected: true });
    fireEvent.click(selected);
    press(KEY.ENTER);
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(selected);
  },
);

test("Automatic and its active language remain separate selectable choices", () => {
  const english = track("subtitle", 2, "en", "English", true);
  const onSelect = vi.fn(() => true);
  const props = {
    kind: "subtitle" as const,
    tracks: [english],
    selectedIdentity: english.identity,
    deviceLanguage: "en",
    onSelect,
  };
  const { rerender } = render(<TrackPicker {...props} automaticSelected />);
  fireEvent.click(screen.getByRole("option", { name: "English" }));
  expect(onSelect).toHaveBeenCalledOnce();
  rerender(<TrackPicker {...props} automaticSelected={false} />);
  fireEvent.click(screen.getByRole("option", { name: "Automatic" }));
  expect(onSelect).toHaveBeenCalledTimes(2);
});

test("Off can replace Automatic when its language is unavailable", () => {
  const onSelect = vi.fn(() => true);
  renderPicker({
    kind: "subtitle",
    automaticSelected: true,
    onSelect,
  }, [track("subtitle", 3, "de", "Deutsch")]);
  fireEvent.click(screen.getByRole("option", { name: "Off", selected: true }));
  expect(onSelect).toHaveBeenCalledOnce();
});

test("Automatic is omitted when the device language matches twice or not at all", () => {
  render(
    <TrackPicker
      kind="subtitle"
      tracks={[
        track("subtitle", 2, "en", "English SDH"),
        track("subtitle", 3, "en", "English"),
        track("subtitle", 4, "de", "Deutsch"),
      ]}
      selectedIdentity={null}
      deviceLanguage="en-US"
      onSelect={vi.fn(() => true)}
    />,
  );
  assert.equal(
    [...document.querySelectorAll(".track-option")].some(
      (row) => row.textContent === "Automatic",
    ),
    false,
  );
});

test("direction keys clamp inside the drawer and Enter selects immediately", () => {
  const onSelect = vi.fn(() => true);
  renderPicker({ onSelect });
  const rows = () => document.querySelectorAll(".track-option");

  press(KEY.UP);
  assert.equal(rows()[0].hasAttribute("data-selected"), true);
  press(KEY.DOWN);
  press(KEY.DOWN);
  press(KEY.DOWN);
  assert.equal(
    rows()[rows().length - 1].hasAttribute("data-selected"),
    true,
    "down wrapped past the last option",
  );

  press(KEY.ENTER);
  assert.equal(onSelect.mock.calls.length, 1);
  assert.equal(onSelect.mock.calls[0][0], 1);
});

test("the appearance shortcut is a separate keyboard action when subtitles are Off", () => {
  const appearance = vi.fn();
  const select = vi.fn(() => true);
  renderPicker({ kind: "subtitle", onAppearance: appearance, onSelect: select }, []);
  press(KEY.DOWN);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Subtitle appearance" }),
  );
  press(KEY.ENTER);
  expect(appearance).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
  expect(screen.getByRole("option", { name: "Off" }).getAttribute("aria-selected")).toBe("true");
});

test("a refused selection keeps the previous row marked", () => {
  const onSelect = vi.fn(() => false);
  renderPicker({ onSelect });
  press(KEY.DOWN);
  press(KEY.ENTER);
  assert.equal(onSelect.mock.calls.length, 1);
  assert.equal(
    document.querySelectorAll(".track-option")[0].getAttribute("aria-selected"),
    "true",
    "the refused row stayed selected in the list",
  );
});

// ---- through the application ------------------------------------------------------------

test("Audio appears in the deck when multiple tracks exist", async () => {
  await mountApp(PLAYLIST, {
    playerTracks: [
      track("audio", 0, "en", "English", true),
      track("audio", 1, "de", "Deutsch"),
    ],
  });
  press(KEY.ENTER);
  press(KEY.RIGHT);
  assert.ok(
    document.querySelector('[data-control="audio"]'),
    "Audio is available for alternative tracks.",
  );
});

test("one available audio track keeps its drawer action disabled", async () => {
  await mountApp(PLAYLIST, {
    playerTracks: [track("audio", 0, "en", "English", true)],
  });
  press(KEY.ENTER);
  press(KEY.RIGHT);
  expect(document.querySelector<HTMLButtonElement>('[data-control="audio"]')?.disabled).toBe(
    true,
  );
});

test("track buttons follow tracks that become available during playback", async () => {
  const tracks: MediaTrack[] = [];
  await mountApp(PLAYLIST, { playerTracks: tracks });
  press(KEY.ENTER);
  press(KEY.RIGHT);
  expect(document.querySelector<HTMLButtonElement>('[data-control="audio"]')?.disabled).toBe(
    true,
  );
  expect(
    document.querySelector<HTMLButtonElement>('[data-control="subtitles"]')?.disabled,
  ).toBe(true);

  tracks.push(track("audio", 0, "en", "English", true), track("subtitle", 1, "de", "Deutsch"));
  emitPlayback({ type: "tracks" });
  expect(document.querySelector<HTMLButtonElement>('[data-control="audio"]')?.disabled).toBe(
    true,
  );
  expect(
    document.querySelector<HTMLButtonElement>('[data-control="subtitles"]')?.disabled,
  ).toBe(false);

  tracks.push(track("audio", 1, "de", "Deutsch"));
  emitPlayback({ type: "tracks" });
  expect(document.querySelector<HTMLButtonElement>('[data-control="audio"]')?.disabled).toBe(
    false,
  );

  tracks.length = 0;
  emitPlayback({ type: "tracks" });
  expect(document.querySelector<HTMLButtonElement>('[data-control="audio"]')?.disabled).toBe(
    true,
  );
  expect(
    document.querySelector<HTMLButtonElement>('[data-control="subtitles"]')?.disabled,
  ).toBe(true);
});

test.each([
  ["audio", "Audio", KEY.LEFT],
  ["subtitles", "Subtitles", KEY.BACK],
] as const)(
  "%s uses a rail drawer that keeps controls hidden through dismissal",
  async (kind, label, closeKey) => {
    await mountApp(PLAYLIST, {
      playerTracks: [
        track("audio", 0, "en", "English", true),
        track("audio", 1, "de", "Deutsch"),
        track("subtitle", 2, "en", "English", true),
        track("subtitle", 3, "de", "Deutsch"),
      ],
    });
    const { useSettings } = await import("../src/stores/settings");
    act(() => useSettings.getState().set("clockMode", "always"));
    press(KEY.ENTER);
    press(KEY.RIGHT);
    document.documentElement.style.setProperty("--t-panel", "180ms");
    try {
      fireEvent.click(screen.getByRole("button", { name: label }));
      const drawer = screen.getByRole("complementary", { name: label });
      expect(screen.getByRole("listbox", { name: label })).toBeTruthy();
      expect(document.querySelector(".top-strip.beside-drawer .clock")).toBeTruthy();
      expect(drawer.querySelector(".playback-drawer-footer")).toBeTruthy();
      expect(document.querySelector(".playback-deck")).toBeNull();
      const choice = screen.getByRole("option", { name: "German (Deutsch)" });
      fireEvent.click(choice);
      expect(choice.getAttribute("aria-selected")).toBe("true");
      expect(choice.getAttribute("data-selected")).toBe("true");

      press(closeKey);
      expect(drawer.classList.contains("closing")).toBe(true);
      expect(document.querySelector(".top-strip.beside-drawer")).toBeNull();
      expect(document.querySelector(".top-strip .clock")).toBeTruthy();
      expect(document.querySelector(".playback-deck")).toBeNull();
      press(KEY.UP);
      press(KEY.ENTER);
      expect(choice.getAttribute("aria-selected")).toBe("true");

      const end = (name: string) => {
        const event = new Event("animationend", { bubbles: true });
        Object.defineProperty(event, "animationName", { value: name });
        fireEvent(drawer, event);
      };
      end("playback-drawer-in");
      expect(document.querySelector(".playback-drawer")).toBe(drawer);
      end("playback-drawer-out");
      expect(document.querySelector(".playback-drawer")).toBeNull();
      expect(document.querySelector(".top-strip.beside-drawer")).toBeNull();
      expect(document.querySelector(".playback-deck")).toBeTruthy();
      expect(document.querySelector(`[data-control="${kind}"][data-selected]`)).toBeTruthy();
      await settle(250);
      expect(document.querySelector(".playback-drawer")).toBeNull();
    } finally {
      document.documentElement.style.removeProperty("--t-panel");
    }
  },
);

test("track drawer dismissal completes when no animation event arrives", async () => {
  await mountApp(PLAYLIST, {
    playerTracks: [
      track("audio", 0, "en", "English", true),
      track("audio", 1, "de", "Deutsch"),
    ],
  });
  press(KEY.ENTER);
  press(KEY.RIGHT);
  document.documentElement.style.setProperty("--t-panel", "180ms");
  try {
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    press(KEY.BACK);
    expect(document.querySelector(".playback-drawer.closing")).toBeTruthy();
    await settle(229);
    expect(document.querySelector(".playback-deck")).toBeNull();
    await settle(1);
    expect(document.querySelector(".playback-drawer")).toBeNull();
    expect(document.querySelector(".playback-deck")).toBeTruthy();
  } finally {
    document.documentElement.style.removeProperty("--t-panel");
  }
});

test("a refused track selection shows one compact message", async () => {
  await mountApp(PLAYLIST, {
    trackFails: true,
    playerTracks: [
      track("audio", 0, "en", "English", true),
      track("audio", 1, "de", "Deutsch"),
    ],
  });
  press(KEY.ENTER);
  press(KEY.RIGHT);
  fireEvent.click(screen.getByRole("button", { name: "Audio" }));
  assert.ok(document.querySelector(".playback-drawer"), "the Audio drawer did not open");

  press(KEY.DOWN);
  press(KEY.ENTER);
  expect(screen.getByText("That track is not available right now.")).toBeTruthy();
});
