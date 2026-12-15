import { expect, test } from "vitest";
import { buildUpdateManifest, changelogNotes } from "../scripts/update-manifest.mjs";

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
