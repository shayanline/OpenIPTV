import { Buffer } from "node:buffer";
import { expect, test } from "vitest";
import { appendKodiParams, kodiPlayback } from "../src/services/kodi";
import { parseM3U } from "../src/services/m3u";

const KID = "01".repeat(16);
const KEY = "23".repeat(16);

test("Kodi request settings stay with their entry without disrupting EPG metadata", () => {
  const channels = parseM3U([
    '#EXTM3U url-tvg="https://example.invalid/guide.xml"',
    '#EXTINF:-1 tvg-id="one",One',
    "#KODIPROP:inputstream=inputstream.adaptive",
    "#KODIPROP:inputstream.adaptive.manifest_type=mpd",
    "#KODIPROP:inputstream.adaptive.common_headers=Authorization=Bearer+synthetic",
    "#KODIPROP:inputstream.adaptive.manifest_headers=X-Manifest=first%3Dsecond",
    "#KODIPROP:inputstream.adaptive.stream_params=token=synthetic%2Btoken",
    "#EXTVLCOPT:http-user-agent=FictionalPlayer/1",
    "https://example.invalid/one",
    "#EXTINF:-1,Two",
    "https://example.invalid/two",
  ].join("\n"));
  expect(channels[0].xmltv?.id).toBe("one");
  expect(channels[0].inputstream).toMatchObject({
    mimeType: "application/dash+xml",
    commonHeaders: { authorization: "Bearer synthetic" },
    manifestHeaders: { "x-manifest": "first=second" },
    streamParams: "token=synthetic%2Btoken",
  });
  expect(channels[1].inputstream).toBeUndefined();
  expect(channels[1].clearKeys).toBeUndefined();
});

test("modern DRM preferences retain each license and take precedence over legacy properties", () => {
  const config = kodiPlayback({
    drm: JSON.stringify({
      "org.w3.clearkey": { priority: 2, license: { keyids: { [KID]: KEY } } },
      "com.widevine.alpha": {
        priority: 1,
        license: {
          server_url: "https://example.invalid/license",
          req_headers: "Authorization=Bearer+license-only",
          req_params: "tenant=synthetic",
        },
      },
    }),
    drm_legacy: "com.microsoft.playready|https://example.invalid/legacy",
  });
  expect(config?.drm?.map((entry) => entry.keySystem)).toEqual([
    "com.widevine.alpha", "org.w3.clearkey",
  ]);
  expect(config?.drm?.[0]).toMatchObject({
    licenseUrl: "https://example.invalid/license",
    licenseHeaders: { authorization: "Bearer license-only" },
    licenseParams: "tenant=synthetic",
    licenseMethod: "POST",
  });
  expect(config?.drm?.[1].clearKeys).toEqual({ [KID]: KEY });
});

test("ClearKey data licenses are validated and become local keys", () => {
  const license = {
    keys: [{
      kty: "oct",
      kid: Buffer.from(KID, "hex").toString("base64url"),
      k: Buffer.from(KEY, "hex").toString("base64url"),
    }],
    type: "temporary",
  };
  const uri = `data:application/json;base64,${Buffer.from(JSON.stringify(license)).toString("base64")}`;
  for (const properties of [
    { drm_legacy: `org.w3.clearkey|${uri}` },
    { drm: JSON.stringify({ "org.w3.clearkey": { license: { server_url: uri } } }) },
  ]) {
    const entry = kodiPlayback(properties)?.drm?.[0];
    expect(entry?.clearKeys).toEqual({ [KID]: KEY });
    expect(entry?.licenseUrl).toBeUndefined();
  }
});

test("deprecated properties preserve the raw challenge contract and split license URL", () => {
  const config = kodiPlayback({
    license_type: "com.widevine.alpha",
    license_key: "|X-License=one%2Btwo|R{SSM}|R",
    license_url: "https://example.invalid/",
    license_url_append: "license",
    license_flags: "force_secure_decoder",
  });
  expect(config?.drm?.[0]).toMatchObject({
    keySystem: "com.widevine.alpha",
    licenseUrl: "https://example.invalid/license",
    licenseHeaders: { "x-license": "one+two" },
    secureDecoder: true,
  });
  expect(config?.drm?.[0].unsupported).toBeUndefined();
});

test("mandatory unsupported license transformations are retained as unsupported requirements", () => {
  const config = kodiPlayback({
    drm: JSON.stringify({
      "com.widevine.alpha": {
        license: { server_url: "https://example.invalid/license", unwrapper: "json",
          unwrapper_params: { path_data: "license", path_hdcp_ver: "hdcp" } },
      },
    }),
  });
  expect(config?.drm?.[0].unsupported).toContain("license.unwrapper_params.path_hdcp_ver");
  expect(kodiPlayback({ config: '{"ssl_verify_peer":false}' })?.unsupported).toContain("config.ssl_verify_peer");
  expect(kodiPlayback({ config: '{ "ssl_verify_peer": true }' })).toBeUndefined();
});

test("malformed modern keys fall back to valid legacy keys without accepting conflicting IDs", () => {
  const malformed = JSON.stringify({ "org.w3.clearkey": { license: { keyids: { short: KEY } } } });
  expect(kodiPlayback({ drm: malformed, drm_legacy: `org.w3.clearkey|${KID}:${KEY}` })?.drm?.[0].clearKeys)
    .toEqual({ [KID]: KEY });
  expect(kodiPlayback({ drm_legacy: `org.w3.clearkey|${KID}:${KEY},${KID}:${"ff".repeat(16)}` }))
    .toBeUndefined();
});

test("a server URL cannot hide an invalid explicit ClearKey map", () => {
  const config = kodiPlayback({ drm: JSON.stringify({
    "org.w3.clearkey": { license: {
      server_url: "https://example.invalid/license", keyids: { malformed: "invalid" },
    } },
  }) });
  expect(config?.drm?.[0].unsupported).toContain("license.keyids");
  expect(config?.drm?.[0].clearKeys).toBeUndefined();
});

test.each([
  "Authorization=one%0D%0AX-Injected%3Dtwo",
  "Host=unrelated.invalid",
  "Transfer-Encoding=chunked",
])("unsafe request headers are not silently discarded: %s", (headers) => {
  expect(kodiPlayback({ manifest_headers: headers })?.unsupported).toContain("manifest_headers");
});

test("query parameters preserve existing encoding, fragments and retry idempotence", () => {
  const source = "https://example.invalid/live.mpd?signature=one%2Btwo#fragment";
  const decorated = appendKodiParams(source, "?token=three%2Ffour");
  expect(decorated).toBe("https://example.invalid/live.mpd?signature=one%2Btwo&token=three%2Ffour#fragment");
  expect(appendKodiParams(decorated, "token=three%2Ffour")).toBe(decorated);
});
