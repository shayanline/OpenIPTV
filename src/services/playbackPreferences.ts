export const CLOCK_OPTIONS = [
  { id: "always", label: "clock.always", hint: "clock.alwaysHint" },
  { id: "menus", label: "clock.menus", hint: "clock.menusHint" },
  { id: "off", label: "common.off", hint: "clock.offHint" },
] as const;

export type ClockMode = (typeof CLOCK_OPTIONS)[number]["id"];

export function isClockMode(value: unknown): value is ClockMode {
  return CLOCK_OPTIONS.some((option) => option.id === value);
}

export const SUBTITLE_OPTIONS = {
  size: [
    { id: "small", label: "settings.small" },
    { id: "medium", label: "settings.medium" },
    { id: "large", label: "settings.large" },
    { id: "xl", label: "settings.extraLarge" },
  ],
  colour: [
    { id: "white", label: "subtitles.white" },
    { id: "yellow", label: "subtitles.yellow" },
  ],
  background: [
    { id: "dark", label: "subtitles.dark" },
    { id: "translucent", label: "subtitles.translucent" },
    { id: "none", label: "subtitles.none" },
  ],
  position: [
    { id: "bottom", label: "subtitles.bottom" },
    { id: "top", label: "subtitles.top" },
  ],
} as const;

export type SubtitleAppearance = {
  [Key in keyof typeof SUBTITLE_OPTIONS]: (typeof SUBTITLE_OPTIONS)[Key][number]["id"];
};

export const DEFAULT_SUBTITLE_APPEARANCE: Readonly<SubtitleAppearance> = {
  size: "large",
  colour: "white",
  background: "none",
  position: "bottom",
};

function optionValue<Value extends string>(
  value: unknown,
  options: readonly { readonly id: Value }[],
  fallback: Value,
): Value {
  return options.find((option) => option.id === value)?.id ?? fallback;
}

export function normaliseSubtitleAppearance(value: unknown): SubtitleAppearance {
  const saved =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    size: optionValue(saved.size, SUBTITLE_OPTIONS.size, DEFAULT_SUBTITLE_APPEARANCE.size),
    colour: optionValue(
      saved.colour,
      SUBTITLE_OPTIONS.colour,
      DEFAULT_SUBTITLE_APPEARANCE.colour,
    ),
    background: optionValue(
      saved.background,
      SUBTITLE_OPTIONS.background,
      DEFAULT_SUBTITLE_APPEARANCE.background,
    ),
    position: optionValue(
      saved.position,
      SUBTITLE_OPTIONS.position,
      DEFAULT_SUBTITLE_APPEARANCE.position,
    ),
  };
}

export function isSubtitleAppearance(value: unknown): value is SubtitleAppearance {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const saved = value as Record<string, unknown>;
  const keys = Object.keys(SUBTITLE_OPTIONS) as (keyof SubtitleAppearance)[];
  return (
    Object.keys(saved).length === keys.length &&
    keys.every((key) => SUBTITLE_OPTIONS[key].some((option) => option.id === saved[key]))
  );
}
