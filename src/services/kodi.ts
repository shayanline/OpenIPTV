import type { ClearKeys } from "../types";
import { kodiOptions, type KodiOptions } from "./kodiOptions";

export type KodiHeaders = Readonly<Record<string, string>>;
export class KodiPlaybackError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export type KodiKeySystem =
  | "org.w3.clearkey"
  | "com.widevine.alpha"
  | "com.microsoft.playready"
  | "com.huawei.wiseplay"
  | "none";

export interface KodiDrm {
  keySystem: KodiKeySystem;
  priority?: number;
  clearKeys?: ClearKeys;
  licenseUrl?: string;
  licenseHeaders?: KodiHeaders;
  licenseParams?: string;
  licenseMethod?: "GET" | "POST";
  certificate?: string;
  forceSingleSession?: boolean;
  persistentStorage?: boolean;
  secureDecoder?: boolean;
  optionalKeyRequestParams?: Readonly<Record<string, string>>;
  requestData?: string;
  initData?: string;
  wrapper?: readonly string[];
  unwrapper?: readonly string[];
  unwrapperPath?: string;
  unwrapperTraverse?: boolean;
  unsupported?: readonly string[];
}

export interface KodiPlayback {
  adaptive?: true;
  options?: KodiOptions;
  mimeType?: string;
  commonHeaders?: KodiHeaders;
  manifestHeaders?: KodiHeaders;
  streamHeaders?: KodiHeaders;
  manifestParams?: string;
  manifestUpdateParams?: string;
  streamParams?: string;
  drm?: readonly KodiDrm[];
  unsupported?: readonly string[];
}

const SYSTEMS: readonly KodiKeySystem[] = [
  "org.w3.clearkey",
  "com.widevine.alpha",
  "com.microsoft.playready",
  "com.huawei.wiseplay",
  "none",
];
const HEX = /^[0-9a-f]{32}$/i;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;
const MANIFEST_MIMES: Readonly<Record<string, string>> = {
  mpd: "application/dash+xml", hls: "application/vnd.apple.mpegurl",
  ism: "application/vnd.ms-sstr+xml",
};
const MAX_PROPERTY = 65_536;
export const MAX_KODI_PROPERTIES = 64;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const string = (value: unknown): string | undefined =>
  typeof value === "string" && value.length <= MAX_PROPERTY && !/[\r\n\0]/.test(value)
    ? value
    : undefined;

function json(value: string | undefined): Record<string, unknown> | undefined {
  if (!value || value.length > MAX_PROPERTY) return undefined;
  try {
    return object(JSON.parse(value));
  } catch {
    return undefined;
  }
}

export function kodiClearKeys(value: unknown): ClearKeys | undefined {
  const entries = Object.entries(object(value) ?? {});
  if (!entries.length || entries.length > 64) return undefined;
  const keys: Record<string, string> = {};
  for (const [id, value] of entries) {
    if (!HEX.test(id) || typeof value !== "string" || !HEX.test(value)) return undefined;
    const kid = id.toLowerCase();
    const key = value.toLowerCase();
    if (keys[kid] && keys[kid] !== key) return undefined;
    keys[kid] = key;
  }
  return keys;
}

function dataClearKeys(value: string): ClearKeys | undefined {
  const match = /^data:application\/json(?:;charset=utf-8)?;base64,([a-z0-9+/=_-]+)$/i.exec(value);
  if (!match || value.length > MAX_PROPERTY) return undefined;
  try {
    const license = json(atob(match[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (!Array.isArray(license?.keys) || license.keys.length > 64) return undefined;
    const keys: Record<string, string> = {};
    const hex = (encoded: unknown) => {
      if (typeof encoded !== "string" || !/^[a-z0-9_-]{22}(?:==)?$/i.test(encoded))
        return undefined;
      const bytes = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
      if (bytes.length !== 16) return undefined;
      return Array.from(bytes, (byte) => byte.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    };
    for (const entry of license.keys) {
      const item = object(entry);
      if (item?.kty !== "oct") return undefined;
      const kid = hex(item.kid);
      const key = hex(item.k);
      if (!kid || !key || (keys[kid] && keys[kid] !== key)) return undefined;
      keys[kid] = key;
    }
    return kodiClearKeys(keys);
  } catch {
    return undefined;
  }
}

export function kodiHeaders(value: string): KodiHeaders | undefined {
  if (!value || value.length > MAX_PROPERTY) return undefined;
  const headers: Record<string, string> = Object.create(null);
  const entries = Array.from(new URLSearchParams(value));
  if (entries.length > 64) return undefined;
  for (const [key, value] of entries) {
    if (!HEADER_NAME.test(key) || /[\r\n\0]/.test(value)) return undefined;
    const name = key.toLowerCase();
    if (/^(host|connection|content-length|transfer-encoding|proxy-authorization)$/.test(name))
      return undefined;
    headers[name] = value;
  }
  return headers;
}

function keySystem(value: string): KodiKeySystem | undefined {
  return SYSTEMS.find((system) => system === value.trim());
}

function base64Value(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_PROPERTY) return undefined;
  const encoded = value.replace(/\s/g, "");
  if (!encoded || !/^[a-z0-9+/]*={0,2}$/i.test(encoded)) return undefined;
  try {
    atob(encoded);
    return encoded;
  } catch {
    return undefined;
  }
}

function flags(value: unknown, allowed: readonly string[]): string[] | undefined {
  if (typeof value !== "string") return undefined;
  const result = value.split(",").map((flag) => flag.trim().toLowerCase()).filter(Boolean);
  if (result.length > 8 || result.some((flag) => !allowed.includes(flag)) ||
    (result.includes("auto") && result.length !== 1)) return undefined;
  return result;
}

function drmEntry(system: KodiKeySystem, value: Record<string, unknown>): KodiDrm {
  const license = object(value.license) ?? {};
  const unsupported: string[] = [];
  const result: KodiDrm = { keySystem: system };
  if (value.init_data !== undefined) {
    result.initData = base64Value(value.init_data);
    if (!result.initData) unsupported.push("init_data");
  }
  for (const name of ["persistent_storage", "secure_decoder", "force_single_session"]) {
    if (value[name] !== undefined && typeof value[name] !== "boolean") unsupported.push(name);
  }
  if (value.license !== undefined && !object(value.license)) unsupported.push("license");
  for (const name of ["server_url", "req_headers", "req_params"]) {
    const text = license[name];
    if (text !== undefined && (typeof text !== "string" || text.length > MAX_PROPERTY ||
      /[\r\n\0]/.test(text))) unsupported.push(`license.${name}`);
  }
  if (license.use_http_get_request !== undefined && typeof license.use_http_get_request !== "boolean")
    unsupported.push("license.use_http_get_request");
  const url = string(license.server_url);
  if (url?.startsWith("data:") && system === "org.w3.clearkey") {
    result.clearKeys = dataClearKeys(url);
    if (!result.clearKeys) unsupported.push("license.server_url");
  } else if (url) {
    if (/^https?:\/\/[^\s]+$/i.test(url)) result.licenseUrl = url;
    else unsupported.push("license.server_url");
  }
  const keys = kodiClearKeys(license.keyids);
  if (keys && system === "org.w3.clearkey") result.clearKeys = keys;
  if (license.keyids !== undefined && (system !== "org.w3.clearkey" || !keys))
    unsupported.push("license.keyids");
  if (typeof value.priority === "number" && Number.isSafeInteger(value.priority) && value.priority > 0)
    result.priority = value.priority;
  else if (value.priority !== undefined) unsupported.push("priority");
  const headerText = string(license.req_headers);
  if (headerText) {
    result.licenseHeaders = kodiHeaders(headerText);
    if (!result.licenseHeaders) unsupported.push("license.req_headers");
  }
  const params = string(license.req_params);
  if (params) result.licenseParams = params;
  if (license.use_http_get_request === true && system === "org.w3.clearkey")
    unsupported.push("license.use_http_get_request");
  if (license.use_http_get_request === true || system === "none") result.licenseMethod = "GET";
  else result.licenseMethod = "POST";
  if (system === "none") {
    for (const name of Object.keys(license)) {
      if (!["req_headers", "req_params", "use_http_get_request"].includes(name))
        unsupported.push(`license.${name}`);
    }
  }
  const certificate = base64Value(license.server_certificate);
  if (certificate) result.certificate = certificate;
  else if (license.server_certificate !== undefined) unsupported.push("license.server_certificate");
  if (certificate && system !== "com.widevine.alpha") unsupported.push("license.server_certificate");
  if (license.req_data !== undefined) {
    result.requestData = base64Value(license.req_data);
    if (!result.requestData) unsupported.push("license.req_data");
  }
  for (const [name, field, allowed] of [
    ["wrapper", "wrapper", ["base64", "urlenc", "none"]],
    ["unwrapper", "unwrapper", ["auto", "base64", "json", "xml", "none"]],
  ] as const) {
    if (license[name] === undefined) continue;
    const sequence = flags(license[name], allowed);
    if (sequence && system === "com.widevine.alpha") result[field] = sequence;
    else unsupported.push(`license.${name}`);
  }
  if (license.unwrapper_params !== undefined) {
    const params = object(license.unwrapper_params);
    if (!params) unsupported.push("license.unwrapper_params");
    else {
      if (typeof params.path_data === "string") result.unwrapperPath = params.path_data;
      else if (params.path_data !== undefined) unsupported.push("license.unwrapper_params.path_data");
      if (typeof params.path_data_traverse === "boolean") result.unwrapperTraverse = params.path_data_traverse;
      else if (params.path_data_traverse !== undefined) unsupported.push("license.unwrapper_params.path_data_traverse");
      for (const name of Object.keys(params)) {
        if (!["path_data", "path_data_traverse"].includes(name))
          unsupported.push(`license.unwrapper_params.${name}`);
      }
    }
  }
  if (typeof value.force_single_session === "boolean")
    result.forceSingleSession = value.force_single_session;
  if (typeof value.persistent_storage === "boolean")
    result.persistentStorage = value.persistent_storage;
  if (typeof value.secure_decoder === "boolean") result.secureDecoder = value.secure_decoder;
  if (result.secureDecoder === false) unsupported.push("secure_decoder");
  const requestParams = object(value.optional_key_req_params);
  if (requestParams && Object.values(requestParams).every((value) => typeof value === "string")) {
    if (Object.keys(requestParams).length) result.optionalKeyRequestParams = requestParams as Record<string, string>;
  } else if (value.optional_key_req_params !== undefined) unsupported.push("optional_key_req_params");
  for (const name of Object.keys(value)) {
    if (!["license", "priority", "force_single_session", "persistent_storage", "secure_decoder", "init_data",
      "optional_key_req_params"].includes(name)) unsupported.push(name);
  }
  for (const name of Object.keys(license)) {
    if (!["server_url", "server_certificate", "req_headers", "req_params", "req_data",
      "wrapper", "unwrapper", "unwrapper_params", "use_http_get_request", "keyids"].includes(name))
      unsupported.push(`license.${name}`);
  }
  if (unsupported.length) result.unsupported = unsupported;
  return result;
}

function modernDrm(value: string | undefined): KodiDrm[] | undefined {
  const config = json(value);
  if (!config) return undefined;
  const entries: KodiDrm[] = [];
  for (const [name, value] of Object.entries(config)) {
    const system = keySystem(name);
    const settings = object(value);
    if (system && settings) {
      const entry = drmEntry(system, settings);
      // A malformed key map must not hide a valid legacy ClearKey property.
      if (system === "org.w3.clearkey" && object(settings.license)?.keyids !== undefined &&
        !entry.clearKeys && !entry.licenseUrl) continue;
      entries.push(entry);
    }
  }
  return entries.length ? entries : undefined;
}

function legacyDrm(value: string | undefined): KodiDrm[] | undefined {
  if (!value || value.length > MAX_PROPERTY) return undefined;
  const [name, location = "", headers = "", ...extra] = value.split("|");
  const system = keySystem(name);
  if (!system || extra.length) return undefined;
  if (system === "org.w3.clearkey" && location && !/^(https?:\/\/|data:)/i.test(location)) {
    const pairs = location.split(",").map((pair) => pair.trim().split(":").map((part) => part.trim()));
    if (pairs.some((pair) => pair.length !== 2)) return undefined;
    const map: Record<string, string> = {};
    for (const [id, key] of pairs) {
      const kid = id.toLowerCase();
      if (map[kid] && map[kid] !== key.toLowerCase()) return undefined;
      map[kid] = key.toLowerCase();
    }
    const keys = kodiClearKeys(map);
    return keys ? [{ keySystem: system, clearKeys: keys }] : undefined;
  }
  return [drmEntry(system, { license: { server_url: location, req_headers: headers } })];
}

function oldDrm(properties: Readonly<Record<string, string>>): KodiDrm[] | undefined {
  const system = keySystem(properties.license_type ?? "");
  if (!system) return undefined;
  const [url = "", headers = "", body, response, ...extra] = (properties.license_key ?? "").split("|");
  const entry = drmEntry(system, {
    license: {
      server_url: (url || `${properties.license_url ?? ""}${properties.license_url_append ?? ""}`)
        .replace(/B\{SSM\}/g, "{CHA-B64U}").replace(/\{HASH\}/g, "{CHA-MD5}"),
      req_headers: headers,
      server_certificate: properties.server_certificate,
    },
  });
  const unsupported = [...(entry.unsupported ?? [])];
  if (extra.length) unsupported.push("license_key");
  if (body && body !== "R{SSM}") {
    try {
      const decoded = /%[0-9a-f]{2}/i.test(body) ? decodeURIComponent(body.replace(/\+/g, " ")) : body;
      const fields: Readonly<Record<string, string>> = {
        SSM: "CHA", SID: "SID", KID: "KID", PSSH: "PSSH",
      };
      const formats: Readonly<Record<string, string>> = { R: "RAW", b: "B64", B: "B64U", D: "DEC", H: "HEX" };
      const template = decoded.replace(/([RbBDH])\{(SSM|SID|KID|PSSH)\}/g,
        (_, prefix: string, field: string) => `{${fields[field]}-${formats[prefix]}}`);
      let binary = "";
      for (const byte of new TextEncoder().encode(template)) binary += String.fromCharCode(byte);
      entry.requestData = btoa(binary);
    } catch {
      unsupported.push("license_key");
    }
  }
  if (response && response !== "R") {
    const match = /^(JB|BJ|J)(.*)$/.exec(response);
    if (response === "B") entry.unwrapper = ["base64"];
    else if (response === "HB") entry.unwrapper = ["headers"];
    else if (match) {
      entry.unwrapper = match[1] === "JB" ? ["json", "base64"] :
        match[1] === "BJ" ? ["base64", "json"] : ["json"];
      const [path, hdcp, ...rest] = match[2].split(";");
      entry.unwrapperPath = path;
      entry.unwrapperTraverse = true;
      if (hdcp || rest.some(Boolean)) unsupported.push("license_key.hdcp");
    } else unsupported.push("license_key");
  }
  if (body === "") entry.licenseMethod = "GET";
  for (const flag of (properties.license_flags ?? "").split(",").filter(Boolean)) {
    if (flag === "force_secure_decoder") entry.secureDecoder = true;
    else if (flag === "persistent_storage") entry.persistentStorage = true;
    else unsupported.push("license_flags");
  }
  if (properties.license_data) {
    entry.initData = base64Value(properties.license_data);
    if (!entry.initData) unsupported.push("license_data");
  }
  if (properties.pre_init_data) unsupported.push("pre_init_data");
  if (unsupported.length) entry.unsupported = unsupported;
  return [entry];
}

/** The result stays with the channel and is never copied into public remote snapshots. */
export function kodiPlayback(properties: Readonly<Record<string, string>>): KodiPlayback | undefined {
  const result: KodiPlayback = {};
  const unsupported: string[] = [];
  if (properties.inputstream === "inputstream.adaptive" || properties.inputstreamaddon === "inputstream.adaptive")
    result.adaptive = true;
  const options = kodiOptions(properties, unsupported);
  if (options) result.options = options;
  const mime = properties.mimetype?.toLowerCase();
  const inferred = MANIFEST_MIMES[properties.manifest_type ?? ""];
  if (mime) result.mimeType = mime;
  else if (inferred) result.mimeType = inferred;
  for (const [property, field] of [
    ["common_headers", "commonHeaders"], ["manifest_headers", "manifestHeaders"],
    ["stream_headers", "streamHeaders"],
  ] as const) {
    if (!properties[property]) continue;
    const headers = kodiHeaders(properties[property]);
    if (headers) result[field] = headers;
    else unsupported.push(property);
  }
  for (const [property, field] of [
    ["manifest_params", "manifestParams"], ["manifest_upd_params", "manifestUpdateParams"],
    ["stream_params", "streamParams"],
  ] as const) {
    if (properties[property]) result[field] = properties[property];
  }
  result.drm = modernDrm(properties.drm) ?? legacyDrm(properties.drm_legacy) ?? oldDrm(properties);
  if (result.drm) result.drm = result.drm.slice().sort((left, right) =>
    (left.priority ?? Number.MAX_SAFE_INTEGER) - (right.priority ?? Number.MAX_SAFE_INTEGER));
  const accepted = new Set(["inputstream", "inputstreamaddon", "mimetype", "manifest_type",
    "common_headers", "manifest_headers", "stream_headers", "manifest_params", "manifest_upd_params",
    "stream_params", "drm", "drm_legacy", "license_type", "license_key", "license_url",
    "license_url_append", "server_certificate", "license_flags", "license_data", "pre_init_data",
    "config", "manifest_config", "internal_cookies", "original_audio_language", "live_delay",
    "play_timeshift_buffer", "max_bandwidth"]);
  for (const name of Object.keys(properties)) {
    if (accepted.has(name)) continue;
    unsupported.push(name);
  }
  if (properties.pre_init_data) unsupported.push("pre_init_data");
  for (const name of ["inputstream", "inputstreamaddon"]) {
    if (properties[name] && properties[name] !== "inputstream.adaptive") unsupported.push(name);
  }
  if (unsupported.length) result.unsupported = unsupported;
  if (!result.drm) delete result.drm;
  return Object.keys(result).length ? result : undefined;
}

export function appendKodiParams(url: string, params: string | undefined): string {
  if (!params) return url;
  const hash = url.indexOf("#");
  const head = hash < 0 ? url : url.slice(0, hash);
  const fragment = hash < 0 ? "" : url.slice(hash);
  const suffix = params.replace(/^[?&]+/, "");
  if (!suffix) return url;
  const query = new URLSearchParams(head.slice(head.indexOf("?") + 1));
  if (head.includes("?") && Array.from(new URLSearchParams(suffix)).every(([key, value]) =>
    query.getAll(key).includes(value))) return url;
  return `${head}${head.includes("?") ? (/[?&]$/.test(head) ? "" : "&") : "?"}${suffix}${fragment}`;
}
