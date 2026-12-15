import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Updates } from "../src/components/settings/Updates";
import { UpdateDialog } from "../src/components/UpdateDialog";
import { APP_VERSION } from "../src/meta";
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
