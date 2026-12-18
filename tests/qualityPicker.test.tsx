import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QualityPicker } from "../src/components/playback/QualityPicker";
import { KEY } from "../src/hooks/useRemote";
import type { PlaybackQualityState } from "../src/services/playbackQuality";
import { useSettings } from "../src/stores/settings";

const renditions = [
  { id: "sd", engineIndex: 0, width: 640, height: 360, bitrate: 800_000 },
  { id: "hd", engineIndex: 1, width: 1280, height: 720, bitrate: 1_900_000 },
  { id: "fhd", engineIndex: 2, width: 1920, height: 1080, bitrate: 3_100_000 },
];
const state: PlaybackQualityState = {
  choice: "adaptive",
  remembered: false,
  renditions,
  loading: false,
  unavailable: false,
  queued: false,
};

function press(code: number) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "keyCode", { value: code });
  act(() => {
    window.dispatchEvent(event);
    const released = new KeyboardEvent("keyup", { bubbles: true });
    Object.defineProperty(released, "keyCode", { value: code });
    window.dispatchEvent(released);
  });
  return event;
}

beforeEach(() => {
  useSettings.setState({ locale: "en" });
  document.documentElement.dataset.inputMode = "remote";
});

afterEach(cleanup);

test("Use Settings is the first choice and clears an item override", () => {
  const select = vi.fn(() => true);
  const view = render(
    <QualityPicker state={state} defaultQuality="adaptive" kind="live" onSelect={select} />,
  );
  const options = view.getAllByRole("option");
  expect(options[0].textContent).toContain("Use Settings");
  expect(options[0].getAttribute("aria-selected")).toBe("true");
  expect(options.slice(1).map((option) => option.textContent)).toEqual([
    "1080p",
    "720p",
    "360p",
  ]);
  press(KEY.ENTER);
  expect(select).toHaveBeenCalledWith(null);
  press(KEY.DOWN);
  press(KEY.DOWN);
  press(KEY.ENTER);
  expect(select).toHaveBeenLastCalledWith({
    mode: "fixed",
    width: 1280,
    height: 720,
    bitrate: 1_900_000,
  });
});

test("arriving rendition metadata does not move the cursor away from Use Settings", () => {
  const select = vi.fn(() => true);
  const view = render(
    <QualityPicker
      state={{ ...state, renditions: [], loading: true }}
      defaultQuality="adaptive"
      kind="movie"
      onSelect={select}
    />,
  );
  press(KEY.DOWN);
  press(KEY.DOWN);
  view.rerender(
    <QualityPicker state={state} defaultQuality="adaptive" kind="movie" onSelect={select} />,
  );
  press(KEY.ENTER);
  expect(select).toHaveBeenCalledWith(null);
});

test("an additional rendition preserves the cursor on an existing stream offer", () => {
  const select = vi.fn(() => true);
  const view = render(
    <QualityPicker
      state={{ ...state, renditions: renditions.slice(0, 2) }}
      defaultQuality="highest"
      kind="movie"
      onSelect={select}
    />,
  );
  press(KEY.DOWN);
  view.rerender(
    <QualityPicker state={state} defaultQuality="highest" kind="movie" onSelect={select} />,
  );
  press(KEY.ENTER);
  expect(select).toHaveBeenCalledWith({
    mode: "fixed",
    width: 1280,
    height: 720,
    bitrate: 1_900_000,
  });
});

test("bitrate only disambiguates resolution labels or identifies an offer with unknown dimensions", () => {
  const view = render(
    <QualityPicker
      state={{
        ...state,
        renditions: [
          ...renditions,
          { id: "fhd-plus", engineIndex: 3, width: 1920, height: 1080, bitrate: 4_500_000 },
          { id: "unknown", engineIndex: 4, width: 0, height: 0, bitrate: 600_000 },
        ],
      }}
      defaultQuality="adaptive"
      kind="live"
      onSelect={() => true}
    />,
  );
  expect(view.getAllByText("1080p")).toHaveLength(2);
  expect(view.getByText("4.5 Mbps")).toBeTruthy();
  expect(view.getByText("3.1 Mbps")).toBeTruthy();
  expect(view.getByText("0.6 Mbps")).toBeTruthy();
  expect(view.queryByText("1.9 Mbps")).toBeNull();
});

test("a saved resolution remains selected when its advertised bitrate changes", () => {
  const view = render(
    <QualityPicker
      state={{
        ...state,
        remembered: true,
        choice: { mode: "fixed", width: 1920, height: 1080, bitrate: 3_000_000 },
      }}
      defaultQuality="adaptive"
      kind="episode"
      onSelect={() => true}
    />,
  );
  expect(view.getByRole("option", { selected: true }).textContent).toContain("1080p");
});

test("an inactive quality drawer leaves keys available to the higher surface", () => {
  const select = vi.fn(() => true);
  render(
    <QualityPicker
      state={state}
      defaultQuality="adaptive"
      kind="live"
      inputEnabled={false}
      onSelect={select}
    />,
  );
  expect(press(KEY.DOWN).defaultPrevented).toBe(false);
  expect(press(KEY.ENTER).defaultPrevented).toBe(false);
  expect(select).not.toHaveBeenCalled();
});

test.each([
  { loading: true, unavailable: false },
  { loading: false, unavailable: true },
])("the quality list does not render loading or failure feedback for %j", (feedback) => {
  const view = render(
    <QualityPicker
      state={{ ...state, ...feedback }}
      defaultQuality="adaptive"
      kind="live"
      onSelect={() => true}
    />,
  );
  expect(view.queryByRole("status")).toBeNull();
  expect(view.queryByText("The selected quality could not be applied.")).toBeNull();
  expect(view.getAllByRole("option")).toHaveLength(4);
});
