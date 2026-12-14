import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import {
  useMovieDetail,
  useSeasonDetail,
  type CatalogItem,
  type NextUpItem,
  type WatchState,
} from '@/browse/queries';
import { usePlayPending, usePlayWork, watchProgress } from '@/browse/title-actions';
import { catalogTitle, useOpenTitle, type TitleTarget } from '@/browse/title-open';
import { LandscapeCard } from '@/components/media/landscape-card';
import { PosterCard } from '@/components/media/poster-card';
import { useFormat } from '@/i18n/format';
import { parseWorkId, type WorkRef } from '@/lib/work-id';
import { TICKS_PER_SECOND } from '@/player/playback-api';

import type { Featured } from './featured';

type CardProps = {
  width: number;
  testID: string;
  eyebrow: string;
  onFeature?: (featured: Featured) => void;
  hasTVPreferredFocus?: boolean;
  /** The first card: features its title before anything is focused or hovered (and while it stays featured). */
  onLead?: (featured: Featured) => void;
};

/** A started movie or episode: a movie resumes on press, an episode opens its series page on it; long press is the other way. */
export function ContinueCard({ state, ...props }: CardProps & { state: WatchState }) {
  const { t } = useTranslation();
  const format = useFormat();
  const openTitle = useOpenTitle();
  const playWork = usePlayWork();
  const pending = usePlayPending(state.workId);
  const unavailable = state.available === false;
  const ref = parseWorkId(state.workId);
  const movie = useMovieDetail(ref?.tmdbId, ref?.kind === 'movie');
  const season = useSeasonDetail(
    ref?.kind === 'episode' ? ref.tmdbId : undefined,
    ref?.kind === 'episode' ? ref.season : undefined
  );
  const episode =
    ref?.kind === 'episode'
      ? season.data?.episodes?.find((item) => item.episodeNumber === ref.episode)
      : undefined;
  const code =
    ref?.kind === 'episode'
      ? t('media.episodeCode', { season: ref.season, episode: ref.episode })
      : undefined;
  const title =
    (ref?.kind === 'episode' ? season.data?.seriesTitle : movie.data?.title) ?? state.title ?? '';
  const left =
    state.durationTicks && state.positionTicks
      ? (state.durationTicks - state.positionTicks) / TICKS_PER_SECOND
      : undefined;
  const remaining = left ? t('media.remaining', { time: format.duration(left) }) : undefined;
  const subtitle = [code, remaining].filter(Boolean).join(' · ');
  const image = episode?.stillUrl ?? movie.data?.backdropUrl;
  const imageSizes = episode?.stillUrl ? episode.stillSizes : movie.data?.backdropSizes;
  const progress = watchProgress(state);
  const playTitle = code
    ? t('detail.episodeTitle', { series: title, code, title: episode?.title ?? '' })
    : title;
  // No version (B9 `available: false`): the series or movie explains it instead of a failing player.
  const run = (action: CardAction | undefined) => {
    if (!action || !state.workId) return;
    if (action.kind === 'open') openTitle(action.target, { title });
    else playWork({ workId: state.workId, title: playTitle, watch: state });
  };
  const featured: Featured | undefined = ref
    ? {
        key: featuredKey.continue(state.workId),
        kind: ref.kind === 'movie' ? 'movie' : 'series',
        tmdbId: ref.tmdbId,
        title,
        eyebrow: props.eyebrow,
        backdropUrl: movie.data?.backdropUrl ?? episode?.stillUrl,
        backdropSizes: movie.data?.backdropUrl ? movie.data.backdropSizes : episode?.stillSizes,
        year: movie.data?.year,
        overview: episode?.overview ?? movie.data?.overview,
        detail: code ? [code, episode?.title].filter(Boolean).join(' · ') : undefined,
        episode:
          ref.kind === 'episode' && state.workId
            ? {
                workId: state.workId,
                season: ref.season,
                episode: ref.episode,
                playTitle,
                positionTicks: state.positionTicks,
                durationTicks: state.durationTicks,
                lastReleaseId: state.lastReleaseId,
                available: state.available !== false,
              }
            : undefined,
        progress,
        tint: state.tint,
        tint2: state.tint2,
        highlight: state.highlight,
        spec: state.spec,
      }
    : undefined;
  // Details that load while the card is focused (season, movie) update the hero too.
  const focused = useRef(false);
  const { onFeature } = props;
  const signature = featured ? JSON.stringify(featured) : '';
  const leads = !!props.onLead;
  // Also when this card becomes the first one (the card before it left the row, Q1-40 phone).
  useEffect(() => {
    if (focused.current && featured) onFeature?.(featured);
    if (featured) props.onLead?.(featured);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, leads]);

  return (
    <LandscapeCard
      testID={props.testID}
      title={title}
      subtitle={subtitle || undefined}
      imageUri={image}
      imageSizes={imageSizes}
      progress={progress}
      width={props.width}
      spec={state.spec}
      tint={state.tint}
      hasTVPreferredFocus={props.hasTVPreferredFocus}
      onHoverIn={() => featured && props.onFeature?.(featured)}
      onFocus={() => {
        focused.current = true;
        if (featured) props.onFeature?.(featured);
      }}
      onBlur={() => {
        focused.current = false;
      }}
      badge={unavailable ? t('media.notAvailableYet') : undefined}
      aria-busy={pending}
      onPress={() => run(cardActions(ref, !unavailable).press)}
      onLongPress={() => run(cardActions(ref, !unavailable).longPress)}
    />
  );
}

/** The next episode of a series in progress: opens its series page on that episode on press, plays on long press. */
export function NextUpCard({ item, ...props }: CardProps & { item: NextUpItem }) {
  const { t } = useTranslation();
  const openTitle = useOpenTitle();
  const playWork = usePlayWork();
  const pending = usePlayPending(item.workId);
  const ref = parseWorkId(item.workId);
  const code = t('media.episodeCode', { season: item.seasonNumber, episode: item.episodeNumber });
  const title = item.seriesTitle ?? '';
  const watch = {
    positionTicks: item.positionTicks,
    durationTicks: item.durationTicks,
    played: false,
  };
  const progress = watchProgress(watch);
  const playTitle = t('detail.episodeTitle', {
    series: title,
    code,
    title: item.episodeTitle ?? '',
  });
  const featured: Featured | undefined = ref && {
    key: featuredKey.next(item.workId),
    kind: 'series',
    tmdbId: ref.tmdbId,
    title,
    eyebrow: props.eyebrow,
    backdropUrl: item.stillUrl,
    backdropSizes: item.stillSizes,
    detail: [code, item.episodeTitle].filter(Boolean).join(' · '),
    episode: item.workId
      ? {
          workId: item.workId,
          season: item.seasonNumber,
          episode: item.episodeNumber,
          playTitle,
          positionTicks: item.positionTicks,
          durationTicks: item.durationTicks,
          available: item.available,
        }
      : undefined,
    progress,
    tint: item.tint,
    tint2: item.tint2,
    highlight: item.highlight,
    spec: item.spec,
  };
  const run = (action: CardAction | undefined) => {
    if (!action || !item.workId) return;
    if (action.kind === 'open') openTitle(action.target, { title });
    else playWork({ workId: item.workId, title: playTitle, watch });
  };
  const feature = () => featured && props.onFeature?.(featured);
  const { onLead } = props;
  const signature = featured ? JSON.stringify(featured) : '';
  const leads = !!onLead;
  useEffect(() => {
    if (featured) onLead?.(featured);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, leads]);
  return (
    <LandscapeCard
      testID={props.testID}
      title={title}
      subtitle={[code, item.episodeTitle].filter(Boolean).join(' · ')}
      imageUri={item.stillUrl ?? item.seriesPosterUrl}
      imageSizes={item.stillUrl ? item.stillSizes : item.seriesPosterSizes}
      progress={progress}
      width={props.width}
      spec={item.spec}
      tint={item.tint}
      hasTVPreferredFocus={props.hasTVPreferredFocus}
      onHoverIn={feature}
      onFocus={feature}
      badge={item.available === false ? t('media.notAvailableYet') : undefined}
      aria-busy={pending}
      onPress={() => run(cardActions(ref, item.available !== false).press)}
      onLongPress={() => run(cardActions(ref, item.available !== false).longPress)}
    />
  );
}

export type CardAction = { kind: 'play' } | { kind: 'open'; target: TitleTarget };

/** Press and long press of a Continue/Next up card: episodes open their series page on that episode (long press plays), movies play (long press opens). */
export function cardActions(
  ref: WorkRef | undefined,
  available: boolean
): { press: CardAction; longPress?: CardAction } {
  if (!ref) return { press: { kind: 'play' } };
  if (ref.kind === 'movie') {
    const open: CardAction = { kind: 'open', target: { kind: 'movie', tmdbId: ref.tmdbId } };
    return { press: available ? { kind: 'play' } : open, longPress: open };
  }
  const open: CardAction = {
    kind: 'open',
    target:
      ref.kind === 'episode'
        ? {
            kind: 'series',
            tmdbId: ref.tmdbId,
            season: ref.season,
            episode: ref.episode,
            ...(!available ? { unavailable: true } : null),
          }
        : { kind: 'series', tmdbId: ref.tmdbId },
  };
  return { press: open, longPress: available && ref.kind === 'episode' ? { kind: 'play' } : open };
}

/** Hero keys of the Home cards (continue, next up, discover). */
export const featuredKey = {
  continue: (workId: string | null) => `continue-${workId}`,
  next: (workId: string | null) => `next-${workId}`,
  item: (mediaType: string | null, tmdbId: number) => `item-${mediaType}-${tmdbId}`,
};

/** Discover item as featured content. */
export function featuredFromItem(item: CatalogItem, eyebrow: string): Featured {
  return {
    key: featuredKey.item(item.mediaType, item.tmdbId),
    kind: item.mediaType === 'tv' || item.mediaType === 'series' ? 'series' : 'movie',
    tmdbId: item.tmdbId,
    title: item.title ?? '',
    eyebrow,
    backdropUrl: item.backdropUrl ?? item.posterUrl,
    backdropSizes: item.backdropUrl ? item.backdropSizes : item.posterSizes,
    year: item.year,
    overview: item.overview,
    tint: item.tint,
    tint2: item.tint2,
    highlight: item.highlight,
    spec: item.spec,
  };
}

/** Discover poster: opens the title. */
export function DiscoverCard({ item, ...props }: CardProps & { item: CatalogItem }) {
  const openTitle = useOpenTitle();
  return (
    <PosterCard
      testID={props.testID}
      title={item.title ?? ''}
      subtitle={item.year ? String(item.year) : undefined}
      imageUri={item.posterUrl}
      imageSizes={item.posterSizes}
      width={props.width}
      spec={item.spec}
      tint={item.tint}
      hasTVPreferredFocus={props.hasTVPreferredFocus}
      onHoverIn={() => props.onFeature?.(featuredFromItem(item, props.eyebrow))}
      onFocus={() => props.onFeature?.(featuredFromItem(item, props.eyebrow))}
      onPress={() => {
        const { target, preview } = catalogTitle(item);
        openTitle(target, preview);
      }}
    />
  );
}
