import { create } from "zustand";
import { archiveUrls } from "../services/archive";
import { read as readDisk, write as writeDisk } from "../services/disk";
import { whenIdle } from "../services/idle";
import { cancelPlaylistGuides, loadPlaylistGuide } from "../services/playlistGuide";
import { read, write } from "../services/store";
import {
  authenticateXtream,
  buildXtreamCatchupUrls,
  buildXtreamDirectUrls,
  buildXtreamEpisodeUrls,
  buildXtreamMovieUrls,
  compareXtreamSeasonKeys,
  directSourceFingerprint,
  loadXtreamCategories,
  loadXtreamGuide,
  loadXtreamMovieDetail,
  loadXtreamMovies,
  loadXtreamSeries,
  loadXtreamSeriesDetail,
  searchXtreamCatalogue,
  splitCreditNames,
  xtreamLiveOrigin,
  XtreamRequestError,
  type XtreamCategory,
  type XtreamContentKind,
  type XtreamEpisode,
  type XtreamMovie,
  type XtreamMovieDetail,
  type XtreamProgramme,
  type XtreamSeries,
  type XtreamSeriesDetail,
  type XtreamSession,
  type XtreamStreamUrls,
} from "../services/xtream";
import type { Channel, PlaybackProgressSeed, PlaybackTarget } from "../types";
import { searchVodItems, type SearchResults } from "../services/search";
import type { Playlist } from "./settings";
import {
  type FavouriteSnapshot,
  type LastPlayed,
  type PlaybackProgress,
  type ResolvedPlaybackProgress,
  usePersonal,
} from "./personal";
import { adoptCategorySummaries, orderedCategoryItems, useLineup } from "./lineup";
import { knownCategoryCount } from "../services/categoryCounts";
import {
  categoryCacheIsCurrent,
  categoryCacheObservation,
  categoryCacheTimestamp,
  categoryHasObservation,
  categoryWasEmpty,
  loadEmptyCategories,
  observeCategory,
  rememberCachedEmptyCategory,
} from "../services/emptyCategories";

export type LibraryKind = Exclude<XtreamContentKind, "live">;
export type LibraryItem = XtreamMovie | XtreamSeries;
export type LibraryLoadState = "loading" | "loaded" | "empty" | "failed" | "too-large";
export type LibraryError =
  | "authentication"
  | "permission"
  | "malformed"
  | "too-large"
  | "network";

export type LibraryResource<T> = {
  state: "idle" | "loading" | "loaded" | "empty" | "failed";
  value: T;
  stale: boolean;
  error?: LibraryError;
};

export type VodCategoryRow = {
  key: string;
  source: "continue" | "favourites" | "provider";
  name: string;
  count?: number;
  hidden?: boolean;
};

export interface SeriesContinueTarget {
  episode: XtreamEpisode;
  resumeAt: number;
  remainingSeconds?: number;
  reason: "resume" | "next" | "first" | "restart-series";
}

export interface LibraryList<T> {
  state: LibraryLoadState;
  items: T[];
  error?: string;
}

export interface LibraryDetail<T> {
  state: LibraryLoadState;
  value?: T;
  error?: string;
}

export interface GuideProgramme extends XtreamProgramme {
  target?: PlaybackTarget;
}

/** Whether there is anywhere to ask what is on this channel. */
export const hasProgrammeGuide = (channel: Channel | undefined): boolean =>
  !!channel && (!!channel.xtream || !!channel.epg?.guideUrls.length);

export interface ChannelGuide extends LibraryList<GuideProgramme> {
  current?: GuideProgramme;
  next?: GuideProgramme;
  fetchedAt?: number;
}

interface LibraryState {
  playlistId: string;
  sourceVersion: number;
  categories: Record<LibraryKind, LibraryList<XtreamCategory>>;
  categoriesReady: boolean;
  categoryItems: Record<string, LibraryList<LibraryItem>>;
  searchItems: Record<LibraryKind, LibraryList<LibraryItem>>;
  searchItemsByCategory: Record<LibraryKind, Record<string, LibraryItem[]>>;
  movieDetails: Record<string, LibraryDetail<XtreamMovieDetail>>;
  seriesDetails: Record<string, LibraryDetail<XtreamSeriesDetail>>;
  guides: Record<string, ChannelGuide>;
  selectPlaylist: (playlist: Playlist | undefined) => void;
  adoptSession: (playlist: Playlist, session: XtreamSession) => void;
  adoptCategories: (playlist: Playlist, categories: readonly XtreamCategory[]) => void;
  adoptCategoryItems: (
    playlist: Playlist,
    kind: LibraryKind,
    categoryKey: string,
    items: LibraryItem[],
  ) => void;
  loadCategories: (kind: LibraryKind) => Promise<void>;
  loadCategory: {
    (categoryKey: string): Promise<void>;
    (kind: LibraryKind, categoryKey: string): Promise<void>;
  };
  loadIndex: (kind: LibraryKind, reason: "all" | "search") => Promise<void>;
  loadSearch: (kind: LibraryKind) => Promise<void>;
  searchCatalogue: (
    kind: LibraryKind,
    query: string,
    signal: AbortSignal,
  ) => Promise<SearchResults<LibraryItem>>;
  loadMovie: (movieKey: string) => Promise<void>;
  loadSeries: (seriesKey: string) => Promise<void>;
  categoriesFor: (kind: LibraryKind, includeHidden?: boolean) => VodCategoryRow[];
  categoryCountFor: (
    kind: LibraryKind,
    categoryKey: string,
    declared?: number,
  ) => number | undefined;
  itemsFor: (kind: LibraryKind, categoryKey: string) => LibraryResource<LibraryItem[]>;
  progressSeedFor: (
    item: XtreamMovie | XtreamEpisode,
    parent?: XtreamSeries,
  ) => PlaybackProgressSeed | null;
  continueWatchingFor: (playlistId: string, kind: LibraryKind) => ResolvedPlaybackProgress[];
  seriesContinueFor: (
    detail: XtreamSeriesDetail,
    lastPlayed: LastPlayed | null,
  ) => SeriesContinueTarget | null;
  /** Counts the newer playlist guides that arrived behind ones already on screen. */
  guideRevision: number;
  loadGuide: (channel: Channel, force?: boolean) => Promise<void>;
  /** Let go of what is known without taking it off the screen, so it is asked for again. */
  outdateGuides: () => void;
  guideFor: (channelId: string) => ChannelGuide;
  retry: (frameKey: string) => Promise<void>;
  clear: () => void;
}

const GUIDE_TTL_MS = 5 * 60 * 1000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const emptyList = <T>(): LibraryList<T> => ({ state: "empty", items: [] });
const emptyGuide = (): ChannelGuide => ({ state: "empty", items: [] });
const initialCategories = (): Record<LibraryKind, LibraryList<XtreamCategory>> => ({
  movie: emptyList(),
  series: emptyList(),
});

/** A shared metadata refresh keeps each unchanged mode's category list stable. */
function categoryListsFor(
  all: readonly XtreamCategory[],
  previous: Record<LibraryKind, LibraryList<XtreamCategory>>,
): Record<LibraryKind, LibraryList<XtreamCategory>> {
  const next = initialCategories();
  for (const category of all) {
    if (category.kind === "movie" || category.kind === "series") {
      next[category.kind].items.push(category);
    }
  }
  for (const kind of ["movie", "series"] as const) {
    const items = next[kind].items;
    const state = items.length ? "loaded" : "empty";
    const current = previous[kind];
    if (
      current.state === state &&
      current.error === undefined &&
      current.items.length === items.length &&
      current.items.every((item, index) => {
        const candidate = items[index];
        return (
          item.key === candidate.key &&
          item.id === candidate.id &&
          item.kind === candidate.kind &&
          item.name === candidate.name &&
          item.count === candidate.count
        );
      })
    ) {
      next[kind] = current;
    } else {
      next[kind].state = state;
    }
  }
  return next.movie === previous.movie && next.series === previous.series ? previous : next;
}

const initialSearch = (): Record<LibraryKind, LibraryList<LibraryItem>> => ({
  movie: emptyList(),
  series: emptyList(),
});
const emptySearchItemsByCategory = (): Record<LibraryKind, Record<string, LibraryItem[]>> => ({
  movie: {},
  series: {},
});
const indexItemsByCategory = (items: readonly LibraryItem[]) => {
  const indexed: Record<string, LibraryItem[]> = {};
  for (const item of items) {
    indexed[item.categoryKey] ??= [];
    indexed[item.categoryKey].push(item);
  }
  return indexed;
};

let selected: Playlist | undefined;
/** Whichever playlist is on, of either kind. Only its programme guides are asked for here. */
let active: Playlist | undefined;
let generation = 0;
const controllers = new Set<AbortController>();
const requests = new Map<string, Promise<void>>();
const idleRefreshes = new Map<string, () => void>();
const loadedSearches = new Set<string>();
const queryCache = new Map<string, SearchResults<LibraryItem>>();
const staleResources = new Set<string>();
const sessions = new Map<string, XtreamSession>();
const sessionRequests = new Map<string, Promise<XtreamSession>>();
let sessionController: AbortController | undefined;
let guideController: AbortController | undefined;
let guideChannelId = "";
/** Channels waiting for a playlist's guide, as last asked for. They share its one download. */
const playlistGuideRequests = new Map<string, Channel>();

const selectionKey = (playlist: Playlist) => `${playlist.id}:v${playlist.sourceVersion}`;
const cachePrefix = (playlist: Playlist) => `xtream:${playlist.id}:v${playlist.sourceVersion}`;
const categoryCacheKey = (playlist: Playlist, kind: LibraryKind, id: string) =>
  `${cachePrefix(playlist)}:${kind}-category:${id}`;
const detailCacheKey = (playlist: Playlist, kind: LibraryKind, id: string) =>
  `${cachePrefix(playlist)}:${kind}:${id}`;
const searchCacheKey = (playlist: Playlist, kind: LibraryKind) =>
  `${cachePrefix(playlist)}:${kind}-search`;
const stampKey = (key: string) => `openiptv.at.${key}`;
const fresh = (key: string) => Date.now() - (Number(read(stampKey(key))) || 0) < CACHE_TTL_MS;

function framesForIndex(
  kind: LibraryKind,
  current: Record<string, LibraryList<LibraryItem>>,
  grouped: Record<string, LibraryItem[]>,
): Record<string, LibraryList<LibraryItem>> {
  let next = current;
  for (const [key, frame] of Object.entries(current)) {
    if (!key.startsWith(`${kind}:`)) continue;
    const items = grouped[key] ?? [];
    if (
      (frame.state === "loaded" || frame.state === "empty") &&
      sameLibraryItems(frame.items, items)
    )
      continue;
    if (next === current) next = { ...current };
    next[key] = { state: items.length ? "loaded" : "empty", items };
  }
  return next;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "The provider request failed";
}

/**
 * A catalogue that outgrew its response ceiling ends in its own terminal state, so the row
 * can tell "too big to hold" apart from "failed to answer".
 */
function listFailure(error: unknown): LibraryLoadState {
  return error instanceof XtreamRequestError && error.reason === "too-large"
    ? "too-large"
    : "failed";
}

function categoryId(categoryKey: string, kind: LibraryKind): string {
  return categoryKey.startsWith(`${kind}:`) ? categoryKey.slice(kind.length + 1) : "";
}

export function withLibraryMetadata<T extends LibraryItem>(
  item: T,
  detail?: Pick<LibraryItem, "name" | "year">,
): T {
  const name = detail?.name || item.name;
  const year = detail?.year || item.year;
  return name === item.name && year === item.year ? item : { ...item, name, year };
}

function withLoadedMetadata(item: LibraryItem): LibraryItem {
  const state = useLibrary.getState();
  const detail =
    "streamId" in item
      ? state.movieDetails[item.key]?.value
      : state.seriesDetails[item.key]?.value;
  return withLibraryMetadata(item, detail);
}

function libraryItem(itemKey: string): LibraryItem | undefined {
  const state = useLibrary.getState();
  for (const frame of [
    ...Object.values(state.categoryItems),
    ...Object.values(state.searchItems),
  ]) {
    const item = frame.items.find((candidate) => candidate.key === itemKey);
    if (item) return withLoadedMetadata(item);
  }
  if (selected) {
    const prefix = `${selectionKey(selected)}:`;
    for (const [key, result] of queryCache) {
      if (!key.startsWith(prefix)) continue;
      const item = result.matches.find((candidate) => candidate.key === itemKey);
      if (item) return withLoadedMetadata(item);
    }
  }
  return undefined;
}

function providerId(itemKey: string, kind: LibraryKind): string {
  const item = libraryItem(itemKey);
  if (item) {
    return kind === "movie" ? (item as XtreamMovie).streamId : (item as XtreamSeries).seriesId;
  }
  const personal = usePersonal.getState();
  const progress = personal.progress.find(
    (entry): entry is ResolvedPlaybackProgress =>
      !("legacyOrder" in entry) &&
      (kind === "movie"
        ? entry.kind === "movie" && entry.itemKey === itemKey
        : entry.kind === "episode" && entry.parentKey === itemKey),
  );
  const progressProvider = kind === "movie" ? progress?.providerId : progress?.parentProviderId;
  const favourite = personal.favourites.find(
    (item) => item.itemKey === itemKey && item.kind === kind,
  );
  if (progressProvider || favourite?.providerId) {
    return progressProvider ?? favourite?.providerId ?? "";
  }
  if (kind === "movie" && (progress?.directSourceFingerprint || favourite?.providerId === "")) {
    return "";
  }
  const prefix = selected ? `xtream:${selected.id}:${kind}:` : "";
  return prefix && itemKey.startsWith(prefix) ? itemKey.slice(prefix.length) : "";
}

async function cached<T>(key: string): Promise<T | null> {
  const value = await readDisk(key);
  if (typeof value !== "string" && !(value instanceof Blob)) return null;
  try {
    const json = typeof value === "string" ? value : await new Response(value).text();
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/** Generated IDs alone do not prove that a cached provider detail contained any data. */
function hasDetailData(
  value: XtreamMovieDetail | XtreamSeriesDetail | null | undefined,
): boolean {
  if (!value || typeof value !== "object") return false;
  const metadata = value.metadata;
  if (
    !metadata ||
    !Array.isArray(metadata.backdrops) ||
    !Array.isArray(metadata.cast) ||
    !metadata.backdrops.every((field) => typeof field === "string") ||
    !metadata.cast.every((field) => typeof field === "string") ||
    ![
      metadata.rating,
      metadata.director,
      metadata.genre,
      metadata.releaseDate,
      metadata.country,
      metadata.ageRating,
    ].every((field) => typeof field === "string")
  )
    return false;
  if (
    "seriesId" in value &&
    (!Array.isArray(value.seasons) ||
      !Array.isArray(value.episodes) ||
      !value.episodes.every(
        (episode) =>
          episode &&
          typeof episode.episodeIdentity === "string" &&
          Number.isSafeInteger(episode.providerOrder) &&
          episode.metadata &&
          [
            episode.metadata.rating,
            episode.metadata.plot,
            episode.metadata.releaseDate,
            episode.metadata.image,
          ].every((field) => typeof field === "string"),
      ))
  )
    return false;
  if (
    [
      value.name,
      value.logo,
      value.plot,
      value.year,
      value.rating,
      value.cast,
      value.director,
      value.genre,
      value.releaseDate,
    ].some((field) => typeof field === "string" && field.trim().length > 0) ||
    value.metadata?.backdrops?.length
  )
    return true;
  if ("streamId" in value)
    return !!(value.extension || value.directSource || value.durationSeconds);
  return (
    (Array.isArray(value.seasons) && value.seasons.length > 0) ||
    (Array.isArray(value.episodes) && value.episodes.length > 0)
  );
}

function detailWithFallbacks<T extends XtreamMovieDetail | XtreamSeriesDetail>(
  detail: T,
  summary: LibraryItem | undefined,
): T {
  // Older cached details may still hold a whole credit list in one array entry.
  const cast = detail.metadata.cast.flatMap(splitCreditNames).slice(0, 10);
  const director = splitCreditNames(detail.metadata.director).join(", ");
  return {
    ...detail,
    name: detail.name || summary?.name || "",
    year: detail.year || summary?.year || "",
    logo: detail.logo || summary?.logo || "",
    cast: cast.join(", "),
    director,
    metadata: { ...detail.metadata, cast, director },
  };
}

function abortRequests() {
  generation += 1;
  sessionController?.abort();
  sessionController = undefined;
  sessionRequests.clear();
  guideController?.abort();
  guideController = undefined;
  guideChannelId = "";
  playlistGuideRequests.clear();
  playlistGuidesHeld.clear();
  cancelPlaylistGuides();
  for (const controller of controllers) controller.abort();
  controllers.clear();
  for (const cancel of idleRefreshes.values()) cancel();
  idleRefreshes.clear();
  loadedSearches.clear();
  queryCache.clear();
  staleResources.clear();
  requests.clear();
}

async function sessionFor(playlist: Playlist): Promise<XtreamSession> {
  if (playlist.source.kind !== "xtream")
    throw new Error("This playlist has no on demand library");
  const key = selectionKey(playlist);
  const held = sessions.get(key);
  if (held) return held;
  const pending = sessionRequests.get(key);
  if (pending) return pending;

  const owned = generation;
  const controller = new AbortController();
  sessionController = controller;
  const request = authenticateXtream(playlist.source, controller.signal)
    .then((session) => {
      if (
        controller.signal.aborted ||
        owned !== generation ||
        !selected ||
        selectionKey(selected) !== key
      )
        throw new DOMException("Aborted", "AbortError");
      sessions.set(key, session);
      return session;
    })
    .finally(() => {
      if (sessionRequests.get(key) === request) sessionRequests.delete(key);
      if (sessionController === controller) sessionController = undefined;
    });
  sessionRequests.set(key, request);
  return request;
}

export async function libraryPlaybackTarget(
  item: XtreamMovie | XtreamEpisode,
): Promise<XtreamStreamUrls> {
  const playlist = selected;
  if (!playlist) throw new Error("This playlist has no on demand library");
  /* A valid direct source is the provider's own address and beats a generated one. */
  if (item.directSource) {
    return playlist.source.kind === "xtream"
      ? buildXtreamDirectUrls(playlist.source, item)
      : { url: item.directSource };
  }
  if (playlist.source.kind !== "xtream")
    throw new Error("This playlist has no on demand library");
  const origin = sessions.get(selectionKey(playlist)) ?? xtreamLiveOrigin(playlist.source);
  if ("streamId" in item) {
    return buildXtreamMovieUrls(origin, item.streamId, item.extension);
  }
  if (!item.episodeId) throw new Error("This episode has no playable stream address");
  return buildXtreamEpisodeUrls(origin, item.episodeId, item.extension);
}

export async function libraryPlaybackUrl(item: XtreamMovie | XtreamEpisode): Promise<string> {
  return (await libraryPlaybackTarget(item)).url;
}

function deduplicate(frameKey: string, work: () => Promise<void>): Promise<void> {
  const held = requests.get(frameKey);
  if (held) return held;
  const request = work().finally(() => {
    if (requests.get(frameKey) === request) requests.delete(frameKey);
  });
  requests.set(frameKey, request);
  return request;
}

function refreshWhenIdle(key: string, owned: number, work: () => Promise<void>) {
  if (idleRefreshes.has(key)) return;
  const cancel = whenIdle(() => {
    idleRefreshes.delete(key);
    if (owned === generation) void work();
  }, 4000);
  idleRefreshes.set(key, cancel);
}

function catchupTarget(
  playlist: Playlist,
  session: XtreamSession,
  channel: Channel,
  programme: XtreamProgramme,
  now: number,
): PlaybackTarget | undefined {
  const metadata = channel.xtream;
  const start = programme.startTimestamp;
  const stop = programme.stopTimestamp;
  if (
    !metadata ||
    !programme.archived ||
    metadata.archiveDays < 1 ||
    start === undefined ||
    stop === undefined ||
    start >= stop ||
    stop > now ||
    start < now - metadata.archiveDays * 86400 ||
    !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(programme.start)
  )
    return undefined;
  const id = `xtream:${playlist.id}:catchup:${metadata.streamId}:${programme.id}`;
  const addresses = buildXtreamCatchupUrls(
    session,
    metadata.streamId,
    Math.ceil((stop - start) / 60),
    programme.start,
  );
  return {
    id,
    playlistId: playlist.id,
    mode: "finite",
    kind: "catchup",
    name: programme.title,
    group: channel.name,
    logo: channel.logo,
    ...addresses,
    progress: {
      itemKey: id,
      playlistId: playlist.id,
      kind: "catchup",
      categoryKey: metadata.categoryKey,
      name: programme.title,
      logo: channel.logo,
    },
  };
}

/** The recording of a finished programme on an M3U channel, where the playlist offers one. */
function recordingTarget(
  playlist: Playlist,
  channel: Channel,
  programme: XtreamProgramme,
  now: number,
): PlaybackTarget | undefined {
  const archive = channel.epg?.archive;
  const { startTimestamp: start, stopTimestamp: stop } = programme;
  if (
    !archive ||
    start === undefined ||
    stop === undefined ||
    start >= stop ||
    stop > now ||
    start < now - archive.days * 86400
  )
    return undefined;
  const addresses = archiveUrls(channel.url, archive, start, stop, now);
  if (!addresses) return undefined;
  // Never the channel id, which may be its address, and progress records outlive the playlist.
  const id = `m3u:${playlist.id}:catchup:${channel.sourceFingerprint ?? channel.number}:${start}`;
  return {
    id,
    playlistId: playlist.id,
    mode: "finite",
    kind: "catchup",
    name: programme.title,
    group: channel.name,
    logo: channel.logo,
    ...addresses,
    ...(addresses.fallbackUrl ? { fallbackOpensOnly: true } : {}),
    progress: {
      itemKey: id,
      playlistId: playlist.id,
      kind: "catchup",
      categoryKey: channel.categoryKey ?? channel.group,
      name: programme.title,
      logo: channel.logo,
    },
  };
}

/** A guide as the screens use it: in order, with what is on now and what comes after. */
function guideFrom(programmes: GuideProgramme[], now: number): ChannelGuide {
  const items = programmes.sort(
    (left, right) =>
      (left.startTimestamp ?? Number.MAX_SAFE_INTEGER) -
      (right.startTimestamp ?? Number.MAX_SAFE_INTEGER),
  );
  const current = items.find(
    (programme) =>
      programme.startTimestamp !== undefined &&
      programme.stopTimestamp !== undefined &&
      programme.startTimestamp <= now &&
      programme.stopTimestamp > now,
  );
  const nextAfter = current?.stopTimestamp ?? now;
  const next = items.find(
    (programme) =>
      programme !== current &&
      programme.startTimestamp !== undefined &&
      programme.startTimestamp >= nextAfter,
  );
  return {
    state: items.length ? "loaded" : "empty",
    items,
    ...(current ? { current } : {}),
    ...(next ? { next } : {}),
    fetchedAt: Date.now(),
  };
}

/** The recording as it is asked for now, since some addresses count back from the present. */
export function currentRecording(channel: Channel, programme: GuideProgramme) {
  if (channel.xtream || !active || !programme.target) return programme.target;
  return recordingTarget(active, channel, programme, Math.floor(Date.now() / 1000));
}

/** Without what plain objects inherit, since a playlist may call a channel anything. */
const noGuides = (): Record<string, ChannelGuide> => Object.create(null);

/** Days of programmes each, so the ones loaded longest ago go back to being on disk only. */
const PLAYLIST_GUIDES_HELD = 24;
/** Which those are, oldest first. An object would put ids that are numbers in their own order. */
const playlistGuidesHeld = new Set<string>();

function withPlaylistGuide(
  guides: Record<string, ChannelGuide>,
  channelId: string,
  guide: ChannelGuide,
): Record<string, ChannelGuide> {
  const next = Object.assign(noGuides(), guides, { [channelId]: guide });
  playlistGuidesHeld.delete(channelId);
  playlistGuidesHeld.add(channelId);
  for (const id of playlistGuidesHeld) {
    if (playlistGuidesHeld.size <= PLAYLIST_GUIDES_HELD) break;
    playlistGuidesHeld.delete(id);
    delete next[id];
  }
  return next;
}

/** What a movie index knows about one item, as the seed a progress record can be built from. */
const movieSeed = (playlistId: string, movie: XtreamMovie): PlaybackProgressSeed => {
  const fingerprint = directSourceFingerprint(movie.directSource);
  return {
    itemKey: movie.key,
    playlistId,
    kind: "movie",
    ...(movie.streamId ? { providerId: movie.streamId } : {}),
    ...(fingerprint ? { directSourceFingerprint: fingerprint } : {}),
    categoryKey: movie.categoryKey,
    ...(movie.extension !== undefined ? { extension: movie.extension } : {}),
    name: movie.name,
    logo: movie.logo,
  };
};

const episodeSeed = (
  playlistId: string,
  parent: XtreamSeries,
  episode: XtreamEpisode,
): PlaybackProgressSeed => ({
  itemKey: episode.key,
  legacyItemKeys: [`xtream:${playlistId}:episode:${episode.episodeIdentity}`],
  playlistId,
  kind: "episode",
  ...(episode.episodeId !== undefined ? { providerId: episode.episodeId } : {}),
  episodeIdentity: episode.episodeIdentity,
  ...(episode.directSourceFingerprint !== undefined
    ? { directSourceFingerprint: episode.directSourceFingerprint }
    : {}),
  categoryKey:
    !parent.categoryKey || parent.categoryKey === "series:"
      ? "series:__none__"
      : parent.categoryKey,
  ...(episode.extension !== undefined ? { extension: episode.extension } : {}),
  name: episode.name,
  logo: parent.logo,
  parentKey: parent.key,
  parentProviderId: parent.seriesId,
  parentName: parent.name,
  ...(episode.season !== undefined ? { season: episode.season } : {}),
  ...(episode.number !== undefined ? { episode: episode.number } : {}),
});

function summaryMovieDetail(movie: XtreamMovie): XtreamMovieDetail {
  return {
    ...movie,
    plot: "",
    cast: "",
    director: "",
    genre: "",
    releaseDate: movie.year,
    metadata: {
      backdrops: [],
      rating: movie.rating,
      cast: [],
      director: "",
      genre: "",
      releaseDate: movie.year,
      country: "",
      ageRating: "",
    },
  };
}

function seedFor(
  playlistId: string,
  item: XtreamMovie | XtreamEpisode,
  parent?: XtreamSeries,
): PlaybackProgressSeed | null {
  if ("streamId" in item) {
    return item.streamId || directSourceFingerprint(item.directSource)
      ? movieSeed(playlistId, item)
      : null;
  }
  if (!parent || (!item.episodeId && !item.directSourceFingerprint)) return null;
  return episodeSeed(playlistId, parent, item);
}

function continueWatching(
  progress: readonly PlaybackProgress[],
  playlistId: string,
  kind: LibraryKind,
): ResolvedPlaybackProgress[] {
  const resolved = progress.filter(
    (entry): entry is ResolvedPlaybackProgress =>
      !("legacyOrder" in entry) &&
      entry.playlistId === playlistId &&
      (kind === "movie" ? entry.kind === "movie" : entry.kind === "episode"),
  );
  if (kind === "movie") return resolved.sort((left, right) => right.updatedAt - left.updatedAt);
  const parents = new Map<string, ResolvedPlaybackProgress>();
  for (const entry of resolved) {
    const key = entry.parentKey;
    if (!key) continue;
    const previous = parents.get(key);
    if (!previous || previous.updatedAt < entry.updatedAt) parents.set(key, entry);
  }
  return [...parents.values()].sort((left, right) => right.updatedAt - left.updatedAt);
}

function playableEpisodes(detail: XtreamSeriesDetail): XtreamEpisode[] {
  return detail.episodes.filter(
    (episode) => !!episode.episodeId || !!episode.directSourceFingerprint,
  );
}

function continueForSeries(
  detail: XtreamSeriesDetail,
  lastPlayed: LastPlayed | null,
): SeriesContinueTarget | null {
  const episodes = playableEpisodes(detail);
  if (!episodes.length) return null;
  const progress = usePersonal
    .getState()
    .progress.filter(
      (entry): entry is ResolvedPlaybackProgress =>
        !("legacyOrder" in entry) &&
        entry.kind === "episode" &&
        entry.parentKey === detail.key &&
        episodes.some((episode) => episode.key === entry.itemKey),
    )
    .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  if (progress) {
    const episode = episodes.find((candidate) => candidate.key === progress.itemKey);
    if (episode) {
      return {
        episode,
        resumeAt: progress.seconds,
        ...(progress.duration !== undefined
          ? { remainingSeconds: Math.max(0, progress.duration - progress.seconds) }
          : {}),
        reason: "resume",
      };
    }
  }
  if (lastPlayed?.kind === "episode") {
    const index = episodes.findIndex((episode) => episode.key === lastPlayed.itemKey);
    if (index >= 0 && index + 1 < episodes.length) {
      return { episode: episodes[index + 1], resumeAt: 0, reason: "next" };
    }
    if (index === episodes.length - 1) {
      return { episode: episodes[0], resumeAt: 0, reason: "restart-series" };
    }
  }
  return { episode: episodes[0], resumeAt: 0, reason: "first" };
}

function resourceError(frame: LibraryList<unknown>): LibraryError | undefined {
  if (frame.state === "too-large") return "too-large";
  if (frame.state !== "failed") return undefined;
  const error = frame.error ?? "";
  if (/HTTP 401|authentication/i.test(error)) return "authentication";
  if (/HTTP 403|permission/i.test(error)) return "permission";
  if (/JSON|malformed/i.test(error)) return "malformed";
  return "network";
}

function sameLibraryItem(left: LibraryItem, right: LibraryItem): boolean {
  if (
    left.key !== right.key ||
    left.categoryKey !== right.categoryKey ||
    left.name !== right.name ||
    left.logo !== right.logo ||
    left.year !== right.year ||
    left.rating !== right.rating
  )
    return false;
  if ("streamId" in left && "streamId" in right) {
    return (
      left.streamId === right.streamId &&
      left.directSource === right.directSource &&
      left.extension === right.extension
    );
  }
  return "seriesId" in left && "seriesId" in right && left.seriesId === right.seriesId;
}

function sameLibraryItems(
  left: readonly LibraryItem[],
  right: readonly LibraryItem[],
): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => sameLibraryItem(item, right[index]))
  );
}

function favouriteItem(snapshot: FavouriteSnapshot): LibraryItem {
  if (snapshot.kind === "movie") {
    return {
      key: snapshot.itemKey,
      streamId: snapshot.providerId,
      categoryKey: snapshot.categoryKey,
      name: snapshot.name,
      logo: snapshot.logo,
      ...(snapshot.extension ? { extension: snapshot.extension } : {}),
      directSource: "",
      year: "",
      rating: "",
    };
  }
  return {
    key: snapshot.itemKey,
    seriesId: snapshot.providerId,
    categoryKey: snapshot.categoryKey,
    name: snapshot.name,
    logo: snapshot.logo,
    year: "",
    rating: "",
  };
}

function progressItem(entry: ResolvedPlaybackProgress): LibraryItem | null {
  if (entry.kind === "movie" && (entry.providerId || entry.directSourceFingerprint)) {
    return {
      key: entry.itemKey,
      streamId: entry.providerId ?? "",
      categoryKey: entry.categoryKey,
      name: entry.name,
      logo: entry.logo,
      ...(entry.extension ? { extension: entry.extension } : {}),
      directSource: "",
      year: "",
      rating: "",
    };
  }
  if (entry.kind === "episode" && entry.parentKey && entry.parentProviderId) {
    return {
      key: entry.parentKey,
      seriesId: entry.parentProviderId,
      categoryKey: entry.categoryKey,
      name: entry.parentName ?? entry.name,
      logo: entry.logo,
      year: "",
      rating: "",
    };
  }
  return null;
}

/** Resolve the movie records a complete index can prove, and drop the ones it disproves. */
function resolveMovieProgress(playlist: Playlist, items: readonly XtreamMovie[]) {
  const personal = usePersonal.getState();
  if (!personal.progress.some((entry) => "legacyOrder" in entry)) return;
  personal.resolveLegacyProgress(items.map((movie) => movieSeed(playlist.id, movie)));
  personal.removeAbsentLegacyProgress(
    playlist.id,
    "movie",
    new Set(items.map((movie) => movie.key)),
  );
}

/** Resolve the episode records one loaded series detail can prove; it proves nothing absent. */
function resolveEpisodeProgress(playlist: Playlist, detail: XtreamSeriesDetail) {
  const personal = usePersonal.getState();
  if (!personal.progress.some((entry) => "legacyOrder" in entry)) return;
  personal.resolveLegacyProgress(
    detail.episodes.map((episode) => episodeSeed(playlist.id, detail, episode)),
  );
}

/** Whether what is on has changed since, and with it which programmes can be played. */
const hasMovedOn = ({ current, next }: ChannelGuide) =>
  Date.now() / 1000 >= (current?.stopTimestamp ?? next?.startTimestamp ?? Infinity);

/**
 * The guide of an M3U channel.
 *
 * The first one asked for may wait minutes for a file that holds them all. Whoever else is
 * asked for in that time waits beside it, and what is on screen stays there meanwhile.
 */
async function loadFromPlaylist(playlist: Playlist, channel: Channel, force: boolean) {
  const { getState: get, setState: set } = useLibrary;
  const { guides, guideRevision } = get();
  const held = guides[channel.id];
  if (
    !force &&
    held?.fetchedAt &&
    Date.now() - held.fetchedAt <= GUIDE_TTL_MS &&
    !hasMovedOn(held)
  )
    return;
  const show = (guide: ChannelGuide) =>
    set({ guides: withPlaylistGuide(get().guides, channel.id, guide) });
  if (playlistGuideRequests.get(channel.id)?.epg === channel.epg) {
    // Let go of while it was on its way, and wanted again.
    if (!held) show({ state: "loading", items: [] });
    return;
  }
  // In place of one from before the playlist was refreshed, which may name another guide.
  playlistGuideRequests.set(channel.id, channel);
  // An answer for a channel left long ago would push out one that is being looked at.
  const isWanted = () =>
    playlistGuideRequests.get(channel.id) === channel && playlistGuidesHeld.has(channel.id);
  const answer = (guide: ChannelGuide) => {
    if (!isWanted()) return;
    // What was asked for before the last change is good to look at, and to be asked for again.
    show(guideRevision === get().guideRevision ? guide : { ...guide, fetchedAt: undefined });
  };
  if (!held?.items.length) show({ state: "loading", items: [] });
  const owned = generation;
  try {
    const programmes = await loadPlaylistGuide({
      playlistId: playlist.id,
      channel,
      channels: useLineup.getState().channels,
      force,
      onRefreshed: () => {
        if (owned === generation) get().outdateGuides();
      },
      isWanted,
    });
    const now = Math.floor(Date.now() / 1000);
    const items = programmes.map((programme): GuideProgramme => {
      const target = recordingTarget(playlist, channel, programme, now);
      return target ? { ...programme, target } : programme;
    });
    answer(guideFrom(items, now));
  } catch {
    // Said without the reason, which may name the address the guide came from.
    answer({ state: "failed", items: [] });
  }
  if (playlistGuideRequests.get(channel.id) === channel)
    playlistGuideRequests.delete(channel.id);
}

export const useLibrary = create<LibraryState>((set, get) => ({
  playlistId: "",
  sourceVersion: 0,
  categories: initialCategories(),
  categoriesReady: false,
  categoryItems: {},
  searchItems: initialSearch(),
  searchItemsByCategory: emptySearchItemsByCategory(),
  movieDetails: {},
  seriesDetails: {},
  guides: noGuides(),
  guideRevision: 0,

  selectPlaylist(playlist) {
    const nextKey = playlist ? selectionKey(playlist) : "";
    const currentKey = active ? selectionKey(active) : "";
    if (nextKey === currentKey) return;
    abortRequests();
    active = playlist;
    selected = playlist?.source.kind === "xtream" ? playlist : undefined;
    set({
      playlistId: selected?.id ?? "",
      sourceVersion: selected?.sourceVersion ?? 0,
      categories: initialCategories(),
      categoriesReady: false,
      categoryItems: {},
      searchItems: initialSearch(),
      searchItemsByCategory: emptySearchItemsByCategory(),
      movieDetails: {},
      seriesDetails: {},
      guides: noGuides(),
    });
  },

  adoptSession(playlist, session) {
    if (selected && selectionKey(selected) === selectionKey(playlist)) {
      sessions.set(selectionKey(playlist), session);
    }
  },

  adoptCategories(playlist, categories) {
    if (!selected || selectionKey(selected) !== selectionKey(playlist)) return;
    for (const category of categories) {
      if (category.kind !== "live" && category.count === 0)
        rememberCachedEmptyCategory(playlist, category.key);
    }
    const previous = get();
    const next = categoryListsFor(categories, previous.categories);
    if (next !== previous.categories || !previous.categoriesReady) {
      set({ categories: next, categoriesReady: true });
    }
  },

  adoptCategoryItems(playlist, kind, categoryKey, items) {
    if (!selected || selectionKey(selected) !== selectionKey(playlist)) return;
    if (get().categoryItems[categoryKey]?.items === items) return;
    const indexed = loadedSearches.has(`${selectionKey(playlist)}:${kind}`);
    const index = indexed
      ? [
          ...get().searchItems[kind].items.filter((item) => item.categoryKey !== categoryKey),
          ...items.filter((item) => item.categoryKey === categoryKey),
        ]
      : null;
    set({
      categoryItems: {
        ...get().categoryItems,
        [categoryKey]: { state: items.length ? "loaded" : "empty", items },
      },
      ...(index
        ? {
            searchItems: {
              ...get().searchItems,
              [kind]: { state: index.length ? "loaded" : "empty", items: index },
            },
            searchItemsByCategory: {
              ...get().searchItemsByCategory,
              [kind]: indexItemsByCategory(index),
            },
          }
        : {}),
    });
  },

  async loadCategories(kind) {
    const playlist = selected;
    if (!playlist || get().categoriesReady) return;
    const frameKey = `categories:${kind}`;
    if (get().categories[kind].state === "loading") return requests.get(frameKey);
    return deduplicate(frameKey, async () => {
      const owned = generation;
      await loadEmptyCategories(playlist);
      if (owned !== generation) return;
      const key = `${cachePrefix(playlist)}:categories`;
      let showingCache = false;
      set({ categories: { ...get().categories, [kind]: { state: "loading", items: [] } } });
      const refresh = async () => {
        const controller = new AbortController();
        controllers.add(controller);
        try {
          const session = await sessionFor(playlist);
          const all = await loadXtreamCategories(session, controller.signal);
          if (owned !== generation || controller.signal.aborted) return;
          await adoptCategorySummaries(
            playlist,
            all
              .filter((category) => category.kind === "movie" || category.kind === "series")
              .map((category) => ({ ...category, channels: [] })),
          );
          if (owned !== generation || controller.signal.aborted) return;
          get().adoptCategories(playlist, all);
          void writeDisk(key, JSON.stringify(all), "catalogue");
          write(stampKey(key), String(Date.now()));
        } catch (error) {
          if (owned === generation && !controller.signal.aborted && !showingCache) {
            set({
              categories: {
                ...get().categories,
                [kind]: { state: "failed", items: [], error: message(error) },
              },
            });
          }
        } finally {
          controllers.delete(controller);
        }
      };
      const fromCache = await cached<XtreamCategory[]>(key);
      if (owned !== generation) return;
      if (fromCache) {
        showingCache = true;
        await adoptCategorySummaries(
          playlist,
          fromCache
            .filter((category) => category.kind === "movie" || category.kind === "series")
            .map((category) => ({ ...category, channels: [] })),
        );
        if (owned !== generation) return;
        get().adoptCategories(playlist, fromCache);
        if (!fresh(key)) refreshWhenIdle(key, owned, refresh);
        return;
      }
      await refresh();
    });
  },

  async loadCategory(kindOrKey: LibraryKind | string, maybeKey?: string) {
    const playlist = selected;
    const categoryKey = maybeKey ?? kindOrKey;
    const kind: LibraryKind | undefined = maybeKey
      ? (kindOrKey as LibraryKind)
      : categoryKey.startsWith("movie:")
        ? "movie"
        : categoryKey.startsWith("series:")
          ? "series"
          : undefined;
    if (!playlist || !kind) return;
    const indexState = get().searchItems[kind].state;
    if (indexState === "loading") return requests.get(`search:${kind}`);
    if (loadedSearches.has(`${selectionKey(playlist)}:${kind}`)) return;
    const current = get().categoryItems[categoryKey];
    if (current?.state === "loaded" || current?.state === "empty") return;
    if (current?.state === "loading") return requests.get(categoryKey);
    return deduplicate(categoryKey, async () => {
      const owned = generation;
      set({
        categoryItems: {
          ...get().categoryItems,
          [categoryKey]: { state: "loading", items: [] },
        },
      });
      const id = categoryId(categoryKey, kind);
      const key = categoryCacheKey(playlist, kind, id);
      let showingCache = false;
      const refresh = async () => {
        const controller = new AbortController();
        controllers.add(controller);
        const observation = observeCategory(playlist, categoryKey);
        try {
          const session = await sessionFor(playlist);
          const items =
            kind === "movie"
              ? await loadXtreamMovies(session, playlist.id, id, controller.signal)
              : await loadXtreamSeries(session, playlist.id, id, controller.signal);
          if (owned !== generation || controller.signal.aborted || !observation.isCurrent())
            return;
          const observationChanged = observation.commit(
            items.filter((item) => item.categoryKey === categoryKey).length,
          );
          const previous = get().categoryItems[categoryKey];
          if (
            !previous ||
            observationChanged ||
            (previous.state !== "loaded" && previous.state !== "empty") ||
            !sameLibraryItems(previous.items, items)
          ) {
            set({
              categoryItems: {
                ...get().categoryItems,
                [categoryKey]: { state: items.length ? "loaded" : "empty", items },
              },
            });
            void writeDisk(
              key,
              new Blob([JSON.stringify(items)], { type: "application/json" }),
              "catalogue",
            );
          }
          staleResources.delete(categoryKey);
          write(stampKey(key), String(categoryCacheTimestamp(playlist)));
        } catch (error) {
          if (owned === generation && !controller.signal.aborted && !showingCache) {
            set({
              categoryItems: {
                ...get().categoryItems,
                [categoryKey]: { state: "failed", items: [], error: message(error) },
              },
            });
          }
        } finally {
          controllers.delete(controller);
        }
      };
      const cacheCurrent = categoryCacheObservation(playlist, categoryKey);
      const fromCache = await cached<LibraryItem[]>(key);
      if (owned !== generation) return;
      if (!cacheCurrent()) {
        const latest = get().categoryItems[categoryKey];
        if (latest?.state === "loaded" || latest?.state === "empty") return;
        await refresh();
        return;
      }
      if (
        fromCache &&
        categoryCacheIsCurrent(playlist, Number(read(stampKey(key))) || 0) &&
        (!categoryWasEmpty(playlist, categoryKey) ||
          !fromCache.some((item) => item.categoryKey === categoryKey))
      ) {
        showingCache = true;
        if (!fromCache.some((item) => item.categoryKey === categoryKey))
          rememberCachedEmptyCategory(playlist, categoryKey);
        set({
          categoryItems: {
            ...get().categoryItems,
            [categoryKey]: { state: fromCache.length ? "loaded" : "empty", items: fromCache },
          },
        });
        if (!fresh(key)) {
          staleResources.add(categoryKey);
          refreshWhenIdle(key, owned, refresh);
        }
        return;
      }
      await refresh();
    });
  },

  async searchCatalogue(kind, query, signal) {
    const playlist = selected;
    if (!playlist || signal.aborted) throw new XtreamRequestError("aborted");
    const index = get().searchItems[kind];
    if (
      index.state === "loaded" ||
      (index.state === "empty" && loadedSearches.has(`${selectionKey(playlist)}:${kind}`))
    )
      return searchVodItems(index.items.map(withLoadedMetadata), query);
    const key = `${selectionKey(playlist)}:${kind}:${query.trim().toLowerCase()}`;
    const held = queryCache.get(key);
    if (held) {
      queryCache.delete(key);
      queryCache.set(key, held);
      return { ...held, matches: held.matches.map(withLoadedMetadata) };
    }
    const owned = generation;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    controllers.add(controller);
    try {
      const session = await sessionFor(playlist);
      if (controller.signal.aborted) throw new XtreamRequestError("aborted");
      const result = await searchXtreamCatalogue(
        session,
        playlist.id,
        kind,
        query,
        controller.signal,
      );
      if (owned !== generation || controller.signal.aborted)
        throw new XtreamRequestError("aborted");
      queryCache.set(key, result);
      while (queryCache.size > 6) queryCache.delete(queryCache.keys().next().value!);
      return { ...result, matches: result.matches.map(withLoadedMetadata) };
    } finally {
      controllers.delete(controller);
      signal.removeEventListener("abort", abort);
    }
  },

  async loadIndex(kind, _reason) {
    return get().loadSearch(kind);
  },

  async loadSearch(kind) {
    const playlist = selected;
    if (!playlist) return;
    const current = get().searchItems[kind];
    const owner = `${selectionKey(playlist)}:${kind}`;
    if (current.state === "loading" || loadedSearches.has(owner)) return;
    const frameKey = `search:${kind}`;
    return deduplicate(frameKey, async () => {
      const owned = generation;
      set({
        searchItems: { ...get().searchItems, [kind]: { state: "loading", items: [] } },
      });
      const key = searchCacheKey(playlist, kind);
      let showingCache = false;
      const refresh = async () => {
        const controller = new AbortController();
        controllers.add(controller);
        const observations = get().categories[kind].items.map((category) => ({
          key: category.key,
          observation: observeCategory(playlist, category.key),
        }));
        try {
          const session = await sessionFor(playlist);
          let items: LibraryItem[] =
            kind === "movie"
              ? await loadXtreamMovies(session, playlist.id, "", controller.signal)
              : await loadXtreamSeries(session, playlist.id, "", controller.signal);
          if (owned !== generation || controller.signal.aborted) return;
          const superseded = new Set(
            observations
              .filter(({ observation }) => !observation.isCurrent())
              .map(({ key }) => key),
          );
          if (superseded.size) {
            items = [
              ...items.filter((item) => !superseded.has(item.categoryKey)),
              ...[...superseded].flatMap((key) =>
                (get().categoryItems[key]?.items ?? []).filter(
                  (item) => item.categoryKey === key,
                ),
              ),
            ];
          }
          const grouped = indexItemsByCategory(items);
          let observationsChanged = false;
          for (const { key, observation } of observations)
            observationsChanged =
              observation.commit(grouped[key]?.length ?? 0) || observationsChanged;
          let categoryItems = framesForIndex(kind, get().categoryItems, grouped);
          if (observationsChanged) categoryItems = { ...categoryItems };
          loadedSearches.add(owner);
          const previous = get().searchItems[kind];
          const indexChanged =
            !previous ||
            (previous.state !== "loaded" && previous.state !== "empty") ||
            !sameLibraryItems(previous.items, items);
          if (indexChanged || categoryItems !== get().categoryItems) {
            set({
              categoryItems,
              searchItems: {
                ...get().searchItems,
                [kind]: { state: items.length ? "loaded" : "empty", items },
              },
              searchItemsByCategory: {
                ...get().searchItemsByCategory,
                [kind]: grouped,
              },
            });
            if (
              indexChanged &&
              kind === "movie" &&
              !controller.signal.aborted &&
              owned === generation
            ) {
              resolveMovieProgress(playlist, items as XtreamMovie[]);
            }
          }
          if (indexChanged) {
            void writeDisk(
              key,
              new Blob([JSON.stringify(items)], { type: "application/json" }),
              "catalogue",
            );
          }
          staleResources.delete(`${kind}:all`);
          write(stampKey(key), String(categoryCacheTimestamp(playlist)));
        } catch (error) {
          if (owned === generation && !controller.signal.aborted && !showingCache) {
            set({
              searchItems: {
                ...get().searchItems,
                [kind]: { state: listFailure(error), items: [], error: message(error) },
              },
            });
          }
        } finally {
          controllers.delete(controller);
        }
      };
      let fromCache = await cached<LibraryItem[]>(key);
      if (owned !== generation) return;
      if (fromCache && categoryCacheIsCurrent(playlist, Number(read(stampKey(key))) || 0)) {
        showingCache = true;
        const resident = Object.entries(get().categoryItems).filter(
          ([categoryKey, frame]) =>
            categoryKey.startsWith(`${kind}:`) &&
            (frame.state === "loaded" || frame.state === "empty") &&
            categoryHasObservation(playlist, categoryKey),
        );
        const residentKeys = new Set(resident.map(([categoryKey]) => categoryKey));
        fromCache = [
          ...fromCache.filter(
            (item) =>
              !residentKeys.has(item.categoryKey) &&
              !categoryWasEmpty(playlist, item.categoryKey),
          ),
          ...resident.flatMap(([key, frame]) =>
            frame.items.filter((item) => item.categoryKey === key),
          ),
        ];
        const grouped = indexItemsByCategory(fromCache);
        for (const category of get().categories[kind].items) {
          if (!grouped[category.key]?.length)
            rememberCachedEmptyCategory(playlist, category.key);
        }
        loadedSearches.add(owner);
        set({
          categoryItems: framesForIndex(kind, get().categoryItems, grouped),
          searchItems: {
            ...get().searchItems,
            [kind]: { state: fromCache.length ? "loaded" : "empty", items: fromCache },
          },
          searchItemsByCategory: {
            ...get().searchItemsByCategory,
            [kind]: grouped,
          },
        });
        if (kind === "movie") resolveMovieProgress(playlist, fromCache as XtreamMovie[]);
        if (!fresh(key)) {
          staleResources.add(`${kind}:all`);
          refreshWhenIdle(key, owned, refresh);
        }
        return;
      }
      await refresh();
    });
  },

  async loadMovie(movieKey) {
    const playlist = selected;
    if (!playlist) return;
    const current = get().movieDetails[movieKey];
    if (
      current?.state === "loading" ||
      (current?.state === "loaded" && hasDetailData(current.value))
    )
      return;
    return deduplicate(movieKey, async () => {
      const owned = generation;
      set({ movieDetails: { ...get().movieDetails, [movieKey]: { state: "loading" } } });
      let id = providerId(movieKey, "movie");
      if (!id) {
        let summary = libraryItem(movieKey);
        if (!summary) {
          await get().loadIndex("movie", "all");
          if (owned !== generation) return;
          summary = libraryItem(movieKey);
        }
        if (summary && "streamId" in summary && summary.directSource) {
          set({
            movieDetails: {
              ...get().movieDetails,
              [movieKey]: { state: "loaded", value: summaryMovieDetail(summary) },
            },
          });
          return;
        }
        id = providerId(movieKey, "movie");
      }
      if (!id) {
        set({
          movieDetails: {
            ...get().movieDetails,
            [movieKey]: { state: "failed", error: "Movie details are unavailable" },
          },
        });
        return;
      }
      const key = detailCacheKey(playlist, "movie", id);
      const refresh = async () => {
        const controller = new AbortController();
        controllers.add(controller);
        try {
          const session = await sessionFor(playlist);
          const detail = await loadXtreamMovieDetail(
            session,
            playlist.id,
            id,
            controller.signal,
          );
          if (owned !== generation || controller.signal.aborted) return;
          const summary = libraryItem(movieKey);
          const value = detailWithFallbacks(detail, summary);
          set({
            movieDetails: { ...get().movieDetails, [movieKey]: { state: "loaded", value } },
          });
          void writeDisk(key, JSON.stringify(value), "catalogue");
          write(stampKey(key), String(Date.now()));
        } catch (error) {
          if (
            owned === generation &&
            !controller.signal.aborted &&
            !hasDetailData(get().movieDetails[movieKey]?.value)
          ) {
            set({
              movieDetails: {
                ...get().movieDetails,
                [movieKey]: { state: "failed", error: message(error) },
              },
            });
          }
        } finally {
          controllers.delete(controller);
        }
      };
      const fromCache = await cached<XtreamMovieDetail>(key);
      if (owned !== generation) return;
      if (fromCache && hasDetailData(fromCache)) {
        const value = detailWithFallbacks(fromCache, libraryItem(movieKey));
        set({
          movieDetails: {
            ...get().movieDetails,
            [movieKey]: { state: "loaded", value },
          },
        });
        if (!fresh(key)) refreshWhenIdle(key, owned, refresh);
        return;
      }
      await refresh();
    });
  },

  async loadSeries(seriesKey) {
    const playlist = selected;
    if (!playlist) return;
    const current = get().seriesDetails[seriesKey];
    if (
      current?.state === "loading" ||
      (current?.state === "loaded" && hasDetailData(current.value))
    )
      return;
    return deduplicate(seriesKey, async () => {
      const owned = generation;
      set({ seriesDetails: { ...get().seriesDetails, [seriesKey]: { state: "loading" } } });
      const id = providerId(seriesKey, "series");
      if (!id) {
        set({
          seriesDetails: {
            ...get().seriesDetails,
            [seriesKey]: { state: "failed", error: "Series details are unavailable" },
          },
        });
        return;
      }
      const key = detailCacheKey(playlist, "series", id);
      const refresh = async () => {
        const controller = new AbortController();
        controllers.add(controller);
        try {
          const session = await sessionFor(playlist);
          const detail = await loadXtreamSeriesDetail(
            session,
            playlist.id,
            id,
            controller.signal,
          );
          if (owned !== generation || controller.signal.aborted) return;
          const summary = libraryItem(seriesKey);
          const value = detailWithFallbacks(detail, summary);
          set({
            seriesDetails: { ...get().seriesDetails, [seriesKey]: { state: "loaded", value } },
          });
          resolveEpisodeProgress(playlist, value);
          void writeDisk(key, JSON.stringify(value), "catalogue");
          write(stampKey(key), String(Date.now()));
        } catch (error) {
          if (
            owned === generation &&
            !controller.signal.aborted &&
            !hasDetailData(get().seriesDetails[seriesKey]?.value)
          ) {
            set({
              seriesDetails: {
                ...get().seriesDetails,
                [seriesKey]: { state: "failed", error: message(error) },
              },
            });
          }
        } finally {
          controllers.delete(controller);
        }
      };
      const fromCache = await cached<XtreamSeriesDetail>(key);
      if (owned !== generation) return;
      if (fromCache && hasDetailData(fromCache)) {
        const value = {
          ...detailWithFallbacks(fromCache, libraryItem(seriesKey)),
          seasons: [...fromCache.seasons].sort(compareXtreamSeasonKeys),
        };
        set({
          seriesDetails: {
            ...get().seriesDetails,
            [seriesKey]: { state: "loaded", value },
          },
        });
        resolveEpisodeProgress(playlist, value);
        if (!fresh(key)) refreshWhenIdle(key, owned, refresh);
        return;
      }
      await refresh();
    });
  },

  categoryCountFor(kind, categoryKey, declared) {
    const state = get();
    const owner = { id: state.playlistId, sourceVersion: state.sourceVersion };
    if (categoryWasEmpty(owner, categoryKey)) return 0;
    const indexed = !!selected && loadedSearches.has(`${selectionKey(selected)}:${kind}`);
    const indexedItems = indexed ? state.searchItemsByCategory[kind][categoryKey] : undefined;
    const effectiveDeclared =
      declared === 0 && indexedItems?.length && categoryHasObservation(owner, categoryKey)
        ? undefined
        : declared;
    return knownCategoryCount(
      categoryKey,
      effectiveDeclared,
      state.categoryItems[categoryKey],
      indexed ? state.searchItems[kind].state : undefined,
      indexedItems,
    );
  },

  categoriesFor(kind, includeHidden = false) {
    const personal = usePersonal.getState();
    const rows: VodCategoryRow[] = [];
    const continued = continueWatching(personal.progress, get().playlistId, kind);
    if (continued.length) {
      rows.push({
        key: `${kind}:continue`,
        source: "continue",
        name: "Continue watching",
        count: continued.length,
      });
    }
    const favourites = personal.favourites.filter(
      (item) => item.playlistId === get().playlistId && item.kind === kind,
    );
    if (favourites.length) {
      rows.push({
        key: `${kind}:favourites`,
        source: "favourites",
        name: "Favourites",
        count: favourites.length,
      });
    }
    const effective = useLineup.getState();
    const providerCategories = get().categories[kind].items;
    const providerByKey = new Map(providerCategories.map((item) => [item.key, item]));
    const categories =
      effective.playlistId === get().playlistId
        ? effective.categories.filter(
            (category) => category.kind === kind && (includeHidden || !category.hidden),
          )
        : providerCategories;
    for (const category of categories) {
      const provider = providerByKey.get(category.key);
      const count = get().categoryCountFor(kind, category.key, provider?.count);
      rows.push({
        key: category.key,
        source: "provider",
        name: category.name,
        ...("hidden" in category && category.hidden === true ? { hidden: true } : {}),
        ...(count !== undefined ? { count } : {}),
      });
    }
    return rows;
  },

  itemsFor(kind, categoryKey) {
    if (categoryKey === `${kind}:continue`) {
      const value = continueWatching(usePersonal.getState().progress, get().playlistId, kind)
        .map(progressItem)
        .filter((item): item is LibraryItem => item !== null)
        .map(withLoadedMetadata);
      return { state: value.length ? "loaded" : "empty", value, stale: false };
    }
    if (categoryKey === `${kind}:favourites`) {
      const value = usePersonal
        .getState()
        .favourites.filter((item) => item.playlistId === get().playlistId && item.kind === kind)
        .map(favouriteItem)
        .map(withLoadedMetadata);
      return {
        state: value.length ? "loaded" : "empty",
        value: orderedCategoryItems(
          categoryKey,
          value,
          (item) => item.key,
          (item) => item.name,
          (item) => ({ rating: item.rating, year: item.year }),
        ),
        stale: false,
      };
    }
    const index = get().searchItems[kind];
    const indexed = !!selected && loadedSearches.has(`${selectionKey(selected)}:${kind}`);
    const indexedItems = indexed ? (get().searchItemsByCategory[kind][categoryKey] ?? []) : [];
    const frame: LibraryList<LibraryItem> | undefined =
      categoryKey === `${kind}:all`
        ? index
        : indexed
          ? {
              ...index,
              state: index.state === "loaded" && !indexedItems.length ? "empty" : index.state,
              items: indexedItems,
            }
          : get().categoryItems[categoryKey];
    if (!frame) return { state: "idle", value: [], stale: false };
    return {
      state: frame.state === "too-large" ? "failed" : frame.state,
      value: orderedCategoryItems(
        categoryKey,
        frame.items.map(withLoadedMetadata),
        (item) => item.key,
        (item) => item.name,
        (item) => ({ rating: item.rating, year: item.year }),
      ),
      stale: staleResources.has(categoryKey) || (indexed && staleResources.has(`${kind}:all`)),
      ...(resourceError(frame) ? { error: resourceError(frame) } : {}),
    };
  },

  progressSeedFor(item, parent) {
    return selected ? seedFor(selected.id, item, parent) : null;
  },

  continueWatchingFor(playlistId, kind) {
    return continueWatching(usePersonal.getState().progress, playlistId, kind);
  },

  seriesContinueFor(detail, lastPlayed) {
    return continueForSeries(detail, lastPlayed);
  },

  async loadGuide(channel, force = false) {
    const playlist = active;
    const metadata = channel.xtream;
    if (!playlist || !hasProgrammeGuide(channel)) return;
    if (!metadata) {
      // While another playlist loads, the screens still show the channels of the last one.
      if (useLineup.getState().playlistId !== playlist.id) return;
      return loadFromPlaylist(playlist, channel, force);
    }
    if (metadata.playlistId !== playlist.id) return;
    const held = get().guides[channel.id];
    if (held?.fetchedAt && Date.now() - held.fetchedAt <= GUIDE_TTL_MS) return;
    if (guideChannelId === channel.id && guideController) return;

    if (guideController) {
      guideController.abort();
      const abandoned = get().guides[guideChannelId];
      if (abandoned?.state === "loading") {
        set({ guides: { ...get().guides, [guideChannelId]: emptyGuide() } });
      }
    }
    const controller = new AbortController();
    guideController = controller;
    guideChannelId = channel.id;
    const owned = generation;
    set({
      guides: {
        ...get().guides,
        [channel.id]: { state: "loading", items: held?.items ?? [] },
      },
    });
    try {
      const session = await sessionFor(playlist);
      if (controller.signal.aborted || owned !== generation) return;
      const programmes = await loadXtreamGuide(session, metadata.streamId, controller.signal);
      if (controller.signal.aborted || owned !== generation) return;
      const now = Math.floor(Date.now() / 1000);
      const items = programmes.map((programme): GuideProgramme => {
        const target = catchupTarget(playlist, session, channel, programme, now);
        return target ? { ...programme, target } : programme;
      });
      set({ guides: { ...get().guides, [channel.id]: guideFrom(items, now) } });
    } catch (error) {
      if (!controller.signal.aborted && owned === generation) {
        set({
          guides: {
            ...get().guides,
            [channel.id]: { state: "failed", items: [], error: message(error) },
          },
        });
      }
    } finally {
      if (guideController === controller) {
        guideController = undefined;
        guideChannelId = "";
      }
    }
  },

  outdateGuides() {
    const guides = noGuides();
    for (const [id, guide] of Object.entries(get().guides)) {
      guides[id] = { ...guide, fetchedAt: undefined };
    }
    set({ guides, guideRevision: get().guideRevision + 1 });
  },

  guideFor(channelId) {
    return get().guides[channelId] ?? emptyGuide();
  },

  async retry(frameKey) {
    if (frameKey === "categories:movie" || frameKey === "categories:series") {
      const kind = frameKey.slice("categories:".length) as LibraryKind;
      set({ categories: { ...get().categories, [kind]: emptyList() }, categoriesReady: false });
      return get().loadCategories(kind);
    }
    if (frameKey === "search:movie" || frameKey === "search:series") {
      const kind = frameKey.slice("search:".length) as LibraryKind;
      loadedSearches.delete(`${selected ? selectionKey(selected) : ""}:${kind}`);
      set({
        searchItems: { ...get().searchItems, [kind]: emptyList() },
        searchItemsByCategory: {
          ...get().searchItemsByCategory,
          [kind]: {},
        },
      });
      return get().loadSearch(kind);
    }
    if (frameKey === "movie:all" || frameKey === "series:all") {
      const kind = frameKey.slice(0, frameKey.indexOf(":")) as LibraryKind;
      loadedSearches.delete(`${selected ? selectionKey(selected) : ""}:${kind}`);
      set({
        searchItems: { ...get().searchItems, [kind]: emptyList() },
        searchItemsByCategory: {
          ...get().searchItemsByCategory,
          [kind]: {},
        },
      });
      return get().loadSearch(kind);
    }
    if (frameKey.startsWith("movie:") || frameKey.startsWith("series:")) {
      const categoryItems = { ...get().categoryItems };
      delete categoryItems[frameKey];
      set({ categoryItems });
      return get().loadCategory(frameKey);
    }
    if (frameKey.includes(":movie:")) {
      set({ movieDetails: { ...get().movieDetails, [frameKey]: { state: "empty" } } });
      return get().loadMovie(frameKey);
    }
    if (frameKey.includes(":series:")) {
      set({ seriesDetails: { ...get().seriesDetails, [frameKey]: { state: "empty" } } });
      return get().loadSeries(frameKey);
    }
  },

  clear() {
    abortRequests();
    active = undefined;
    selected = undefined;
    set({
      playlistId: "",
      sourceVersion: 0,
      categories: initialCategories(),
      categoriesReady: false,
      categoryItems: {},
      searchItems: initialSearch(),
      searchItemsByCategory: emptySearchItemsByCategory(),
      movieDetails: {},
      seriesDetails: {},
      guides: noGuides(),
    });
  },
}));
