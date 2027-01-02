import type Shaka from "shaka-player/dist/shaka-player.compiled.js";
import dashScriptUrl from "shaka-player/dist/shaka-player.compiled.js?url";
import type { ClearKeys } from "../types";
import { KodiPlaybackError } from "./kodi";

export type DashLibrary = typeof Shaka;
export type DashPlayer = Shaka.Player;

let loading: Promise<DashLibrary> | null = null;
let polyfillsInstalled = false;

export function loadDashLibrary(): Promise<DashLibrary> {
  const global = window as Window & { shaka?: DashLibrary };
  if (global.shaka?.Player) return Promise.resolve(global.shaka);
  // Packaged Tizen pages need a same-package classic script, not a module or CDN.
  loading ??= new Promise<DashLibrary>((resolve, reject) => {
    const script = document.createElement("script");
    const finish = (loaded: boolean) => {
      window.clearTimeout(timeout);
      script.onload = null;
      script.onerror = null;
      script.remove();
      if (loaded && global.shaka?.Player) resolve(global.shaka);
      else reject(new Error("DASH player could not be loaded"));
    };
    const timeout = window.setTimeout(() => finish(false), 15_000);
    script.src = dashScriptUrl;
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function supportsClearKeyDash(library: DashLibrary): boolean {
  if (!polyfillsInstalled) {
    library.polyfill.installAll();
    polyfillsInstalled = true;
  }
  const media = window as Window & {
    MediaSource?: typeof MediaSource;
    ManagedMediaSource?: typeof MediaSource;
  };
  return (
    typeof (media.ManagedMediaSource ?? media.MediaSource)?.isTypeSupported === "function" &&
    library.Player.isBrowserSupported()
  );
}

export function configureClearKeyDash(
  library: DashLibrary,
  player: DashPlayer,
  clearKeys: ClearKeys,
  bufferSeconds: number,
): void {
  player.configure({
    drm: { clearKeys: { ...clearKeys }, logLicenseExchange: false },
    cmcd: { enabled: false, applyParametersFromManifest: false },
    streaming: { bufferBehind: 10, bufferingGoal: 30, rebufferingGoal: bufferSeconds },
  });
  const { LICENSE, SERVER_CERTIFICATE } = library.net.NetworkingEngine.RequestType;
  // Inline ClearKey resolves through a local data URI, never a provider's license server.
  player.getNetworkingEngine()?.registerRequestFilter((type, request) => {
    if (
      type === SERVER_CERTIFICATE ||
      (type === LICENSE &&
        !request.uris.every((uri) => uri.startsWith("data:application/json;base64,")))
    ) {
      throw new Error("External DRM requests are not supported");
    }
  });
}

export function dashErrorCode(library: DashLibrary, error: unknown): string {
  if (error instanceof KodiPlaybackError) return error.code;
  const failure = error as Partial<Shaka.util.Error> | null | undefined;
  const configured = failure?.data?.find((value: unknown) => value instanceof KodiPlaybackError);
  if (configured instanceof KodiPlaybackError) return configured.code;
  const { Code, Category } = library.util.Error;
  switch (failure?.code) {
    case Code.NO_RECOGNIZED_KEY_SYSTEMS:
    case Code.REQUESTED_KEY_SYSTEM_CONFIG_UNAVAILABLE:
    case Code.MISSING_EME_SUPPORT:
      return "ERROR_CODE_DRM_SCHEME_UNSUPPORTED";
    case Code.CONTENT_UNSUPPORTED_BY_BROWSER:
      return "DASH_CODEC_UNSUPPORTED";
    case Code.BAD_HTTP_STATUS: {
      const status: unknown = failure.data?.[1];
      if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599)
        return `DASH_NETWORK_ERROR (http ${status})`;
      break;
    }
  }
  // Errors can include source URLs and license data. Publish only our own codes.
  if (failure?.category === Category.DRM) return "ERROR_CODE_DRM_CONTENT_ERROR";
  if (failure?.category === Category.NETWORK) return "DASH_NETWORK_ERROR";
  if (failure?.category === Category.MANIFEST) return "DASH_PARSING_MANIFEST_UNSUPPORTED";
  return "DASH_PLAYBACK_ERROR";
}
