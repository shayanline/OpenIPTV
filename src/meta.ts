// Injected by Vite from package.json, so the About screen cannot drift from the release.
export const APP_VERSION: string = __APP_VERSION__;
export const APP_CHANGELOG_HISTORY: readonly {
  readonly version: string;
  readonly notes: readonly string[];
}[] = __APP_CHANGELOG_HISTORY__;
export const APP_CHANGELOG: readonly string[] = APP_CHANGELOG_HISTORY[0].notes;
export const REPO_URL = "https://github.com/shayanline/OpenIPTV";
/** Published with the browser demo by the release workflow. */
export const UPDATE_MANIFEST_URL = "https://shayanline.github.io/OpenIPTV/update.json";
