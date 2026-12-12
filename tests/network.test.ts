import { afterEach, expect, test, vi } from "vitest";
import { subscribeNetworkRestored } from "../src/services/network";

let unsubscribe: (() => void) | undefined;

afterEach(() => {
  unsubscribe?.();
  unsubscribe = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("browser reconnection reports once after an observed disconnection", () => {
  vi.stubGlobal("webapis", undefined);
  const restored = vi.fn();
  unsubscribe = subscribeNetworkRestored(restored);

  window.dispatchEvent(new Event("online"));
  expect(restored).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("online"));
  expect(restored).toHaveBeenCalledTimes(1);
});

test("an initially offline browser reports when its connection returns", () => {
  vi.stubGlobal("webapis", undefined);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const restored = vi.fn();
  unsubscribe = subscribeNetworkRestored(restored);

  window.dispatchEvent(new Event("online"));
  expect(restored).toHaveBeenCalledTimes(1);
});

test("Samsung gateway changes work without browser connectivity events", () => {
  let changed: ((state: number) => void) | undefined;
  const remove = vi.fn();
  vi.stubGlobal("webapis", {
    network: {
      isConnectedToGateway: () => true,
      NetworkState: { GATEWAY_CONNECTED: 1, GATEWAY_DISCONNECTED: 0 },
      addNetworkStateChangeListener: (listener: (state: number) => void) => {
        changed = listener;
        return 0;
      },
      removeNetworkStateChangeListener: remove,
    },
  });
  const restored = vi.fn();
  unsubscribe = subscribeNetworkRestored(restored);

  changed?.(0);
  changed?.(1);
  window.dispatchEvent(new Event("online"));
  changed?.(1);
  expect(restored).toHaveBeenCalledTimes(1);

  unsubscribe();
  expect(remove).toHaveBeenCalledWith(0);
  changed?.(0);
  changed?.(1);
  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  expect(restored).toHaveBeenCalledTimes(1);
});

test("browser reconnection still works when Samsung denies native network access", () => {
  vi.stubGlobal("webapis", {
    network: {
      isConnectedToGateway: () => {
        throw new Error("SecurityError");
      },
      NetworkState: { GATEWAY_CONNECTED: 1, GATEWAY_DISCONNECTED: 0 },
      addNetworkStateChangeListener: () => {
        throw new Error("SecurityError");
      },
    },
  });
  const restored = vi.fn();
  unsubscribe = subscribeNetworkRestored(restored);

  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  expect(restored).toHaveBeenCalledTimes(1);
});
