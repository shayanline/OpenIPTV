import { isEditingTextInput } from "./inputEditing";

interface AndroidBridge {
  postMessage(message: string): void;
  onmessage?: (event: { data: string }) => void;
}

declare global {
  interface Window {
    OpenIPTVAndroid?: AndroidBridge;
  }
}

export const ANDROID_VISIBILITY_EVENT = "openiptv:android-visibility";

export const onAndroid = (): boolean =>
  typeof window !== "undefined" && typeof window.OpenIPTVAndroid?.postMessage === "function";

export const hasNativePlayer = (): boolean =>
  onAndroid() || (typeof window !== "undefined" && !!window.webapis?.avplay);

type AndroidMessage = Record<string, unknown>;
export type AndroidDistribution = "direct" | "play";
const listeners = new Set<(message: AndroidMessage) => void>();
const distributionWaiters = new Set<(value: AndroidDistribution) => void>();
let initialized: AndroidBridge | undefined;
let distribution: AndroidDistribution | undefined;

/** The edition the native host was built as, once it has answered the ready message. */
export const androidDistribution = (): AndroidDistribution | undefined => distribution;

export function waitForAndroidDistribution(
  timeout: number,
): Promise<AndroidDistribution | undefined> {
  if (distribution || !onAndroid()) return Promise.resolve(distribution);
  initializeAndroid();
  return new Promise((resolve) => {
    const settle = (value: AndroidDistribution | undefined) => {
      window.clearTimeout(timer);
      distributionWaiters.delete(settle);
      resolve(value);
    };
    const timer = window.setTimeout(() => settle(undefined), timeout);
    distributionWaiters.add(settle);
  });
}

export function androidCommand(command: AndroidMessage): void {
  window.OpenIPTVAndroid?.postMessage(JSON.stringify(command));
}

export function initializeAndroid(): void {
  const bridge = window.OpenIPTVAndroid;
  if (!bridge || initialized === bridge) return;
  initialized = bridge;
  bridge.onmessage = (event) => {
    let message: AndroidMessage;
    try {
      const value: unknown = JSON.parse(event.data);
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      message = value as AndroidMessage;
    } catch {
      return;
    }

    if (
      message.type === "key" &&
      typeof message.code === "number" &&
      (message.action === "keydown" || message.action === "keyup")
    ) {
      const key = new KeyboardEvent(message.action, {
        bubbles: true,
        cancelable: true,
        repeat: message.repeat === true,
      });
      Object.defineProperty(key, "keyCode", { get: () => message.code });
      Object.defineProperty(key, "which", { get: () => message.code });
      (document.activeElement ?? window).dispatchEvent(key);
      return;
    }
    if (
      message.type === "host" &&
      (message.distribution === "direct" || message.distribution === "play")
    ) {
      distribution = message.distribution;
      for (const settle of Array.from(distributionWaiters)) settle(distribution);
      return;
    }
    if (message.type === "visibility" && typeof message.hidden === "boolean") {
      window.dispatchEvent(
        new CustomEvent(ANDROID_VISIBILITY_EVENT, { detail: { hidden: message.hidden } }),
      );
      return;
    }
    for (const listener of listeners) listener(message);
  };

  // Highlighting a TV input must not hand navigation to WebView until editing starts.
  const editing = () =>
    androidCommand({
      action: "editing",
      value:
        isEditingTextInput(document.activeElement) ||
        (document.activeElement instanceof HTMLTextAreaElement &&
          !document.activeElement.readOnly &&
          !document.activeElement.disabled),
    });
  document.addEventListener("focusin", editing, true);
  document.addEventListener("focusout", editing, true);
  bridge.postMessage(JSON.stringify({ action: "ready" }));
}

export function subscribeAndroid(listener: (message: AndroidMessage) => void): () => void {
  initializeAndroid();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Only the Android host serves this route. Browser and Samsung requests stay unchanged. */
export function networkUrl(address: string): string {
  if (!onAndroid()) return address;
  try {
    const url = new URL(address, window.location.href);
    if (!/^https?:$/.test(url.protocol) || url.origin === window.location.origin)
      return address;
    return `/network?url=${encodeURIComponent(url.href)}`;
  } catch {
    return address;
  }
}
