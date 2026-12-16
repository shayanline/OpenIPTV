import { act, fireEvent, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
  createListHold,
  LIST_BOUNDARY_STEP,
  listStepFromKey,
  useListAcceleration,
} from "../src/hooks/useListAcceleration";
import { KEY } from "../src/hooks/useRemote";

test("held list movement accelerates before jumping to the boundary once at five seconds", () => {
  const hold = createListHold();
  expect(listStepFromKey(hold, KEY.DOWN, false, "channels", 0)).toBe(1);
  const observed = new Map<number, number>();
  for (let now = 100; now <= 11000; now += 100) {
    observed.set(now, listStepFromKey(hold, KEY.DOWN, true, "channels", now));
  }
  expect([
    observed.get(1900),
    observed.get(2000),
    observed.get(4900),
    observed.get(5000),
    observed.get(9900),
    observed.get(10000),
    observed.get(11000),
  ]).toEqual([1, 6, 6, LIST_BOUNDARY_STEP, 0, 0, 0]);
});

test("fractional acceleration adds exactly a quarter without fractional row indices", () => {
  const hold = createListHold();
  listStepFromKey(hold, KEY.DOWN, false, "channels", 0);
  for (let now = 100; now < 2000; now += 100)
    listStepFromKey(hold, KEY.DOWN, true, "channels", now);
  const steps = [2000, 2100, 2200, 2300].map((now) =>
    listStepFromKey(hold, KEY.DOWN, true, "channels", now),
  );
  expect(steps.every(Number.isInteger)).toBe(true);
  expect(steps.reduce((sum, step) => sum + step, 0)).toBe(25);
  expect(listStepFromKey(hold, KEY.UP, false, "channels", 2500)).toBe(1);
});

test("fresh presses, direction changes, and different lists reset acceleration", () => {
  const hold = { code: KEY.DOWN, scope: "channels", startedAt: 0, steppedAt: 10000 };
  expect(listStepFromKey(hold, KEY.DOWN, true, "channels", 10100)).toBe(LIST_BOUNDARY_STEP);
  expect(listStepFromKey(hold, KEY.UP, true, "channels", 10200)).toBe(1);
  expect(listStepFromKey(hold, KEY.UP, true, "categories", 10300)).toBe(1);
  expect(listStepFromKey(hold, KEY.UP, false, "categories", 10400)).toBe(1);
  expect(listStepFromKey(hold, KEY.UP, true, "categories", 12000)).toBe(1);
});

test("repeat streams are limited without delaying separate presses", () => {
  const hold = createListHold();
  expect(listStepFromKey(hold, KEY.DOWN, false, "grid", 0)).toBe(1);
  expect(listStepFromKey(hold, KEY.DOWN, true, "grid", 20)).toBe(0);
  expect(listStepFromKey(hold, KEY.DOWN, true, "grid", 100)).toBe(1);
  expect(listStepFromKey(hold, KEY.DOWN, false, "grid", 110)).toBe(1);
});

test("the boundary jump waits for elapsed time and bypasses the final repeat throttle", () => {
  const hold = createListHold();
  listStepFromKey(hold, KEY.DOWN, false, "grid", 0);
  for (let count = 0; count < 200; count += 1)
    expect(listStepFromKey(hold, KEY.DOWN, true, "grid", 1)).toBe(0);
  for (let now = 100; now <= 4900; now += 100)
    expect(listStepFromKey(hold, KEY.DOWN, true, "grid", now)).toBeLessThan(LIST_BOUNDARY_STEP);
  listStepFromKey(hold, KEY.DOWN, true, "grid", 4970);
  expect(listStepFromKey(hold, KEY.DOWN, true, "grid", 4990)).toBe(0);
  expect(listStepFromKey(hold, KEY.DOWN, true, "grid", 5000)).toBe(LIST_BOUNDARY_STEP);
  expect(listStepFromKey(hold, KEY.DOWN, true, "grid", 5100)).toBe(0);
  expect(listStepFromKey(hold, KEY.DOWN, true, "another-grid", 5200)).toBe(1);
});

test("releasing a direction clears a hold before the next repeat", () => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const view = renderHook(() => useListAcceleration(true));
  try {
    view.result.current(KEY.DOWN, false, "grid");
    for (now = 100; now <= 5000; now += 100) view.result.current(KEY.DOWN, true, "grid");
    act(() => {
      fireEvent.keyUp(window, { keyCode: KEY.DOWN });
    });
    now = 5100;
    expect(view.result.current(KEY.DOWN, true, "grid")).toBe(1);
  } finally {
    view.unmount();
    clock.mockRestore();
  }
});

test("held activity survives throttled repeats and clears on release or a missing release fallback", () => {
  vi.useFakeTimers();
  const activity = { current: false };
  const view = renderHook(() => useListAcceleration(true, activity));
  try {
    view.result.current(KEY.DOWN, false, "grid");
    expect(activity.current).toBe(false);
    view.result.current(KEY.DOWN, true, "grid");
    expect(activity.current).toBe(true);
    act(() => vi.advanceTimersByTime(200));
    expect(activity.current).toBe(true);
    act(() => fireEvent.keyUp(window, { keyCode: KEY.DOWN }));
    expect(activity.current).toBe(false);
    view.result.current(KEY.DOWN, true, "grid");
    act(() => vi.advanceTimersByTime(900));
    expect(activity.current).toBe(false);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});
