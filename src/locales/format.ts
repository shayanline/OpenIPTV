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

function dateFormat(
  options: Intl.DateTimeFormatOptions,
  fallback: (value: Date) => string,
): (locale: Locale, value: Date) => string {
  const formatters = new Map<Locale, Intl.DateTimeFormat>();
  return (locale, value) => {
    try {
      let formatter = formatters.get(locale);
      if (!formatter) {
        formatter = new Intl.DateTimeFormat(locale, options);
        formatters.set(locale, formatter);
      }
      return formatter.format(value);
    } catch {
      return fallback(value);
    }
  };
}

/** Day, month and time without dateStyle, which Chromium 69 does not have. */
export const formatDateTime = dateFormat(
  { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  (value) => value.toLocaleString(),
);

/** A day short enough for a list, with the weekday people actually remember it by. */
export const formatDay = dateFormat(
  { weekday: "short", day: "numeric", month: "numeric" },
  (value) => value.toLocaleDateString(),
);
