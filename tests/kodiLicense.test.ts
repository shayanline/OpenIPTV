import { Buffer } from "node:buffer";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { kodiPlayback, type KodiDrm } from "../src/services/kodi";
import {
  kodiInitData, kodiLicenseRequest, kodiLicenseResponse, kodiLicenseUrl, licenseBytes,
} from "../src/services/kodiLicense";

const encoded = (text: string) => Buffer.from(text).toString("base64");
const license = (settings: Record<string, unknown>): KodiDrm =>
  kodiPlayback({ drm: JSON.stringify({ "com.widevine.alpha": { license: settings } }) })!.drm![0];

test("a configured JSON challenge is wrapped in the documented order", () => {
  const entry = license({
    req_data: encoded('{"challenge":"{CHA-B64}","sid":"{SID-RAW}","kid":"{KID-UUID}","pssh":"{PSSH-B64}"}'),
    wrapper: "base64,urlenc",
  });
  const result = kodiLicenseRequest(entry, {
    challenge: new Uint8Array([0, 255, 10]),
    sessionId: new TextEncoder().encode("synthetic-session"),
    keyId: new Uint8Array(16).fill(1),
    initData: new Uint8Array([2, 3, 4]),
  });
  const json = Buffer.from(decodeURIComponent(Buffer.from(result).toString()), "base64").toString();
  expect(JSON.parse(json)).toEqual({
    challenge: "AP8K",
    sid: "synthetic-session",
    kid: "01010101-0101-0101-0101-010101010101",
    pssh: "AgME",
  });
});

test("license URL identifiers follow the documented challenge encodings", () => {
  expect(kodiLicenseUrl("https://example.invalid/{CHA-MD5}", {
    challenge: new TextEncoder().encode("abc"),
  })).toBe("https://example.invalid/900150983cd24fb0d6963f7d28e17f72");
  expect(kodiLicenseUrl("https://example.invalid/?challenge={CHA-B64U}", {
    challenge: new Uint8Array([251, 239, 255]),
  })).toBe("https://example.invalid/?challenge=%2B%2B%2F%2F");
  expect(() => kodiLicenseUrl("https://example.invalid/{SID-B64}", {
    challenge: new Uint8Array([1]),
  })).toThrow("KODI_CONFIG_UNSUPPORTED");
});

test("nested response wrappers return the original binary license", () => {
  const raw = new Uint8Array([0, 255, 10, 11, 200]);
  const response = encoded(JSON.stringify({ payload: { license: Buffer.from(raw).toString("base64") } }));
  const entry = license({
    unwrapper: "base64,json,base64",
    unwrapper_params: { path_data: "payload/license" },
  });
  expect(kodiLicenseResponse(entry, new TextEncoder().encode(response))).toEqual(raw);
});

test("JSON traversal finds an unambiguous nested license but never guesses between different licenses", () => {
  const entry = license({
    unwrapper: "json,base64",
    unwrapper_params: { path_data: "license", path_data_traverse: true },
  });
  expect(kodiLicenseResponse(entry, new TextEncoder().encode(
    JSON.stringify({ outer: [{ license: encoded("synthetic license") }] }),
  ))).toEqual(new Uint8Array(Buffer.from("synthetic license")));
  expect(() => kodiLicenseResponse(entry, new TextEncoder().encode(JSON.stringify({
    first: { license: encoded("first license") }, second: { license: encoded("second license") },
  })))).toThrow("KODI_CONFIG_UNSUPPORTED");
});

test("XML response paths support namespaces without allowing document entities", () => {
  const entry = license({
    unwrapper: "xml,base64",
    unwrapper_params: { path_data: "Envelope/Body/License" },
  });
  const body = `<s:Envelope xmlns:s="urn:synthetic"><s:Body><License>${encoded("synthetic license")}</License></s:Body></s:Envelope>`;
  expect(kodiLicenseResponse(entry, new TextEncoder().encode(body)))
    .toEqual(new Uint8Array(Buffer.from("synthetic license")));
  const unsafe = '<!DOCTYPE Envelope [<!ENTITY remote SYSTEM "https://example.invalid/never">]><Envelope>&remote;</Envelope>';
  expect(() => kodiLicenseResponse(entry, new TextEncoder().encode(unsafe))).toThrow("KODI_CONFIG_UNSUPPORTED");
});

test("deprecated license templates and JSON response fields preserve their wire contract", () => {
  const entry = kodiPlayback({
    license_type: "com.widevine.alpha",
    license_key: `https://example.invalid/license||${encodeURIComponent('{"challenge":"b{SSM}"}')}|JBlicense`,
  })!.drm![0];
  expect(Buffer.from(kodiLicenseRequest(entry, { challenge: new Uint8Array([1, 2, 3]) })).toString())
    .toBe('{"challenge":"AQID"}');
  expect(kodiLicenseResponse(entry, new TextEncoder().encode(JSON.stringify({
    response: { license: encoded("synthetic license") },
  })))).toEqual(new Uint8Array(Buffer.from("synthetic license")));
});

test("custom Widevine data becomes a standard PSSH content identifier", () => {
  const result = kodiInitData({
    keySystem: "com.widevine.alpha", initData: encoded("abc"),
  }, { challenge: new Uint8Array() });
  expect(Buffer.from(result).toString("hex")).toBe(
    "000000257073736800000000edef8ba979d64acea3c827dcd51d21ed000000052203616263",
  );
  expect(kodiInitData({
    keySystem: "com.widevine.alpha", initData: Buffer.from(result).toString("base64"),
  }, { challenge: new Uint8Array() })).toEqual(result);
});

test("missing template context and oversized licenses fail with a redacted configuration error", () => {
  const entry = license({ req_data: encoded("session={SID-B64}") });
  expect(() => kodiLicenseRequest(entry, { challenge: new Uint8Array([1]) }))
    .toThrow("KODI_CONFIG_UNSUPPORTED");
  expect(() => kodiLicenseResponse(entry, new Uint8Array(2 * 1024 * 1024 + 1)))
    .toThrow("KODI_CONFIG_UNSUPPORTED");
});

test("binary responses retain their contents and view bounds across realms", () => {
  const buffer = runInNewContext("new Uint8Array([1, 2, 3]).buffer");
  const view = runInNewContext("new Uint8Array([99, 1, 2, 3, 88]).subarray(1, 4)");
  expect(Array.from(licenseBytes(buffer))).toEqual([1, 2, 3]);
  expect(Array.from(licenseBytes(view))).toEqual([1, 2, 3]);
});
