import {
  focusManager,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { useActiveAccount, useActiveServerUrl } from '@/accounts/accounts-provider';
import { unwrap } from '@/api/client';
import type { components } from '@/api/schema';
import {
  deviceBandwidthKbps,
  isFreshBandwidth,
  useDeviceBandwidth,
} from '@/diagnostics/device-bandwidth';
import { rememberedAudioLanguage } from '@/player/audio-preference';
import { preferredEngine, subscribeCapabilityOverrides } from '@/player/capability-overrides';
import { loadDeviceCaps, useDeviceProfile, versionHints } from '@/player/device-profile';
import { rankingLanguage } from '@/player/version-languages';
import type { DeviceProfile } from '@modules/media-caps';

import { genreName, localizeDetail } from './catalog-labels';
import { fetchLibraryPage, type LibraryKind, type LibrarySort } from './library';
import { seriesFocus } from './series-selection';

import { accountKey, queryKeys } from '@/query/keys';
import { accountPersister, readPersisted } from '@/query/persist';
import { STALE } from '@/query/query-client';

/** Catalog texts come in the app language (Accept-Language): it is part of every metadata key, so a switch refetches. */
function useMetadataLanguage(): string {
  const { i18n } = useTranslation();
  return i18n.language === 'de' ? 'de' : 'en';
}

export type CatalogItem = components['schemas']['CatalogItemDto'];
export type CatalogRow = components['schemas']['CatalogRowDto'];
export type MovieDetail = components['schemas']['CatalogMovieResponse'];
export type SeriesDetail = components['schemas']['CatalogSeriesResponse'];
export type SeasonDetail = components['schemas']['CatalogSeasonResponse'];
export type Episode = components['schemas']['CatalogEpisodeDto'];
export type NextEpisode = components['schemas']['CatalogNextEpisodeDto'];
export type WatchState = components['schemas']['WatchStateResponse'];
export type NextUpItem = components['schemas']['NextUpItemResponse'];
export type Version = components['schemas']['VersionDto'];
type VersionsResponse = components['schemas']['CatalogVersionsResponse'];
export type SearchType = 'any' | 'movie' | 'tv';
export type Genre = components['schemas']['CatalogGenreDto'];
/** Movies/Series page: TMDB discover by genre and sort, paged on `hasMore`. */
export function useLibrary(kind: LibraryKind, genre: number | null, sort: LibrarySort) {
  const { account, client } = useActiveAccount();
  const language = useMetadataLanguage();
  return useInfiniteQuery({
    queryKey: accountKey(account.id, 'catalog', 'browse', kind, genre, sort, language),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      fetchLibraryPage(
        (page) =>
          unwrap(
            client.GET('/api/v1/viewer/catalog/browse', {
              params: { query: { type: kind, sort, page, ...(genre ? { genre } : null) } },
              signal,
            })
          ),
        pageParam
      ),
    getNextPageParam: (last) => last.nextPage,
    staleTime: STALE.homeRows,
  });
}

export function useGenres(kind: LibraryKind) {
  const { account, client } = useActiveAccount();
  const language = useMetadataLanguage();
  const { t } = useTranslation();
  return useQuery({
    queryKey: accountKey(account.id, 'catalog', 'genres', kind, language),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET('/api/v1/viewer/catalog/genres', { params: { query: { type: kind } }, signal })
      ).then((response) =>
        (response.genres ?? []).map((genre) => ({
          ...genre,
          name: genre.name ? genreName(genre.name, t) : genre.name,
        }))
      ),
    staleTime: STALE.homeRows,
  });
}

// Server maximum (ViewerCatalogService.MaxSearchResults); more is rejected as invalid_query.
const SEARCH_LIMIT = 20;
const HOME_LIST_LIMIT = 20;

/**
 * Persisted per account in MMKV and restored synchronously as initial data: a cold start renders the last
 * known answer in its first frame (with its real age, so a stale one refetches in the background).
 */
function persisted<T extends { queryKey: QueryKey }>(accountId: string, options: T, on = true): T {
  if (!on) return options;
  return {
    ...options,
    persister: accountPersister(accountId).persisterFn,
    initialData: () => readPersisted(accountId, options.queryKey)?.data,
    initialDataUpdatedAt: () => readPersisted(accountId, options.queryKey)?.updatedAt,
  };
}

/** Discover rows of the active account; persisted per account in MMKV so they show instantly. */
export function useHomeRows() {
  const { account, client } = useActiveAccount();
  const language = useMetadataLanguage();
  return useQuery(
    persisted(
      account.id,
      queryOptions({
        queryKey: queryKeys.discover(account.id, language),
        queryFn: ({ signal }) =>
          unwrap(client.GET('/api/v1/viewer/catalog/discover', { signal })).then(
            (response) => response.rows ?? []
          ),
        staleTime: STALE.homeRows,
      })
    )
  );
}

/** Persisted like the rows: Home's first frame already has its Continue watching row. */
export function useContinueWatching() {
  const { account, client } = useActiveAccount();
  const language = useMetadataLanguage();
  return useQuery(
    persisted(
      account.id,
      queryOptions({
        queryKey: accountKey(account.id, 'watch', 'resume', language),
        queryFn: ({ signal }) =>
          unwrap(
            client.GET('/api/v1/viewer/watch/resume', {
              params: { query: { limit: HOME_LIST_LIMIT } },
              signal,
            })
          ),
      })
    )
  );
}

/** The series' current episode; continue watching (when loaded) adds its last played version, never another episode. */
export function useSeriesFocus(series: SeriesDetail | undefined) {
  const resume = useContinueWatching();
  return series ? seriesFocus(series, resume.data) : null;
}

/** Persisted like the rows: Home's first frame already has its Next up row. */
export function useNextUp() {
  const { account, client } = useActiveAccount();
  const language = useMetadataLanguage();
  return useQuery(
    persisted(
      account.id,
      queryOptions({
        queryKey: accountKey(account.id, 'watch', 'next-up', language),
        queryFn: ({ signal }) =>
          unwrap(
            client.GET('/api/v1/viewer/watch/next-up', {
              params: { query: { limit: HOME_LIST_LIMIT } },
              signal,
            })
          ).then((response) => response.items ?? []),
      })
    )
  );
}

type DetailClient = ReturnType<typeof useActiveAccount>['client'];

/** What a detail query needs besides its ids (account, client, metadata language, translator). */
export type DetailQueryContext = {
  accountId: string;
  client: DetailClient;
  serverUrl: string;
  language: string;
  t: TFunction;
};

/** The detail query context of the active account (for prefetching outside the screens' hooks). */
export function useDetailQueryContext(): DetailQueryContext {
  const { account, client } = useActiveAccount();
  const language = useMetadataLanguage();
  const { t } = useTranslation();
  return { accountId: account.id, client, serverUrl: account.serverUrl, language, t };
}

/** Movie detail query (shared by the screen, the hero and prefetching). */
export function movieDetailQuery(context: DetailQueryContext, tmdbId: number | undefined) {
  const { accountId, client, language, t } = context;
  return queryOptions({
    queryKey: accountKey(accountId, 'catalog', 'movie', tmdbId, language),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET('/api/v1/viewer/catalog/movies/{tmdbId}', {
          params: { path: { tmdbId: tmdbId ?? 0 } },
          signal,
        })
      ).then((detail) => localizeDetail(detail, t)),
  });
}

/** Series detail query (shared by the screen, the hero and prefetching). */
export function seriesDetailQuery(context: DetailQueryContext, tmdbId: number | undefined) {
  const { accountId, client, language, t } = context;
  return queryOptions({
    queryKey: accountKey(accountId, 'catalog', 'series', tmdbId, language),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET('/api/v1/viewer/catalog/series/{tmdbId}', {
          params: { path: { tmdbId: tmdbId ?? 0 } },
          signal,
        })
      ).then((detail) => localizeDetail(detail, t)),
  });
}

/** One season; `availability` adds per-episode version counts (a cached indexer search on the server). */
export function seasonDetailQuery(
  context: DetailQueryContext,
  tmdbId: number | undefined,
  season: number | undefined,
  availability = false
) {
  const { accountId, client, language } = context;
  return queryOptions({
    queryKey: accountKey(
      accountId,
      'catalog',
      'series',
      tmdbId,
      'season',
      season,
      ...(availability ? ['availability'] : []),
      language
    ),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET('/api/v1/viewer/catalog/series/{tmdbId}/seasons/{seasonNumber}', {
          params: {
            path: { tmdbId: tmdbId ?? 0, seasonNumber: season ?? 0 },
            query: availability ? { availability: true } : undefined,
          },
          signal,
        })
      ),
  });
}

/** `persist`: kept in MMKV like Home's rows (only Home's lead title asks, so the cache stays small). */
type DetailOptions = { persist?: boolean };

export function useMovieDetail(
  tmdbId: number | undefined,
  enabled = true,
  { persist = false }: DetailOptions = {}
) {
  const context = useDetailQueryContext();
  const known = tmdbId !== undefined;
  return useQuery(
    persisted(
      context.accountId,
      { ...movieDetailQuery(context, tmdbId), enabled: enabled && known },
      persist && known
    )
  );
}

export function useSeriesDetail(
  tmdbId: number | undefined,
  enabled = true,
  { persist = false }: DetailOptions = {}
) {
  const context = useDetailQueryContext();
  const known = tmdbId !== undefined;
  return useQuery(
    persisted(
      context.accountId,
      { ...seriesDetailQuery(context, tmdbId), enabled: enabled && known },
      persist && known
    )
  );
}

/** `availability` adds per-episode version counts (a cached indexer search on the server). */
export function useSeasonDetail(
  tmdbId: number | undefined,
  season: number | undefined,
  availability = false,
  { persist = false }: DetailOptions = {}
) {
  const context = useDetailQueryContext();
  const known = tmdbId !== undefined && season !== undefined;
  return useQuery(
    persisted(
      context.accountId,
      {
        ...seasonDetailQuery(context, tmdbId, season, availability),
        enabled: known,
        placeholderData: keepPreviousData,
      },
      persist && known
    )
  );
}

/** Season for a detail screen: shows the fast listing first, then the one with version counts. */
export function useSeasonWithVersions(tmdbId: number | undefined, season: number | undefined) {
  const base = useSeasonDetail(tmdbId, season);
  const counted = useSeasonDetail(tmdbId, season, true);
  return counted.data && !counted.isPlaceholderData ? counted : base;
}

export function useSearch(query: string, type: SearchType, enabled: boolean) {
  const { account, client } = useActiveAccount();
  const language = useMetadataLanguage();
  return useQuery({
    queryKey: accountKey(account.id, 'catalog', 'search', type, query, language),
    queryFn: ({ signal }) =>
      unwrap(
        client.GET('/api/v1/viewer/catalog/search', {
          params: { query: { q: query, type, limit: SEARCH_LIMIT } },
          signal,
        })
      ).then((response) => response.items ?? []),
    enabled,
    placeholderData: (previous) => previous,
  });
}

/** The audio language the server ranks versions by: the one last picked in the player, else the app's (as a plain Play ranks). */
export function useAudioLanguages(): string {
  const { account } = useActiveAccount();
  const app = useMetadataLanguage();
  return rankingLanguage(rememberedAudioLanguage(account.id)) ?? app;
}

/** The engine preference new playbacks start with (capabilities settings), so the list ranks like Play. */
function usePreferredEngine(): 'native' | 'vlc' | undefined {
  return useSyncExternalStore(subscribeCapabilityOverrides, () => preferredEngine()?.engine);
}

/** This device's fresh measured bandwidth (kbit/s) for the server's bitrate fit; undefined without one or when older than 7 days. */
export function useMeasuredBandwidthKbps(): number | undefined {
  const record = useDeviceBandwidth(useActiveServerUrl());
  return isFreshBandwidth(record)
    ? Math.max(1, Math.round(record!.downloadMbps * 1000))
    : undefined;
}

function versionsOptions(
  { accountId, client, language }: Pick<DetailQueryContext, 'accountId' | 'client' | 'language'>,
  audioLanguages: string,
  engine: 'native' | 'vlc' | undefined,
  measuredBandwidthKbps: number | undefined
) {
  return (
    workId: string | null | undefined,
    device: DeviceProfile | undefined,
    cachedOnly = false
  ) => {
    const hints = device ? versionHints(device) : undefined;
    return {
      queryKey: accountKey(
        accountId,
        'catalog',
        'versions',
        workId,
        hints ?? null,
        language,
        audioLanguages,
        engine ?? null,
        measuredBandwidthKbps ?? null,
        ...(cachedOnly ? ['cachedOnly'] : [])
      ),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        unwrap(
          client.GET('/api/v1/viewer/catalog/works/{workId}/versions', {
            params: {
              path: { workId: workId ?? '' },
              query: {
                ...hints,
                audioLanguages,
                ...(engine ? { engine } : null),
                ...(measuredBandwidthKbps ? { measuredBandwidthKbps } : null),
                ...(cachedOnly ? { cachedOnly } : null),
              },
            },
            signal,
          })
        ),
      staleTime: (query: { state: { data?: VersionsResponse } }) =>
        versionsNeedRefresh(query.state.data) ? 5_000 : 5 * 60_000,
    };
  };
}

function useVersionsOptions() {
  const { account, client } = useActiveAccount();
  const measuredBandwidthKbps = useMeasuredBandwidthKbps();
  const language = useMetadataLanguage();
  const audioLanguages = useAudioLanguages();
  const engine = usePreferredEngine();
  const profile = useDeviceProfile();
  return {
    options: versionsOptions(
      { accountId: account.id, client, language },
      audioLanguages,
      engine,
      measuredBandwidthKbps
    ),
    ready: profile.data !== undefined || profile.isError,
    device: profile.data,
  };
}

function versionsNeedRefresh(data: VersionsResponse | undefined) {
  return !!(data?.incomplete || data?.stale);
}

const followedUp = new WeakMap<object, number>();

export function useVersions(workId: string | null | undefined, enabled = true) {
  const queryClient = useQueryClient();
  const { options, ready, device } = useVersionsOptions();
  const active = enabled && !!workId;
  const basic = useQuery({ ...options(workId, undefined), enabled: active && !ready });
  const fullOptions = options(workId, device);
  const full = useQuery({ ...fullOptions, enabled: active && ready });
  const result = ready ? full : basic;
  const query = queryClient.getQueryCache().find({ queryKey: fullOptions.queryKey, exact: true });
  const count = query?.state.dataUpdateCount;
  const { data, isFetching, refetch } = result;

  useEffect(() => {
    if (!active || !query || count === undefined || isFetching || !versionsNeedRefresh(data))
      return;
    if (followedUp.get(query) === count) return;
    const delay = Math.max(1, data?.retryAfterSeconds ?? 5) * 1000;
    const timer = setTimeout(() => {
      if (query.state.dataUpdateCount !== count || followedUp.get(query) === count) return;
      followedUp.set(query, count);
      void refetch({ cancelRefetch: false }).finally(() =>
        followedUp.set(query, query.state.dataUpdateCount)
      );
    }, delay);
    return () => clearTimeout(timer);
  }, [active, query, count, data, isFetching, refetch]);

  return result.data === undefined && basic.data !== undefined
    ? { ...result, data: basic.data }
    : result;
}

function cachedVersionsOptions(
  queryClient: QueryClient,
  options: ReturnType<typeof versionsOptions>,
  workId: string | null | undefined,
  device: DeviceProfile | undefined
) {
  const full = options(workId, device);
  const peek = options(workId, device, true);
  return {
    ...peek,
    queryFn: async (context: { signal: AbortSignal }) => {
      const response = await peek.queryFn(context);
      if (!response.cacheMiss && !queryClient.getQueryData(full.queryKey))
        queryClient.setQueryData(full.queryKey, response, {
          updatedAt: versionsNeedRefresh(response) ? 0 : undefined,
        });
      return response;
    },
    staleTime: 60_000,
  };
}

/** A title card can seed the full query with a cached result without waiting for indexers. */
export function usePrefetchCachedVersions(context: DetailQueryContext) {
  const queryClient = useQueryClient();
  return (workId: string) => {
    const device = queryClient.getQueryData<DeviceProfile>(['device', 'profile']);
    const options = versionsOptions(
      context,
      rankingLanguage(rememberedAudioLanguage(context.accountId)) ?? context.language,
      preferredEngine()?.engine,
      context.serverUrl ? deviceBandwidthKbps(context.serverUrl) : undefined
    );
    const full = options(workId, device);
    if (queryClient.getQueryData(full.queryKey)) return Promise.resolve();
    return queryClient.prefetchQuery(cachedVersionsOptions(queryClient, options, workId, device));
  };
}

/** The home hero reads an existing list or asks for a cache-only response. */
export function useCachedVersions(workId: string | null | undefined): Version[] | undefined {
  const queryClient = useQueryClient();
  const { options, device } = useVersionsOptions();
  const loaded = useQuery({ ...options(workId, device), enabled: false });
  const basic = useQuery({ ...options(workId, undefined), enabled: false });
  const cached = useQuery({
    ...cachedVersionsOptions(queryClient, options, workId, device),
    enabled: !!workId && !loaded.data,
  });
  const list = loaded.data ?? basic.data ?? (cached.data?.cacheMiss ? undefined : cached.data);
  return list?.versions ?? undefined;
}

/** Loads a work's versions on demand (same cache key as useVersions: it waits for the device profile first). */
export function useFetchVersions() {
  const queryClient = useQueryClient();
  const { options } = useVersionsOptions();
  return async (workId: string) => {
    const device = await queryClient
      .ensureQueryData({
        // Same query as useDeviceProfile.
        queryKey: ['device', 'profile'],
        queryFn: () => loadDeviceCaps().then((caps) => caps.profile),
        staleTime: Infinity,
        gcTime: Infinity,
      })
      .catch(() => undefined);
    const response = await queryClient.fetchQuery(options(workId, device));
    return response.versions ?? [];
  };
}

/** Marks works played or unplayed and refreshes every watch-dependent query of the account. */
export function useMarkPlayed() {
  const { account, client } = useActiveAccount();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ workIds, played }: { workIds: string[]; played: boolean }) =>
      unwrap(
        client.POST(played ? '/api/v1/viewer/watch/played' : '/api/v1/viewer/watch/unplayed', {
          body: { workIds },
        })
      ),
    onSettled: () => invalidateWatchQueries(queryClient, account.id),
  });
}

/** Refetches everything that shows watch state (after marking or playing). */
export function invalidateWatchQueries(queryClient: QueryClient, accountId: string) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === 'account' &&
      queryKey[1] === accountId &&
      (queryKey[2] === 'watch' ||
        (queryKey[2] === 'catalog' && (queryKey[3] === 'movie' || queryKey[3] === 'series'))),
  });
}

/** Refetches watch state when the screen regains focus (not on its first focus: the queries just loaded). */
export function useWatchRefreshOnFocus() {
  const { account } = useActiveAccount();
  const queryClient = useQueryClient();
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (first.current) first.current = false;
      else void invalidateWatchQueries(queryClient, account.id);
    }, [queryClient, account.id])
  );
}

/** Refetches watch state when the app returns to the foreground (web: the tab becomes visible). */
export function useWatchRefreshOnForeground(accountId: string) {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      focusManager.subscribe((focused) => {
        if (focused) void invalidateWatchQueries(queryClient, accountId);
      }),
    [queryClient, accountId]
  );
}
