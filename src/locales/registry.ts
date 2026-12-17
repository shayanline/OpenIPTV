import type { MessageKey } from "./types";

export const LOCALES = [
  "ar",
  "bn",
  "zh-CN",
  "nl",
  "en",
  "fr",
  "de",
  "hi",
  "id",
  "it",
  "ja",
  "ko",
  "fa",
  "pt",
  "ru",
  "es",
  "tr",
] as const;
export type Locale = (typeof LOCALES)[number];
export type LocalePreference = "system" | Locale;
export type Direction = "ltr" | "rtl";

export interface LocaleOption {
  id: LocalePreference;
  nativeLabel: string;
  englishName: string;
}

const LANGUAGE_OPTIONS: LocaleOption[] = [
  { id: "ar", nativeLabel: "العربية", englishName: "Arabic" },
  { id: "bn", nativeLabel: "বাংলা", englishName: "Bengali" },
  { id: "zh-CN", nativeLabel: "简体中文", englishName: "Chinese (Simplified)" },
  { id: "nl", nativeLabel: "Nederlands", englishName: "Dutch" },
  { id: "en", nativeLabel: "English", englishName: "English" },
  { id: "fr", nativeLabel: "Français", englishName: "French" },
  { id: "de", nativeLabel: "Deutsch", englishName: "German" },
  { id: "hi", nativeLabel: "हिन्दी", englishName: "Hindi" },
  { id: "id", nativeLabel: "Bahasa Indonesia", englishName: "Indonesian" },
  { id: "it", nativeLabel: "Italiano", englishName: "Italian" },
  { id: "ja", nativeLabel: "日本語", englishName: "Japanese" },
  { id: "ko", nativeLabel: "한국어", englishName: "Korean" },
  { id: "fa", nativeLabel: "فارسی", englishName: "Persian" },
  { id: "pt", nativeLabel: "Português", englishName: "Portuguese" },
  { id: "ru", nativeLabel: "Русский", englishName: "Russian" },
  { id: "es", nativeLabel: "Español", englishName: "Spanish" },
  { id: "tr", nativeLabel: "Türkçe", englishName: "Turkish" },
];

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { id: "system", nativeLabel: "System", englishName: "System" },
  ...LANGUAGE_OPTIONS,
];

const LANGUAGE_KEYS: Record<Locale, MessageKey> = {
  ar: "language.arabic",
  bn: "language.bengali",
  "zh-CN": "language.chinese",
  nl: "language.dutch",
  en: "language.english",
  fr: "language.french",
  de: "language.german",
  hi: "language.hindi",
  id: "language.indonesian",
  it: "language.italian",
  ja: "language.japanese",
  ko: "language.korean",
  fa: "language.persian",
  pt: "language.portuguese",
  ru: "language.russian",
  es: "language.spanish",
  tr: "language.turkish",
};

export function localeLabelKey(id: LocalePreference): MessageKey {
  return id === "system" ? "language.system" : LANGUAGE_KEYS[id];
}

const SYSTEM_LANGUAGE_MAP: Record<string, Locale> = {
  ar: "ar",
  bn: "bn",
  zh: "zh-CN",
  nl: "nl",
  en: "en",
  fr: "fr",
  de: "de",
  hi: "hi",
  id: "id",
  it: "it",
  ja: "ja",
  ko: "ko",
  fa: "fa",
  pt: "pt",
  ru: "ru",
  es: "es",
  tr: "tr",
};

export function detectSystemLocale(
  language = typeof navigator === "undefined" ? "en" : navigator.language,
): Locale {
  return SYSTEM_LANGUAGE_MAP[language.toLowerCase().split("-")[0]] ?? "en";
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "system" || (typeof value === "string" && LOCALES.includes(value as Locale));
}

export function resolveLocale(preference: LocalePreference, systemLanguage?: string): Locale {
  return preference === "system" ? detectSystemLocale(systemLanguage) : preference;
}

export function directionFor(locale: Locale): Direction {
  return locale === "ar" || locale === "fa" ? "rtl" : "ltr";
}

export function applyDocumentLocale(locale: Locale): void {
  document.documentElement.lang = locale;
  document.documentElement.dir = directionFor(locale);
}
