import { afterEach, beforeEach, expect, test, vi } from "vitest";

const scriptSelector = 'script[src*="shaka-player.compiled.js"]';

function pendingScript(): HTMLScriptElement {
  const script = document.querySelector<HTMLScriptElement>(scriptSelector);
  if (!script) throw new Error("The DASH script was not requested");
  return script;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("shaka", undefined);
});

afterEach(() => {
  document.querySelectorAll(scriptSelector).forEach((script) => {
    script.remove();
  });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("the packaged DASH asset loads as a classic script only on demand", async () => {
  const { loadDashLibrary } = await import("../src/services/dashLoader");
  expect(document.querySelectorAll(scriptSelector)).toHaveLength(0);
  const first = loadDashLibrary();
  expect(loadDashLibrary()).toBe(first);
  expect(document.querySelectorAll(scriptSelector)).toHaveLength(1);
  expect(pendingScript().type).toBe("");

  const library = { Player: class FakePlayer {} };
  vi.stubGlobal("shaka", library);
  pendingScript().dispatchEvent(new Event("load"));
  await expect(first).resolves.toBe(library);
  await expect(loadDashLibrary()).resolves.toBe(library);
  expect(document.querySelectorAll(scriptSelector)).toHaveLength(0);
});

test("a failed script is removed and the next DASH tune can retry", async () => {
  const { loadDashLibrary } = await import("../src/services/dashLoader");
  const first = expect(loadDashLibrary()).rejects.toThrow("could not be loaded");
  await vi.advanceTimersByTimeAsync(15_000);
  await first;
  expect(document.querySelectorAll(scriptSelector)).toHaveLength(0);

  const next = expect(loadDashLibrary()).rejects.toThrow("could not be loaded");
  pendingScript().dispatchEvent(new Event("error"));
  await next;
  expect(vi.getTimerCount()).toBe(0);
});
