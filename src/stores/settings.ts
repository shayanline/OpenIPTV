import { create } from "zustand";
import {
  availableContentModes,
  type ContentSectionVisibility,
} from "../services/contentSections";
import { isLocalePreference, type LocalePreference } from "../services/locale";
import {
  m3uSource,
  parseXtreamPlaylistUrl,
  type PlaylistSource,
  xtreamSource,
} from "../services/playlistUrl";
import { readJSON, write } from "../services/store";
import { isStreamQualityMode, type StreamQualityMode } from "../services/playbackQuality";
import {
  DEFAULT_SUBTITLE_APPEARANCE,
  isClockMode,
  normaliseSubtitleAppearance,
  type ClockMode,
  type SubtitleAppearance,
} from "../services/playbackPreferences";
import { usePersonal } from "./personal";
import { removePlaylistLineup, resetLineups } from "./lineup";
import type { LineupOrderMode } from "../services/lineup";

/**
 * Everything the viewer can change, persisted to localStorage.
 *
 * The type face is not among them, and deliberately so. It was offered for a while and it did
 * nothing on a television: the alternatives named families no Tizen set carries, so every choice
 * resolved back to the one font the device has, and the setting only worked on the desktop build
 * nobody watches television in. Whatever the set draws its own interface in is what this uses, and
 * the device supplies the glyphs for the playlist's language.
 */

/**
 * What to do with a picture that is not the shape of the screen.
 *
 * Live channels arrive in whatever shape the broadcaster sends, and plenty of them are not
 * sixteen by nine: standard definition feeds, old archive material, and streams whose
 * encoder has rounded the height to something odd. The names are the viewer's words for it
 * rather than the platform's, and each maps onto a display mode the TV already has.
 */
export const ASPECTS = [
  {
    id: "auto",
    label: "Auto",
    note: "Auto expands narrower Live video without cropping and preserves Movie and Series proportions.",
  },
  {
    id: "fit",
    label: "Fit",
    note: "The whole picture, with bars if it does not fill the screen",
  },
  { id: "fill", label: "Fill", note: "Fills the screen, cropping the edges of the picture" },
  { id: "stretch", label: "Stretch", note: "Fills the screen by distorting the picture" },
] as const;

export type AspectId = (typeof ASPECTS)[number]["id"];

/** How the daily startup check reports a newer version. Off leaves only the manual check. */
export const UPDATE_MODES = ["notify", "badge", "off"] as const;
export type UpdateMode = (typeof UPDATE_MODES)[number];

export const FONT_SIZES = [
  { id: "s", label: "Small", scale: 0.85 },
  { id: "m", label: "Medium", scale: 1 },
  { id: "l", label: "Large", scale: 1.15 },
  { id: "xl", label: "Extra large", scale: 1.3 },
];

export interface Playlist {
  id: string;
  name: string;
  source: PlaylistSource;
  sourceVersion: number;
  hiddenCategories?: string[];
  categoryCount?: number;
  channelCount?: number;
}

export type StartupPlaylist =
  | { mode: "last" }
  | { mode: "ask" }
  | { mode: "specific"; playlistId: string };

export function isStartupPlaylist(value: unknown): value is StartupPlaylist {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const preference = value as Record<string, unknown>;
  return preference.mode === "specific"
    ? Object.keys(preference).length === 2 &&
        typeof preference.playlistId === "string" &&
        preference.playlistId.length > 0
    : Object.keys(preference).length === 1 &&
        (preference.mode === "last" || preference.mode === "ask");
}

function startupPlaylistFor(value: unknown, playlists: readonly Playlist[]): StartupPlaylist {
  if (!isStartupPlaylist(value)) return { mode: "last" };
  if (value.mode === "specific") {
    return playlists.some((playlist) => playlist.id === value.playlistId)
      ? { mode: "specific", playlistId: value.playlistId }
      : { mode: "last" };
  }
  return { mode: value.mode };
}

interface Settings extends ContentSectionVisibility {
  locale: LocalePreference;
  fontSizeId: string;
  playlists: Playlist[];
  activePlaylistId: string;
  showNumbers: boolean;
  showLogos: boolean;
  /** How a picture that is not the shape of the screen should be fitted to it. */
  aspectId: AspectId;
  streamQuality: StreamQualityMode;
  clockMode: ClockMode;
  subtitleAppearance: SubtitleAppearance;
  showPlaybackStats: boolean;
  hideEmptyCategories: boolean;
  playlistShortcut: boolean;
  startupPlaylist: StartupPlaylist;
  // Live recovery keeps reopening forever instead of stopping after the bounded retries.
  continuousReconnect: boolean;
  resumeLast: boolean;
  /**
   * Whether to repair playlists this television cannot read, on the television.
   *
   * Off by default and deliberately so. It exists for one firmware defect: AVPlay keeps a
   * playlist's media sequence in a signed 32 bit integer, and a packager that numbers segments
   * from a microsecond clock overflows it, so the channel shows one frame and stops. Repairing it
   * means the application serving a corrected playlist to the set's own player over a loopback
   * socket, which is a great deal of machinery to have running for the majority of viewers who
   * never meet such a channel.
   */
  compatibility: boolean;
  updateMode: UpdateMode;

  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  addPlaylist: (name: string, source: PlaylistSource) => void;
  removePlaylist: (id: string) => Promise<boolean>;
  updatePlaylist: (
    id: string,
    name: string,
    source: PlaylistSource,
    expectedSourceVersion?: number,
  ) => Promise<boolean>;
  setPlaylistCategoryCount: (playlistId: string, count: number) => void;
  setPlaylistChannelCount: (playlistId: string, count: number) => void;
  replacePlaylists: (
    playlists: Playlist[],
    activePlaylistId: string,
    locale?: LocalePreference,
  ) => void;
  reset: () => Promise<boolean>;
  scale: () => number;
  activePlaylist: () => Playlist | undefined;
}

const KEY = "openiptv.settings";

// A fresh install ships with no playlist. There is no neutral one to choose: any list
// bundled here would be a decision about what somebody in some country should watch, made
// by the app rather than by them. The first run asks for a URL instead.
const DEFAULTS = {
  locale: "system" as LocalePreference,
  fontSizeId: "m",
  playlists: [] as Playlist[],
  activePlaylistId: "",
  showNumbers: true,
  showLogos: true,
  aspectId: "auto" as AspectId,
  streamQuality: "adaptive" as StreamQualityMode,
  clockMode: "menus" as ClockMode,
  subtitleAppearance: { ...DEFAULT_SUBTITLE_APPEARANCE },
  showPlaybackStats: false,
  hideEmptyCategories: true,
  playlistShortcut: true,
  startupPlaylist: { mode: "last" } as StartupPlaylist,
  showLive: true,
  showMovies: true,
  showSeries: true,
  continuousReconnect: false,
  resumeLast: true,
  /* Off. Nothing that only some channels need should cost the others anything. */
  compatibility: false,
  updateMode: "notify" as UpdateMode,
};

/**
 * An id no existing playlist is using.
 *
 * The clock alone is not enough. It has a resolution of one millisecond, and adding two
 * playlists within the same millisecond is not a race anyone has to try for: it happens
 * whenever anything adds two in a row. Two playlists carrying one id is not a cosmetic
 * problem, because removal filters by id, so removing either removes both, takes the active
 * playlist with them and drops the app back to its first run screen.
 */
function freshId(existing: Playlist[]): string {
  const used = new Set(existing.map((p) => p.id));
  const stamp = Date.now().toString(36);
  let id = `pl-${stamp}`;
  for (let n = 2; used.has(id); n += 1) id = `pl-${stamp}-${n}`;
  return id;
}

function sourceFrom(value: Record<string, unknown>): PlaylistSource | null {
  const source = value.source;
  if (source && typeof source === "object" && !Array.isArray(source)) {
    const saved = source as Record<string, unknown>;
    if (saved.kind === "m3u" && typeof saved.url === "string") {
      return { kind: "m3u", url: saved.url };
    }
    if (
      saved.kind === "xtream" &&
      typeof saved.server === "string" &&
      typeof saved.username === "string" &&
      typeof saved.password === "string" &&
      (saved.output === "m3u8" || saved.output === "ts")
    ) {
      return xtreamSource(saved.server, saved.username, saved.password, saved.output);
    }
    return null;
  }
  if (typeof value.url !== "string") return null;
  return (
    parseXtreamPlaylistUrl(value.url) ?? m3uSource(value.url) ?? { kind: "m3u", url: value.url }
  );
}

function sameSource(left: PlaylistSource, right: PlaylistSource): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "m3u" && right.kind === "m3u") return left.url === right.url;
  if (left.kind === "xtream" && right.kind === "xtream") {
    return (
      left.server === right.server &&
      left.username === right.username &&
      left.password === right.password &&
      left.output === right.output
    );
  }
  return false;
}

function replacesAccount(left: PlaylistSource, right: PlaylistSource): boolean {
  if (left.kind !== right.kind) return true;
  return (
    left.kind === "xtream" &&
    right.kind === "xtream" &&
    (left.server !== right.server || left.username !== right.username)
  );
}

function contentSourceKind(
  settings: Pick<Settings, "playlists" | "activePlaylistId">,
): "m3u" | "xtream" {
  const playlist =
    settings.playlists.find((item) => item.id === settings.activePlaylistId) ??
    settings.playlists[0];
  return playlist?.source.kind ?? "m3u";
}

let legacyOrderMode: LineupOrderMode | null = null;
const migratedOrderPlaylists = new Set<string>();
let legacyOrderPlaylistIds = new Set<string>();

function load(): typeof DEFAULTS {
  // Merged rather than replaced, so a settings file written by an older version keeps working
  // when new keys appear.
  const raw = readJSON<unknown>(KEY, {});
  const saved =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  migratedOrderPlaylists.clear();
  legacyOrderMode = Object.prototype.hasOwnProperty.call(saved, "sortAlphabetically")
    ? saved.sortAlphabetically === true
      ? "alphabetical"
      : "provider"
    : null;
  const merged = { ...DEFAULTS } as Record<string, unknown>;
  /*
   * And only keys this version knows, so a setting that has been removed does not live on in the
   * file for ever. The type face was a real one: every install that had chosen a font kept carrying
   * `fontId` after the setting itself was gone, written back on every change, meaning nothing and
   * explaining nothing to whoever read the file next.
   */
  for (const key of Object.keys(DEFAULTS)) {
    if (key in saved) merged[key] = saved[key];
  }
  if (!isLocalePreference(merged.locale)) merged.locale = DEFAULTS.locale;
  if (!isClockMode(merged.clockMode)) merged.clockMode = DEFAULTS.clockMode;
  if (!isClockMode(saved.clockMode) && saved.showClock === false) merged.clockMode = "off";
  merged.subtitleAppearance = normaliseSubtitleAppearance(merged.subtitleAppearance);
  if (!isStreamQualityMode(merged.streamQuality)) {
    merged.streamQuality = DEFAULTS.streamQuality;
  }
  if (!UPDATE_MODES.includes(merged.updateMode as UpdateMode)) {
    merged.updateMode = DEFAULTS.updateMode;
  }
  if (typeof merged.continuousReconnect !== "boolean") {
    merged.continuousReconnect = DEFAULTS.continuousReconnect;
  }
  for (const key of [
    "hideEmptyCategories",
    "playlistShortcut",
    "showLive",
    "showMovies",
    "showSeries",
  ] as const) {
    if (typeof merged[key] !== "boolean") merged[key] = DEFAULTS[key];
  }
  merged.playlists = Array.isArray(merged.playlists)
    ? merged.playlists.reduce<Playlist[]>((playlists, value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return playlists;
        const savedPlaylist = value as Record<string, unknown>;
        const source = sourceFrom(savedPlaylist);
        if (!source) return playlists;
        playlists.push({
          id: typeof savedPlaylist.id === "string" ? savedPlaylist.id : "",
          name: typeof savedPlaylist.name === "string" ? savedPlaylist.name : "",
          source,
          sourceVersion:
            typeof savedPlaylist.sourceVersion === "number" && savedPlaylist.sourceVersion >= 1
              ? Math.floor(savedPlaylist.sourceVersion)
              : 1,
          ...(Array.isArray(savedPlaylist.hiddenCategories)
            ? {
                hiddenCategories: savedPlaylist.hiddenCategories.filter(
                  (category): category is string => typeof category === "string",
                ),
              }
            : {}),
          ...(typeof savedPlaylist.categoryCount === "number" &&
          savedPlaylist.categoryCount >= 0
            ? { categoryCount: Math.floor(savedPlaylist.categoryCount) }
            : {}),
          ...(typeof savedPlaylist.channelCount === "number" && savedPlaylist.channelCount >= 0
            ? { channelCount: Math.floor(savedPlaylist.channelCount) }
            : {}),
        });
        return playlists;
      }, [])
    : [];
  legacyOrderPlaylistIds = new Set(
    legacyOrderMode ? (merged.playlists as Playlist[]).map((playlist) => playlist.id) : [],
  );
  merged.startupPlaylist = startupPlaylistFor(
    merged.startupPlaylist,
    merged.playlists as Playlist[],
  );
  const appearance = merged as typeof DEFAULTS;
  if (!availableContentModes(contentSourceKind(appearance), appearance).length) {
    appearance.showLive = true;
  }
  const canonical = JSON.stringify(
    legacyOrderMode
      ? { ...merged, sortAlphabetically: saved.sortAlphabetically === true }
      : merged,
  );
  if (JSON.stringify(saved) !== canonical) write(KEY, canonical);
  return merged as typeof DEFAULTS;
}

function persist(state: Settings) {
  const {
    set: _s,
    addPlaylist: _a,
    removePlaylist: _r,
    updatePlaylist: _u,
    setPlaylistCategoryCount: _cc,
    setPlaylistChannelCount: _ccn,
    replacePlaylists: _rp,
    reset: _re,
    scale: _sc,
    activePlaylist: _ap,
    ...data
  } = state;
  write(
    KEY,
    JSON.stringify(
      legacyOrderMode
        ? { ...data, sortAlphabetically: legacyOrderMode === "alphabetical" }
        : data,
    ),
  );
}

export const useSettings = create<Settings>((update, get) => {
  const changingPlaylists = new Set<string>();
  let resetting = false;
  const ownsPlaylist = (owner: Playlist) => {
    const current = get().playlists.find((playlist) => playlist.id === owner.id);
    return (
      !!current &&
      current.sourceVersion === owner.sourceVersion &&
      sameSource(current.source, owner.source)
    );
  };
  const set = (patch: Partial<Settings>) => {
    const next = { ...get(), ...patch };
    if ("playlists" in patch || "startupPlaylist" in patch) {
      patch.startupPlaylist = startupPlaylistFor(next.startupPlaylist, next.playlists);
    }
    update(
      availableContentModes(contentSourceKind(next), next).length
        ? patch
        : { ...patch, showLive: true },
    );
  };
  return {
    ...load(),

    set(key, value) {
      const patch = { [key]: value } as Pick<Settings, typeof key>;
      const next = { ...get(), ...patch };
      if (
        (key === "showLive" || key === "showMovies" || key === "showSeries") &&
        value === false &&
        !availableContentModes(contentSourceKind(next), next).length
      ) {
        return;
      }
      set(patch);
      persist(get());
    },

    addPlaylist(name, source) {
      const playlist = {
        id: freshId(get().playlists),
        name: name.trim(),
        source,
        sourceVersion: 1,
      };
      const first = !get().playlists.length;
      set({
        playlists: [...get().playlists, playlist],
        // The first one added becomes the active one, so adding a playlist is the whole of
        // first run rather than adding then choosing.
        activePlaylistId: first ? playlist.id : get().activePlaylistId,
      });
      persist(get());
    },

    async removePlaylist(id) {
      const existing = get().playlists.find((playlist) => playlist.id === id);
      if (!existing || resetting || changingPlaylists.has(id)) return false;
      changingPlaylists.add(id);
      try {
        await removePlaylistLineup(existing);
        if (!ownsPlaylist(existing)) return false;
        const remaining = get().playlists.filter((p) => p.id !== id);
        set({
          playlists: remaining,
          activePlaylistId:
            get().activePlaylistId === id ? (remaining[0]?.id ?? "") : get().activePlaylistId,
        });
        usePersonal.getState().clearPlaylistPersonal(id);
        persist(get());
        return true;
      } catch {
        return false;
      } finally {
        changingPlaylists.delete(id);
      }
    },

    async updatePlaylist(id, name, source, expectedSourceVersion) {
      const existing = get().playlists.find((playlist) => playlist.id === id);
      if (
        !existing ||
        resetting ||
        changingPlaylists.has(id) ||
        (expectedSourceVersion !== undefined &&
          existing.sourceVersion !== expectedSourceVersion)
      ) {
        return false;
      }
      // Cleanup fences the lineup owner until it finishes, so no other settings mutation
      // may publish a replacement account while that owner's durable record is being deleted.
      changingPlaylists.add(id);
      try {
        const replaceAccount = replacesAccount(existing.source, source);
        if (replaceAccount) {
          await removePlaylistLineup(existing);
        }
        if (!ownsPlaylist(existing)) return false;
        set({
          playlists: get().playlists.map((p) => {
            if (p.id !== id) return p;
            const changed = !sameSource(p.source, source);
            const { hiddenCategories: _hiddenCategories, ...withoutLegacyHidden } = p;
            return {
              ...(replaceAccount ? withoutLegacyHidden : p),
              name: name.trim(),
              source,
              sourceVersion: changed ? p.sourceVersion + 1 : p.sourceVersion,
              categoryCount: changed ? undefined : p.categoryCount,
              channelCount: changed ? undefined : p.channelCount,
            };
          }),
        });
        if (replaceAccount) usePersonal.getState().clearPlaylistPersonal(id);
        persist(get());
        return true;
      } catch {
        return false;
      } finally {
        changingPlaylists.delete(id);
      }
    },

    setPlaylistCategoryCount(playlistId, count) {
      const playlist = get().playlists.find((item) => item.id === playlistId);
      const next = Math.max(0, Math.floor(count));
      if (!playlist || playlist.categoryCount === next) return;
      set({
        playlists: get().playlists.map((item) =>
          item.id === playlistId ? { ...item, categoryCount: next } : item,
        ),
      });
      persist(get());
    },

    setPlaylistChannelCount(playlistId, count) {
      const playlist = get().playlists.find((item) => item.id === playlistId);
      const next = Math.max(0, Math.floor(count));
      if (!playlist || playlist.channelCount === next) return;
      set({
        playlists: get().playlists.map((item) =>
          item.id === playlistId ? { ...item, channelCount: next } : item,
        ),
      });
      persist(get());
    },

    replacePlaylists(playlists, activePlaylistId, locale) {
      set({ playlists, activePlaylistId, ...(locale ? { locale } : {}) });
      persist(get());
    },

    async reset() {
      if (resetting || changingPlaylists.size) return false;
      resetting = true;
      try {
        await resetLineups(get().playlists);
        legacyOrderMode = null;
        legacyOrderPlaylistIds = new Set();
        migratedOrderPlaylists.clear();
        set({ ...DEFAULTS });
        usePersonal.getState().clearPersonal();
        persist(get());
        return true;
      } catch {
        return false;
      } finally {
        resetting = false;
      }
    },

    scale: () => FONT_SIZES.find((s) => s.id === get().fontSizeId)?.scale ?? 1,
    activePlaylist: () =>
      get().playlists.find((p) => p.id === get().activePlaylistId) ?? get().playlists[0],
  };
});

export function completeHiddenCategoryMigration(playlistId: string): void {
  const state = useSettings.getState();
  if (
    !state.playlists.some((playlist) => playlist.id === playlistId && playlist.hiddenCategories)
  ) {
    return;
  }
  useSettings.setState({
    playlists: state.playlists.map((playlist) => {
      if (playlist.id !== playlistId) return playlist;
      const { hiddenCategories: _hiddenCategories, ...remaining } = playlist;
      return remaining;
    }),
  });
  persist(useSettings.getState());
}

export function legacyLineupOrderMode(): LineupOrderMode | null {
  return legacyOrderMode;
}

export function completeOrderModeMigration(playlistId: string): void {
  if (!legacyOrderMode || !legacyOrderPlaylistIds.has(playlistId)) return;
  migratedOrderPlaylists.add(playlistId);
  const state = useSettings.getState();
  const remaining = Array.from(legacyOrderPlaylistIds).filter(
    (id) =>
      state.playlists.some((playlist) => playlist.id === id) && !migratedOrderPlaylists.has(id),
  );
  if (remaining.length) return;
  legacyOrderMode = null;
  legacyOrderPlaylistIds = new Set();
  migratedOrderPlaylists.clear();
  persist(state);
}
