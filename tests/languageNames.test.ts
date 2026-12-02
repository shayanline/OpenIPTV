import { describe, expect, test } from "vitest";
import { canonicalLanguageCode, languageName } from "../src/services/languageNames";
import { LANGUAGE_NAMES } from "../src/services/languageRegistry";
import { sortedTracks, trackLabel } from "../src/services/trackPresentation";
import { automaticTrack } from "../src/services/playbackTracks";
import type { MediaTrack } from "../src/types";

const audio = (language: string, index: number, label = language): MediaTrack => ({
  id: `native-${index}`,
  identity: `identity-${index}`,
  engineIndex: index,
  kind: "audio",
  language,
  label,
  selected: index === 1,
});

describe("complete offline language names", () => {
  test.each([
    ["en", "English"],
    ["eng", "English"],
    ["fr", "French"],
    ["fre", "French"],
    ["fra", "French"],
    ["ger", "German"],
    ["deu", "German"],
    ["cze", "Czech"],
    ["ces", "Czech"],
    ["fas", "Persian"],
    ["per", "Persian"],
    ["aaa", "Ghotuo"],
    ["kab", "Kabyle"],
    ["sjn", "Sindarin"],
    ["i-klingon", "Klingon"],
    ["fr_CA", "French (Canada)"],
    ["eng-US", "English (United States)"],
    ["sr-Latn", "Serbian in Latin script"],
    ["fr-CA-u-nu-latn", "French (Canada)"],
  ])("%s has its registered full name", (code, name) => {
    expect(languageName(code)).toBe(name);
  });

  test("the lookup contains the complete registry rather than a language shortlist", () => {
    expect(Object.keys(LANGUAGE_NAMES).length).toBeGreaterThan(7000);
    expect(languageName("qaa")).toBeUndefined();
    expect(languageName("constructor")).toBeUndefined();
    expect(languageName("__proto__")).toBeUndefined();
    expect(languageName("")).toBeUndefined();
  });

  test("bibliographic, terminology and device locale codes identify the same language", () => {
    expect(["fre", "fra", "FR-ca"].map(canonicalLanguageCode)).toEqual(["fr", "fr", "fr"]);
    expect(canonicalLanguageCode("bh")).toBe(canonicalLanguageCode("bih"));
    expect(automaticTrack([audio("fre", 1)], "fr-CA")?.engineIndex).toBe(1);
    expect(automaticTrack([audio("fre", 1), audio("fra", 2)], "fr")).toBeNull();
  });
});

test("Samsung and Android show the same names and order without changing native IDs", () => {
  const samsung = [audio("fre", 1), audio("eng", 2)];
  const android = [audio("en", 7), audio("fr", 4)];
  expect(sortedTracks(samsung).map(trackLabel)).toEqual(["English", "French"]);
  expect(sortedTracks(android).map(trackLabel)).toEqual(["English", "French"]);
  expect(sortedTracks(samsung).map((track) => track.engineIndex)).toEqual([2, 1]);
  expect(sortedTracks(android).map((track) => track.engineIndex)).toEqual([7, 4]);
  expect(samsung.map((track) => track.engineIndex)).toEqual([1, 2]);
  expect(sortedTracks(samsung)[0]).toBe(samsung[1]);
});

test("track names preserve Forced, SDH and original audio distinctions", () => {
  expect(trackLabel({ ...audio("fre", 1, "Forced"), kind: "subtitle" })).toBe("French (Forced)");
  expect(trackLabel({ ...audio("fra", 1, "French"), accessibility: "sdh" })).toBe("French (SDH)");
  expect(trackLabel(audio("eng", 1, "Original"))).toBe("English (Original)");
  expect(trackLabel(audio("en-US", 1, "eng"))).toBe("English (United States)");
  expect(trackLabel(audio("en", 1, "English - Commentary"))).toBe("English (Commentary)");
  expect(trackLabel(audio("qaa", 1, "Provider commentary"))).toBe("Provider commentary");
  expect(trackLabel({ ...audio("", 1, "Subtitle 1"), kind: "subtitle" })).toBe("Subtitle 1");
});
