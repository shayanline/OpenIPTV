import { DEFAULT_CATALOG, getCatalog } from "../locales";
import type { Locale } from "../locales/registry";
import type { MessageKey, MessageValues } from "../locales/types";

export { formatDateTime, formatDay, formatNumber, formatTime } from "../locales/format";
export {
  applyDocumentLocale,
  detectSystemLocale,
  directionFor,
  isLocalePreference,
  LOCALES,
  LOCALE_OPTIONS,
  localeLabelKey,
  resolveLocale,
} from "../locales/registry";
export type { Direction, Locale, LocaleOption, LocalePreference } from "../locales/registry";
export type { MessageKey, MessageValues } from "../locales/types";

function interpolate(value: string, values: MessageValues): string {
  return value.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`));
}

export function translate(locale: Locale, key: MessageKey, values: MessageValues = {}): string {
  const value = getCatalog(locale)?.[key] ?? DEFAULT_CATALOG[key];
  if (value === undefined) return key;
  return typeof value === "function" ? value(values) : interpolate(value, values);
}

export function untranslatedKeys(locale: Locale): MessageKey[] {
  const catalog = getCatalog(locale);
  return Object.keys(DEFAULT_CATALOG).filter(
    (key) => !catalog || !(key in catalog),
  ) as MessageKey[];
}
