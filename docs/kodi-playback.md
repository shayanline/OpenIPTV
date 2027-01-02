# Kodi playlist compatibility

OpenIPTV reads playback properties from `#KODIPROP` lines between an extended M3U entry's `#EXTINF` line and media address. Properties before `#EXTINF` are ignored. The adapter follows the portable parts of Kodi's [Integration guide](https://github.com/xbmc/inputstream.adaptive/wiki/Integration) and [Integration DRM guide](https://github.com/xbmc/inputstream.adaptive/wiki/Integration-DRM). It does not embed Kodi or promise identical support for every InputStream Adaptive setting.

This page describes the implemented mappings. Codec support, CDM availability and TV acceptance still depend on the device. The [testing guide](testing.md#playback-and-recovery) distinguishes automated checks from playback evidence on hardware.

## Playback engines

| Target | Configured playback |
|:--|:--|
| Android | Media3 handles DASH, HLS and Smooth Streaming. Its platform CDM handles protected playback. |
| Samsung and shared web builds | Configured streams use the packaged Shaka Player through Media Source and EME. Switching from Samsung AVPlay releases its decoder before starting Shaka. These paths support DASH and HLS, while Smooth Streaming is rejected. |
| Experimental TV candidates | The shared web path remains conditional on the package permissions, browser APIs and device acceptance gates. |

An ordinary playlist entry keeps its existing playback path. VLC options alone do not opt a channel into this adapter. Configured playback bypasses HLS repair and the browser HTTP fallback so a retry cannot silently discard its license or request settings.

Browser requests need the provider's CORS permission. Protected web playback also needs a secure context and a compatible CDM. Native Android request support does not establish equivalent support in a TV's browser.

## Entry properties

Properties with an `inputstream.adaptive.` prefix use the names in this table after that prefix. `inputstream`, `inputstreamaddon` and `mimetype` also work as entry properties without the prefix.

| Property | Mapping |
|:--|:--|
| `inputstream`, `inputstreamaddon` | The value `inputstream.adaptive` requests adaptive playback, including entries without DRM. |
| `mimetype`, `manifest_type` | Explicit manifest types select the corresponding engine source. The deprecated `manifest_type` forms remain available. Supplying a MIME type avoids format inference for an address without a suffix. |
| `common_headers` | These headers apply across provider playback requests, with more specific scopes taking precedence. They do not attach provider credentials to Android CDM provisioning. |
| `manifest_headers`, `stream_headers` | These scopes distinguish manifests from media, including audio and subtitle segments. |
| `manifest_params`, `stream_params` | Encoded query parameters apply to their respective request scopes without reencoding an existing signed query. |
| `manifest_upd_params` | DASH refresh parameters apply after a successful manifest load. A failed initial request or a browser HEAD probe does not become a refresh. Web playback remembers the most recent 128 manifest identities. |
| `drm` | Modern JSON configures supported DRM systems and their separate license settings. It takes precedence over the deprecated formats. |
| `drm_legacy` | Supported legacy forms configure a license server or an inline ClearKey map. |
| `license_type`, `license_key`, `license_url`, `license_url_append`, `server_certificate`, `license_flags`, `license_data` | Supported deprecated settings are normalised to the corresponding DRM fields. Unsupported flags and invalid combinations remain explicit errors. |
| `max_bandwidth` | This deprecated value limits representation selection using the bandwidth metadata available to the engine. It is not a network transfer throttle. |
| `live_delay`, `play_timeshift_buffer`, `internal_cookies`, `original_audio_language` | These deprecated controls map to the playback options described next. |
| `pre_init_data` | CDM preinitialisation is unsupported. |

Property values remain local playback metadata. The parser preserves provider names, groups, channel addresses and EPG associations. It does not carry an entry's properties into the following entry.

## General configuration

The `config` property accepts a JSON object. Unknown settings and invalid types produce an unsupported configuration fault.

| Setting | Behaviour |
|:--|:--|
| `internal_cookies` | Android uses a private cookie jar for the current configured playback session. It applies domain, path, expiry and Secure matching, holds at most 64 cookies and clears them when playback stops. Web playback opts into browser managed credentials and remains subject to CORS, SameSite and browser cookie policy. |
| `disable_accept_encoding` | Android can omit the managed `Accept-Encoding` request header. Browsers cannot provide this control, so enabling it on the web produces an unsupported header fault. |
| `ssl_verify_peer` | The value `true` is accepted. Certificate validation remains enabled. |
| `check_hdcp` | The value `default` leaves protection decisions with the CDM and platform. Additional Kodi HDCP policy overrides are unsupported. |
| `resolution_limit` | A positive `width x height` value limits representation selection. Native quality menus and changes retain the configured limits. Limits depend on the dimensions and bitrate metadata exposed by the engine. |
| `media_audio_langcode_default` | The engine receives the initial preferred audio language. |
| `media_audio_langcode_original` | The original language can supply the preferred language when original audio is requested and no default language is supplied. Kodi's original stream flags are not recreated. |
| `media_audio_stereo_pref` | A language preference favours stereo unless this value is `false`. A later viewer track choice can override the initial preference. |
| `media_audio_type_pref` | The values `original`, `impaired` and `default` map to the corresponding portable language and role preferences. Exact Kodi stream flag assignment is not reproduced. |
| `media_subtitle_langcode_default` | The engine receives the preferred subtitle language. The application's subtitle visibility and saved viewer choices remain authoritative. |

Language settings are initial engine preferences. They do not rewrite provider track labels or replace saved viewer selections.

## Manifest configuration

The `manifest_config` property accepts a JSON object.

| Setting | Behaviour |
|:--|:--|
| `live_delay` | Integer delays of at least 16 seconds set the live presentation delay. Smaller values are ignored, as in the guide. |
| `timeshift_bufferlimit` | A positive integer limits the advertised Live seek window. Android DASH applies it to the manifest window, while native HLS also clamps seeks to the allowed range. The value does not specify the player's encoded media buffer size. |
| `hls_ignore_endlist` | The manifest adapter removes `EXT-X-ENDLIST` before parsing HLS. It does not change media segments. |
| `dash_utctiming` | Fallback timing is added only when the manifest has no timing element. Android supports direct, HTTP ISO and HTTP xsdate timing from the 2012 and 2014 schemes. The web adapter also supports HTTP HEAD timing. Android rejects a fallback list that contains no supported scheme. |
| `ignore_media_defaultkid`, `hls_fix_mediasequence`, `hls_fix_discsequence`, `hls_add_orphans_renditions` | Disabled values are accepted. Enabling these Kodi parser workarounds is unsupported. |

Native timing requests receive common headers, without manifest specific credentials or manifest query parameters. The normal engine clock fallback remains available when no explicit timing override is configured.

## DRM and licenses

The recognised systems are Widevine (`com.widevine.alpha`), PlayReady (`com.microsoft.playready`), WisePlay (`com.huawei.wiseplay`) and ClearKey (`org.w3.clearkey`). A device still needs the relevant CDM, encryption scheme, codec and output protection support.

The special `none` entry configures HLS encryption key requests through `license.req_headers` and `license.req_params`. It does not enable a CDM or accept the other modern license transformation fields.

| Field | Behaviour |
|:--|:--|
| `priority` | Lower numbers are preferred among supported configured candidates. Availability checks do not prove that every codec or hardware requirement will succeed during loading. An unexpected web CDM cannot receive another system's configured license credentials or request template. |
| `license.server_url`, `license.req_headers`, `license.req_params` | License requests use their own endpoint, headers and parameters. URL templates support `{CHA-B64U}` and `{CHA-MD5}`. Other template identifiers are rejected in URLs. License headers do not become manifest or segment headers. |
| `license.keyids` | Valid ClearKey maps and supported inline JWK data licenses become local keys. They do not contact a remote license or certificate service. |
| `license.req_data` | A base64 encoded request template can use available challenge, session, key identifier and PSSH placeholders. A missing or ambiguous required value produces an error. |
| `license.wrapper` | The supported stages are `base64`, `urlenc` and `none`, applied in their configured order. |
| `license.unwrapper`, `license.unwrapper_params` | Modern stages include `base64`, `json`, `xml`, `auto` and `none`. The deprecated `HB` response form also supports stripping an embedded HTTP header block. JSON paths use slash separated components with JSON Pointer escaping. XML paths use element names, with optional traversal. Extraction rejects ambiguous traversal results. The automatic mode requires an unambiguous envelope. |
| `license.use_http_get_request` | Supported systems can place an encoded challenge in the URL and send an empty GET body. This option is unsupported for ClearKey. |
| `license.server_certificate` | A configured certificate is supplied to the CDM where the platform supports it. Native Android limits this field to Widevine. |
| `init_data` | A complete supported PSSH box supplies custom initialisation data. Widevine also supports the documented custom content data form. |
| `persistent_storage` | Web playback can require EME persistent state. Android uses platform CDM managed state. Neither path creates an application offline license store. |
| `secure_decoder` | A value of `true` requests supported secure decoding. Device and CDM policy remain authoritative. Disabling secure decoding is unsupported. |
| `force_single_session` | Android maps this to Media3's single session mode. The web adapter cannot guarantee that session count and rejects the requirement. Configured native quality changes reuse the active player. |
| `optional_key_req_params` | Android passes supported string parameters to the CDM, including the PlayReady custom data alias. The browser API cannot supply these native parameters. |

License transformations and HLS manifest rewrites are bounded to 2 MiB. Larger required transformations produce an error. XML extraction rejects document types and entity declarations. Response metadata that requires unsupported additional HDCP or resolution policy handling is rejected rather than discarded.

## Explicit limitations

This integration does not implement Kodi's settings window, Kodi stream flagging, every manifest parser quirk, offline license downloads or FairPlay configuration. Unknown required properties, unsupported native CDM parameters on the web and unavailable request controls produce a playback fault.

Browsers reject controlled headers such as `Cookie`, `User-Agent`, `Referer`, `Origin` and `Accept-Encoding`, along with connection and proxy headers. A browser cannot reliably implement these through ordinary media requests. Android can apply supported provider headers, while its HTTP client removes configured headers on redirects to another origin and refuses cross protocol redirects.

The adapter does not disable TLS validation, turn off required secure decoding or bypass license and output protection decisions. A failed license or protection requirement does not trigger a fallback to an unconfigured playback path.

Do not include provider credentials, key material or license payloads in issue reports. Report the property names, app version, device and sanitised fault category instead.
