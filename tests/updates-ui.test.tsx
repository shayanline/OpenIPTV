import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Updates } from "../src/components/settings/Updates";
import { UpdateDialog } from "../src/components/UpdateDialog";
import { APP_VERSION } from "../src/meta";
import { initializeAndroid } from "../src/services/android";
import { useSettings } from "../src/stores/settings";
import { useUpdates } from "../src/stores/updates";

beforeEach(() => {
  useSettings.setState({ locale: "en", updateMode: "notify" });
  useUpdates.setState({
    status: "available",
    latest: "99.0.0",
    notes: ["A change people notice."],
    checkedAt: Date.now(),
    prompt: false,
  });
});

afterEach(() => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  delete window.OpenIPTVAndroid;
  vi.unstubAllGlobals();
});

test("the update message opens on Update info and Later closes it", () => {
  const onInfo = vi.fn();
  const onLater = vi.fn();
  render(<UpdateDialog version="99.0.0" onInfo={onInfo} onLater={onLater} />);
  expect(screen.getByRole("dialog").textContent).toContain(
    "OpenIPTV 99.0.0 is available. Opens Settings for update info.",
  );
  expect(document.activeElement?.textContent).toBe("Update info");
  fireEvent.click(screen.getByText("Later"));
  expect(onLater).toHaveBeenCalledTimes(1);
  expect(onInfo).not.toHaveBeenCalled();
});

test("Updates shows both versions, the notes and the Samsung guide", () => {
  (window as unknown as { webapis?: unknown }).webapis = { avplay: {} };
  render(<Updates />);
  expect(screen.getByText(APP_VERSION)).toBeTruthy();
  expect(screen.getByText("99.0.0")).toBeTruthy();
  expect(screen.getByText("A change people notice.")).toBeTruthy();
  expect(screen.getByRole("img", { name: /QR code linking to .*#updates/ })).toBeTruthy();
});

test("Play delegates checking to its store without showing GitHub release claims or controls", async () => {
  const bridge = {
    postMessage: vi.fn(),
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
  };
  window.OpenIPTVAndroid = bridge;
  initializeAndroid();
  bridge.onmessage?.({ data: JSON.stringify({ type: "host", distribution: "play" }) });
  vi.stubGlobal("fetch", vi.fn());
  render(<Updates />);

  expect(screen.getByText(APP_VERSION)).toBeTruthy();
  expect(screen.getByText("Google Play installs OpenIPTV updates.")).toBeTruthy();
  expect(screen.queryByText("99.0.0")).toBeNull();
  expect(screen.queryByText("A change people notice.")).toBeNull();
  expect(screen.queryByText("Automatic updates")).toBeNull();
  expect(screen.queryByText("OpenIPTV is up to date.")).toBeNull();
  expect(screen.queryByText(/Last checked/)).toBeNull();
  expect(screen.queryByRole("img", { name: /^QR code/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Open in Google Play" }));
  await vi.waitFor(() =>
    expect(bridge.postMessage).toHaveBeenCalledWith(JSON.stringify({ action: "store" })),
  );
  expect(fetch).not.toHaveBeenCalled();
});
