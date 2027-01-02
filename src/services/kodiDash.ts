import type Shaka from "shaka-player";
import { configureClearKeyDash, type DashLibrary, type DashPlayer } from "./dashLoader";
import {
  appendKodiParams, KodiPlaybackError, type KodiDrm, type KodiHeaders, type KodiPlayback,
} from "./kodi";
import {
  kodiInitData, kodiLicenseRequest, kodiLicenseResponse, kodiLicenseUrl, licenseBytes,
} from "./kodiLicense";
import { configureKodiOptions } from "./kodiDashOptions";

export { KodiPlaybackError } from "./kodi";

export function validateKodiBrowserSource(config: KodiPlayback, url: string): void {
  const adaptiveMime = /^(application\/dash\+xml|application\/(?:vnd\.apple\.|x-)?mpegurl)$/i;
  if (config.mimeType && !adaptiveMime.test(config.mimeType))
    throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
  if (!config.mimeType && /\.(mp4|mkv|webm|mp3|aac|ts)(?:[?#]|$)/i.test(url))
    throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
}

const forbiddenHeaders = /^(accept-charset|accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|cookie2?|date|dnt|expect|host|keep-alive|origin|referer|te|trailer|transfer-encoding|upgrade|user-agent|via|proxy-.*|sec-.*)$/i;

function browserHeaders(headers: KodiHeaders | undefined): void {
  if (Object.keys(headers ?? {}).some((name) => forbiddenHeaders.test(name)))
    throw new KodiPlaybackError("KODI_HTTP_HEADERS_UNSUPPORTED");
}

function supportedDrm(entry: KodiDrm): boolean {
  return !entry.unsupported?.length && !entry.forceSingleSession && entry.secureDecoder !== false &&
    !Object.keys(entry.optionalKeyRequestParams ?? {}).length &&
    (!entry.secureDecoder || ["com.widevine.alpha", "com.microsoft.playready"].includes(entry.keySystem));
}

export async function chooseKodiDrm(
  library: DashLibrary,
  config: KodiPlayback,
): Promise<KodiDrm | undefined> {
  if (config.unsupported?.length) throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
  if (config.options?.disableAcceptEncoding) throw new KodiPlaybackError("KODI_HTTP_HEADERS_UNSUPPORTED");
  browserHeaders(config.commonHeaders);
  browserHeaders(config.manifestHeaders);
  browserHeaders(config.streamHeaders);
  const entries = config.drm ?? [];
  const supported = entries.filter(supportedDrm);
  if (entries.length && !supported.length)
    throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
  const candidates = supported.filter((entry) => entry.clearKeys ||
    !Object.keys(entry.licenseHeaders ?? {}).some((name) => forbiddenHeaders.test(name)));
  if (supported.length && !candidates.length)
    throw new KodiPlaybackError("KODI_HTTP_HEADERS_UNSUPPORTED");
  if (candidates.length <= 1) return candidates[0];
  const support = await library.Player.probeSupport();
  const selected = candidates.find((entry) => entry.keySystem === "none" || support.drm[entry.keySystem]);
  if (!selected) throw new KodiPlaybackError("ERROR_CODE_DRM_SCHEME_UNSUPPORTED");
  return selected;
}

function certificate(value: string): Uint8Array {
  try {
    if (!/^[a-z0-9+/]*={0,2}$/i.test(value)) throw new Error();
    return Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0));
  } catch {
    throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
  }
}

function singleKeyId(ids: ReadonlySet<string> | null | undefined): Uint8Array | undefined {
  const kid = ids?.size === 1 ? Array.from(ids)[0].replace(/-/g, "") : "";
  return /^[a-f0-9]{32}$/i.test(kid) ? Uint8Array.from(
    kid.match(/../g)!, (pair) => Number.parseInt(pair, 16),
  ) : undefined;
}

export function configureKodiDash(
  library: DashLibrary,
  player: DashPlayer,
  config: KodiPlayback,
  selected: KodiDrm | undefined,
  bufferSeconds: number,
): void {
  if (selected?.clearKeys) configureClearKeyDash(library, player, selected.clearKeys, bufferSeconds);
  else player.configure({
    cmcd: { enabled: false, applyParametersFromManifest: false },
    drm: { logLicenseExchange: false },
    streaming: { bufferBehind: 10, bufferingGoal: 30, rebufferingGoal: bufferSeconds },
  });
  configureKodiOptions(player, config.options);
  if (selected && selected.keySystem !== "none") {
    const advanced: Partial<Shaka.extern.AdvancedDrmConfiguration> = {
      persistentStateRequired: !!selected.persistentStorage,
    };
    if (selected.certificate) advanced.serverCertificate = certificate(selected.certificate);
    if (selected.secureDecoder) {
      advanced.videoRobustness = selected.keySystem === "com.widevine.alpha"
        ? ["HW_SECURE_DECODE", "HW_SECURE_ALL"] : ["3000"];
    }
    player.configure("drm.preferredKeySystems", [selected.keySystem]);
    if (player.configure({ drm: { advanced: { [selected.keySystem]: advanced } } }) === false)
      throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
    if (selected.licenseUrl && !selected.clearKeys)
      player.configure("drm.servers", { [selected.keySystem]: selected.licenseUrl });
    if (selected.initData) {
      const transform: Shaka.extern.InitDataTransform = (initData, type, info) => {
        if (type !== "cenc") throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
        return kodiInitData(selected, {
          challenge: new Uint8Array(), initData, keyId: singleKeyId(info?.keyIds),
        });
      };
      player.configure("drm.initDataTransform", transform);
    }
  }

  const types = library.net.NetworkingEngine.RequestType;
  const manifests = new Set<string>();
  player.getNetworkingEngine()?.registerRequestFilter((type, request, requestContext) => {
    if (selected && type === types.LICENSE && request.drmInfo?.keySystem &&
      request.drmInfo.keySystem !== selected.keySystem) throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
    if (selected?.keySystem === "none" && (type === types.LICENSE || type === types.SERVER_CERTIFICATE))
      throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
    if (selected?.clearKeys && (type === types.LICENSE || type === types.SERVER_CERTIFICATE)) return;
    const isManifest = type === types.MANIFEST;
    const isLicense = type === types.LICENSE ||
      (selected?.keySystem === "none" && type === types.KEY);
    const isStream = type === types.SEGMENT || type === types.KEY;
    if (config.options?.internalCookies && (isManifest || isLicense || isStream || type === types.TIMING))
      request.allowCrossSiteCredentials = true;
    const context = {
      challenge: request.body ? licenseBytes(request.body) : new Uint8Array(),
      sessionId: request.sessionId ? new TextEncoder().encode(request.sessionId) : undefined,
      initData: request.initData ?? undefined,
      keyId: singleKeyId(request.drmInfo?.keyIds),
    };
    const scoped = isManifest ? config.manifestHeaders :
      isLicense ? selected?.licenseHeaders : isStream ? config.streamHeaders : undefined;
    // Keep license credentials out of manifest and segment requests.
    const overrides = { ...config.commonHeaders, ...scoped };
    const overrideNames = new Set(Object.keys(overrides));
    for (const name of Object.keys(request.headers)) {
      if (overrideNames.has(name.toLowerCase())) delete request.headers[name];
    }
    Object.assign(request.headers, overrides);
    request.uris = request.uris.map((uri) => {
      if (isManifest) {
        const identity = uri.split(/[?#]/, 1)[0];
        const update = request.method !== "HEAD" && manifests.has(identity);
        const manifest = appendKodiParams(uri, config.manifestParams);
        const dash = config.mimeType === "application/dash+xml" || /\.mpd(?:[?#]|$)/i.test(uri) ||
          (requestContext?.type !== undefined &&
            requestContext.type === library.net.NetworkingEngine.AdvancedRequestType?.MPD);
        return dash && update
          ? appendKodiParams(manifest, config.manifestUpdateParams) : manifest;
      }
      if (isLicense) {
        const url = selected?.licenseUrl ?? uri;
        const params = selected?.licenseParams;
        return kodiLicenseUrl(params?.startsWith("/") ? `${url}${params}` : appendKodiParams(url, params), context);
      }
      return isStream ? appendKodiParams(uri, config.streamParams) : uri;
    });
    if (type === types.LICENSE && selected) {
      if (selected.licenseMethod) request.method = selected.licenseMethod;
      request.body = request.method === "GET" ? null : kodiLicenseRequest(selected, context);
    }
  });
  if (selected?.unwrapper?.length || config.manifestUpdateParams || config.options?.hlsIgnoreEndlist) {
    player.getNetworkingEngine()?.registerResponseFilter((type, response) => {
      if (type === types.MANIFEST && response.originalRequest.method !== "HEAD") {
        const identity = response.originalUri.split(/[?#]/, 1)[0];
        manifests.delete(identity);
        if (manifests.size >= 128) {
          const oldest = manifests.values().next().value;
          if (oldest !== undefined) manifests.delete(oldest);
        }
        manifests.add(identity);
        if (config.options?.hlsIgnoreEndlist) {
          const text = new TextDecoder().decode(licenseBytes(response.data));
          if (text.startsWith("#EXTM3U"))
            response.data = new TextEncoder().encode(text.replace(/^#EXT-X-ENDLIST[ \t]*\r?$/gm, "")).buffer;
        }
      }
      if (type === types.LICENSE && selected?.unwrapper?.length)
        response.data = kodiLicenseResponse(selected, response.data).buffer as ArrayBuffer;
    });
  }
}
