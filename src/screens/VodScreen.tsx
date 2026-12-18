import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Icon } from "../components/Icon";
import { NavigationGuide, type Guide } from "../components/KeyGuide";
import { PlaybackDetails } from "../components/playback/PlaybackDetails";
import { PosterGrid, type PosterItem } from "../components/vod/PosterGrid";
import { VodCategoryRail } from "../components/vod/VodCategoryRail";
import { EpisodeList, isPlayableEpisode } from "../components/vod/EpisodeList";
import { seriesActions, SeriesDetails } from "../components/vod/SeriesDetails";
import { movieActions, VodDetails } from "../components/vod/VodDetails";
import { VodSearch } from "../components/vod/VodSearch";
import { pointerOnly } from "../hooks/usePointerAwake";
import { useLocale } from "../hooks/useLocale";
import { KEY } from "../hooks/useRemote";
import { LIST_BOUNDARY_STEP } from "../hooks/useListAcceleration";
import { useLongPress } from "../hooks/useLongPress";
import {
  useVodNavigation,
  type VodNavigation,
  type VodNavigationState,
  type VodOrigin,
} from "../hooks/useVodNavigation";
import { posterColumnsForViewport } from "../hooks/useWindowed";
import { orderedItems, type LineupOrderMode } from "../services/lineup";
import { recordFromEntries } from "../services/record";
import { searchNamedItems, searchVodItems, type SearchResults } from "../services/search";
import type { AppMode, SurfaceKeyHandler } from "../services/surfaceStack";
import type {
  XtreamCategory,
  XtreamEpisode,
  XtreamMovieDetail,
  XtreamSeriesDetail,
} from "../services/xtream";
import type { PlaybackProgressSeed } from "../types";
import {
  type LibraryItem,
  type LibraryKind,
  type LibraryList,
  type LibraryResource,
  type VodCategoryRow,
  useLibrary,
  withLibraryMetadata,
} from "../stores/library";
import { applyLineupMutation, useLineup } from "../stores/lineup";
import {
  type FavouriteSnapshot,
  type ResolvedPlaybackProgress,
  usePersonal,
} from "../stores/personal";
import { useSettings, type Playlist } from "../stores/settings";

export interface VodScreenHandle {
  handleKey: SurfaceKeyHandler;
  closeDetails: () => void;
  closeSearch: () => void;
  restoreOrigin: (origin: VodOrigin) => void;
}

export interface VodPlaybackRequest {
  kind: "movie" | "episode";
  itemKey: string;
  name: string;
  categoryName: string;
  poster: string;
  year: string;
  rating: string;
  directSource: string;
  extension?: string;
  providerId?: string;
  resumeAt: number;
  restart: boolean;
  progress: PlaybackProgressSeed;
  origin: VodOrigin;
  siblingKeys: string[];
}

export interface VodScreenProps {
  mode: "movie" | "series";
  playlist: Playlist;
  scale: number;
  active: boolean;
  visible: boolean;
  catalogueReady?: boolean;
  playbackPending: boolean;
  onCancelPending: () => void;
  onAppNavigationFocus: () => void;
  onContentFocus?: () => void;
  onAnnounce?: (message: string) => void;
  searchRequest: { id: number; mode: AppMode; open: boolean };
  onSearchClosed?: (mode: AppMode, requestId: number) => void;
  onPageReady?: (mode: "movie" | "series") => void;
  onDetailsOpenChange?: (open: boolean) => void;
  onInfoOpenChange?: (open: boolean) => void;
  onPageTransition?: (commit: () => void) => void;
  onModeChange: (mode: AppMode) => void;
  onSettings: () => void;
  onReturnLive: () => void;
  onRequestExit: () => void;
  onPlay: (request: VodPlaybackRequest) => void;
}

const HIDDEN_PROGRESS: ResolvedPlaybackProgress[] = [];
const EMPTY_FAVOURITES: FavouriteSnapshot[] = [];
const EMPTY_VOD_CATEGORIES: VodCategoryRow[] = [];
const EMPTY_LIBRARY_RESOURCE: LibraryResource<LibraryItem[]> = {
  state: "idle",
  value: [],
  stale: false,
};
const EMPTY_LIBRARY_CATEGORIES: Record<LibraryKind, LibraryList<XtreamCategory>> = {
  movie: { state: "empty", items: [] },
  series: { state: "empty", items: [] },
};
const EMPTY_LIBRARY_CATEGORY_ITEMS: Record<string, LibraryList<LibraryItem>> = {};
const EMPTY_LIBRARY_SEARCH_ITEMS: Record<LibraryKind, LibraryList<LibraryItem>> = {
  movie: { state: "empty", items: [] },
  series: { state: "empty", items: [] },
};
export type VodSort =
  | "provider"
  | "title"
  | "rating"
  | "release-date"
  | "last-watched"
  | "custom";

const VOD_SORT_LABELS = {
  provider: "vod.sortProvider",
  title: "vod.sortTitle",
  rating: "vod.sortRating",
  "release-date": "vod.sortReleaseDate",
  "last-watched": "vod.sortLastWatched",
  custom: "lineup.orderCustom",
} as const;

type VodViewItem = Pick<LibraryItem, "key" | "name" | "rating" | "year">;

export function availableVodSorts(items: readonly VodViewItem[]): VodSort[] {
  const options: VodSort[] = ["provider"];
  if (items.some((item) => item.name.trim())) options.push("title");
  if (items.some((item) => Number(item.rating) > 0)) options.push("rating");
  if (items.some((item) => /^\d{4}/.test(item.year))) options.push("release-date");
  return options;
}

export function applyVodView<T extends VodViewItem>(items: readonly T[], sort: VodSort): T[] {
  return orderedItems(
    items,
    sort === "title" ? "alphabetical" : sort === "last-watched" ? "provider" : sort,
    "en",
    [],
    (item) => item.key,
    (item) => item.name,
    undefined,
    (item) => ({ rating: item.rating, year: item.year }),
  );
}

const searchColumnsForViewport = (width: number) =>
  width < 1080 ? 1 : width < 1280 ? 2 : posterColumnsForViewport(width);

const posterItems = (
  items: readonly LibraryItem[],
  favourites: ReadonlySet<string>,
  progress: ReadonlyMap<string, ResolvedPlaybackProgress>,
  metadataFor?: (item: LibraryItem) => string,
): PosterItem[] =>
  items.map((item) => {
    const saved = progress.get(item.key);
    return {
      key: item.key,
      kind: "streamId" in item ? "movie" : "series",
      title: item.name,
      poster: item.logo,
      metadata: metadataFor ? metadataFor(item) : item.year,
      rating: item.rating,
      favourite: favourites.has(item.key),
      ...(saved?.duration
        ? { progressPercent: Math.round((saved.seconds / saved.duration) * 100) }
        : {}),
    };
  });

export const VodScreen = forwardRef<VodScreenHandle, VodScreenProps>(function VodScreen(
  {
    mode,
    playlist,
    scale,
    active,
    visible,
    catalogueReady = true,
    playbackPending,
    onCancelPending,
    onAppNavigationFocus,
    onContentFocus,
    onAnnounce,
    searchRequest,
    onSearchClosed,
    onPageReady,
    onDetailsOpenChange,
    onInfoOpenChange,
    onPageTransition,
    onModeChange,
    onSettings,
    onReturnLive,
    onRequestExit,
    onPlay,
  },
  ref,
) {
  const { locale, direction, number, t } = useLocale();
  const inlineStart = direction === "rtl" ? KEY.RIGHT : KEY.LEFT;
  const inlineEnd = direction === "rtl" ? KEY.LEFT : KEY.RIGHT;
  const kind: LibraryKind = mode;
  const libraryCategories = useLibrary((state) =>
    visible ? state.categories : EMPTY_LIBRARY_CATEGORIES,
  );
  const categoriesReady = useLibrary(
    (state) =>
      visible &&
      state.playlistId === playlist.id &&
      (state.categoriesReady || state.categories[kind].state === "failed"),
  );
  const libraryCategoryItems = useLibrary((state) =>
    visible ? state.categoryItems : EMPTY_LIBRARY_CATEGORY_ITEMS,
  );
  const librarySearchItems = useLibrary((state) =>
    visible ? state.searchItems : EMPTY_LIBRARY_SEARCH_ITEMS,
  );
  const movieDetails = useLibrary((state) => state.movieDetails);
  const seriesDetails = useLibrary((state) => state.seriesDetails);
  const detailsForMode = mode === "movie" ? movieDetails : seriesDetails;
  const categoriesFor = useLibrary((state) => state.categoriesFor);
  const itemsFor = useLibrary((state) => state.itemsFor);
  const loadCategories = useLibrary((state) => state.loadCategories);
  const loadCategoryFromLibrary = useLibrary((state) => state.loadCategory);
  const loadIndex = useLibrary((state) => state.loadIndex);
  const searchCatalogue = useLibrary((state) => state.searchCatalogue);
  const loadMovie = useLibrary((state) => state.loadMovie);
  const loadSeries = useLibrary((state) => state.loadSeries);
  const progressSeedFor = useLibrary((state) => state.progressSeedFor);
  const retry = useLibrary((state) => state.retry);
  const selectPlaylist = useLibrary((state) => state.selectPlaylist);
  const seriesContinueFor = useLibrary((state) => state.seriesContinueFor);
  const library = useMemo(
    () => ({
      categoriesFor,
      itemsFor,
      loadCategories,
      loadCategory: loadCategoryFromLibrary,
      loadIndex,
      loadMovie,
      loadSeries,
      movieDetails,
      progressSeedFor,
      retry,
      selectPlaylist,
      seriesContinueFor,
      seriesDetails,
      libraryCategories,
      libraryCategoryItems,
      librarySearchItems,
    }),
    [
      categoriesFor,
      itemsFor,
      libraryCategories,
      libraryCategoryItems,
      librarySearchItems,
      loadCategories,
      loadCategoryFromLibrary,
      loadIndex,
      loadMovie,
      loadSeries,
      movieDetails,
      progressSeedFor,
      retry,
      selectPlaylist,
      seriesContinueFor,
      seriesDetails,
    ],
  );
  const favourites = usePersonal((state) => (visible ? state.favourites : EMPTY_FAVOURITES));
  const progress = usePersonal((state) => (visible ? state.progress : HIDDEN_PROGRESS));
  const lastPlayed = usePersonal((state) => (visible ? state.lastPlayed : null));
  const toggleFavourite = usePersonal((state) => state.toggleFavourite);
  const lineupRevision = useLineup((state) => (visible ? state.revision : 0));
  const [revealHidden, setRevealHidden] = useState(false);
  const [softHidden, setSoftHidden] = useState<string[]>([]);
  useEffect(() => {
    setRevealHidden(false);
    setSoftHidden([]);
  }, [mode, playlist.id]);
  const hideEmptyCategories = useSettings((state) => state.hideEmptyCategories);
  const movieInfoOverflow = false;
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [queryReply, setQueryReply] = useState<{
    kind: LibraryKind;
    query: string;
    resource: LibraryResource<LibraryItem[]>;
    result: SearchResults<LibraryItem>;
  } | null>(null);
  const [posterColumns, setPosterColumns] = useState(() =>
    posterColumnsForViewport(window.innerWidth),
  );
  const [searchColumns, setSearchColumns] = useState(() =>
    searchColumnsForViewport(window.innerWidth),
  );
  const [cataloguePopup, setCataloguePopup] = useState(false);
  const [popupIndex, setPopupIndex] = useState(0);
  const pendingSortReset = useRef<{
    mode: "movie" | "series";
    categoryKey: string;
    sort: VodSort;
  } | null>(null);
  const favouriteKeys = useMemo(
    () =>
      new Set(
        favourites
          .filter((item) => item.playlistId === playlist.id)
          .map((item) => item.itemKey),
      ),
    [favourites, playlist.id],
  );
  const progressByKey = useMemo(() => {
    const resolved = new Map<string, ResolvedPlaybackProgress>();
    for (const entry of progress) {
      if ("legacyOrder" in entry || entry.playlistId !== playlist.id) continue;
      const key =
        mode === "series" && entry.kind === "episode" ? entry.parentKey : entry.itemKey;
      if (!key) continue;
      const previous = resolved.get(key);
      if (!previous || previous.updatedAt < entry.updatedAt) resolved.set(key, entry);
    }
    return resolved;
  }, [mode, progress, playlist.id]);
  const navigationRef = useRef<VodNavigation | null>(null);
  const catalogueActionsRef = useRef<HTMLDivElement>(null);
  const readyDetail = useRef("");
  const loadedMode = useRef<"movie" | "series">(mode);
  const {
    categories,
    categoryNames,
    categoryKeys,
    categoryResources,
    viewedItemsByCategory,
    itemKeysByCategory,
  } = useMemo(() => {
    // biome-ignore lint/correctness/useExhaustiveDependencies: The getters read catalogue resources, personal overlays, lineup order and locale outside their arguments.
    const allCategories = visible ? categoriesFor(kind, true) : EMPTY_VOD_CATEGORIES;
    const retained = new Set(softHidden);
    const categories = allCategories.filter(
      (category) =>
        (!category.hidden || revealHidden || retained.has(category.key)) &&
        (!hideEmptyCategories || category.count !== 0),
    );
    const categoryResources = recordFromEntries(
      categories.map((category) => [category.key, itemsFor(kind, category.key)] as const),
    );
    const viewedItemsByCategory = recordFromEntries(
      Object.entries(categoryResources).map(
        ([key, resource]) => [key, resource.value] as const,
      ),
    );
    const itemKeysByCategory = recordFromEntries(
      Object.entries(viewedItemsByCategory).map(
        ([key, items]) => [key, items.map((item) => item.key)] as const,
      ),
    );
    return {
      categories,
      categoryNames: new Map(allCategories.map((category) => [category.key, category.name])),
      categoryKeys: categories.map((category) => category.key),
      categoryResources,
      viewedItemsByCategory,
      itemKeysByCategory,
    };
  }, [
    visible,
    kind,
    categoriesFor,
    itemsFor,
    libraryCategories,
    libraryCategoryItems,
    librarySearchItems,
    detailsForMode,
    favourites,
    progress,
    lastPlayed,
    lineupRevision,
    locale,
    hideEmptyCategories,
    revealHidden,
    softHidden,
  ]);

  const hintedDetailKey = navigationRef.current?.state.details?.itemKey ?? "";
  const hintedDetailResource =
    mode === "movie"
      ? library.movieDetails[hintedDetailKey]
      : library.seriesDetails[hintedDetailKey];
  const hintedMovie = library.movieDetails[hintedDetailKey]?.value;
  const hintedSeries = library.seriesDetails[hintedDetailKey]?.value;
  const hintedProgress = useMemo(
    () =>
      hintedDetailKey
        ? progress.find(
            (entry): entry is ResolvedPlaybackProgress =>
              !("legacyOrder" in entry) && entry.itemKey === hintedDetailKey,
          )
        : undefined,
    [hintedDetailKey, progress],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: seriesContinueFor reads current personal progress outside its arguments.
  const hintedContinue = useMemo(
    () => (hintedSeries ? seriesContinueFor(hintedSeries, lastPlayed) : null),
    [hintedSeries, lastPlayed, progress, seriesContinueFor],
  );
  const hintedSeason =
    navigationRef.current?.state.episodes?.selectedSeason ??
    hintedContinue?.episode.seasonKey ??
    hintedSeries?.seasons[0] ??
    "unassigned";
  const episodeKeysBySeason = useMemo(
    () =>
      recordFromEntries(
        (hintedSeries?.seasons ?? []).map(
          (season) =>
            [
              String(season),
              (hintedSeries?.episodes ?? [])
                .filter((episode) => episode.seasonKey === season && isPlayableEpisode(episode))
                .map((episode) => episode.key),
            ] as const,
        ),
      ),
    [hintedSeries],
  );
  const hintedDisplayed =
    navigationRef.current?.state.displayedCategoryKey ?? categories[0]?.key ?? `${kind}:all`;
  const hintedResource =
    categoryResources[hintedDisplayed] ??
    (visible ? library.itemsFor(kind, hintedDisplayed) : EMPTY_LIBRARY_RESOURCE);
  const loadCategory = useCallback(
    (categoryKey: string) => {
      if (!categoryKey) return;
      if (categoryKey === `${kind}:all`) void library.loadIndex(kind, "all");
      else if (!categoryKey.endsWith(":continue") && !categoryKey.endsWith(":favourites")) {
        void library.loadCategory(kind, categoryKey);
      }
    },
    [kind, library.loadCategory, library.loadIndex],
  );

  const hintedQuery = navigationRef.current?.state.search?.applied ?? "";
  const searchIndex: LibraryResource<LibraryItem[]> =
    queryReply?.kind === kind &&
    (queryReply.resource.state === "loading" || queryReply.query === hintedQuery)
      ? queryReply.resource
      : { ...EMPTY_LIBRARY_RESOURCE, state: hintedQuery ? "loading" : "idle" };
  const searchForQuery = useMemo(() => {
    let cached:
      | { query: string; result: SearchResults<LibraryItem>; keys: string[] }
      | undefined;
    return (query: string) => {
      if (!cached || cached.query !== query) {
        const found =
          queryReply?.kind === kind && queryReply.query === query
            ? queryReply.result
            : searchVodItems(searchIndex.value, query);
        const result = {
          ...found,
          matches: found.matches.map((item) =>
            withLibraryMetadata(item, detailsForMode[item.key]?.value),
          ),
        };
        cached = { query, result, keys: result.matches.map((item) => item.key) };
      }
      return cached;
    };
  }, [kind, queryReply, searchIndex.value, detailsForMode]);
  const categorySearchForQuery = useMemo(() => {
    const searchable = categories.filter((category) => category.source === "provider");
    let cached:
      | { query: string; result: SearchResults<VodCategoryRow>; keys: string[] }
      | undefined;
    return (query: string) => {
      if (!cached || cached.query !== query) {
        const result = searchNamedItems(searchable, query);
        cached = { query, result, keys: result.matches.map((category) => category.key) };
      }
      return cached;
    };
  }, [categories]);
  const openSearchCategory = useCallback(
    (key: string) => {
      const index = categoryKeys.indexOf(key);
      if (index < 0) return;
      navigationRef.current?.closeSearch();
      navigationRef.current?.selectCategory(index);
    },
    [categoryKeys],
  );

  const categoryHeaderIndex = categories.findIndex(
    (category) => category.source === "provider" && category.key !== `${kind}:all`,
  );
  const navigation = useVodNavigation({
    active: active && visible,
    inputScope: playlist.id,
    mode,
    direction,
    onDetailsTransition: (commit) => {
      if (visible && active && onPageTransition) onPageTransition(commit);
      else commit();
    },
    headerKeys: ["live", "movie", "series", "search", "settings"],
    categoryKeys,
    categoryHeaderIndex,
    itemKeys: itemKeysByCategory[hintedDisplayed] ?? [],
    posterColumns: navigationRef.current?.state.search ? searchColumns : posterColumns,
    itemKeysByCategory,
    searchItemKeys: [],
    searchKeysForQuery: (query) => searchForQuery(query).keys,
    searchCategoryKeysForQuery: (query) => categorySearchForQuery(query).keys,
    seasons: hintedSeries?.seasons ?? [],
    episodeKeys: episodeKeysBySeason[String(hintedSeason)] ?? [],
    episodeKeysBySeason,
    initialSeason: hintedContinue?.episode.seasonKey,
    initialEpisodeKey: hintedContinue?.episode.key,
    detailActionCount:
      mode === "movie" && hintedMovie
        ? movieActions(hintedProgress, movieInfoOverflow).length
        : mode === "series" && hintedSeries
          ? seriesActions(hintedSeries, hintedContinue).length
          : 0,
    detailRetryAvailable:
      !!hintedDetailResource &&
      !["idle", "loading"].includes(hintedDetailResource.state) &&
      (hintedDetailResource.state === "failed" ||
        hintedDetailResource.state === "too-large" ||
        !hintedDetailResource.value),
    regionState:
      hintedResource.state === "failed"
        ? "failed"
        : hintedResource.state === "empty"
          ? "empty"
          : "loaded",
    searchRegionState: searchIndex.state,
    onCategorySettled: loadCategory,
    onQuerySettled: (query) => {
      if (!query.trim()) return;
      setQueryReply({
        kind,
        query,
        resource: { state: "loading", value: [], stale: false },
        result: { matches: [], total: 0 },
      });
      setSearchAttempt((attempt) => attempt + 1);
    },
    onPosterSettled: () => undefined,
    onActivate: (state) => {
      if (state.zone === "search-categories") {
        const category = categorySearchForQuery(state.search?.applied ?? "").result.matches[
          state.search?.categoryIndex ?? 0
        ];
        if (category) openSearchCategory(category.key);
        return;
      }
      if (state.zone === "header") {
        if (playbackPending) onCancelPending();
        if (state.headerControl === "live") onReturnLive();
        else if (state.headerControl === "movie" || state.headerControl === "series") {
          onModeChange(state.headerControl);
        } else if (state.headerControl === "search") {
          navigationRef.current?.openSearch();
        } else if (state.headerControl === "settings") onSettings();
        return;
      }
      if (state.zone === "grid" || state.zone === "search-grid") {
        const itemKey =
          state.zone === "search-grid" ? state.search?.itemKey : state.selectedItemKey;
        if (itemKey) navigationRef.current?.openDetails(itemKey);
        return;
      }
      if (state.zone === "detail-actions" && state.details) activateDetailAction(state);
      if (state.zone === "episode-list" && state.episodes) {
        const episode = seasonEpisodes.find((item) => item.key === state.episodes?.episodeKey);
        if (episode && isPlayableEpisode(episode)) activateEpisode(episode);
      }
    },
    onRetry: (state) => {
      if (state.search) setSearchAttempt((attempt) => attempt + 1);
      else void library.retry(state.displayedCategoryKey);
    },
    onRequestExit,
    onAppNavigationFocus,
    onSummaryScroll: (delta) => {
      const target = document.querySelector<HTMLElement>(".episode-preview-copy");
      if (target && Math.abs(delta) === LIST_BOUNDARY_STEP) {
        target.scrollTop = delta > 0 ? target.scrollHeight - target.clientHeight : 0;
        return;
      }
      target?.scrollBy({
        top: delta * 112,
        behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
    },
  });
  navigationRef.current = navigation;
  const selectedCategoryIndex = useMemo(
    () => categoryKeys.indexOf(navigation.state.selectedCategoryKey),
    [categoryKeys, navigation.state.selectedCategoryKey],
  );
  const rememberGridWindow = useCallback(
    (firstRow: number, visibleRows: number) =>
      navigation.rememberWindow(firstRow, false, visibleRows),
    [navigation.rememberWindow],
  );
  const rememberSearchWindow = useCallback(
    (firstRow: number, visibleRows: number) =>
      navigation.rememberWindow(firstRow, true, visibleRows),
    [navigation.rememberWindow],
  );

  const displayedKey =
    navigation.state.displayedCategoryKey || categories[0]?.key || `${kind}:all`;
  const lineupState = useLineup.getState();
  const orderMode = lineupState.playlistId === playlist.id
    ? lineupState.itemOrderModes[displayedKey] ?? "provider"
    : "provider";
  const selectedSort: VodSort =
    orderMode === "alphabetical" ? "title" : orderMode === "number" ? "provider" : orderMode;
  const categoryResource =
    categoryResources[displayedKey] ?? library.itemsFor(kind, displayedKey);
  const categoryItems = viewedItemsByCategory[displayedKey] ?? categoryResource.value;
  const appliedQuery = navigation.state.search?.applied ?? "";
  const searchResult = searchForQuery(appliedQuery).result;
  const categorySearchResult = categorySearchForQuery(appliedQuery).result;
  const searchCategoryRows = useMemo(
    () =>
      categorySearchResult.matches.map((category) => ({
        ...category,
        hidden: category.hidden ?? false,
      })),
    [categorySearchResult.matches],
  );
  const selectSearchCategory = useCallback(
    (index: number) => {
      const category = categorySearchResult.matches[index];
      if (category) openSearchCategory(category.key);
    },
    [categorySearchResult.matches, openSearchCategory],
  );
  const wheelSearchCategories = useCallback((direction: -1 | 1) => {
    const current = navigationRef.current;
    if (current?.state.search) {
      current.focusSearchCategory((current.state.search.categoryIndex ?? 0) + direction);
    }
  }, []);
  const searchResource: LibraryResource<LibraryItem[]> = {
    ...searchIndex,
    state:
      searchIndex.state === "loaded" && !searchResult.matches.length
        ? "empty"
        : searchIndex.state,
    value: searchResult.matches,
  };
  const cards = useMemo(
    () => posterItems(categoryItems, favouriteKeys, progressByKey),
    [categoryItems, favouriteKeys, progressByKey],
  );
  const searchCards = useMemo(
    () =>
      posterItems(
        searchResult.matches,
        favouriteKeys,
        progressByKey,
        (item) => categoryNames.get(item.categoryKey) || t("vod.uncategorised"),
      ),
    [categoryNames, favouriteKeys, progressByKey, searchResult.matches, t],
  );

  useEffect(() => {
    if (navigation.state.search || navigation.state.selectedItemKey || !categoryItems.length)
      return;
    navigationRef.current?.reconcileItems("");
  }, [categoryItems.length, navigation.state.search, navigation.state.selectedItemKey]);

  const detailKey = navigation.state.details?.itemKey ?? "";
  const movieDetail = library.movieDetails[detailKey];
  const movieState = movieDetail?.state ?? "idle";
  const detailResource: LibraryResource<XtreamMovieDetail | undefined> = {
    state: movieState === "too-large" ? "failed" : movieState,
    value: movieDetail?.value,
    stale: false,
    ...(movieState === "too-large" ? { error: "too-large" } : {}),
  };
  const detailProgress = progressByKey.get(detailKey);
  const seriesDetail = library.seriesDetails[detailKey];
  const seriesState = seriesDetail?.state ?? "idle";
  const seriesResource: LibraryResource<XtreamSeriesDetail | undefined> = {
    state: seriesState === "too-large" ? "failed" : seriesState,
    value: seriesDetail?.value,
    stale: false,
    ...(seriesState === "too-large" ? { error: "too-large" } : {}),
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: seriesContinueFor reads current personal progress outside its arguments.
  const continueTarget = useMemo(
    () =>
      seriesDetail?.value === hintedSeries
        ? hintedContinue
        : seriesDetail?.value
          ? seriesContinueFor(seriesDetail.value, lastPlayed)
          : null,
    [
      hintedContinue,
      hintedSeries,
      lastPlayed,
      progress,
      seriesContinueFor,
      seriesDetail?.value,
    ],
  );
  const selectedSeason =
    navigation.state.episodes?.selectedSeason ??
    continueTarget?.episode.seasonKey ??
    seriesDetail?.value?.seasons[0] ??
    "unassigned";
  const seasonEpisodes = useMemo(
    () =>
      seriesDetail?.value?.episodes.filter((episode) => episode.seasonKey === selectedSeason) ??
      [],
    [seriesDetail?.value, selectedSeason],
  );
  const episodeProgress = useMemo(
    () =>
      progress.filter(
        (entry): entry is ResolvedPlaybackProgress =>
          !("legacyOrder" in entry) &&
          entry.playlistId === playlist.id &&
          entry.kind === "episode" &&
          entry.parentKey === detailKey,
      ),
    [detailKey, progress, playlist.id],
  );
  const activeDetailState = mode === "movie" ? detailResource.state : seriesResource.state;

  useLayoutEffect(() => {
    if (!detailKey) {
      readyDetail.current = "";
      return;
    }
    const readyKey = `${mode}:${detailKey}`;
    if (activeDetailState !== "loaded" || readyDetail.current === readyKey) return;
    readyDetail.current = readyKey;
    navigation.focusFirstDetailAction();
  }, [activeDetailState, detailKey, mode, navigation.focusFirstDetailAction]);

  const playMovie = (resumeAt: number, restart: boolean) => {
    const detail = movieDetail?.value;
    const origin = navigation.state.details?.origin;
    if (!detail || !origin) return;
    const progress = library.progressSeedFor(detail);
    if (!progress) return;
    const siblings = origin.surface === "search" ? searchResult.matches : categoryItems;
    onPlay({
      kind: "movie",
      itemKey: detail.key,
      name: detail.name,
      categoryName:
        categories.find((category) => category.key === detail.categoryKey)?.name ?? "",
      poster: detail.logo,
      year: detail.year,
      rating: detail.rating,
      directSource: detail.directSource,
      ...(detail.extension ? { extension: detail.extension } : {}),
      ...(detail.streamId ? { providerId: detail.streamId } : {}),
      resumeAt,
      restart,
      progress,
      origin,
      siblingKeys: siblings.map((item) => item.key),
    });
  };

  const playEpisode = (episode: XtreamEpisode, resumeAt: number, restart: boolean) => {
    const detail = seriesDetail?.value;
    const origin = navigation.state.details?.origin;
    if (!detail || !origin) return;
    const progress = library.progressSeedFor(episode, detail);
    if (!progress) return;
    onPlay({
      kind: "episode",
      itemKey: episode.key,
      name: episode.name,
      categoryName: detail.name,
      poster: detail.logo,
      year: detail.year,
      rating: detail.rating,
      directSource: episode.directSource,
      ...(episode.extension ? { extension: episode.extension } : {}),
      ...(episode.episodeId ? { providerId: episode.episodeId } : {}),
      resumeAt,
      restart,
      progress,
      origin,
      siblingKeys: detail.episodes.filter(isPlayableEpisode).map((item) => item.key),
    });
  };

  const activateEpisode = (episode: XtreamEpisode) => {
    const saved = episodeProgress.find((entry) => entry.itemKey === episode.key);
    playEpisode(episode, saved?.seconds ?? 0, false);
  };

  const toggleDetailFavourite = () => {
    if (mode === "movie" && movieDetail?.value) {
      const detail = movieDetail.value;
      toggleFavourite({
        itemKey: detail.key,
        playlistId: playlist.id,
        kind: "movie",
        providerId: detail.streamId,
        categoryKey: detail.categoryKey,
        name: detail.name,
        logo: detail.logo,
        ...(detail.extension ? { extension: detail.extension } : {}),
      });
    } else if (mode === "series" && seriesDetail?.value) {
      const detail = seriesDetail.value;
      toggleFavourite({
        itemKey: detail.key,
        playlistId: playlist.id,
        kind: "series",
        providerId: detail.seriesId,
        categoryKey: detail.categoryKey,
        name: detail.name,
        logo: detail.logo,
      });
    }
  };

  const activateDetailAction = (state: VodNavigationState) => {
    if (!state.details) return;
    if (state.mode === "movie") {
      const action = movieActions(detailProgress, movieInfoOverflow)[state.details.actionIndex];
      if (action === "favourite") toggleDetailFavourite();
      else if (action === "info") navigation.setDrawerOpen(true);
      else if (action === "resume") playMovie(detailProgress?.seconds ?? 0, false);
      else if (action === "restart") playMovie(0, true);
      else if (action === "play") playMovie(0, false);
      return;
    }
    if (!seriesDetail?.value) return;
    const action = seriesActions(seriesDetail.value, continueTarget)[state.details.actionIndex];
    if (action === "favourite") {
      toggleDetailFavourite();
    } else if (action === "continue" && continueTarget) {
      playEpisode(continueTarget.episode, continueTarget.resumeAt, false);
    } else if (action === "restart" && continueTarget) {
      playEpisode(continueTarget.episode, 0, true);
    } else if (action === "info") navigation.setDrawerOpen(true);
    else if (action === "episodes") navigation.toggleEpisodes();
  };

  useEffect(() => {
    const resize = () => {
      setPosterColumns(posterColumnsForViewport(window.innerWidth));
      setSearchColumns(searchColumnsForViewport(window.innerWidth));
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useEffect(() => {
    if (!visible || !catalogueReady) return;
    library.selectPlaylist(playlist);
    void library.loadCategories(kind);
  }, [catalogueReady, kind, library.loadCategories, library.selectPlaylist, playlist, visible]);

  useEffect(() => {
    if (!visible || !appliedQuery.trim()) return;
    const controller = new AbortController();
    setQueryReply({
      kind,
      query: appliedQuery,
      resource: { state: "loading", value: [], stale: false },
      result: { matches: [], total: 0 },
    });
    void searchCatalogue(kind, appliedQuery, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setQueryReply({
          kind,
          query: appliedQuery,
          result,
          resource: {
            state: result.matches.length ? "loaded" : "empty",
            value: result.matches,
            stale: false,
          },
        });
      },
      () => {
        if (controller.signal.aborted) return;
        setQueryReply({
          kind,
          query: appliedQuery,
          resource: { state: "failed", value: [], stale: false },
          result: { matches: [], total: 0 },
        });
      },
    );
    return () => controller.abort();
  }, [
    appliedQuery,
    kind,
    playlist.id,
    playlist.sourceVersion,
    searchAttempt,
    searchCatalogue,
    visible,
  ]);

  useEffect(() => {
    if (!categories.length || navigation.state.selectedCategoryKey) return;
    navigation.selectCategory(0, false);
  }, [categories.length, navigation.selectCategory, navigation.state.selectedCategoryKey]);

  useLayoutEffect(() => {
    const current = navigationRef.current;
    if (
      !visible ||
      !current ||
      current.state.search ||
      current.state.details ||
      !categoryKeys.length ||
      !current.state.selectedCategoryKey ||
      categoryKeys.includes(current.state.selectedCategoryKey)
    )
      return;
    current.selectCategory(
      Math.min(current.state.memories[mode].railIndex, categoryKeys.length - 1),
      false,
    );
  }, [
    visible,
    categoryKeys,
    mode,
    navigation.state.selectedCategoryKey,
    navigation.state.search,
    navigation.state.details,
  ]);

  useLayoutEffect(() => {
    const current = navigationRef.current;
    if (
      !current ||
      current.state.search ||
      current.state.details ||
      !current.state.selectedItemKey
    )
      return;
    if (!categoryItems.some((item) => item.key === current.state.selectedItemKey)) {
      current.reconcileItems(current.state.selectedItemKey);
    }
  }, [
    categoryItems,
    navigation.state.selectedItemKey,
    navigation.state.search,
    navigation.state.details,
  ]);

  useEffect(() => {
    if (
      navigation.state.mode !== mode ||
      !navigation.state.selectedCategoryKey ||
      loadedMode.current === mode
    )
      return;
    loadedMode.current = mode;
    loadCategory(navigation.state.selectedCategoryKey);
  }, [loadCategory, mode, navigation.state.mode, navigation.state.selectedCategoryKey]);

  useEffect(() => {
    const itemKey = navigation.state.details?.itemKey;
    if (!itemKey) return;
    if (mode === "movie") void library.loadMovie(itemKey);
    else void library.loadSeries(itemKey);
  }, [library.loadMovie, library.loadSeries, mode, navigation.state.details?.itemKey]);

  useEffect(() => {
    if (navigation.state.episodes?.open && seriesDetail?.value) {
      navigationRef.current?.reconcileEpisodes();
    }
  }, [navigation.state.episodes?.open, seriesDetail?.value]);

  const sortOptions = useMemo<VodSort[]>(
    () => {
      if (displayedKey === `${kind}:continue`) return ["last-watched"];
      const options = availableVodSorts(categoryResource.value);
      if (!options.includes(selectedSort)) options.push(selectedSort);
      return options;
    },
    [categoryResource.value, displayedKey, kind, selectedSort],
  );
  const categoryLoading =
    categoryResource.state === "loading" || categoryResource.state === "idle";
  useLayoutEffect(() => {
    if (categoryResource.state === "failed") {
      setCataloguePopup(false);
      if (
        active &&
        !navigation.state.search &&
        !navigation.state.details &&
        (navigation.state.zone === "grid" || navigation.state.zone === "catalogue-actions")
      )
        navigation.focusRetry();
      return;
    }
    if (
      !active ||
      navigation.state.search ||
      navigation.state.details ||
      navigation.state.zone !== "grid"
    )
      return;
    if (
      cards.length ||
      (categoryResource.state !== "loaded" && categoryResource.state !== "empty")
    )
      return;
    const index = categories.findIndex(
      (category) => category.key === navigation.state.selectedCategoryKey,
    );
    if (index >= 0) navigation.focusCategory(index);
  }, [
    active,
    cards.length,
    categories,
    categoryResource.state,
    navigation.focusCategory,
    navigation.focusRetry,
    navigation.state.details,
    navigation.state.search,
    navigation.state.selectedCategoryKey,
    navigation.state.zone,
  ]);
  const effectiveSort = sortOptions.includes(selectedSort) ? selectedSort : sortOptions[0];
  useLayoutEffect(() => {
    const pending = pendingSortReset.current;
    if (
      pending?.mode !== mode ||
      pending.categoryKey !== displayedKey ||
      pending.sort !== selectedSort
    ) {
      return;
    }
    pendingSortReset.current = null;
    navigationRef.current?.resetItems();
  }, [mode, displayedKey, selectedSort]);

  const choosePopupOption = useCallback(
    (index: number) => {
      const option = sortOptions[index];
      if (!option) return;
      setCataloguePopup(false);
      if (option === "last-watched" || option === selectedSort) return;
      const lineup = useLineup.getState();
      if (lineup.playlistId !== playlist.id) return;
      const saved: LineupOrderMode = option === "title" ? "alphabetical" : option;
      pendingSortReset.current = { mode, categoryKey: displayedKey, sort: option };
      void applyLineupMutation(lineup.revision, {
        type: "item-order.mode",
        categoryKey: displayedKey,
        mode: saved,
      }).then((result) => {
        if (!result.ok) {
          pendingSortReset.current = null;
          onAnnounce?.(t("lineup.persistenceFailed"));
        }
      });
    },
    [mode, displayedKey, playlist.id, selectedSort, sortOptions, onAnnounce, t],
  );

  useEffect(() => {
    if (!cataloguePopup) return;
    const closeOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !catalogueActionsRef.current?.contains(event.target)
      ) {
        setCataloguePopup(false);
      }
    };
    window.addEventListener("pointerdown", closeOutside, true);
    return () => window.removeEventListener("pointerdown", closeOutside, true);
  }, [cataloguePopup]);

  const detailsOpen = !!navigation.state.details;
  const informationDetail =
    mode === "movie" ? library.movieDetails[detailKey]?.value : seriesResource.value;
  const informationOpen = visible && !!navigation.state.details?.drawerOpen;
  useLayoutEffect(() => {
    onInfoOpenChange?.(informationOpen);
    return () => onInfoOpenChange?.(false);
  }, [informationOpen, onInfoOpenChange]);
  useLayoutEffect(() => {
    onDetailsOpenChange?.(visible && detailsOpen);
  }, [detailsOpen, onDetailsOpenChange, visible]);

  const toggleCategoryVisibility = useCallback(() => {
    const current = navigationRef.current?.state;
    if (current?.zone !== "rail") return;
    const lineup = useLineup.getState();
    if (lineup.playlistId !== playlist.id) return;
    const row = categories.find((category) => category.key === current.selectedCategoryKey);
    if (!row || row.source !== "provider" || row.key === `${kind}:all`) return;
    if (!row.hidden && !revealHidden) {
      setSoftHidden((held) => (held.includes(row.key) ? held : [...held, row.key]));
    }
    void applyLineupMutation(lineup.revision, {
      type: "category.visibility",
      categoryKey: row.key,
      hidden: !row.hidden,
    }).then((result) => {
      if (!result.ok) onAnnounce?.(t("lineup.persistenceFailed"));
    });
  }, [categories, kind, playlist.id, revealHidden, onAnnounce, t]);
  useLongPress({
    code: KEY.RED,
    enabled: active && visible && !detailsOpen && !navigation.state.search && !cataloguePopup,
    onShortPress: toggleCategoryVisibility,
    onLongPress: () => {
      setSoftHidden([]);
      setRevealHidden((shown) => !shown);
    },
  });
  const toggleCurrentFavourite = useCallback(() => {
    const current = navigationRef.current?.state;
    if (!current) return;
    const store = useLibrary.getState();
    if (store.playlistId !== playlist.id) return;
    const item = current.details
      ? mode === "movie"
        ? store.movieDetails[current.details.itemKey]?.value
        : store.seriesDetails[current.details.itemKey]?.value
      : current.zone === "search-grid"
        ? searchResult.matches[current.search?.itemIndex ?? 0]
        : current.zone === "grid"
          ? categoryItems[current.selectedItemIndex]
          : undefined;
    if (!item) return;
    toggleFavourite({
      itemKey: item.key,
      playlistId: playlist.id,
      kind,
      providerId: "streamId" in item ? item.streamId : item.seriesId,
      categoryKey: item.categoryKey,
      name: item.name,
      logo: item.logo,
      ...("extension" in item && item.extension ? { extension: item.extension } : {}),
    });
  }, [mode, kind, playlist.id, categoryItems, searchResult.matches, toggleFavourite]);
  const visibilityCategory =
    navigation.state.zone === "rail" ? categories[selectedCategoryIndex] : undefined;
  const editableCategory =
    visibilityCategory?.source === "provider" && visibilityCategory.key !== `${kind}:all`;
  const shortcutGuides: Guide[] = [
    ...(!navigation.state.search && !detailsOpen && editableCategory
      ? [
          {
            keys: ["Red"],
            label: t(visibilityCategory.hidden ? "remote.lineupShow" : "remote.lineupHide"),
          },
        ]
      : []),
    ...(navigation.state.zone === "grid" ||
    navigation.state.zone === "search-grid" ||
    informationDetail
      ? [{ keys: ["Green"], label: t("guide.favourite") }]
      : []),
    ...(!detailsOpen ? [{ keys: ["Blue"], label: t("common.search") }] : []),
  ];
  const handleKey = useCallback<SurfaceKeyHandler>(
    (code, event) => {
      if (navigationRef.current?.state.details?.drawerOpen) return;
      if (cataloguePopup) {
        if (code === KEY.LEFT || code === KEY.RIGHT) {
          setCataloguePopup(false);
          navigation.handleKey(code, event);
          return;
        }
        if (code === KEY.BACK || code === KEY.ESC) setCataloguePopup(false);
        else if (code === KEY.UP || code === KEY.DOWN) {
          const delta = code === KEY.DOWN ? 1 : -1;
          setPopupIndex((current) =>
            Math.max(0, Math.min(sortOptions.length - 1, current + delta)),
          );
        } else if (code === KEY.ENTER) choosePopupOption(popupIndex);
        event.preventDefault();
        return;
      }
      if (navigation.state.zone === "catalogue-actions" && code === KEY.ENTER) {
        if (!categoryLoading && categoryResource.state !== "failed") {
          setCataloguePopup(true);
          setPopupIndex(Math.max(0, sortOptions.indexOf(effectiveSort)));
        }
        event.preventDefault();
        return;
      }
      const activeElement = document.activeElement;
      const textControl =
        activeElement instanceof HTMLInputElement ||
        activeElement instanceof HTMLTextAreaElement ||
        (activeElement instanceof HTMLElement && activeElement.isContentEditable);
      if (textControl && code >= KEY.SPACE && code <= 126) return;
      if (textControl && (code === KEY.GREEN || code === KEY.BLUE)) return;
      if (code === KEY.GREEN) {
        event.preventDefault();
        if (!event.repeat) toggleCurrentFavourite();
        return;
      }
      if (code === KEY.BLUE) {
        event.preventDefault();
        if (navigationRef.current?.state.details) return;
        if (!event.repeat) {
          if (navigationRef.current?.state.search)
            navigationRef.current.focusSearchControl("search-field");
          else {
            if (playbackPending) onCancelPending();
            onContentFocus?.();
            navigationRef.current?.openSearch();
          }
        }
        return;
      }
      if (playbackPending && code === KEY.STOP) {
        onCancelPending();
        event.preventDefault();
        return;
      }
      if (playbackPending && (code === KEY.BACK || code === KEY.ESC)) onCancelPending();
      const activatesPlayback = code === KEY.ENTER;
      if (
        playbackPending &&
        activatesPlayback &&
        (navigation.state.zone === "detail-actions" || navigation.state.zone === "episode-list")
      ) {
        event.preventDefault();
        return;
      }
      const failed =
        mode === "movie"
          ? detailResource.state === "failed"
          : seriesResource.state === "failed";
      if (navigation.state.details && failed && code === KEY.ENTER) {
        event.preventDefault();
        void library.retry(detailKey);
        return;
      }
      navigation.handleKey(code, event);
    },
    [
      cataloguePopup,
      toggleCurrentFavourite,
      onContentFocus,
      categoryLoading,
      categoryResource.state,
      choosePopupOption,
      detailKey,
      detailResource.state,
      effectiveSort,
      library.retry,
      mode,
      navigation.handleKey,
      navigation.state.details,
      navigation.state.zone,
      popupIndex,
      onCancelPending,
      playbackPending,
      seriesResource.state,
      sortOptions,
    ],
  );

  useImperativeHandle(
    ref,
    () => ({
      handleKey,
      closeDetails: () => {
        const origin = navigationRef.current?.state.details?.origin;
        if (origin) navigationRef.current?.restoreOrigin(origin);
      },
      closeSearch: navigation.closeSearch,
      restoreOrigin: navigation.restoreOrigin,
    }),
    [handleKey, navigation.closeSearch, navigation.restoreOrigin],
  );

  const openSearch = useCallback(() => {
    onContentFocus?.();
    if (playbackPending) onCancelPending();
    navigation.openSearch();
  }, [navigation.openSearch, onCancelPending, onContentFocus, playbackPending]);

  const lastSearchRequest = useRef<typeof searchRequest | null>(null);
  const searchOwnerRef = useRef<{ mode: AppMode; id: number } | null>(null);
  useLayoutEffect(() => {
    if (lastSearchRequest.current?.id === searchRequest.id) return;
    lastSearchRequest.current = searchRequest;
    if (searchRequest.open && searchRequest.mode === mode) {
      searchOwnerRef.current = { mode: searchRequest.mode, id: searchRequest.id };
      openSearch();
    } else {
      navigation.closeSearch();
    }
  }, [mode, navigation.closeSearch, openSearch, searchRequest]);

  /*
   * A search closed here, not by a request, still owes the request channel its answer.
   * The owner saved when the request opened it travels with the close, so an acknowledgement
   * from an older scope can never cancel a newer one: the channel matches id, mode and open.
   */
  const vodSearchOpen = !!navigation.state.search;
  const previousVodSearchOpen = useRef(vodSearchOpen);
  useLayoutEffect(() => {
    if (vodSearchOpen === previousVodSearchOpen.current) return;
    previousVodSearchOpen.current = vodSearchOpen;
    const owner = searchOwnerRef.current;
    if (!vodSearchOpen && owner) {
      searchOwnerRef.current = null;
      onSearchClosed?.(owner.mode, owner.id);
    }
  }, [onSearchClosed, vodSearchOpen]);

  useLayoutEffect(() => {
    if (categoriesReady) onPageReady?.(mode);
  }, [categoriesReady, mode, onPageReady]);

  const displayedCategory = useMemo(
    () => categories.find((category) => category.key === displayedKey),
    [categories, displayedKey],
  );
  const categoryTitle =
    displayedCategory?.source === "continue"
      ? t("vod.continueWatching")
      : displayedCategory?.source === "favourites"
        ? t("vod.favourites")
        : displayedCategory?.name || t("vod.uncategorised");
  const categoryCount =
    categoryResource.state === "loaded" || categoryResource.state === "empty"
      ? cards.length
      : displayedCategory?.count;
  const categoryHeadingId = `vod-category-heading-${mode}`;
  const sortLabel = (sort: VodSort) => t(VOD_SORT_LABELS[sort]);
  const grid = {
    windowKey: `${mode}:${displayedKey}:${navigation.state.memories[mode].posterWindowRevision}`,
    cursor: navigation.state.selectedItemIndex,
    totalItems: cards.length,
    firstRow: navigation.state.memories[mode].firstRow,
    focused: active && (navigation.state.zone === "grid" || navigation.state.zone === "retry"),
    fetchReady: navigation.posterFetchReady,
    holdActivity: navigation.holdActivity,
    artworkActive:
      visible &&
      (!navigation.state.search ||
        navigation.state.search.query === navigation.state.search.applied),
    scale,
    columns: posterColumns,
    onFocus: navigation.selectItem,
    onActivate: (itemKey: string, index: number) => {
      navigation.selectItem(index);
      navigation.openDetails(itemKey);
    },
    onRetry: () => void library.retry(displayedKey),
    onWheel: navigation.handleWheel,
    onWindowChange: rememberGridWindow,
  };

  return (
    <section
      className={`vod-screen safe-area ${navigation.state.details ? "details-open" : ""}`.trim()}
      style={{ "--scale": scale } as React.CSSProperties}
      data-mode={mode}
    >
      {navigation.state.details && mode === "movie" ? (
        <VodDetails
          resource={detailResource}
          origin={navigation.state.details.origin}
          title={
            categoryItems.find((item) => item.key === detailKey)?.name ??
            searchIndex.value.find((item) => item.key === detailKey)?.name
          }
          poster={
            categoryItems.find((item) => item.key === detailKey)?.logo ??
            searchIndex.value.find((item) => item.key === detailKey)?.logo
          }
          progress={detailProgress}
          favourite={favouriteKeys.has(detailKey)}
          playbackPending={playbackPending}
          drawerOpen={navigation.state.details.drawerOpen}
          focus={{
            zone: !active
              ? null
              : navigation.state.details.drawerOpen
                ? "drawer"
                : navigation.state.zone === "detail-actions"
                  ? "actions"
                  : navigation.state.zone === "retry"
                    ? "retry"
                    : null,
            index: navigation.state.details.actionIndex,
          }}
          onToggleFavourite={toggleDetailFavourite}
          onFocusAction={navigation.focusDetailAction}
          onFocusRetry={navigation.focusRetry}
          onPlay={(choice) => playMovie(choice.resumeAt, choice.restart)}
          onDrawerChange={navigation.setDrawerOpen}
          onRetry={() => void library.retry(detailKey)}
        />
      ) : navigation.state.details && mode === "series" ? (
        <SeriesDetails
          resource={seriesResource}
          origin={navigation.state.details.origin}
          title={
            categoryItems.find((item) => item.key === detailKey)?.name ??
            searchIndex.value.find((item) => item.key === detailKey)?.name
          }
          poster={
            categoryItems.find((item) => item.key === detailKey)?.logo ??
            searchIndex.value.find((item) => item.key === detailKey)?.logo
          }
          continueTarget={continueTarget}
          favourite={favouriteKeys.has(detailKey)}
          playbackPending={playbackPending}
          actionIndex={navigation.state.details.actionIndex}
          actionFocused={active && navigation.state.zone === "detail-actions"}
          retryFocused={active && navigation.state.zone === "retry"}
          onInfo={() => navigation.setDrawerOpen(true)}
          episodePanelOpen={navigation.state.episodes?.open ?? false}
          episodePanel={
            seriesDetail?.value ? (
              <EpisodeList
                detail={seriesDetail.value}
                seasonCursor={navigation.state.episodes?.seasonCursor ?? selectedSeason}
                selectedSeason={navigation.state.episodes?.selectedSeason ?? selectedSeason}
                episodeKey={
                  navigation.state.episodes?.episodeKey ||
                  continueTarget?.episode.key ||
                  seasonEpisodes[0]?.key ||
                  ""
                }
                visible={navigation.state.episodes?.open ?? false}
                disabled={playbackPending}
                summaryFocused={active && navigation.state.zone === "episode-summary"}
                focusedZone={
                  active && navigation.state.episodes?.open
                    ? navigation.state.zone === "season-row"
                      ? "season"
                      : navigation.state.zone === "episode-list"
                        ? "episode"
                        : null
                    : null
                }
                state={seasonEpisodes.length ? "loaded" : "empty"}
                nextEpisodeKey={
                  continueTarget?.reason === "next" ? continueTarget.episode.key : undefined
                }
                progress={episodeProgress}
                onSummaryFocus={navigation.focusSummary}
                onFocusSeason={navigation.focusSeason}
                onCommitSeason={navigation.commitSeason}
                onFocusEpisode={navigation.selectEpisode}
                onSelectEpisode={activateEpisode}
                onWheel={navigation.handleWheel}
              />
            ) : undefined
          }
          onToggleFavourite={toggleDetailFavourite}
          onFocusAction={navigation.focusDetailAction}
          onFocusRetry={navigation.focusRetry}
          onContinue={(target) => playEpisode(target.episode, target.resumeAt, false)}
          onRestart={(target) => playEpisode(target.episode, 0, true)}
          onToggleEpisodes={navigation.toggleEpisodes}
          onRetry={() => void library.retry(detailKey)}
        />
      ) : navigation.state.search ? (
        <VodSearch
          shortcuts={shortcutGuides}
          kind={kind}
          query={navigation.state.search.query}
          appliedQuery={navigation.state.search.applied}
          fieldFocused={active && navigation.state.zone === "search-field"}
          keyboardOpen={navigation.state.search.keyboardOpen}
          onKeyboardChange={navigation.setKeyboardOpen}
          submitFocused={active && navigation.state.zone === "search-submit"}
          retryFocused={active && navigation.state.zone === "retry"}
          categories={searchCategoryRows}
          categoryTotal={categorySearchResult.total}
          categoryCursor={navigation.state.search.categoryIndex ?? 0}
          categoriesFocused={active && navigation.state.zone === "search-categories"}
          categoriesLoading={libraryCategories[kind].state === "loading"}
          onCategoryFocus={navigation.focusSearchCategory}
          onCategorySelect={selectSearchCategory}
          onCategoryWheel={wheelSearchCategories}
          results={searchResource}
          items={searchCards}
          total={searchResult.total}
          onFieldFocus={() => navigation.focusSearchControl("search-field")}
          onSubmitFocus={() => navigation.focusSearchControl("search-submit")}
          onRetryFocus={navigation.focusRetry}
          onRetry={navigation.retry}
          grid={{
            ...grid,
            columns: searchColumns,
            windowKey: `${mode}:search:${navigation.state.search.applied}`,
            cursor: navigation.state.search.itemIndex,
            totalItems: searchCards.length,
            firstRow: navigation.state.search.firstRow,
            focused: active && navigation.state.zone === "search-grid",
            onRetry: () => setSearchAttempt((attempt) => attempt + 1),
            onWindowChange: rememberSearchWindow,
            onFocus: navigation.selectItem,
            onActivate: (itemKey, index) => {
              navigation.selectItem(index);
              navigation.openDetails(itemKey);
            },
          }}
          onQuery={navigation.setQuery}
          onClear={navigation.clearQuery}
          onSubmit={navigation.submitQuery}
          onExitUp={() =>
            navigation.handleKey(KEY.UP, { preventDefault() {} } as KeyboardEvent)
          }
          onExitDown={() =>
            navigation.handleKey(KEY.DOWN, { preventDefault() {} } as KeyboardEvent)
          }
          onExitStart={() =>
            navigation.handleKey(inlineStart, { preventDefault() {} } as KeyboardEvent)
          }
          onExitEnd={() =>
            navigation.handleKey(inlineEnd, { preventDefault() {} } as KeyboardEvent)
          }
          onDismissKeyboard={() =>
            navigation.handleKey(KEY.BACK, { preventDefault() {} } as KeyboardEvent)
          }
        />
      ) : (
        <div className="vod-catalogue">
          <VodCategoryRail
            items={categories}
            cursor={Math.max(0, selectedCategoryIndex)}
            selectedKey={navigation.state.selectedCategoryKey}
            focused={active && navigation.state.zone === "rail"}
            scale={scale}
            headerIndex={categoryHeaderIndex}
            firstRow={navigation.state.memories[mode].categoryFirst}
            scrollOffset={navigation.state.memories[mode].categoryScrollOffset}
            reportWindowMetrics
            onFocus={navigation.focusCategory}
            onSelect={navigation.selectCategory}
            onWindowChange={navigation.rememberCategoryWindow}
            onSearch={openSearch}
            searchFocused={active && navigation.state.zone === "rail-search"}
            onSearchFocus={() => navigation.focusCategory(-1)}
          />
          <div className="vod-pane-divider" aria-hidden="true" />
          <div
            className="vod-pane"
            aria-busy={
              navigation.state.selectedCategoryKey !== navigation.state.displayedCategoryKey ||
              categoryResource.state === "loading" ||
              categoryResource.state === "idle"
            }
          >
            <header className="vod-category-header">
              <div className="vod-category-heading">
                <h2
                  id={categoryHeadingId}
                  className={categoryLoading ? "vod-category-title-skeleton" : undefined}
                >
                  {categoryTitle}
                </h2>
                <span
                  className={`count${categoryLoading ? " vod-category-count-skeleton" : ""}`}
                  aria-hidden={categoryLoading || categoryCount === undefined}
                  style={{
                    visibility:
                      !categoryLoading && categoryCount === undefined ? "hidden" : undefined,
                  }}
                >
                  {number(categoryCount ?? 0)}
                </span>
              </div>
              {categoryResource.state !== "failed" && (
                <div ref={catalogueActionsRef} className="vod-catalogue-actions">
                  <button
                    type="button"
                    className={`vod-catalogue-action ${categoryLoading ? "vod-catalogue-action-skeleton" : active && navigation.state.zone === "catalogue-actions" && navigation.state.catalogueActionIndex === 0 ? "cursor" : ""}`}
                    disabled={categoryLoading}
                    aria-haspopup="menu"
                    aria-expanded={!categoryLoading && cataloguePopup}
                    onPointerEnter={() =>
                      !categoryLoading && pointerOnly(() => navigation.focusCatalogueAction(0))
                    }
                    onClick={() => {
                      navigation.focusCatalogueAction(0);
                      setPopupIndex(Math.max(0, sortOptions.indexOf(effectiveSort)));
                      setCataloguePopup((open) => !open);
                    }}
                  >
                    <Icon name="sort" />
                    <span className="vod-sort-label">
                      <span>{`${t("vod.sort")}: ${sortLabel(effectiveSort)}`}</span>
                      {(Object.keys(VOD_SORT_LABELS) as VodSort[]).map(
                        (option) => (
                          <span
                            key={option}
                            className="vod-sort-size"
                            aria-hidden="true"
                          >{`${t("vod.sort")}: ${sortLabel(option)}`}</span>
                        ),
                      )}
                    </span>
                  </button>
                  {!categoryLoading && cataloguePopup && (
                    <div className="vod-catalogue-popup" role="menu" aria-label={t("vod.sort")}>
                      {sortOptions.map((option, index) => {
                        const selected = effectiveSort === option;
                        return (
                          <button
                            key={option}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={selected}
                            className={index === popupIndex ? "cursor" : ""}
                            onPointerEnter={() => pointerOnly(() => setPopupIndex(index))}
                            onClick={() => {
                              setPopupIndex(index);
                              choosePopupOption(index);
                            }}
                          >
                            <span>{sortLabel(option)}</span>
                            <span className="vod-popup-selection" aria-hidden="true">
                              {selected ? "✓" : ""}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </header>
            <div className="vod-category-divider" aria-hidden="true" />
            <PosterGrid
              key={displayedKey}
              items={cards}
              resourceState={categoryResource.state}
              ariaLabelledBy={categoryHeadingId}
              {...grid}
            />
          </div>
        </div>
      )}
      {informationOpen && informationDetail && (
        <PlaybackDetails
          target={{
            id: detailKey,
            playlistId: playlist.id,
            kind: mode,
            name: informationDetail.name,
            logo: informationDetail.logo,
            group: "",
            year: informationDetail.year,
            rating: informationDetail.rating,
          }}
          movie={mode === "movie" ? library.movieDetails[detailKey]?.value : undefined}
          series={mode === "series" ? seriesResource.value : undefined}
          inputEnabled={active}
          onClose={() => navigation.setDrawerOpen(false)}
        />
      )}
      {(navigation.state.details || !navigation.state.search) && (
        <NavigationGuide
          shortcuts={shortcutGuides}
          className={`page-key-guide${navigation.state.details ? "" : " vod-catalogue-key-guide"}`}
        />
      )}
    </section>
  );
});
