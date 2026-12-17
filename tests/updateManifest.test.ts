import { expect, test } from "vitest";
import { buildUpdateManifest, changelogHistory, changelogNotes } from "../scripts/update-manifest.mjs";

const changelog = `# Changelog

## 2.2.0

- Viewers are told when an update is available, from [Settings](docs/x.md) or a **message**.
- Keep \`REQUEST_INSTALL_PACKAGES\` out.

## 2.1.4

- Older entry.
`;

test("the notes come from the matching release only, without Markdown", () => {
  expect(changelogNotes(changelog, "2.2.0")).toEqual([
    "Viewers are told when an update is available, from Settings or a message.",
    "Keep REQUEST_INSTALL_PACKAGES out.",
  ]);
});

test("wrapped historical bullets retain their complete text across subsection headings", () => {
  const wrapped = `## 1.1.0

### Added

- **Full screen playback.** The whole
  application remains visible, including [Settings](docs/settings.md).

### Fixed

- A second change.
  Its explanation continues here.
`;
  expect(changelogNotes(wrapped, "1.1.0")).toEqual([
    "Full screen playback. The whole application remains visible, including Settings.",
    "A second change. Its explanation continues here.",
  ]);
});

test("offline history includes every installed and older release while excluding a newer draft", () => {
  const withDraft = `## 2.3.0\n\n${changelog}`;
  expect(changelogHistory(withDraft, "2.2.0")).toEqual([
    { version: "2.2.0", notes: changelogNotes(changelog, "2.2.0") },
    { version: "2.1.4", notes: ["Older entry."] },
  ]);
  expect(() => changelogHistory(changelog, "2.0.0")).toThrow(/no entry/);
});

test("a release without a changelog entry or a malformed Play version fails", () => {
  expect(() => changelogNotes(changelog, "2.3.0")).toThrow(/no entry/);
  expect(() =>
    buildUpdateManifest({ version: "2.2.0", changelog, googlePlay: "next" }),
  ).toThrow(/Google Play/);
  expect(() =>
    buildUpdateManifest({ version: "v2.2.0", changelog, googlePlay: null }),
  ).toThrow();
});

test("the manifest carries the release and the Play version separately", () => {
  expect(
    buildUpdateManifest({ version: "2.2.0", changelog, googlePlay: "2.1.4" }),
  ).toMatchObject({
    schema: 1,
    version: "2.2.0",
    googlePlay: "2.1.4",
  });
});
