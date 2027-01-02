import type Shaka from "shaka-player";
import type { DashPlayer } from "./dashLoader";
import { KodiPlaybackError } from "./kodi";
import { kodiAudioLanguage, type KodiOptions, kodiUtcSupported } from "./kodiOptions";

export function configureKodiOptions(player: DashPlayer, options: KodiOptions | undefined): void {
  if (!options) return;
  const set = (name: string, value: unknown) => {
    if (player.configure(name, value) === false) throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
  };
  if (options.disableAcceptEncoding) throw new KodiPlaybackError("KODI_HTTP_HEADERS_UNSUPPORTED");
  if (options.maxWidth) set("restrictions.maxWidth", options.maxWidth);
  if (options.maxHeight) set("restrictions.maxHeight", options.maxHeight);
  if (options.maxBandwidth) set("restrictions.maxBandwidth", options.maxBandwidth);
  if (options.liveDelay) {
    set("manifest.defaultPresentationDelay", options.liveDelay);
    set("manifest.dash.ignoreSuggestedPresentationDelay", true);
  }
  if (options.timeshiftBufferLimit) set("manifest.availabilityWindowOverride", options.timeshiftBufferLimit);
  const language = kodiAudioLanguage(options);
  if (language) {
    const preference: Shaka.extern.AudioPreference = {
      language, role: options.audioType === "impaired" ? "description" :
        options.audioType === "original" ? "main" : "",
      channelCount: options.preferStereo === false ? 0 : 2,
      codec: "", label: "", spatialAudio: false,
    };
    set("preferredAudio", [preference]);
  }
  if (options.subtitleLanguage) {
    const preference: Shaka.extern.TextPreference = {
      language: options.subtitleLanguage, role: "", forced: false, format: "",
    };
    set("preferredText", [preference]);
  }
  if (options.utcTimings?.length) {
    const timings = options.utcTimings.filter((timing) => kodiUtcSupported(timing.scheme, true));
    if (!timings.length) throw new KodiPlaybackError("KODI_CONFIG_UNSUPPORTED");
    const preprocess: Shaka.extern.DashManifestConfiguration["manifestPreprocessorTXml"] = (root) => {
      if (root.children.some((child: Shaka.extern.xml.Node | string) =>
        typeof child !== "string" && /^(?:[^:]+:)?UTCTiming$/.test(child.tagName))) return;
      for (const timing of timings) {
        const node: Shaka.extern.xml.Node = {
          tagName: "UTCTiming", attributes: { schemeIdUri: timing.scheme, value: timing.value },
          children: [], parent: root,
        };
        root.children.push(node);
      }
    };
    set("manifest.dash.manifestPreprocessorTXml", preprocess);
  }
}
