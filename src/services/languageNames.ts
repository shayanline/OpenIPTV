import {
  LANGUAGE_ALIASES,
  LANGUAGE_NAMES,
  LANGUAGE_REGIONS,
  LANGUAGE_SCRIPTS,
  LANGUAGE_VARIANTS,
} from "./languageRegistry";

const lookup = (table: Readonly<Record<string, string>>, key: string): string | undefined =>
  // biome-ignore lint/suspicious/noPrototypeBuiltins: Chromium 69 has no Object.hasOwn.
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

const languageTag = (value: string): string => {
  if (value.length > 256) return "";
  let parts = value.trim().toLowerCase().replace(/_/g, "-").split("-");
  for (let pass = 0; pass < 8; pass += 1) {
    let replaced = false;
    for (let count = parts.length; count > 0; count -= 1) {
      const prefix = parts.slice(0, count).join("-");
      const preferred = lookup(LANGUAGE_ALIASES, prefix);
      if (!preferred || preferred === prefix) continue;
      parts = preferred.split("-").concat(parts.slice(count));
      replaced = true;
      break;
    }
    if (!replaced) break;
  }
  return parts.join("-");
};

export function canonicalLanguageCode(value: string): string | undefined {
  const code = languageTag(value).split("-")[0];
  return lookup(LANGUAGE_NAMES, code) ? code : undefined;
}

/** English registry names keep the presentation identical on every TV runtime. */
export function languageName(value: string): string | undefined {
  const tag = languageTag(value);
  const fullName = lookup(LANGUAGE_NAMES, tag);
  if (fullName) return fullName;
  const [code, ...parts] = tag.split("-");
  const name = lookup(LANGUAGE_NAMES, code);
  if (!name) return undefined;
  const qualifiers: string[] = [];
  for (const part of parts) {
    // Locale extensions do not change the language's name.
    if (part.length === 1) break;
    const qualifier =
      lookup(LANGUAGE_SCRIPTS, part) ||
      lookup(LANGUAGE_REGIONS, part) ||
      lookup(LANGUAGE_VARIANTS, part) ||
      part;
    if (!qualifiers.includes(qualifier)) qualifiers.push(qualifier);
  }
  return qualifiers.length ? `${name} (${qualifiers.join(", ")})` : name;
}
