#!/usr/bin/env node
/**
 * Write update.json, which the TV apps read once a day to tell viewers about a newer version.
 *
 * The GitHub release version serves the Samsung widget and the direct APK. Google Play reviews
 * each upload, so its version comes from google-play.json and is raised by hand once a release is
 * live there. Until then the Play edition is never told about an update it cannot install.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The bullets of one changelog release, as plain text without Markdown links or emphasis. */
export function changelogNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);
  if (start < 0) throw new Error(`CHANGELOG.md has no entry for ${version}.`);
  const notes = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (!bullet) continue;
    notes.push(
      bullet[1]
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/`|\*\*|__/g, "")
        .trim(),
    );
  }
  if (!notes.length) throw new Error(`CHANGELOG.md has no notes for ${version}.`);
  return notes;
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
