'use no memo';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { Play, RotateCcw, X } from '@/components/icons';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Dimensions, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useActiveAccount } from '@/accounts/accounts-provider';
import { useConnectivity, useConnectivityMonitor } from '@/connectivity/provider';
import { holdStreamPlayback } from '@/connectivity/stream-playback';
import { getDownloadManager } from '@/downloads/provider';
import { parseEndedReason } from '@/accounts/ended-reason';
import { holdForPlayer } from '@/accounts/player-hold';
import { describeError } from '@/api/error-text';
import { languageName } from '@/browse/version-format';
import { invalidateWatchQueries } from '@/browse/queries';
import { VersionPicker } from '@/browse/version-picker';
import { CENTRED_ROW, FocusGuide } from '@/components/focus';
import { Glass, GlassButton } from '@/components/glass';
import { ErrorState, type ErrorAction } from '@/components/states/error-state';
import { Text } from '@/components/ui/text';
import { detailHref, isDetailOf, openerLeaf, playHref } from '@/navigation/routes';
import { useScreenTitle } from '@/navigation/screen-title';
import { onProfileSwitch } from '@/lib/profile-switch';

import { leavePlayer, useHintDismiss, usePlayerBack } from './player-tv-back';
import { rememberedAudioLanguage } from '@/player/audio-preference';
import { PlaybackController } from '@/player/controller';
import { preferredEngine } from '@/player/capability-overrides';
import { loadDeviceCaps } from '@/player/device-profile';
import { endOverlay } from '@/player/end-state';
import { nativeCandidates, vlcAvailable } from '@/player/engines';
import { streamyboxEnabled } from '@/player/streamybox';
import { exitPlayerFullscreen } from '@/player/fullscreen';
import { createPlayer } from '@/player/caps-fallback';
import {
  clearPlaybackRunning,
  markPlaybackRunning,
  safeMaxHeight,
  takeCrashedPlayback,
  type CrashedPlayback,
} from '@/player/crash-breadcrumb';
import { guardPlayback } from '@/player/crash-guard';
import {
  lockPlayerLandscape,
  screenOrientation,
  type PlayerOrientation,
} from '@/player/orientation';
import { clock } from '@/player/format';
import { noticeMs, noticeText, subtitleLabel } from '@/player/overlay-labels';
import type { PlaybackPreferences } from '@/player/playback-api';
import { useStatsOverlay } from '@/player/pacing/stats-overlay-setting';
import { usePlayerClock } from '@/player/use-clock';
import { useMediaSession } from '@/player/use-media-session';
import { useCloseOnFailure } from './use-close-on-failure';
import { hintText, type HintAction } from '@/player/recovery/hints';
import { usePlayerT } from '@/player/use-player-t';
import { isPlayingHere, useOneTabPlays } from '@/player/tab-guard';
import { useShell } from '@/shell/use-shell';
import { colors, useDesign, useFocusGap } from '@/theme';

import { largeHeaderBottom, useHeaderInset } from './header-geometry';
import { PlayerOverlay } from './player-overlay';
import { PlayerPanels, type PanelKind } from './player-panels';
import { StatsHud } from './stats-hud';
import {
  cardButtons,
  failureReason,
  outageButtons,
  outageExplains,
  vlcOffered,
  withServerStatus,
  withStreamInstead,
} from './card-actions';
import { ServiceStatusLine, usePlaybackOutage } from '@/diagnostics/service-status-ui';
import { PlayerStatusView, RecoveryLog } from './player-status';
import { PlayerCard, PlayerCardTitle, StartStepper } from './start-stepper';
import { EndCard, UpNextCard, useNextEpisode } from './up-next';
import {
  type LocalStart,
  prepareLocalSource,
  recordDownloadedPosition,
  useOfflineNextEpisode,
} from './local-source';
import { useCloseAfterFrame } from './closing';
import { PlayerOfferCard } from './player-offer';
import { StatusAction } from './status-action';
import { LoaderMotionContext } from '@/components/ui/loader-motion';

type Params = {
  playbackId: string;
  workId?: string;
  releaseId?: string;
  start?: string;
  title?: string;
};

const UP_NEXT_SECONDS = 15;

const APPLE_TV = Platform.OS === 'ios' && Platform.isTV;

// Android TV draws panels and the picker in the screen's window (like PlayerPanels): no Modal above the video.
const inlineTV = () => Platform.OS === 'android' && Platform.isTV;

/** Player route: start flow with the stepper, resume choice, overlay, panels, up-next and errors. */
export function PlayScreen() {
  const pt = usePlayerT();
  const { t, i18n } = useTranslation();
  const untypedT = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const design = useDesign();
  const resumeGap = useFocusGap(design.space.md);
  const { large, s } = useShell();
  // A phone in landscape (390 pt high): the failure card must fit without scrolling (V2).
  const short = !large && design.window.height < 500;
  const windowControls = useHeaderInset();
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<Params>();
  useScreenTitle(params.title);
  const { account, client } = useActiveAccount();
  const queryClient = useQueryClient();
  const [controller, setController] = useState<PlaybackController | null>(null);
  useMediaSession(controller);
  // The session may end while playing: the screen stays and the card says why (S9b A05).
  useEffect(() => holdForPlayer(account.id), [account.id]);
  useEffect(() => {
    if (!account.signedIn)
      controller?.endSession(parseEndedReason(account.endedReason ?? 'refresh_session_expired'));
  }, [controller, account.signedIn, account.endedReason]);
  const [attempt, setAttempt] = useState(0);
  const [capsError, setCapsError] = useState<string | null>(null);
  // A download that cannot play offline (file gone, age rules): its card offers Remove.
  const [localProblem, setLocalProblem] = useState<{ downloadId: string } | null>(null);
  // "Stream instead" after the local file failed: the server plays the work from here.
  const [streamFrom, setStreamFrom] = useState<number | null>(null);
  // Empty: the stored engine preference (preferredEngine) applies until the viewer picks another here.
  const [preferences, setPreferences] = useState<PlaybackPreferences>({});
  // The version is the route's until the viewer picks another; a new title in the route never keeps the old one (B19).
  const routeKey = `${params.workId ?? ''}|${params.releaseId ?? ''}`;
  const [picked, setPicked] = useState<{ route: string; releaseId?: string } | null>(null);
  const releaseId = picked?.route === routeKey ? picked.releaseId : params.releaseId || undefined;
  const setReleaseId = (id: string | undefined) => setPicked({ route: routeKey, releaseId: id });
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [picker, setPicker] = useState(false);
  const [upNextDismissedFor, setUpNextDismissedFor] = useState<string | null>(null);
  const overlayBack = useRef<(() => boolean) | null>(null);
  const overlayRefocus = useRef<((target?: PanelKind) => void) | null>(null);
  const workId = params.workId ?? '';
  const title = params.title ?? '';
  const startSeconds = params.start === undefined ? undefined : Number(params.start) || 0;
  const leaving = useRef(false);
  // Loaders stop one render before the player's screen goes (F12-1); the navigation follows a frame later.
  const { closing, closeAfterFrame } = useCloseAfterFrame();
  const orientation = useRef<PlayerOrientation | null>(null);
  /** Every way out of the player: the phone turns back to portrait first, then the screen goes (Q2-07). */
  const leave = (navigate: () => void) => {
    leaving.current = true;
    closeAfterFrame(navigate, () => orientation.current?.restore());
  };
  const close = () => {
    const opener = openerLeaf(navigation.getState());
    leave(() => leavePlayer(router, { detail: detailHref(workId), opener }));
  };
  const backToDetails = () => {
    const href = detailHref(workId);
    if (!href || isDetailOf(openerLeaf(navigation.getState()), workId)) return close();
    leave(() => router.replace(href));
  };

  useSyncExternalStore(
    controller?.subscribe ?? noopSubscribe,
    controller?.getVersion ?? zero,
    controller?.getVersion ?? zero
  );
  // Web: one playing tab per browser; a start in another tab pauses this one (F12).
  useOneTabPlays(isPlayingHere(controller), () => controller?.yieldToOtherTab());
  const { clock: clockState, onVisibleChange: setOverlayShown } = usePlayerClock(
    controller?.engine,
    panel !== null
  );
  const [statsOverlay] = useStatsOverlay();
  const serverNext = useNextEpisode(workId);
  const offlineNext = useOfflineNextEpisode(workId, account);
  const { offline } = useConnectivity();
  const next = offline ? offlineNext : serverNext;
  const connectivity = useConnectivityMonitor();

  useEffect(() => {
    if (!workId) return;
    let cancelled = false;
    let current: PlaybackController | null = null;
    let crashed: CrashedPlayback | null = null;
    let dolbyVision = false;
    let local: LocalStart = { kind: 'stream' };
    const load = async () => {
      crashed = await takeCrashedPlayback();
      if (streamFrom === null)
        local = await prepareLocalSource({
          workId,
          releaseId,
          account,
          client,
          offline: () => connectivity?.offline ?? false,
        });
      if (local.kind === 'missing' || local.kind === 'locked') throw local;
      const caps = await loadDeviceCaps();
      dolbyVision = streamyboxEnabled(caps.report);
      return caps;
    };
    createPlayer(load, (profile) => {
      if (cancelled) return null;
      // The version that closed the app last time plays as the server's 1080p conversion (ROCK 4D 4K crash).
      const safeHeight = safeMaxHeight(crashed, workId, releaseId);
      current = new PlaybackController({
        client,
        accountId: account.id,
        serverUrl: account.serverUrl,
        profile,
        nativeEngine: nativeCandidates()[0] ?? 'web',
        workId,
        releaseId,
        startSeconds: streamFrom ?? startSeconds,
        preferences: {
          audioLanguage: rememberedAudioLanguage(account.id),
          ...preferredEngine(),
          ...(safeHeight ? { maxHeight: safeHeight } : {}),
          ...preferences,
        },
        startNotice:
          local.kind === 'stream' && local.notice
            ? local.notice
            : safeHeight && preferences.maxHeight === undefined
              ? 'crashRecovered'
              : undefined,
        dolbyVision: dolbyVision && local.kind !== 'local',
        local: local.kind === 'local' ? local.source : undefined,
        onPosition: (seconds, duration, restarted) =>
          recordDownloadedPosition(account, workId, seconds, duration, restarted),
      });
      setController(current);
      if (__DEV__) (globalThis as { __streamarrPlayer?: unknown }).__streamarrPlayer = current;
      return current;
    }).catch((error: unknown) => {
      if (cancelled) return;
      if (error === local && (local.kind === 'missing' || local.kind === 'locked')) {
        setLocalProblem({ downloadId: local.downloadId });
        setCapsError(local.kind === 'missing' ? 'download_file_missing' : local.reason);
        return;
      }
      // Anything else that breaks before the start is the app's own fault: its own text, never the generic one (E16).
      if (__DEV__) console.warn('[player] start failed', error);
      setCapsError('player_internal_error');
    });
    return () => {
      cancelled = true;
      void current?.stop().finally(() => void invalidateWatchQueries(queryClient, account.id));
    };
    // A retry, another version or other preferences restart the whole start flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId, releaseId, attempt, preferences, streamFrom]);

  // A stream gives way to the offline shell when the server goes away; a downloaded file keeps playing.
  useEffect(
    () => (controller && !controller.isLocal ? holdStreamPlayback() : undefined),
    [controller]
  );

  // A Streamybox profile switch stops the player (and its stop report) before the app reloads.
  useEffect(
    () => (controller ? onProfileSwitch(() => controller.stop()) : undefined),
    [controller]
  );

  // An error thrown outside React while this player runs ends on its card instead of closing the app.
  useEffect(
    () => (controller ? guardPlayback((error) => controller.internalFailure(error)) : undefined),
    [controller]
  );

  useEffect(() => {
    if (design.formFactor !== 'phone') return;
    const { width, height } = Dimensions.get('window');
    const lock = lockPlayerLandscape(screenOrientation(), height > width);
    orientation.current = lock;
    return () => {
      if (orientation.current === lock) orientation.current = null;
      lock.release();
    };
  }, [design.formFactor]);

  useEffect(() => exitPlayerFullscreen, []);

  const notice = controller?.notice;
  // Subtitles kept off for this video (failed twice): touch and web get the way back on (S4p R1; TV uses the panel).
  const keptOff =
    !design.isTV && notice?.kind === 'subtitleFailed' && !notice.params?.retry
      ? Number(notice.params?.index)
      : null;
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => controller?.dismissNotice(), noticeMs(design.isTV));
    return () => clearTimeout(timer);
  }, [notice, controller, design.isTV]);

  const phase = controller?.phase ?? 'starting';
  // A process death while this source loads or plays is found at the next start (crash-breadcrumb).
  const loaded = controller?.playback;
  useEffect(() => {
    if (phase === 'failed' || phase === 'stopped') return clearPlaybackRunning();
    if (loaded?.state !== 'ready') return;
    markPlaybackRunning({
      workId,
      releaseId: loaded.version?.releaseId ?? undefined,
      height: loaded.mediaInfo?.video?.height ?? undefined,
      at: Date.now(),
    });
  }, [loaded, phase, workId]);
  useEffect(() => clearPlaybackRunning, []);
  const failed = phase === 'failed' || !!capsError || !workId;
  useCloseOnFailure(failed, () => {
    setPanel(null);
    setPicker(false);
  });
  const [controlsShown, setControlsShown] = useState(true);
  const playing = phase === 'playing' || phase === 'switching';
  const duration = controller?.duration || clockState.duration || 0;
  const remaining = duration - clockState.position;
  const endState = endOverlay({
    playing,
    ended: !!controller?.ended,
    hasNext: !!next,
    upNextDismissed: upNextDismissedFor === workId,
    blocked: panel !== null || picker,
    remaining,
    duration,
    upNextSeconds: UP_NEXT_SECONDS,
  });
  const pip = !!controller?.pictureInPicture;
  const showUpNext = endState === 'upNext' && !pip;
  const showEndCard = endState === 'endCard' && !pip;
  const offer = controller?.offer ?? null;
  // The offer gives way to the end of the film and to picture-in-picture; the picture keeps playing under it.
  const showOffer = !!offer && playing && !failed && !pip && !showUpNext && !showEndCard;

  const playNext = () => {
    if (!next) return;
    router.replace(playHref({ workId: next.workId, title: next.playTitle, startSeconds: 0 }));
  };

  // Inline panel or picker: a chip takes focus before it goes, else Android hands focus to the seek bar.
  const closePanel = () => {
    if (inlineTV()) overlayRefocus.current?.();
    setPanel(null);
  };
  // A hint's version picker has no chip of its own: the version chip is where versions live in the bar.
  // Over the failure card the card takes focus back itself (autoFocus), the overlay behind it must not.
  const closePicker = () => {
    if (inlineTV() && !failed) overlayRefocus.current?.('version');
    setPicker(false);
  };

  const hintDismiss = useHintDismiss(controller?.status.hint?.key ?? null);
  const onBack = () => {
    const recovering = playing && !!controller?.status.spinner && !!controller.status.hint;
    if (picker) closePicker();
    else if (panel) closePanel();
    else if (showUpNext) setUpNextDismissedFor(workId);
    else if (showEndCard) close();
    else if (showOffer) controller?.declineOffer();
    else if (playing && overlayBack.current?.()) return true;
    else if (hintDismiss.back(recovering) === 'leave') close();
    return true;
  };
  usePlayerBack(onBack);
  // tvOS pops the native stack on Menu before JS sees it; preventing that routes Menu through onBack.
  usePreventRemove(APPLE_TV, ({ data }) => {
    const back = data.action.type === 'POP' || data.action.type === 'GO_BACK';
    if (leaving.current || !back) navigation.dispatch(data.action);
    else onBack();
  });

  const onFailureAction = (action: ErrorAction) => {
    if (action === 'removeDownload') {
      const id = localProblem?.downloadId ?? controller?.options.local?.downloadId;
      if (id) void getDownloadManager()?.remove(id);
      close();
      return;
    }
    setCapsError(null);
    setLocalProblem(null);
    if (action === 'streamInstead') {
      setStreamFrom(controller?.resumePosition ?? 0);
      return;
    }
    // A playback that ran resumes at its last good position in place; a failed start starts over.
    if (action === 'retry' && controller?.retry()) return;
    if (action === 'retry') setAttempt((value) => value + 1);
    else if (action === 'otherVersion') setPicker(true);
    else if (action === 'lowerQuality') setPreferences((value) => ({ ...value, maxHeight: 720 }));
    else if (action === 'serverStatus') leave(() => router.replace('/connection'));
    else if (action === 'useVlc' && controller?.isLocal) controller.retryLocalWith('vlc');
    else if (action === 'useVlc')
      setPreferences((value) => ({ ...value, engine: 'vlc', forceEngine: true }));
    else if (action === 'signIn') {
      // Signed out or a password change due mid-play: the position is saved (queued reports); that screen is next.
      const next = account.mustChangePassword
        ? { pathname: '/sign-in/change-password' as const, params: { account: account.id } }
        : '/profiles';
      leave(() => router.replace(next));
    } else close();
  };

  const onStatusAction = (action: HintAction) => {
    if (!controller) return;
    if (action === 'resume' || action === 'play') controller.setPaused(false);
    else if (action === 'unmute') controller.unmute();
    else if (action === 'tryNow') controller.recoverNow();
    else if (action === 'lowerQuality') void controller.lowerQuality();
    else if (action === 'otherVersion') setPicker(true);
    else if (action === 'otherAudio') setPanel('audio');
    else if (action === 'otherSubtitles') setPanel('subtitles');
    else close();
  };
  const status = controller?.status;

  const failure = controller?.failure;
  // Never the generic code: a card without a controller failure is the player's own (E16).
  const code = capsError ?? failure?.code ?? (workId ? 'player_internal_error' : 'not_found');
  const offered: ErrorAction[] = localProblem
    ? ['removeDownload', 'back']
    : withStreamInstead(
        cardButtons(failure?.actions, {
          vlc: vlcOffered(
            vlcAvailable(),
            controller?.playback,
            controller?.preferences ?? preferences
          ),
        }),
        !!controller?.isLocal && !offline
      );
  const explainable =
    !!workId && !capsError && !controller?.isLocal && outageExplains(code, offered);
  const reason = failureReason(untypedT, failure?.params, (key) =>
    i18n.exists(`errors.reasons.${key}`)
  );
  const top = Math.max(insets.top, design.layout.edgeVertical);

  return (
    <LoaderMotionContext value={!closing}>
      <View
        testID={`play-screen-${params.playbackId}`}
        style={{ flex: 1, backgroundColor: colors.video }}>
        {controller && playing ? (
          <PlayerOverlay
            controller={controller}
            clock={clockState}
            title={title}
            suspended={panel !== null || picker || showUpNext || showEndCard || showOffer}
            ended={showEndCard}
            onPanel={setPanel}
            panel={panel}
            onClose={close}
            backRef={overlayBack}
            refocusRef={overlayRefocus}
            onVisibleChange={(visible) => {
              setOverlayShown(visible);
              setControlsShown(visible);
            }}
          />
        ) : null}
        {controller &&
        playing &&
        status &&
        !pip &&
        !showEndCard &&
        // A viewer's switch shows its explanation in the switching card; running steps keep their spinner and hint.
        (phase !== 'switching' || status.spinner) ? (
          <PlayerStatusView
            status={hintDismiss.hidden ? { ...status, hint: null } : status}
            onAction={onStatusAction}
            controlsVisible={controlsShown}
            top={
              large && !design.isTV
                ? largeHeaderBottom(insets.top, s, windowControls) + s(16)
                : top + design.px(design.isTV ? 70 : 56)
            }
            noticeShown={!!notice && !pip}
          />
        ) : null}
        {failed ? (
          <ScrollView
            contentContainerStyle={[
              styles.centre,
              {
                padding: short ? design.space.sm : design.layout.gutter,
                gap: design.space.xl,
              },
            ]}>
            <PlayerCard testID="play-error-card" width={900} compact={short}>
              <View style={{ gap: design.space.xs, alignItems: 'center' }}>
                <Text variant="overline" tone="muted">
                  {pt('stepper.failed')}
                </Text>
                {title ? <PlayerCardTitle>{title}</PlayerCardTitle> : null}
              </View>
              {/* A short window keeps the cause and the actions: the start steps are in "What was tried". */}
              {controller?.states.length && !short ? (
                <StartStepper playback={controller.playback} states={controller.states} failed />
              ) : null}
              <FailureCause
                code={code}
                failure={failure}
                actions={workId ? offered : null}
                explainable={explainable}
                local={!!controller?.isLocal}
                dense={short}
                autoFocus={!picker}
                reason={reason}
                hint={failure?.hint ? hintText(pt, failure.hint.key, failure.hint.params) : null}
                onAction={onFailureAction}
              />
              {failure?.tried?.length ? (
                <RecoveryLog tried={failure.tried} limit={short ? 2 : undefined} />
              ) : null}
            </PlayerCard>
          </ScrollView>
        ) : phase === 'resume' && controller ? (
          <View testID="play-resume" style={[styles.fill, styles.centre, { gap: design.space.lg }]}>
            <PlayerCard compact={short}>
              <Text variant="overline" tone="muted">
                {title}
              </Text>
              <PlayerCardTitle>{pt('resume.title')}</PlayerCardTitle>
              <FocusGuide trap={CENTRED_ROW} style={{ flexDirection: 'row', gap: resumeGap }}>
                <GlassButton
                  testID="play-resume-yes"
                  tone="solid"
                  icon={Play}
                  label={pt('resume.resume', { time: clock(controller.resumeSeconds) })}
                  hasTVPreferredFocus
                  onPress={() => controller.chooseStart(true)}
                />
                <GlassButton
                  testID="play-resume-no"
                  icon={RotateCcw}
                  label={pt('resume.fromStart')}
                  onPress={() => controller.chooseStart(false)}
                />
              </FocusGuide>
            </PlayerCard>
          </View>
        ) : !playing ? (
          <View
            testID="play-starting"
            style={[styles.fill, styles.centre, { gap: design.space.xl }]}>
            <PlayerCard testID="play-starting-card" compact={short}>
              <View style={{ gap: design.space.xs, alignItems: 'center' }}>
                <Text variant="overline" tone="muted">
                  {pt('stepper.title')}
                </Text>
                <PlayerCardTitle>{title}</PlayerCardTitle>
              </View>
              <StartStepper
                playback={controller?.playback ?? null}
                states={controller?.states ?? []}
              />
              {status?.hint ? (
                <Text testID={`play-starting-${status.hint.key}`} variant="callout" tone="muted">
                  {hintText(pt, status.hint.key, status.hint.params)}
                </Text>
              ) : null}
            </PlayerCard>
          </View>
        ) : null}
        {/* TV: a failed start offers Zurück in the card; a corner X there would hold focus out of the card's reach. */}
        {(!playing || failed) && !(failed && design.isTV) ? (
          <View style={{ position: 'absolute', top, left: design.layout.gutter }}>
            <GlassButton
              testID="play-close"
              iconOnly
              icon={X}
              label={pt('controls.close')}
              hasTVPreferredFocus={!failed && phase !== 'resume'}
              onPress={close}
            />
          </View>
        ) : null}
        {phase === 'switching' ? (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centre]}>
            <PlayerCard testID="play-switching" width={640} compact={short}>
              <Text variant="callout">{pt('stepper.switching')}</Text>
              <StartStepper
                playback={controller?.playback ?? null}
                states={controller?.states ?? []}
              />
              {status?.hint && !status.spinner ? (
                <Text testID={`play-switching-${status.hint.key}`} variant="callout" tone="muted">
                  {hintText(pt, status.hint.key, status.hint.params)}
                </Text>
              ) : null}
            </PlayerCard>
          </View>
        ) : null}
        {notice && !pip && !failed ? (
          <Glass
            testID={`player-notice-${notice.kind}`}
            pointerEvents={keptOff !== null ? 'box-none' : 'none'}
            style={{
              position: 'absolute',
              top: top + design.px(design.isTV ? 70 : 56),
              alignSelf: 'center',
              maxWidth: design.px(640),
              paddingHorizontal: design.space.lg,
              paddingVertical: design.space.sm,
            }}
            intensity="strong"
            radius={design.radius.md}>
            <Text variant="callout">
              {noticeText(
                notice,
                pt,
                (error) => describeError(t, error).message,
                (index) => {
                  const tracks = controller?.playback?.mediaInfo?.subtitleTracks ?? [];
                  const track = tracks.find((item) => item.index === index);
                  return track
                    ? subtitleLabel(
                        track,
                        tracks,
                        (code) => languageName(code, i18n.language, t),
                        ''
                      )
                    : pt('trackFallback', { index });
                }
              )}
            </Text>
            {keptOff !== null ? (
              <StatusAction
                testID="player-notice-subtitles-on"
                primary
                label={pt('notice.subtitlesOn')}
                onPress={() => {
                  const track = controller?.playback?.mediaInfo?.subtitleTracks?.find(
                    (item) => item.index === keptOff
                  );
                  controller?.dismissNotice();
                  if (track) void controller?.selectSubtitle(track);
                }}
              />
            ) : null}
          </Glass>
        ) : null}
        {showOffer && offer ? (
          <PlayerOfferCard
            offer={offer}
            onAccept={() => controller?.acceptOffer()}
            onDecline={() => controller?.declineOffer()}
          />
        ) : null}
        {showUpNext && next ? (
          <UpNextCard
            next={next}
            paused={!!controller?.paused}
            onPlay={playNext}
            onCancel={() => setUpNextDismissedFor(workId)}
          />
        ) : null}
        {showEndCard && controller ? (
          <EndCard
            title={title}
            next={next}
            onReplay={() => controller.replay()}
            onBack={backToDetails}
            onNext={playNext}
          />
        ) : null}
        {/* A panel shows the same numbers; the overlay would show through its glass. */}
        {statsOverlay &&
        controller &&
        playing &&
        panel === null &&
        !picker &&
        !pip &&
        !failed &&
        !showEndCard ? (
          <StatsHud
            engine={controller.engine}
            serverFps={controller.playback?.mediaInfo?.video?.fps}
            top={
              large ? largeHeaderBottom(insets.top, s, windowControls) + s(16) : top + design.px(56)
            }
          />
        ) : null}
        {controller ? (
          <PlayerPanels
            panel={panel}
            onClose={closePanel}
            controller={controller}
            title={title}
            glass={large}
            clock={clockState}
            onPanel={setPanel}
            onBack={onBack}
          />
        ) : null}
        <VersionPicker
          open={picker}
          onClose={closePicker}
          workId={workId}
          title={title}
          currentReleaseId={controller?.playback?.version?.releaseId}
          glass={large}
          inline={inlineTV()}
          onPlay={(version) => {
            closePicker();
            setReleaseId(version.releaseId ?? undefined);
            setAttempt((value) => value + 1);
          }}
        />
      </View>
    </LoaderMotionContext>
  );
}

const noopSubscribe = () => () => undefined;
const zero = () => 0;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  centre: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
});

/**
 * The failure card's cause and actions. A server outage that explains the failure leads (another version would fail
 * the same way); the status is only read while the card is shown.
 */
function FailureCause({
  code,
  failure,
  actions,
  explainable,
  local,
  dense,
  autoFocus,
  reason,
  hint,
  onAction,
}: {
  code: string;
  failure: PlaybackController['failure'] | undefined;
  /** The card's own buttons; null = only Back (no title to retry). */
  actions: ErrorAction[] | null;
  explainable: boolean;
  /** A download: the server's state plays no part. */
  local: boolean;
  dense: boolean;
  autoFocus: boolean;
  reason: string | null;
  hint: string | null;
  onAction: (action: ErrorAction) => void;
}) {
  const playbackOutage = usePlaybackOutage();
  const outage = explainable && actions ? playbackOutage : null;
  return (
    <>
      <ErrorState
        testID="play-error"
        compact
        dense={dense}
        code={code}
        params={failure?.params}
        status={failure?.status}
        title={outage?.title}
        message={outage?.message}
        actions={
          !actions
            ? ['back']
            : outage
              ? outageButtons(actions)
              : local
                ? actions
                : withServerStatus(actions)
        }
        autoFocus={autoFocus}
        onAction={onAction}
      />
      {outage || local ? null : <ServiceStatusLine testID="play-error-service" />}
      {reason && !outage ? (
        <Text testID="play-error-reason" variant="callout" tone="muted">
          {reason}
        </Text>
      ) : null}
      {hint && !outage ? (
        <Text testID="play-error-hint" variant="callout" style={{ textAlign: 'center' }}>
          {hint}
        </Text>
      ) : null}
    </>
  );
}
