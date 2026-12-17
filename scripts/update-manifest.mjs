#!/usr/bin/env node
/**
 * Write update.json, which the TV apps read once a day to tell viewers about a newer version.
 *
 * The GitHub release version serves the Samsung widget and the direct APK. The optional version
 * from google-play.json remains for older Play builds. Current Play builds open their store listing
 * because Google's in app update API does not support Android TV.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The parser folds wrapped bullet lines and removes Markdown links and emphasis. */
export function changelogNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);
  if (start < 0) throw new Error(`CHANGELOG.md has no entry for ${version}.`);
  const notes = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) notes.push(bullet[1].trim());
    else if (/^\s+\S/.test(line) && notes.length > 0)
      notes[notes.length - 1] += ` ${line.trim()}`;
  }
  if (!notes.length) throw new Error(`CHANGELOG.md has no notes for ${version}.`);
  return notes.map((note) =>
    note
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/`|\*\*|__/g, "")
      .trim(),
  );
}

/** Bundle the installed release and its history without exposing a newer draft entry. */
export function changelogHistory(changelog, installedVersion) {
  const versions = changelog
    .split(/\r?\n/)
    .filter((line) => line.startsWith("## "))
    .map((line) => line.slice(3).trim())
    .filter((version) => VERSION.test(version));
  const installed = versions.indexOf(installedVersion);
  if (installed < 0) throw new Error(`CHANGELOG.md has no entry for ${installedVersion}.`);
  return versions.slice(installed).map((version) => ({
    version,
    notes: changelogNotes(changelog, version),
  }));
}

export function buildUpdateManifest({ version, changelog, googlePlay }) {
  if (!VERSION.test(version ?? "")) throw new Error(`${version} is not a release version.`);
  if (googlePlay !== null && !VERSION.test(googlePlay ?? "")) {
    throw new Error(`The Google Play version ${googlePlay} is not a release version.`);
  }
  return {
    schema: 1,
    version,
    notes: changelogNotes(changelog, version),
    googlePlay,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [version, output] = process.argv.slice(2);
  if (!version || !output) {
    console.error("usage: update-manifest.mjs <release version> <output file>");
    process.exit(2);
  }
  const root = fileURLToPath(new URL("../", import.meta.url));
  const manifest = buildUpdateManifest({
    version,
    changelog: readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
    googlePlay: JSON.parse(readFileSync(path.join(root, "scripts/google-play.json"), "utf8"))
      .liveVersion,
  });
  writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`update.json: ${manifest.version}, Google Play ${manifest.googlePlay ?? "none"}`);
}
