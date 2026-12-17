import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PlaybackOptions } from "../src/components/playback/PlaybackOptions";
import { KEY } from "../src/hooks/useRemote";
import { useSettings } from "../src/stores/settings";

function press(code: number) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "keyCode", { value: code });
  act(() => window.dispatchEvent(event));
  return event;
}

beforeEach(() => {
  useSettings.setState({ locale: "en" });
  document.documentElement.dataset.inputMode = "remote";
});
afterEach(cleanup);

test("the playback menu skips an unavailable quality and opens each available picker once", () => {
  const select = vi.fn();
  const view = render(
    <PlaybackOptions
      available={{ quality: false, audio: true, subtitles: true }}
      initialFocus="quality"
      inputEnabled
      onSelect={select}
    />,
  );
  const entries = view.getAllByRole("menuitem");
  expect((entries[0] as HTMLButtonElement).disabled).toBe(true);
  expect(document.activeElement).toBe(entries[1]);
  press(KEY.ENTER);
  expect(select).toHaveBeenCalledExactlyOnceWith("audio");
  press(KEY.DOWN);
  press(KEY.ENTER);
  expect(select).toHaveBeenLastCalledWith("subtitles");
  expect(select).toHaveBeenCalledTimes(2);
  fireEvent.click(entries[0]);
  expect(select).toHaveBeenCalledTimes(2);
});

test("returning from a picker restores its menu entry without starting playback", () => {
  const select = vi.fn();
  const view = render(
    <PlaybackOptions
      available={{ quality: true, audio: true, subtitles: true }}
      initialFocus="subtitles"
      inputEnabled
      onSelect={select}
    />,
  );
  expect(document.activeElement).toBe(view.getAllByRole("menuitem")[2]);
  expect(select).not.toHaveBeenCalled();
});

test("an inactive playback menu leaves input to the higher surface", () => {
  const select = vi.fn();
  render(
    <PlaybackOptions
      available={{ quality: true, audio: true, subtitles: true }}
      initialFocus="quality"
      inputEnabled={false}
      onSelect={select}
    />,
  );
  expect(press(KEY.DOWN).defaultPrevented).toBe(false);
  expect(press(KEY.ENTER).defaultPrevented).toBe(false);
  expect(select).not.toHaveBeenCalled();
});
