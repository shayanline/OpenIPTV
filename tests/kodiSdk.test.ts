import Shaka from "shaka-player";
import { expect, test, vi } from "vitest";
import type { DashLibrary, DashPlayer } from "../src/services/dashLoader";
import { configureKodiDash } from "../src/services/kodiDash";

test("the installed Shaka SDK accepts the complete portable playback configuration", async () => {
  Shaka.polyfill.installAll();
  const player = new Shaka.Player();
  const configure = vi.spyOn(player, "configure");
  try {
    configureKodiDash(Shaka as unknown as DashLibrary, player as unknown as DashPlayer, {
      options: {
        internalCookies: true, maxWidth: 1280, maxHeight: 720, maxBandwidth: 5000000,
        audioLanguage: "fra", subtitleLanguage: "ara", audioType: "impaired",
        liveDelay: 18, timeshiftBufferLimit: 3600, hlsIgnoreEndlist: true,
        utcTimings: [{ scheme: "urn:mpeg:dash:utc:http-iso:2014", value: "https://clock.invalid/time" }],
      },
    }, undefined, 3);
    expect(configure.mock.results.length).toBeGreaterThan(1);
    expect(configure.mock.results.every((result) => result.type === "return" && result.value !== false)).toBe(true);
    expect(player.getConfiguration().restrictions.maxHeight).toBe(720);
    expect(player.getConfiguration().preferredAudio[0].language).toBe("fra");
  } finally {
    await player.destroy();
  }
});
