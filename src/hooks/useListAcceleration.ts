import { useCallback, useEffect, useRef } from "react";
import { KEY, remoteKeyCode } from "./useRemote";

export const MAX_LIST_STEP = 25;
export const LIST_BOUNDARY_STEP = Number.MAX_SAFE_INTEGER;
export const LIST_BOUNDARY_HOLD_MS = 5000;

export interface ListHold {
  code: number;
  scope: string;
  startedAt: number;
  steppedAt: number;
  remainder?: number;
  boundary?: boolean;
}

export const createListHold = (): ListHold => ({
  code: 0,
  scope: "",
  startedAt: 0,
  steppedAt: 0,
});

export function listStepFromKey(
  hold: ListHold,
  code: number,
  repeated: boolean,
  scope: string,
  now = performance.now(),
): number {
  if (!repeated || hold.code !== code || hold.scope !== scope || now - hold.steppedAt > 900) {
    hold.code = code;
    hold.scope = scope;
    hold.startedAt = hold.steppedAt = now;
    hold.remainder = 0;
    hold.boundary = false;
    return 1;
  }
  if (hold.boundary) {
    hold.steppedAt = now;
    return 0;
  }
  const elapsed = now - hold.startedAt;
  if (elapsed >= LIST_BOUNDARY_HOLD_MS) {
    hold.boundary = true;
    hold.steppedAt = now;
    return LIST_BOUNDARY_STEP;
  }
  // Bound unusually fast repeat streams without delaying a fresh press.
  if (now - hold.steppedAt < 70) return 0;
  hold.steppedAt = now;
  const step = elapsed >= 2000 ? 6.25 : 1;
  const distance = step + (hold.remainder ?? 0);
  const whole = Math.floor(distance);
  hold.remainder = distance - whole;
  return whole;
}

export function useListAcceleration(enabled: boolean, activity?: { current: boolean }) {
  const hold = useRef(createListHold());
  const releaseTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const reset = () => {
      hold.current = createListHold();
      window.clearTimeout(releaseTimer.current);
      if (activity) activity.current = false;
    };
    reset();
    if (!enabled) return;
    const release = (event: KeyboardEvent) => {
      if (remoteKeyCode(event) === hold.current.code) reset();
    };
    const interrupt = (event: KeyboardEvent) => {
      const code = remoteKeyCode(event);
      if (code !== KEY.UP && code !== KEY.DOWN) reset();
    };
    window.addEventListener("keyup", release, true);
    window.addEventListener("keydown", interrupt, true);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      window.removeEventListener("keyup", release, true);
      window.removeEventListener("keydown", interrupt, true);
      window.removeEventListener("blur", reset);
    };
  }, [enabled, activity]);
  return useCallback(
    (code: number, repeated: boolean, scope: string) => {
      const amount = listStepFromKey(hold.current, code, repeated, scope);
      if (activity) {
        activity.current = repeated && !hold.current.boundary;
        window.clearTimeout(releaseTimer.current);
        if (activity.current) {
          releaseTimer.current = window.setTimeout(() => {
            activity.current = false;
          }, 900);
        }
      }
      return amount;
    },
    [activity],
  );
}
