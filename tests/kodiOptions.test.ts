import { expect, test } from "vitest";
import { kodiPlayback } from "../src/services/kodi";
import { parseM3U } from "../src/services/m3u";

test("Kodi playback preferences preserve modern overrides and independent manifest controls", () => {
  const config = kodiPlayback({
    inputstream: "inputstream.adaptive",
    internal_cookies: "false",
    original_audio_language: "ita",
    live_delay: "30",
    play_timeshift_buffer: "true",
    max_bandwidth: "5000000",
    config: JSON.stringify({
      internal_cookies: true,
      disable_accept_encoding: true,
      ssl_verify_peer: true,
      check_hdcp: "default",
      resolution_limit: "1920 x 1080",
      media_audio_langcode_default: "fr-CA",
      media_audio_langcode_original: "deu",
      media_audio_stereo_pref: false,
      media_audio_type_pref: "impaired",
      media_subtitle_langcode_default: "ara",
    }),
    manifest_config: JSON.stringify({
      live_delay: 18,
      timeshift_bufferlimit: 3600,
      hls_ignore_endlist: true,
      ignore_media_defaultkid: false,
      hls_fix_mediasequence: false,
      dash_utctiming: { "urn:mpeg:dash:utc:http-iso:2014": "https://clock.invalid/time" },
    }),
  });
  expect(config?.adaptive).toBe(true);
  expect(config?.unsupported).toBeUndefined();
  expect(config?.options).toEqual({
    internalCookies: true,
    disableAcceptEncoding: true,
    maxWidth: 1920,
    maxHeight: 1080,
    maxBandwidth: 5000000,
    audioLanguage: "fr-CA",
    originalAudioLanguage: "deu",
    subtitleLanguage: "ara",
    preferStereo: false,
    audioType: "impaired",
    liveDelay: 18,
    timeshiftBufferLimit: 3600,
    startFromBeginning: true,
    hlsIgnoreEndlist: true,
    utcTimings: [{ scheme: "urn:mpeg:dash:utc:http-iso:2014", value: "https://clock.invalid/time" }],
  });
});

test.each([
  ["config", { ssl_verify_peer: false }, "config.ssl_verify_peer"],
  ["config", { internal_cookies: "true" }, "config.internal_cookies"],
  ["config", { resolution_limit: "0x1080" }, "config.resolution_limit"],
  ["config", { media_audio_langcode_default: "en\ninjected" }, "config.media_audio_langcode_default"],
  ["config", { check_hdcp: "force" }, "config.check_hdcp"],
  ["manifest_config", { timeshift_bufferlimit: 0 }, "manifest_config.timeshift_bufferlimit"],
  ["manifest_config", { live_delay: 2_147_483_648 }, "live_delay"],
  ["manifest_config", { hls_fix_discsequence: true }, "manifest_config.hls_fix_discsequence"],
  ["manifest_config", { dash_utctiming: [] }, "manifest_config.dash_utctiming"],
])("invalid or unavailable %s options remain explicit", (property, value, unsupported) => {
  expect(kodiPlayback({ [property]: JSON.stringify(value) })?.unsupported).toContain(unsupported);
});

test("disabled options and short live delays do not introduce a playback override", () => {
  expect(kodiPlayback({
    internal_cookies: "true",
    play_timeshift_buffer: "false",
    live_delay: "5",
    config: '{"internal_cookies":false,"ssl_verify_peer":true,"disable_accept_encoding":false}',
    manifest_config: '{"live_delay":15,"hls_ignore_endlist":false}',
  })).toBeUndefined();
  expect(kodiPlayback({ config: "[true]" })?.unsupported).toContain("config");
  expect(kodiPlayback({ manifest_config: "{" })?.unsupported).toContain("manifest_config");
});

test("an explicit inputstream alias requests adaptive playback without requiring DRM", () => {
  expect(kodiPlayback({ inputstreamaddon: "inputstream.adaptive" })).toEqual({ adaptive: true });
});

test("ordinary VLC options cannot move an unconfigured channel to another engine", () => {
  const [channel] = parseM3U([
    "#EXTM3U",
    '#EXTINF:-1 tvg-id="original",Original Name',
    "#EXTVLCOPT:http-user-agent=FictionalPlayer/1",
    "#EXTVLCOPT:http-cookie=synthetic=one",
    "https://example.invalid/live.m3u8",
  ].join("\n"));
  expect(channel.name).toBe("Original Name");
  expect(channel.url).toBe("https://example.invalid/live.m3u8");
  expect(channel.inputstream).toBeUndefined();
});

test("the special none system only configures the HLS key request", () => {
  const config = kodiPlayback({ drm: JSON.stringify({
    none: { license: { req_headers: "X-Key=synthetic", req_params: "/example/param" } },
  }) });
  expect(config?.drm?.[0]).toMatchObject({
    keySystem: "none", licenseMethod: "GET",
    licenseHeaders: { "x-key": "synthetic" }, licenseParams: "/example/param",
  });
  expect(config?.drm?.[0].unsupported).toBeUndefined();
});
