import type { TFunction } from 'i18next';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { toAppError } from '@/api/errors';
import { EpisodeList } from '@/browse/episode-list';
import {
  useSeasonWithVersions,
  useSeriesDetail,
  useSeriesFocus,
  useVersions,
  useWatchRefreshOnFocus,
  type NextEpisode,
} from '@/browse/queries';
import { seasonName } from '@/browse/season-name';
import { useTitlePreview } from '@/browse/title-open';
import {
  ResumeProgress,
  resumeSeconds,
  TitleActions,
  usePlay,
  useWatchedToggle,
} from '@/browse/title-actions';
import { specNote, versionSpec } from '@/browse/version-format';
import { entryIndex } from '@/browse/version-panel';
import { useOpenVersions, VersionPicker } from '@/browse/version-picker';
import { VersionSummary } from '@/browse/version-summary';
import { episodeWorkId } from '@/lib/work-id';
import { GlassButton, GlassChip } from '@/components/glass';
import { END_OF_ROW, FocusGuide, FocusSection } from '@/components/focus';
import { ErrorState } from '@/components/states/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { META_SEPARATOR } from '@/lib/media-labels';
import { listAction } from '@/mylist/list-toggle';
import { listSeason, useSeriesList } from '@/mylist/series-list';
import { useReturnTarget } from '@/navigation/return-focus';
import { useScreenTitle } from '@/navigation/screen-title';
import { useShell } from '@/shell/use-shell';
import { normalizeSeasonId } from '@/downloads';
import {
  downloadPhoneAction,
  DownloadStatusCard,
  SeasonDownloadButton,
  useOpenDownload,
  withSeasonDownloads,
} from '@/screens/downloads/detail-download';
import { useSeriesDownloadCounts, useWorkDownloadUi } from '@/screens/downloads/use-download-ui';
import { gutterPadding, useDesign } from '@/theme';

import { DetailError, routeNumber } from './detail-parts';
import { PhoneDetail, watchedAction } from './phone-detail';
import { phoneStatusMinHeight } from './stage-slots';
import { SeriesStage } from './series-stage';

/** Series: the Bühne on large screens, the phone detail with the season's episode list on phones. */
export function SeriesScreen() {
  const shell = useShell();
  return shell.large ? <SeriesStage /> : <SeriesPhone />;
}

/** Phone: hero with the next-episode call to action, season picker and the season's episodes. */
function SeriesPhone() {
  const { t } = useTranslation();
  const design = useDesign();
  const play = usePlay();
  const params = useLocalSearchParams<{ id: string; season?: string; episode?: string }>();
  const tmdbId = routeNumber(params.id);
  const series = useSeriesDetail(tmdbId);
  const seeded = useTitlePreview('series', tmdbId);
  const [picked, setPicked] = useState<number | undefined>(routeNumber(params.season));
  const [versionsOpen, setVersionsOpen] = useState(false);
  // TV: Back from the player lands on the version card that started it.
  const reopenVersions = useReturnTarget(setVersionsOpen);
  const openVersions = useOpenVersions();
  useScreenTitle(series.data?.title);
  useWatchRefreshOnFocus();
  const data = series.data;
  const seasons = data?.seasons ?? [];
  const next = useSeriesFocus(data);
  const seasonNumber =
    picked ??
    next?.seasonNumber ??
    seasons.find((season) => season.seasonNumber > 0)?.seasonNumber ??
    seasons[0]?.seasonNumber;
  const season = useSeasonWithVersions(tmdbId, seasonNumber);
  // Opened on an episode (?season=&episode=, e.g. from Continue Watching): that episode is the hero's target.
  const deepEpisode = routeNumber(params.episode);
  const deepActive = deepEpisode !== undefined && seasonNumber === routeNumber(params.season);
  const seasonLoaded = season.data?.seasonNumber === seasonNumber;
  const deepPending = deepActive && !seasonLoaded && !season.error;
  const chosenEpisode =
    deepActive && seasonLoaded
      ? season.data?.episodes?.find((item) => item.episodeNumber === deepEpisode)
      : undefined;
  const chosen =
    chosenEpisode?.workId && seasonNumber !== undefined
      ? {
          workId: chosenEpisode.workId,
          seasonNumber,
          episodeNumber: chosenEpisode.episodeNumber,
          title: chosenEpisode.title,
          watch: chosenEpisode.watch,
        }
      : null;

  const title = data?.title ?? '';
  const total = data?.watch.totalEpisodes ?? 0;
  const allPlayed = total > 0 && (data?.watch.playedEpisodes ?? 0) >= total;
  const firstSeason = seasons.find((item) => item.seasonNumber > 0)?.seasonNumber ?? 1;
  // Fully watched: "Watch again" starts the first episode.
  const again =
    !next && allPlayed && tmdbId !== undefined
      ? {
          workId: episodeWorkId(tmdbId, firstSeason, 1),
          seasonNumber: firstSeason,
          episodeNumber: 1,
        }
      : null;
  const playTarget = deepPending ? null : (chosen ?? next ?? again);
  const versionsWorkId = deepPending
    ? episodeWorkId(tmdbId, seasonNumber, deepEpisode)
    : playTarget?.workId;
  const reportedCount = chosenEpisode?.versionCount;
  const unavailable =
    reportedCount === 0 ||
    (reportedCount == null &&
      ((!!versionsWorkId && versionsWorkId === seeded?.unavailableEpisodeWorkId) ||
        (versionsWorkId === next?.workId && next?.available === false)));
  const phoneList = useVersions(versionsWorkId, !unavailable).data?.versions ?? [];
  const download = useWorkDownloadUi(playTarget?.workId);
  const openDownload = useOpenDownload();
  const seasonDownloads = useSeriesDownloadCounts(data?.workId);
  const watched = useWatchedToggle({
    ids: data?.workId ? [data.workId] : [],
    played: allPlayed,
    title,
  });
  const listedSeason = listSeason(seasons, seasonNumber);
  const myList = useSeriesList({
    workId: data?.workId,
    title,
    season: listedSeason && {
      workId: listedSeason.workId,
      number: listedSeason.seasonNumber,
      title: listedSeason.title,
    },
  });

  if (tmdbId === undefined || (series.error && !data))
    return <DetailError error={series.error} onRetry={() => void series.refetch()} />;

  const nextTitle = chosen
    ? episodeLabel(t, title, chosen)
    : next
      ? episodeLabel(t, title, next)
      : again
        ? episodeLabel(t, title, again)
        : title;
  const columns = design.formFactor === 'desktop-web' && design.window.width >= 1280 ? 2 : 1;
  const seasonError = season.error && !season.data ? toAppError(season.error) : undefined;
  const nextWatch = chosen
    ? chosen.watch
    : next
      ? {
          positionTicks: next.positionTicks,
          durationTicks: next.durationTicks,
          played: false,
          lastReleaseId: next.lastReleaseId,
        }
      : again
        ? { positionTicks: 0, durationTicks: 0, played: true }
        : null;
  const chosenResumes = !!chosen && resumeSeconds(chosen.watch) > 0;
  const statusMinHeight = phoneStatusMinHeight(design.type, design.space.xs);
  const shownSeason = seasons.find((item) => item.seasonNumber === seasonNumber);
  const seasonRequest =
    shownSeason?.workId && (shownSeason.seasonNumber ?? 0) > 0
      ? {
          workId: shownSeason.workId,
          title: `${title} · ${seasonName(t, shownSeason.title, shownSeason.seasonNumber)}`,
          seriesTitle: title,
        }
      : null;
  const heroDownload = playTarget?.workId
    ? { workId: playTarget.workId, title: nextTitle, seriesTitle: title }
    : null;
  const nextPlayLabel = chosen
    ? chosen.watch?.played && !chosenResumes
      ? undefined
      : t(chosenResumes ? 'detail.next.resume' : 'detail.next.start', {
          code: t('media.episodeCode', {
            season: chosen.seasonNumber,
            episode: chosen.episodeNumber,
          }),
        })
    : next
      ? t(`detail.next.${nextReason(next)}`, {
          code: t('media.episodeCode', { season: next.seasonNumber, episode: next.episodeNumber }),
        })
      : undefined;

  return (
    <PhoneDetail
      about={{ kind: 'series', tmdbId, title }}
      testID={`series-screen-${tmdbId}`}
      kindLabel={t('detail.series')}
      title={title}
      logoUrl={data?.logoUrl}
      backdropUrl={data?.backdropUrl}
      backdropSizes={data?.backdropSizes}
      tint={data?.tint}
      facts={[
        data?.year ? String(data.year) : null,
        data?.seasonCount ? t('media.seasons', { count: data.seasonCount }) : null,
      ].filter((part): part is string => !!part)}
      certification={data?.certification}
      spec={versionSpec(phoneList[entryIndex(phoneList)])}
      specNote={specNote(phoneList, t)}
      overview={data?.overview}
      loading={!data}
      status={
        <View testID="series-status" style={{ minHeight: statusMinHeight }}>
          {deepPending ? null : chosen ? (
            <View testID="series-chosen" style={{ gap: design.space.xs }}>
              <Text variant="callout" tone="default" numberOfLines={1}>
                {[
                  t('media.episodeCode', {
                    season: chosen.seasonNumber,
                    episode: chosen.episodeNumber,
                  }),
                  chosen.title,
                ]
                  .filter(Boolean)
                  .join(META_SEPARATOR)}
              </Text>
              <ResumeProgress testID="series-chosen-progress" watch={chosen.watch} />
              <DownloadStatusCard workId={chosen.workId} compact />
            </View>
          ) : next ? (
            <View testID="series-next" style={{ gap: design.space.xs }}>
              <Text variant="callout" tone="default" numberOfLines={1}>
                {t('detail.upNextLine', {
                  code: t('media.episodeCode', {
                    season: next.seasonNumber,
                    episode: next.episodeNumber,
                  }),
                  title: next.title ?? '',
                })}
              </Text>
              <ResumeProgress testID="series-next-progress" watch={nextWatch} />
              <DownloadStatusCard workId={next.workId} compact />
              {next.available === false ? (
                <Text testID="series-next-unavailable" variant="caption" tone="warning">
                  {t('media.notAvailableYet')}
                </Text>
              ) : null}
            </View>
          ) : total ? (
            <Text testID="series-all-watched" variant="callout" tone="muted">
              {t('detail.allWatched')}
            </Text>
          ) : null}
        </View>
      }
      play={
        // Opened on an episode: a stand-in of Play's height until its season answers.
        deepPending ? (
          <GlassButton
            testID="series-play-pending"
            busy
            disabled
            label={t('common.loading')}
            style={{ alignSelf: 'stretch' }}
          />
        ) : data ? (
          <TitleActions
            compact
            tint={data.tint}
            testIDPrefix="series"
            workId={playTarget?.workId ?? null}
            unavailable={unavailable}
            title={nextTitle}
            watch={nextWatch}
            playLabel={nextPlayLabel}
          />
        ) : null
      }
      version={
        deepPending || playTarget?.workId ? (
          <VersionSummary
            workId={playTarget?.workId}
            unavailable={unavailable}
            watch={nextWatch}
            local={download.local}
            kind="episode"
            onOpen={() =>
              playTarget?.workId &&
              openVersions(
                {
                  workId: playTarget.workId,
                  title: nextTitle,
                  startSeconds: resumeSeconds(nextWatch),
                },
                () => setVersionsOpen(true)
              )
            }
          />
        ) : null
      }
      actions={
        data?.workId
          ? [
              {
                testID: 'series-mark',
                ...watchedAction(allPlayed, t),
                disabled: watched.pending,
                onPress: watched.toggle,
              },
              {
                testID: 'series-list',
                ...listAction(myList.onList, t),
                accessibilityLabel: myList.label,
                disabled: myList.disabled,
                onPress: myList.press,
              },
              ...(heroDownload
                ? [
                    downloadPhoneAction(t, download, 'series-download', () =>
                      openDownload(heroDownload)
                    ),
                  ].filter((action) => action !== null)
                : []),
            ]
          : []
      }>
      <FocusSection testID="series-seasons">
        <View
          style={{
            gap: design.space.md,
            ...gutterPadding(design),
            paddingTop: design.space.xl,
          }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: design.space.md,
            }}>
            <Text variant="heading">{t('detail.seasons')}</Text>
            <SeasonDownloadButton testID="series-season-download" request={seasonRequest} />
          </View>
          <FocusGuide
            remember
            trap={END_OF_ROW}
            style={{ flexDirection: 'row', flexWrap: 'wrap', gap: design.space.sm }}>
            {data
              ? seasons.map((item) => (
                  <GlassChip
                    key={item.seasonNumber}
                    tint={data.tint}
                    testID={`season-${item.seasonNumber}`}
                    label={withSeasonDownloads(
                      t,
                      t('detail.seasonTag', {
                        title: seasonName(t, item.title, item.seasonNumber),
                        played: item.playedCount ?? 0,
                        total: item.episodeCount ?? 0,
                      }),
                      item.workId ? (seasonDownloads.get(normalizeSeasonId(item.workId)) ?? 0) : 0,
                      item.episodeCount ?? 0
                    )}
                    selected={item.seasonNumber === seasonNumber}
                    onPress={() => setPicked(item.seasonNumber)}
                  />
                ))
              : [0, 1, 2].map((index) => (
                  <Skeleton
                    key={index}
                    width={design.px(96)}
                    height={design.layout.controlHeight.sm}
                    radius={design.radius.full}
                  />
                ))}
          </FocusGuide>
        </View>
      </FocusSection>
      {data && seasonNumber !== undefined ? (
        <FocusSection testID={`series-episodes-${seasonNumber}`}>
          <View
            style={{
              ...gutterPadding(design),
              paddingTop: design.space.lg,
              gap: design.space.sm,
            }}>
            {seasonError ? (
              <ErrorState
                testID="season-error"
                code={seasonError.code}
                params={seasonError.params}
                actions={['retry']}
                onAction={() => void season.refetch()}
              />
            ) : (
              <EpisodeList
                episodes={
                  season.data?.seasonNumber === seasonNumber
                    ? (season.data.episodes ?? [])
                    : undefined
                }
                seriesTitle={title}
                seasonNumber={seasonNumber}
                focusWorkId={next?.workId}
                selectedEpisode={chosen?.episodeNumber}
                columns={columns}
              />
            )}
          </View>
        </FocusSection>
      ) : null}
      {myList.dialog}
      <VersionPicker
        open={versionsOpen}
        onClose={() => setVersionsOpen(false)}
        workId={playTarget?.workId}
        title={nextTitle}
        onPlay={(version) => {
          setVersionsOpen(false);
          reopenVersions(true);
          if (playTarget?.workId)
            play({
              workId: playTarget.workId,
              title: nextTitle,
              releaseId: version.releaseId,
              startSeconds: resumeSeconds(nextWatch),
            });
        }}
      />
    </PhoneDetail>
  );
}

function nextReason(next: NextEpisode): 'start' | 'resume' | 'next' {
  return next.reason === 'resume' || next.reason === 'next' ? next.reason : 'start';
}

function episodeLabel(
  t: TFunction,
  series: string,
  next: Pick<NextEpisode, 'seasonNumber' | 'episodeNumber'> & { title?: string | null }
) {
  return t('detail.episodeTitle', {
    series,
    code: t('media.episodeCode', { season: next.seasonNumber, episode: next.episodeNumber }),
    title: next.title ?? t('media.episodeNumber', { episode: next.episodeNumber }),
  });
}
