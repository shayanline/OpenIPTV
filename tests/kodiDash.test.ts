import { expect, test, vi } from "vitest";
import type { DashLibrary, DashPlayer } from "../src/services/dashLoader";
import type { KodiPlayback } from "../src/services/kodi";
import { chooseKodiDrm, configureKodiDash, validateKodiBrowserSource } from "../src/services/kodiDash";
import { configureKodiOptions } from "../src/services/kodiDashOptions";

interface Request {
  uris: string[];
  headers: Record<string, string>;
  body: Uint8Array | null;
  method: string;
  allowCrossSiteCredentials?: boolean;
  drmInfo?: { keySystem: string };
}

function fixture() {
  const filters: ((type: number, request: Request) => void)[] = [];
  const responses: ((type: number, response: { data: ArrayBuffer }) => void)[] = [];
  const configure = vi.fn();
  const library = {
    Player: { probeSupport: vi.fn().mockResolvedValue({
      drm: { "org.w3.clearkey": {}, "com.widevine.alpha": null },
    }) },
    net: { NetworkingEngine: { RequestType: {
      MANIFEST: 0, SEGMENT: 1, LICENSE: 2, TIMING: 4, SERVER_CERTIFICATE: 5, KEY: 6,
    } } },
  } as unknown as DashLibrary;
  const player = {
    configure,
    getNetworkingEngine: () => ({
      registerRequestFilter: (filter: (type: number, request: Request) => void) => filters.push(filter),
      registerResponseFilter: (filter: (type: number, response: { data: ArrayBuffer }) => void) => responses.push(filter),
    }),
  } as unknown as DashPlayer;
  const request = (type: number, url = "https://example.invalid/source"): Request => {
    const value: Request = { uris: [url], headers: {}, body: new Uint8Array([1, 2, 3]), method: "POST" };
    for (const filter of filters) filter(type, value);
    return value;
  };
  const response = (type: number, original: Request, data = new ArrayBuffer(0)) => {
    const value = { data, originalRequest: original, originalUri: original.uris[0] };
    for (const filter of responses) filter(type, value);
    return value;
  };
  return { library, player, configure, request, response, filters, responses };
}

test("manifest, segment and license credentials remain independently scoped", () => {
  const { library, player, request, response, filters } = fixture();
  const drm = {
    keySystem: "com.widevine.alpha" as const,
    licenseUrl: "https://example.invalid/license",
    licenseHeaders: { authorization: "Bearer license" },
  };
  configureKodiDash(library, player, {
    mimeType: "application/dash+xml",
    commonHeaders: { authorization: "Bearer common" },
    manifestHeaders: { authorization: "Bearer manifest" },
    streamHeaders: { "x-segment": "synthetic" },
    manifestParams: "manifest=one",
    manifestUpdateParams: "?refresh=two",
    streamParams: "segment=three",
    drm: [drm],
  }, drm, 3);
  const initial = request(0);
  expect(initial.headers).toEqual({ authorization: "Bearer manifest" });
  response(0, initial);
  expect(request(0).uris[0]).toContain("manifest=one&refresh=two");
  expect(request(1).headers).toEqual({ authorization: "Bearer common", "x-segment": "synthetic" });
  expect(request(1).uris[0]).toContain("segment=three");
  expect(request(2)).toMatchObject({
    uris: ["https://example.invalid/license"],
    headers: { authorization: "Bearer license" },
  });
  const existing: Request = {
    uris: ["https://example.invalid/source"],
    headers: { Authorization: "Bearer default" },
    body: null,
    method: "GET",
  };
  for (const filter of filters) filter(0, existing);
  expect(existing.headers).toEqual({ authorization: "Bearer manifest" });
});

test("inline ClearKey never contacts a manifest supplied license server", () => {
  const { library, player, request } = fixture();
  const drm = { keySystem: "org.w3.clearkey" as const,
    clearKeys: { ["01".repeat(16)]: "23".repeat(16) } };
  configureKodiDash(library, player, {
    commonHeaders: { authorization: "Bearer media-only" }, drm: [drm],
  }, drm, 3);
  expect(() => request(2, "https://example.invalid/external-license")).toThrow();
  expect(() => request(5, "https://example.invalid/certificate")).toThrow();
  const local = request(2, "data:application/json;base64,e30=");
  expect(local.headers).toEqual({});
});

test("DRM selection falls back by priority to an available CDM", async () => {
  const { library } = fixture();
  const config: KodiPlayback = { drm: [
    { keySystem: "com.widevine.alpha", priority: 1, licenseUrl: "https://example.invalid/license" },
    { keySystem: "org.w3.clearkey", priority: 2, clearKeys: { ["01".repeat(16)]: "23".repeat(16) } },
  ] };
  await expect(chooseKodiDrm(library, config)).resolves.toBe(config.drm?.[1]);
});

test("a CDM fallback cannot receive another system's credentials or request template", () => {
  const { library, player, filters } = fixture();
  const drm = {
    keySystem: "com.widevine.alpha" as const,
    licenseUrl: "https://example.invalid/widevine",
    licenseHeaders: { authorization: "Bearer synthetic" },
  };
  configureKodiDash(library, player, { drm: [drm] }, drm, 3);
  const value: Request = {
    uris: ["https://example.invalid/playready"], headers: {}, body: new Uint8Array([1]),
    method: "POST", drmInfo: { keySystem: "com.microsoft.playready" },
  };
  expect(() => { for (const filter of filters) filter(2, value); }).toThrow();
  expect(value.uris).toEqual(["https://example.invalid/playready"]);
  expect(value.headers).toEqual({});
});

test("the browser rejects headers and settings it cannot honor before licensing", async () => {
  const { library } = fixture();
  await expect(chooseKodiDrm(library, { commonHeaders: { cookie: "synthetic=one" } }))
    .rejects.toMatchObject({ code: "KODI_HTTP_HEADERS_UNSUPPORTED" });
  await expect(chooseKodiDrm(library, { drm: [
    { keySystem: "com.widevine.alpha", forceSingleSession: true },
  ] })).rejects.toMatchObject({ code: "KODI_CONFIG_UNSUPPORTED" });
  expect(library.Player.probeSupport).not.toHaveBeenCalled();
});

test("GET license challenges are URL encoded without sending a request body", () => {
  const { library, player, request } = fixture();
  const drm = {
    keySystem: "com.widevine.alpha" as const,
    licenseUrl: "https://example.invalid/license?challenge={CHA-B64U}",
    licenseMethod: "GET" as const,
    licenseParams: "tenant=synthetic",
  };
  configureKodiDash(library, player, { drm: [drm] }, drm, 3);
  expect(request(2)).toMatchObject({
    uris: ["https://example.invalid/license?challenge=AQID&tenant=synthetic"],
    method: "GET",
    body: null,
  });
});

test("native progressive loading cannot silently bypass required browser request settings", () => {
  expect(() => validateKodiBrowserSource({ manifestHeaders: { authorization: "synthetic" } },
    "https://example.invalid/movie.mp4")).toThrow();
  expect(() => validateKodiBrowserSource({ mimeType: "application/vnd.ms-sstr+xml" },
    "https://example.invalid/live.ism/Manifest")).toThrow();
});

test("manifest retries stay initial until a successful response and HEAD probes do not update state", () => {
  const { library, player, request, response } = fixture();
  configureKodiDash(library, player, {
    mimeType: "application/dash+xml", manifestParams: "token=synthetic", manifestUpdateParams: "refresh=1",
  }, undefined, 3);
  const first = request(0);
  expect(first.uris[0]).not.toContain("refresh=");
  expect(request(0).uris[0]).not.toContain("refresh=");
  const head = { ...request(0), method: "HEAD" };
  response(0, head);
  expect(request(0).uris[0]).not.toContain("refresh=");
  response(0, first);
  expect(request(0).uris[0]).toContain("token=synthetic&refresh=1");
});

test("refresh tracking keeps accepting new manifest identities after reaching its bound", () => {
  const { library, player, request, response } = fixture();
  configureKodiDash(library, player, {
    mimeType: "application/dash+xml", manifestUpdateParams: "refresh=1",
  }, undefined, 3);
  for (let index = 0; index < 130; index++) {
    const uri = `https://example.invalid/${index}.mpd`;
    response(0, request(0, uri));
    expect(request(0, uri).uris[0]).toContain("refresh=1");
  }
});

test("cookie opt in covers playback and timing without adding a forbidden cookie header", () => {
  const { library, player, request } = fixture();
  configureKodiDash(library, player, { options: { internalCookies: true } }, undefined, 3);
  for (const type of [0, 1, 2, 4, 6]) {
    const value = request(type);
    expect(value.allowCrossSiteCredentials).toBe(true);
    expect(value.headers.cookie).toBeUndefined();
  }
  expect(request(5).allowCrossSiteCredentials).toBeUndefined();
});

test("HLS endlist removal changes the manifest without altering ordinary segment bytes", () => {
  const { library, player, request, response } = fixture();
  configureKodiDash(library, player, { options: { hlsIgnoreEndlist: true } }, undefined, 3);
  const bytes = new TextEncoder().encode("#EXTM3U\r\n#EXTINF:4,\r\none.ts\r\n#EXT-X-ENDLIST\r\n").buffer;
  const changed = response(0, request(0), bytes);
  expect(new TextDecoder().decode(changed.data)).not.toContain("#EXT-X-ENDLIST");
  expect(new TextDecoder().decode(changed.data)).toContain("one.ts");
  expect(response(1, request(1), bytes).data).toBe(bytes);
});

test("portable playback limits and language preferences configure the supported SDK API", () => {
  const { player, configure } = fixture();
  configureKodiOptions(player, {
    maxWidth: 1280, maxHeight: 720, maxBandwidth: 5000000, liveDelay: 18,
    timeshiftBufferLimit: 3600, audioLanguage: "fra", subtitleLanguage: "ara", audioType: "impaired",
  });
  expect(configure).toHaveBeenCalledWith("restrictions.maxWidth", 1280);
  expect(configure).toHaveBeenCalledWith("restrictions.maxBandwidth", 5000000);
  expect(configure).toHaveBeenCalledWith("manifest.defaultPresentationDelay", 18);
  expect(configure).toHaveBeenCalledWith("manifest.availabilityWindowOverride", 3600);
  expect(configure).toHaveBeenCalledWith("preferredAudio", [
    expect.objectContaining({ language: "fra", role: "description", channelCount: 2 }),
  ]);
  expect(configure).toHaveBeenCalledWith("preferredText", [expect.objectContaining({ language: "ara" })]);
});

test("UTC fallbacks supplement manifests without replacing a provider timing element", () => {
  const { player, configure } = fixture();
  configureKodiOptions(player, { utcTimings: [
    { scheme: "urn:mpeg:dash:utc:http-iso:2014", value: "https://clock.invalid/time" },
  ] });
  const callback = configure.mock.calls.find(([name]) => name === "manifest.dash.manifestPreprocessorTXml")?.[1];
  const root = { tagName: "MPD", children: [] as { tagName: string; attributes: Record<string, string> }[] };
  callback(root);
  expect(root.children).toHaveLength(1);
  expect(root.children[0].attributes.value).toBe("https://clock.invalid/time");
  callback(root);
  expect(root.children).toHaveLength(1);
});

test("browser encoding control and rejected SDK configurations fail explicitly", async () => {
  const { library, player, configure } = fixture();
  await expect(chooseKodiDrm(library, { options: { disableAcceptEncoding: true } }))
    .rejects.toMatchObject({ code: "KODI_HTTP_HEADERS_UNSUPPORTED" });
  configure.mockReturnValue(false);
  expect(() => configureKodiOptions(player, { maxWidth: 1280 })).toThrow();
  expect(() => configureKodiOptions(player, {
    utcTimings: [{ scheme: "urn:mpeg:dash:utc:ntp:2014", value: "ntp.invalid" }],
  })).toThrow();
});
