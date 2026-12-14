import { LinearGradient } from 'expo-linear-gradient';
import { ChevronRight, Info } from '@/components/icons';
import { useFocusEffect } from 'expo-router';
import type { TFunction } from 'i18next';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { components } from '@/api/schema';
import { CHIPS } from '@/browse/version-chips';
import { useMountStage } from '@/lib/use-mount-stage';

import { useClearAmbient, useSetAmbient } from '@/components/ambient';
import { FocusGuide, Focusable, FocusLift } from '@/components/focus';
import { GlassButton } from '@/components/glass';
import { Artwork } from '@/components/media/artwork';
import { HeroTitle } from '@/components/media/hero';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useFormat } from '@/i18n/format';
import {
  BackControl,
  useBackControlClearance,
  useStageBackLayout,
} from '@/navigation/back-control';
import { HeroFade } from '@/shell/hero-fade';
import { ShellDesign } from '@/shell/shell-design';
import { SHELL } from '@/shell/shell-metrics';
import { useShell } from '@/shell/use-shell';

import { StageActionRow } from './stage-action-row';
import { liftedTop, MOVIE_INFO_MAX_CUT, movieInfoPlan, nextInfoCut } from './stage-info-fit';
import { overviewLinesBeside, STAGE_SLOTS, stageSlotHeights } from './stage-slots';
import { colors, fonts, theme, useDesign } from '@/theme';
import { META_SEPARATOR } from '@/lib/media-labels';

/** D2 Bühne (1920 × 1080 points): copy column, info column right, bottom margin. */
// Streamybox: the kind label is a plain muted eyebrow (launcher hero), not a glass pill.
const SBX = theme === 'streamybox';

const STAGE = {
  copyWidth: 880,
  infoWidth: 460,
  infoRight: 96,
  bottom: 72,
  top: 120,
  stripTop: 64,
  stripBottom: 16,
} as const;

export type Credit = { label: string; value: string };

type Person = components['schemas']['TmdbPerson'];

const CREDIT_KINDS = [
  { key: 'director', types: ['director', 'directing'] },
  { key: 'writer', types: ['writer', 'writing', 'screenplay'] },
  { key: 'cast', types: ['cast', 'actor', 'acting'] },
] as const;

/** Director, writing and the first three cast members, in that order; kinds without people are left out. */
export function peopleCredits(
  people: readonly Person[] | null | undefined,
  t: TFunction,
  castCount = 3
): Credit[] {
  const sorted = [...(people ?? [])].sort((a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99));
  return CREDIT_KINDS.flatMap(({ key, types }) => {
    const names = sorted
      .filter((person) => person.name && types.includes((person.type ?? '').toLowerCase() as never))
      .map((person) => person.name!)
      .slice(0, key === 'cast' ? castCount : 2);
    return names.length ? [{ label: t(`detail.credits.${key}`), value: names.join(', ') }] : [];
  });
}

/** Series Bühne: width of the series logo or text title (shell px), left of the Apple TV tab bar. */
export const SERIES_TITLE_WIDTH = 340;

export type LargeDetailProps = {
  testID: string;
  kindLabel: string;
  title: string;
  logoUrl?: string | null;
  backdropUrl?: string | null;
  tint?: string | null;
  tint2?: string | null;
  /** Title art highlight (sizes the TV glass of the rail over this page). */
  highlight?: string | null;
  facts: string[];
  certification?: string | null;
  overview?: string | null;
  /** Series: the selected episode's title under a small logo; the pill then carries `kindLabel`. */
  heading?: string;
  /** Series: replaces the "Details" info column ("About the series"). */
  info?: ReactNode;
  /** Resume bar or the next-episode line. */
  status?: ReactNode;
  /** Series: a status card (download) at the top of the overview slot; the overview keeps the lines left. */
  card?: ReactNode;
  actions: ReactNode;
  credits?: Credit[];
  /** Series: season chips and the episode strip under the copy, edge to edge (see stageGutters). */
  children?: ReactNode;
  /** Bühne: the what-plays chip row under the buttons. */
  chips?: ReactNode;
  /** Bühne info column: TMDB rating (0..10). */
  rating?: number | null;
  /** The "Details" column opens the About sheet. */
  onInfo?: () => void;
  /** The narrow layout's info button label (default "All details"). */
  infoLabel?: string;
  /** Series: the selected episode; a change fades the copy in (≤ 200 ms, no remount). */
  copyKey?: string;
  /** The title is still loading: the known copy (or a skeleton without a title) and a focusable stand-in for the buttons. */
  loading?: boolean;
};

/** Left and right page padding of the Bühne; full-width rows (the episode strip) pad themselves with it. */
export function useStageGutters() {
  const { s } = useShell();
  const insets = useSafeAreaInsets();
  return { start: s(SHELL.row.left), end: s(STAGE.infoRight) + insets.right };
}

/** Large shell (TV, web, tablet): the D2 Bühne. */
export function LargeDetail(props: LargeDetailProps) {
  return (
    <ShellDesign>
      <StageLayout {...props} />
    </ShellDesign>
  );
}

/** D2 Bühne (movie): artwork above, copy + buttons + chip row bottom-left, the info column bottom-right. */
function StageLayout({
  testID,
  kindLabel,
  title,
  logoUrl,
  backdropUrl,
  tint,
  tint2,
  highlight,
  facts,
  certification,
  overview,
  status,
  card,
  actions,
  credits,
  chips,
  rating,
  heading,
  info,
  children,
  onInfo,
  infoLabel,
  copyKey,
  loading = false,
}: LargeDetailProps) {
  const { t } = useTranslation();
  const gutters = useStageGutters();
  const format = useFormat();
  const { s } = useShell();
  const design = useDesign();
  const insets = useSafeAreaInsets();
  const setAmbient = useSetAmbient();
  const clearAmbient = useClearAmbient();
  const backClearance = useBackControlClearance();
  const stageBack = useStageBackLayout(s(SHELL.height - STAGE.stripTop), s(STAGE.stripTop));
  const copyStyle = useCopyFade(copyKey);
  // First frame: copy and buttons; the info column follows once that frame is painted.
  const settled = useMountStage(1) >= 1;
  // Series: fixed slots, so switching episodes only changes what is inside them.
  const slots = heading ? stageSlotHeights(s) : null;
  const [cardHeight, setCardHeight] = useState(0);
  const chipBlock = s(CHIPS.top + CHIPS.row + CHIPS.gap + CHIPS.reason);
  useFocusEffect(
    useCallback(() => {
      const art = backdropUrl ? { image: backdropUrl, tint, tint2, highlight } : null;
      setAmbient(art);
      return () => clearAmbient(art);
    }, [setAmbient, clearAmbient, backdropUrl, tint, tint2, highlight])
  );
  const text = (size: number, family: string = fonts.body) => ({
    fontFamily: family,
    fontSize: s(size),
    lineHeight: s(size * 1.4),
  });
  // Tablet portrait / narrow windows: the info column gives way to a button in the action row (concept D2).
  const narrow = design.window.width < s(STAGE.copyWidth + STAGE.infoWidth + 400);
  const infoButton = narrow && onInfo;
  const side =
    info ??
    (credits?.length || rating ? (
      <StageInfo
        title={t('detail.details')}
        more={t('detail.moreDetails')}
        onPress={onInfo}
        maxCut={MOVIE_INFO_MAX_CUT}>
        {(cut) => {
          const plan = movieInfoPlan(cut);
          return (
            <>
              {(credits ?? []).slice(0, plan.credits).map((credit) => (
                <View key={credit.label} style={{ flexDirection: 'row', gap: s(20) }}>
                  <Text
                    numberOfLines={1}
                    style={[text(18), { width: s(110), color: colors.foreground.muted }]}>
                    {credit.label}
                  </Text>
                  <Text
                    numberOfLines={plan.creditLines}
                    style={[text(20, fonts.bodyMedium), { flex: 1 }]}>
                    {credit.value}
                  </Text>
                </View>
              ))}
              {rating && plan.rating ? (
                <View style={{ flexDirection: 'row', gap: s(20), alignItems: 'center' }}>
                  <Text
                    numberOfLines={1}
                    style={[text(18), { width: s(110), color: colors.foreground.muted }]}>
                    {t('detail.rating')}
                  </Text>
                  <Text style={[text(20, fonts.bodyMedium), { flex: 1 }]}>
                    <Text
                      style={{
                        color: colors.warning.DEFAULT,
                      }}>{`★ ${format.decimal(rating)}`}</Text>
                    {t('detail.ratingSource')}
                  </Text>
                </View>
              ) : null}
            </>
          );
        }}
      </StageInfo>
    ) : null);

  return (
    <View testID={testID} style={{ flex: 1 }}>
      <BackControl />
      <View style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]}>
        <View style={[StyleSheet.absoluteFill, { left: '12%' }]}>
          <HeroFade>{backdropUrl ? <Artwork uri={backdropUrl} priority="high" /> : null}</HeroFade>
        </View>
        <LinearGradient
          style={StyleSheet.absoluteFill}
          colors={[colors.scrim.DEFAULT, colors.scrim.clear]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.6, y: 0 }}
        />
        <LinearGradient
          style={StyleSheet.absoluteFill}
          colors={[colors.scrim.clear, colors.scrim.clear, colors.scrim.DEFAULT]}
          locations={[0, 0.45, 1]}
        />
      </View>
      <ScrollView
        style={{ flex: 1 }}
        // TV series: one fixed stage; focus entering the strip must not scroll the copy away.
        scrollEnabled={!(design.isTV && children)}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'flex-end',
          paddingLeft: gutters.start,
          paddingRight: gutters.end,
          // Series: the strip brings its own focus room at the bottom; the copy may start under the tvOS tab bar.
          paddingTop: children ? stageBack.paddingTop : Math.max(s(STAGE.top), backClearance),
          paddingBottom: s(children ? STAGE.stripBottom : STAGE.bottom) + insets.bottom,
        }}>
        <View
          style={{
            flexDirection: narrow ? 'column' : 'row',
            alignItems: narrow ? 'flex-start' : 'flex-end',
            justifyContent: 'space-between',
            gap: s(40),
          }}>
          {loading && !title ? (
            <View testID="hero-skeleton" aria-busy style={{ gap: s(22) }}>
              <Skeleton width={s(120)} height={s(36)} radius={s(18)} />
              <Skeleton width={s(520)} height={s(100)} radius={s(12)} />
              <Skeleton width={s(420)} height={s(28)} radius={s(8)} />
              <Skeleton width={s(820)} height={s(96)} radius={s(8)} />
              <View style={{ alignSelf: 'flex-start' }}>
                <LoadingAction />
              </View>
              <Skeleton width={s(620)} height={s(80)} radius={s(12)} />
            </View>
          ) : (
            <View style={{ width: s(STAGE.copyWidth), maxWidth: '100%', gap: s(18) }}>
              {heading ? (
                <View style={{ marginLeft: children ? stageBack.indent : 0 }}>
                  <HeroTitle
                    title={title}
                    logoUri={logoUrl}
                    logoHeight={s(62)}
                    // Apple TV: logo and text title clear of the native tab bar, which starts at x ≈ 540.
                    logoWidth={s(SERIES_TITLE_WIDTH)}
                    textStyle={{
                      maxWidth: s(SERIES_TITLE_WIDTH),
                      fontFamily: fonts.displayBold,
                      fontSize: s(48),
                      lineHeight: s(56),
                      color: colors.foreground.DEFAULT,
                    }}
                  />
                </View>
              ) : null}
              <View
                style={{
                  alignSelf: 'flex-start',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: s(10),
                  height: s(36),
                  paddingHorizontal: SBX ? 0 : s(16),
                  borderRadius: s(18),
                  backgroundColor: SBX ? undefined : colors.glass.DEFAULT,
                }}>
                {SBX ? null : (
                  <View
                    style={{
                      width: s(10),
                      height: s(10),
                      borderRadius: s(5),
                      backgroundColor: tint ?? colors.accent.DEFAULT,
                    }}
                  />
                )}
                {/* Keyed + one line: Android kept a stale width after an in-place update and hid the number on line 2. */}
                <Text
                  key={kindLabel}
                  testID="stage-pill"
                  numberOfLines={1}
                  style={[
                    text(SBX ? 24 : 18, fonts.bodyMedium),
                    { color: SBX ? colors.foreground.muted : colors.foreground.DEFAULT },
                  ]}>
                  {kindLabel}
                </Text>
              </View>
              <Animated.View testID="stage-copy" style={[{ gap: s(18) }, copyStyle]}>
                {heading && slots ? (
                  <View
                    testID="stage-heading-slot"
                    style={{ height: slots.heading, justifyContent: 'flex-end' }}>
                    <Text
                      testID="stage-heading"
                      numberOfLines={STAGE_SLOTS.headingLines}
                      style={{
                        fontFamily: fonts.displayBold,
                        fontSize: s(56),
                        lineHeight: s(STAGE_SLOTS.headingLine),
                        letterSpacing: -s(1),
                        color: colors.foreground.DEFAULT,
                      }}>
                      {heading}
                    </Text>
                  </View>
                ) : (
                  <HeroTitle
                    title={title}
                    logoUri={logoUrl}
                    logoHeight={s(SHELL.logo.height - 40)}
                    logoWidth={Math.min(s(SHELL.logo.width), s(400))}
                    textStyle={{
                      fontFamily: fonts.displayBold,
                      fontSize: s(92),
                      lineHeight: s(100),
                      letterSpacing: -s(2),
                      color: colors.foreground.DEFAULT,
                    }}
                  />
                )}
                <View
                  testID="stage-facts"
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: s(14),
                    ...(slots
                      ? { height: slots.facts, flexWrap: 'nowrap', overflow: 'hidden' }
                      : { flexWrap: 'wrap' }),
                  }}>
                  {facts.length ? (
                    <Text
                      numberOfLines={1}
                      style={[text(24), { color: colors.foreground.muted, flexShrink: 1 }]}>
                      {facts.join(META_SEPARATOR)}
                    </Text>
                  ) : null}
                  {certification ? (
                    <View
                      testID="detail-certification"
                      style={{
                        borderWidth: s(1.5),
                        borderColor: colors.foreground.muted,
                        borderRadius: s(6),
                        paddingHorizontal: s(8),
                      }}>
                      <Text
                        style={[text(18, fonts.bodySemiBold), { color: colors.foreground.muted }]}>
                        {certification}
                      </Text>
                    </View>
                  ) : null}
                  {status}
                </View>
                {slots ? (
                  <View testID="stage-overview-slot" style={{ minHeight: slots.overview }}>
                    <View onLayout={(event) => setCardHeight(event.nativeEvent.layout.height)}>
                      {card}
                    </View>
                    <StageOverview
                      text={overview}
                      lines={overviewLinesBeside(
                        cardHeight,
                        slots.overview,
                        s(STAGE_SLOTS.overviewLine),
                        s(STAGE_SLOTS.gap)
                      )}
                      style={[
                        text(24),
                        { color: colors.foreground.DEFAULT, marginTop: cardHeight ? s(18) : 0 },
                      ]}
                    />
                  </View>
                ) : (
                  <StageOverview
                    text={overview}
                    lines={3}
                    style={[text(24), { color: colors.foreground.DEFAULT }]}
                  />
                )}
              </Animated.View>
              <View>
                <FocusGuide remember>
                  <StageActionRow>
                    {loading ? <LoadingAction /> : actions}
                    {infoButton && !loading ? (
                      <GlassButton
                        testID="detail-info-button"
                        iconOnly
                        icon={Info}
                        label={infoLabel ?? t('detail.moreDetails')}
                        tint={tint}
                        onPress={onInfo}
                      />
                    ) : null}
                  </StageActionRow>
                </FocusGuide>
                {/* The chip block's height is kept while loading (series: always): the buttons must not move. */}
                {loading || (slots && !chips) ? <View style={{ height: chipBlock }} /> : chips}
              </View>
            </View>
          )}
          {narrow && (!side || infoButton) ? null : (
            <View
              style={{
                marginBottom: narrow ? 0 : chipBlock,
              }}>
              {settled ? side : null}
            </View>
          )}
        </View>
        {children ? (
          <View
            style={{
              marginTop: s(20),
              marginLeft: -gutters.start,
              marginRight: -gutters.end,
              gap: s(8),
            }}>
            {children}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

function StageOverview({
  text,
  lines,
  style,
}: {
  text?: string | null;
  lines: number;
  style: ComponentProps<typeof Text>['style'];
}) {
  if (!text || lines < 1) return null;
  return (
    <Text testID="stage-overview" numberOfLines={lines} style={style}>
      {text}
    </Text>
  );
}

/** Loading page: a focusable stand-in for the main button, so TV focus lands on the page at once. */
function LoadingAction() {
  const { t } = useTranslation();
  return (
    <GlassButton
      testID="detail-loading-action"
      busy
      label={t('common.loading')}
      hasTVPreferredFocus
      disabled={!Platform.isTV}
    />
  );
}

/** Opacity of the stage copy: a new `key` fades it in from 0.35 over 180 ms (skipped with reduced motion). */
function useCopyFade(key: string | undefined) {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  const first = useRef(key);
  useEffect(() => {
    if (key === first.current || reduced) return;
    first.current = key;
    opacity.set(0.35);
    opacity.set(withTiming(1, { duration: 180 }));
  }, [key, reduced, opacity]);
  return useAnimatedStyle(() => ({ opacity: opacity.get() }));
}

/** The glass info column of the Bühne ("Details", "About the series"); with `onPress` it opens the About sheet. */
export function StageInfo({
  title,
  children,
  more,
  onPress,
  maxCut = 0,
}: {
  title: string;
  /** A function gets the TV content cut (0 = all content) that keeps the lifted column below `useStageTopLimit`. */
  children: ReactNode | ((cut: number) => ReactNode);
  /** "More about the series" line at the bottom of a pressable column. */
  more?: string;
  onPress?: () => void;
  maxCut?: number;
}) {
  const { s } = useShell();
  const design = useDesign();
  const radius = s(32);
  const limit = useStageTopLimit();
  const columnRef = useRef<View>(null);
  const [cut, setCut] = useState(0);
  // TV: hidden until it fits, so a cut never shows as a jump.
  const [settled, setSettled] = useState(!design.isTV || !maxCut);
  const fit = () => {
    if (!design.isTV || !maxCut) return;
    columnRef.current?.measureInWindow((_x, y, _width, height) => {
      const lifted = liftedTop(y, height, design.focus, design.focus.cardScale);
      const next = nextInfoCut(cut, lifted, limit, maxCut);
      if (next !== cut) setCut(next);
      else setSettled(true);
    });
  };
  // A cut that does not change the height fires no layout: check again after every cut.
  const refit = useEffectEvent(fit);
  useEffect(() => {
    if (cut) refit();
  }, [cut]);
  useEffect(() => {
    if (settled) return;
    const timer = setTimeout(() => setSettled(true), 1500);
    return () => clearTimeout(timer);
  }, [settled]);
  const column = (
    <View
      ref={columnRef}
      testID="detail-info"
      onLayout={fit}
      style={{
        width: s(STAGE.infoWidth),
        padding: s(28),
        gap: s(12),
        borderRadius: radius,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: colors.glass.border,
        backgroundColor: colors.glass.tinted,
        opacity: settled ? 1 : 0,
      }}>
      <Text
        style={{
          fontFamily: fonts.bodySemiBold,
          fontSize: s(16),
          lineHeight: s(22),
          letterSpacing: s(1.5),
          color: colors.foreground.muted,
          textTransform: 'uppercase',
        }}>
        {title}
      </Text>
      {typeof children === 'function' ? children(cut) : children}
      {onPress && more ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: s(6) }}>
          <Text
            style={{
              fontFamily: fonts.bodySemiBold,
              fontSize: s(18),
              lineHeight: s(26),
              color: colors.foreground.DEFAULT,
            }}>
            {more}
          </Text>
          <ChevronRight size={s(20)} color={colors.foreground.DEFAULT} />
        </View>
      ) : null}
    </View>
  );
  if (!onPress) return column;
  return (
    <Focusable
      testID="detail-info-open"
      role="button"
      accessibilityLabel={more ? `${title}, ${more}` : title}
      onPress={onPress}>
      <FocusLift kind="card" radius={radius}>
        {column}
      </FocusLift>
    </Focusable>
  );
}

/** TV: the highest y a lifted Bühne element may reach (Apple TV: below the native tab bar; Android TV: screen top). */
function useStageTopLimit(): number {
  const { s } = useShell();
  return Platform.OS === 'ios' ? s(SHELL.tvosTabBarBottom) : 0;
}
