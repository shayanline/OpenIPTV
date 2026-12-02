import type { MediaTrack } from "../types";
import { canonicalLanguageCode, languageName } from "./languageNames";

export function trackLabel(track: MediaTrack): string {
  const label = track.label.trim();
  const name = languageName(track.language || "") || languageName(label);
  const base = name || label || track.language || track.id;
  const labelLanguage = languageName(label);
  let detail = "";
  if (
    label &&
    name &&
    labelLanguage !== name &&
    !(
      /^[a-z]{2,3}$/i.test(label) &&
      canonicalLanguageCode(label) === canonicalLanguageCode(track.language)
    ) &&
    label.toLowerCase() !== name.toLowerCase() &&
    !/^(audio|subtitle) \d+$/i.test(label)
  ) {
    detail = label.toLowerCase().startsWith(name.toLowerCase()) &&
      /^[\s(:-]/.test(label.slice(name.length, name.length + 1))
      ? label.slice(name.length).replace(/^[\s(:-]+|[\s)]+$/g, "")
      : label;
  }
  const description = `${base} ${detail}`;
  if (track.accessibility === "sdh" && !/\bsdh\b|hearing impaired|captions?/i.test(description)) {
    detail = detail ? `${detail}, SDH` : "SDH";
  } else if (
    track.accessibility === "descriptions" &&
    !/\bdescriptions?\b/i.test(description)
  ) {
    detail = detail ? `${detail}, Audio description` : "Audio description";
  }
  return detail ? `${base} (${detail})` : base;
}

export function sortedTracks(tracks: readonly MediaTrack[]): MediaTrack[] {
  const keys = (track: MediaTrack): string[] => {
    const language = languageName(track.language || "") || languageName(track.label);
    return [language ? "0" : "1", (language || "").toLowerCase(), trackLabel(track).toLowerCase()];
  };
  return [...tracks].sort((left, right) => {
    const a = keys(left);
    const b = keys(right);
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
    }
    return left.engineIndex - right.engineIndex;
  });
}
