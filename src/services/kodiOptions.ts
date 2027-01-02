export interface KodiOptions {
  internalCookies?: boolean;
  disableAcceptEncoding?: boolean;
  maxWidth?: number;
  maxHeight?: number;
  maxBandwidth?: number;
  audioLanguage?: string;
  originalAudioLanguage?: string;
  subtitleLanguage?: string;
  preferStereo?: boolean;
  audioType?: "original" | "impaired" | "default";
  liveDelay?: number;
  timeshiftBufferLimit?: number;
  startFromBeginning?: boolean;
  hlsIgnoreEndlist?: boolean;
  utcTimings?: readonly { scheme: string; value: string }[];
}

function dictionary(value: string | undefined, name: string, unsupported: string[]): Record<string, unknown> {
  if (value === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // An invalid optional property must not turn into a partial configuration.
  }
  unsupported.push(name);
  return {};
}

function boolean(
  value: unknown, field: "internalCookies" | "disableAcceptEncoding" | "preferStereo" |
    "startFromBeginning" | "hlsIgnoreEndlist",
  name: string, result: KodiOptions, unsupported: string[],
): void {
  if (typeof value !== "boolean") unsupported.push(name);
  else if (value || field === "preferStereo") result[field] = value;
  else delete result[field];
}

function language(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[\0-\x20]/.test(value);
}

function liveDelay(value: unknown, result: KodiOptions, unsupported: string[]): void {
  const seconds = typeof value === "string" ? Number(value) : value;
  if (typeof seconds !== "number" || !Number.isSafeInteger(seconds)) unsupported.push("live_delay");
  else if (seconds >= 16 && seconds <= 2_147_483_647) result.liveDelay = seconds;
  else if (seconds > 2_147_483_647) unsupported.push("live_delay");
}

function general(config: Record<string, unknown>, result: KodiOptions, unsupported: string[]): void {
  const booleans = {
    internal_cookies: "internalCookies", disable_accept_encoding: "disableAcceptEncoding",
    media_audio_stereo_pref: "preferStereo",
  } as const;
  const languages = {
    media_audio_langcode_default: "audioLanguage", media_audio_langcode_original: "originalAudioLanguage",
    media_subtitle_langcode_default: "subtitleLanguage",
  } as const;
  for (const [name, value] of Object.entries(config)) {
    if (Object.keys(booleans).includes(name)) {
      boolean(value, booleans[name as keyof typeof booleans], `config.${name}`, result, unsupported);
    } else if (Object.keys(languages).includes(name)) {
      if (language(value)) result[languages[name as keyof typeof languages]] = value;
      else unsupported.push(`config.${name}`);
    } else if (name === "ssl_verify_peer") {
      if (value !== true) unsupported.push("config.ssl_verify_peer");
    } else if (name === "check_hdcp") {
      if (value !== "default") unsupported.push("config.check_hdcp");
    } else if (name === "resolution_limit") {
      const match = typeof value === "string" ? /^\s*(\d+)\s*x\s*(\d+)\s*$/i.exec(value) : null;
      const width = Number(match?.[1]), height = Number(match?.[2]);
      if (width > 0 && height > 0 && width <= 2_147_483_647 && height <= 2_147_483_647) {
        result.maxWidth = width;
        result.maxHeight = height;
      } else unsupported.push("config.resolution_limit");
    } else if (name === "media_audio_type_pref" &&
      (value === "original" || value === "impaired" || value === "default")) {
      result.audioType = value;
    } else unsupported.push(`config.${name}`);
  }
}

function manifest(config: Record<string, unknown>, result: KodiOptions, unsupported: string[]): void {
  for (const [name, value] of Object.entries(config)) {
    if (name === "live_delay") liveDelay(value, result, unsupported);
    else if (name === "timeshift_bufferlimit" &&
      typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) {
      result.timeshiftBufferLimit = value;
    } else if (name === "hls_ignore_endlist") {
      boolean(value, "hlsIgnoreEndlist", "manifest_config.hls_ignore_endlist", result, unsupported);
    } else if (name === "dash_utctiming" && value && typeof value === "object" && !Array.isArray(value)) {
      const entries = Object.entries(value);
      if (entries.length && entries.length <= 16 && entries.every(([scheme, uri]) =>
        scheme.length <= 128 && typeof uri === "string" && uri.length > 0 && !/[\r\n\0]/.test(uri))) {
        result.utcTimings = entries.map(([scheme, uri]) => ({ scheme, value: uri as string }));
      } else unsupported.push("manifest_config.dash_utctiming");
    } else if (!["ignore_media_defaultkid", "hls_fix_mediasequence", "hls_fix_discsequence",
      "hls_add_orphans_renditions"].includes(name) || value !== false)
      unsupported.push(`manifest_config.${name}`);
  }
}

export function kodiOptions(
  properties: Readonly<Record<string, string>>, unsupported: string[],
): KodiOptions | undefined {
  const result: KodiOptions = {};
  if (properties.internal_cookies !== undefined) {
    const value = properties.internal_cookies;
    boolean(value === "true" ? true : value === "false" ? false : value,
      "internalCookies", "internal_cookies", result, unsupported);
  }
  if (properties.original_audio_language !== undefined) {
    if (language(properties.original_audio_language)) result.originalAudioLanguage = properties.original_audio_language;
    else unsupported.push("original_audio_language");
  }
  if (properties.live_delay !== undefined) liveDelay(properties.live_delay, result, unsupported);
  if (properties.play_timeshift_buffer !== undefined) {
    const value = properties.play_timeshift_buffer;
    boolean(value === "true" ? true : value === "false" ? false : value,
      "startFromBeginning", "play_timeshift_buffer", result, unsupported);
  }
  if (properties.max_bandwidth !== undefined) {
    const bandwidth = Number(properties.max_bandwidth);
    if (Number.isSafeInteger(bandwidth) && bandwidth > 0) result.maxBandwidth = bandwidth;
    else unsupported.push("max_bandwidth");
  }
  general(dictionary(properties.config, "config", unsupported), result, unsupported);
  manifest(dictionary(properties.manifest_config, "manifest_config", unsupported), result, unsupported);
  return Object.keys(result).length ? result : undefined;
}

export function kodiAudioLanguage(options: KodiOptions): string | undefined {
  return options.audioLanguage ?? (options.audioType === "original" ? options.originalAudioLanguage : undefined);
}

export function kodiUtcSupported(scheme: string, browser: boolean): boolean {
  return /^urn:mpeg:dash:utc:(?:direct|http-iso|http-xsdate)(?::201[24])$/.test(scheme) ||
    (browser && /^urn:mpeg:dash:utc:http-head:201[24]$/.test(scheme));
}
