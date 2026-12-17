import type { Locale } from "./registry";

const numberFormatters = new Map<Locale, Intl.NumberFormat>();

export function formatNumber(locale: Locale, value: number): string {
  try {
    let formatter = numberFormatters.get(locale);
    if (!formatter) {
      formatter = new Intl.NumberFormat(locale);
      numberFormatters.set(locale, formatter);
    }
    return formatter.format(value);
  } catch {
    return String(value);
  }
}

export function formatTime(locale: Locale, value: Date): string {
  try {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(
      value,
    );
  } catch {
    return value.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
}

const dateTimeFormatters = new Map<Locale, Intl.DateTimeFormat>();

/** Day, month and time without dateStyle, which Chromium 69 does not have. */
export function formatDateTime(locale: Locale, value: Date): string {
  try {
    let formatter = dateTimeFormatters.get(locale);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(locale, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      dateTimeFormatters.set(locale, formatter);
    }
    return formatter.format(value);
  } catch {
    return value.toLocaleString();
  }
}
