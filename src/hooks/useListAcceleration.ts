import { useCallback, useEffect, useRef } from "react";
import { KEY, remoteKeyCode } from "./useRemote";

export const MAX_LIST_STEP = 25;

export interface ListHold {
  code: number;
  scope: string;
  startedAt: number;
  steppedAt: number;
  remainder?: number;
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
    return 1;
  }
  // Bound unusually fast repeat streams without delaying a fresh press.
  if (now - hold.steppedAt < 70) return 0;
  hold.steppedAt = now;
  const elapsed = now - hold.startedAt;
  const step =
    elapsed >= 10000 ? MAX_LIST_STEP : elapsed >= 5000 ? 12.5 : elapsed >= 2000 ? 6.25 : 1;
  const distance = step + (hold.remainder ?? 0);
  const whole = Math.floor(distance);
  hold.remainder = distance - whole;
  return whole;
}

export function useListAcceleration(enabled: boolean) {
  const hold = useRef(createListHold());
  useEffect(() => {
    const reset = () => {
      hold.current = createListHold();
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
  }, [enabled]);
  return useCallback(
    (code: number, repeated: boolean, scope: string) =>
      listStepFromKey(hold.current, code, repeated, scope),
    [],
  );
}
