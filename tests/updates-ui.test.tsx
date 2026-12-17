import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Updates } from "../src/components/settings/Updates";
import { UpdateDialog } from "../src/components/UpdateDialog";
import { KEY } from "../src/hooks/useRemote";
import { APP_CHANGELOG, APP_CHANGELOG_HISTORY, APP_VERSION } from "../src/meta";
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
    ignoredVersion: null,
  });
});

afterEach(() => {
  delete (window as unknown as { webapis?: unknown }).webapis;
  delete window.OpenIPTVAndroid;
  vi.unstubAllGlobals();
});

test("the update message opens on Update info and Close closes it", () => {
  const onInfo = vi.fn();
  const onLater = vi.fn();
  render(<UpdateDialog version="99.0.0" onInfo={onInfo} onLater={onLater} onIgnore={vi.fn()} />);
  expect(screen.getByRole("dialog").textContent).toContain(
    "OpenIPTV 99.0.0 is available.",
  );
  expect(document.activeElement?.textContent).toBe("Update info");
  fireEvent.click(screen.getByText("Close"));
  expect(onLater).toHaveBeenCalledTimes(1);
  expect(onInfo).not.toHaveBeenCalled();
});

test("the update message can ignore this release without taking either existing action", () => {
  const onInfo = vi.fn();
  const onLater = vi.fn();
  const onIgnore = vi.fn();
  render(<UpdateDialog version="99.0.0" onInfo={onInfo} onLater={onLater} onIgnore={onIgnore} />);
  fireEvent.click(screen.getByRole("button", { name: "Ignore update" }));
  expect(onIgnore).toHaveBeenCalledOnce();
  expect(onLater).not.toHaveBeenCalled();
  expect(onInfo).not.toHaveBeenCalled();
});

test("Updates opens available release notes in a modal and returns focus to its action", () => {
  (window as unknown as { webapis?: unknown }).webapis = { avplay: {} };
  const onAsking = vi.fn();
  render(<Updates onAsking={onAsking} />);
  expect(screen.getByText(APP_VERSION)).toBeTruthy();
  expect(screen.getByText("99.0.0")).toBeTruthy();
  expect(screen.queryByText("A change people notice.")).toBeNull();
  expect(screen.getByRole("img", { name: /QR code linking to .*#updates/ })).toBeTruthy();

  const action = screen.getByRole("button", { name: "View changelog" });
  expect(screen.getAllByRole("button", { name: "View changelog" })).toHaveLength(1);
  fireEvent.click(action);
  expect(screen.getByRole("dialog", { name: "What's new" })).toBeTruthy();
  expect(screen.getByText("A change people notice.")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("region"));
  expect(onAsking).toHaveBeenLastCalledWith(true);
  fireEvent.keyDown(window, { keyCode: KEY.BACK });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onAsking).toHaveBeenLastCalledWith(false);
  expect(document.activeElement).toBe(action);
});

test("the same changelog action shows installed notes without an available update", () => {
  useUpdates.setState({ status: "current", latest: null, notes: [] });
  render(<Updates />);
  const action = screen.getByRole("button", { name: "View changelog" });
  expect(screen.getAllByRole("button", { name: "View changelog" })).toHaveLength(1);
  fireEvent.click(action);
  expect(screen.getByRole("dialog", { name: "What's new" })).toBeTruthy();
  expect(screen.getByText(APP_CHANGELOG[0])).toBeTruthy();
  expect(screen.queryByText("A change people notice.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(action);
});

test("one changelog entry point switches between available and installed release notes", () => {
  (window as unknown as { webapis?: unknown }).webapis = { avplay: {} };
  render(<Updates />);
  fireEvent.click(screen.getByRole("button", { name: "View changelog" }));
  const reader = screen.getByRole("region");
  reader.scrollTop = 100;
  fireEvent.click(screen.getByRole("button", { name: /OpenIPTV 99\.0\.0 changelog/ }));
  fireEvent.click(screen.getByText(`${APP_VERSION} (Installed version)`));
  expect(screen.getByText(APP_CHANGELOG[0])).toBeTruthy();
  expect(screen.queryByText("A change people notice.")).toBeNull();
  expect(reader.scrollTop).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`OpenIPTV ${APP_VERSION.replaceAll(".", "\\.")} changelog`) }));
  fireEvent.click(screen.getByText("99.0.0 (Latest version)"));
  expect(screen.getByText("A change people notice.")).toBeTruthy();
  expect(screen.queryByText(APP_CHANGELOG[0])).toBeNull();
});

test("the top selector includes older bundled releases when there is no available update", () => {
  useUpdates.setState({ status: "current", latest: null, notes: [] });
  const older = APP_CHANGELOG_HISTORY.find((release) => release.version !== APP_VERSION)!;
  render(<Updates />);
  fireEvent.click(screen.getByRole("button", { name: "View changelog" }));
  const reader = screen.getByRole("region");
  const picker = document.querySelector<HTMLButtonElement>(
    ".settings-dialog-header-content .option-picker-current",
  )!;
  expect(picker.compareDocumentPosition(reader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(picker);
  expect(screen.getAllByRole("option")).toHaveLength(APP_CHANGELOG_HISTORY.length);
  fireEvent.click(screen.getByRole("option", { name: older.version }));
  expect(screen.getByText(older.notes[0])).toBeTruthy();
  expect(screen.queryByText(APP_CHANGELOG[0])).toBeNull();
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
  expect(screen.queryByText("Automatic update checks")).toBeNull();
  expect(screen.queryByText("OpenIPTV is up to date.")).toBeNull();
  expect(screen.queryByText(/Last checked/)).toBeNull();
  expect(screen.queryByRole("img", { name: /^QR code/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Open in Google Play" }));
  await vi.waitFor(() =>
    expect(bridge.postMessage).toHaveBeenCalledWith(JSON.stringify({ action: "store" })),
  );
  expect(fetch).not.toHaveBeenCalled();
});
