import { ChevronRight } from '@/components/icons';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle } from 'react-native-reanimated';

import { toAppError } from '@/api/errors';
import { playTarget } from '@/browse/play-target';
import { useVersions } from '@/browse/queries';
import { resumeSeconds, type PlayWatchState } from '@/browse/title-actions';
import {
  predictedMethod,
  retentionDescription,
  versionFormats,
  versionHeadline,
} from '@/browse/version-format';
import { VersionRetentionPill } from '@/browse/version-panel';
import { Focusable, FocusLift, useFocusState } from '@/components/focus';
import { Glass } from '@/components/glass';
import { methodTone, SPEC_TONES } from '@/components/spec';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { describeError } from '@/api/error-text';
import type { LocalPlayTarget } from '@/downloads';
import { phoneVersionCardHeight, phoneVersionRows } from '@/screens/detail/stage-slots';
import { colors, fonts, useDesign } from '@/theme';

/** Phone: the glass "Version" card (the version that would play, its method, the count); opens the sheet. */
export function VersionSummary({
  workId,
  watch,
  kind,
  onOpen,
  local,
  unavailable = false,
}: {
  workId: string | null | undefined;
  watch?: PlayWatchState;
  unavailable?: boolean;
  /** Names the subject of the empty state (a series plays one episode, not "this title"). */
  kind?: 'movie' | 'episode';
  onOpen: () => void;
  /** A finished download: Play starts it, so the card names it ("Downloaded", "On this device"). */
  local?: Pick<LocalPlayTarget, 'download'> | null;
}) {
  const { t } = useTranslation();
  const design = useDesign();
  const versions = useVersions(workId, !unavailable);
  const list = versions.data?.versions ?? [];
  // The version Play/Resume starts (same rule as the large screens' chip row).
  const target = playTarget(list, watch, resumeSeconds(watch) ? 'resume' : 'play');
  const onDevice = local?.download.version ?? null;
  const version = onDevice ?? (target.state === 'ready' ? target.version : undefined);
  const rows = phoneVersionRows(design.type, design.px);
  const cardHeight = phoneVersionCardHeight(rows, design.space.xs, design.space.md);
  const currentReleaseId = watch?.lastReleaseId;
  const lastPlayed = currentReleaseId
    ? list.find((item) => item.releaseId === currentReleaseId)
    : undefined;

  let body;
  if (!unavailable && versions.data === undefined && versions.error && !onDevice) {
    const error = toAppError(versions.error);
    body = (
      <FormMessage
        testID="versions-summary-error"
        tone="warning"
        title={describeError(t, error).title}
        actions={
          <Button
            size="sm"
            variant="secondary"
            label={t('common.retry')}
            onPress={() => void versions.refetch()}
          />
        }
      />
    );
  } else if (!unavailable && versions.data === undefined && !onDevice) {
    // Same surface and rows as the card: the slot keeps its height when the versions arrive.
    body = (
      <View testID="versions-summary-loading" aria-busy>
        <StillSurface>
          <View style={{ flex: 1, gap: design.space.xs }}>
            <View style={{ height: rows.badge, justifyContent: 'center' }}>
              <Skeleton width={design.px(64)} height={design.type.overline.fontSize} />
            </View>
            <View style={{ height: rows.headline, justifyContent: 'center' }}>
              <Skeleton width="55%" height={19} radius={design.radius.sm} />
            </View>
            <View style={{ height: rows.chips, justifyContent: 'center' }}>
              <Skeleton width={design.px(160)} height={rows.chips} radius={8} />
            </View>
          </View>
        </StillSurface>
      </View>
    );
  } else if (!version) {
    body = (
      <View style={{ minHeight: cardHeight, justifyContent: 'center' }}>
        <Text testID="versions-summary-empty" variant="body" tone="muted">
          {kind
            ? t(kind === 'episode' ? 'versions.chips.noneEpisode' : 'versions.chips.noneMovie')
            : t('versions.emptyMessage')}
        </Text>
      </View>
    );
  } else {
    const method = onDevice ? undefined : predictedMethod(version);
    const tone = SPEC_TONES[onDevice ? 'ok' : methodTone(method)];
    body = (
      <Focusable
        testID="versions-summary"
        role="button"
        accessibilityLabel={[
          t('versions.openAll', { count: list.length }),
          retentionDescription(version, t),
        ]
          .filter(Boolean)
          .join('. ')}
        onPress={onOpen}>
        <FocusLift kind="none" radius={RADIUS}>
          <SummarySurface>
            <View style={{ flex: 1, gap: design.space.xs }}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: design.space.sm,
                  height: rows.badge,
                }}>
                <Text variant="overline" tone="muted">
                  {t('versions.card')}
                </Text>
                {onDevice ? (
                  <Badge
                    testID="versions-summary-downloaded"
                    label={t('downloads.detail.downloaded')}
                    variant="success"
                  />
                ) : null}
                {!onDevice && lastPlayed === version && !version.recommended ? (
                  <Badge
                    testID="versions-summary-last"
                    label={t('versions.current')}
                    variant="outline"
                  />
                ) : null}
              </View>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: design.space.sm,
                  height: rows.headline,
                }}>
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    fontFamily: fonts.displayBold,
                    fontSize: 19,
                    lineHeight: rows.headline,
                  }}>
                  {versionHeadline(version) || version.name}
                </Text>
                <VersionRetentionPill version={version} />
              </View>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: design.space.sm,
                  height: rows.chips,
                }}>
                {onDevice ? (
                  <View
                    testID="versions-summary-on-device"
                    style={{
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      backgroundColor: tone.bg,
                    }}>
                    <Text
                      variant="caption"
                      style={{ fontFamily: fonts.bodySemiBold, color: tone.fg }}>
                      {t('downloads.detail.onDevice')}
                    </Text>
                  </View>
                ) : method ? (
                  <View
                    testID="versions-summary-method"
                    style={{
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      backgroundColor: tone.bg,
                    }}>
                    <Text
                      variant="caption"
                      style={{ fontFamily: fonts.bodySemiBold, color: tone.fg }}>
                      {t(`versions.method.${method}`)}
                    </Text>
                  </View>
                ) : null}
                <Text variant="caption" tone="muted" numberOfLines={1} style={{ flex: 1 }}>
                  {versionFormats(version, t).join(' · ')}
                </Text>
              </View>
              {!onDevice && lastPlayed && lastPlayed !== version ? (
                <Text
                  testID="versions-summary-last"
                  variant="caption"
                  tone="muted"
                  numberOfLines={1}>
                  {t('versions.lastPlayedOther', {
                    version: versionHeadline(lastPlayed) || lastPlayed.name,
                  })}
                </Text>
              ) : null}
            </View>
            <View style={{ alignItems: 'center', flexDirection: 'row', gap: 2 }}>
              <Text variant="callout" tone="muted">
                {list.length}
              </Text>
              <ChevronRight size={design.layout.iconSize.md} color={colors.foreground.muted} />
            </View>
          </SummarySurface>
        </FocusLift>
      </Focusable>
    );
  }

  return (
    <View testID="versions-section" style={{ minHeight: cardHeight }}>
      {body}
    </View>
  );
}

const RADIUS = 20;

function useSurfaceStyle() {
  const design = useDesign();
  return {
    flexDirection: 'row',
    alignItems: 'center',
    gap: design.space.md,
    paddingVertical: design.space.md,
    paddingHorizontal: design.space.lg,
    borderRadius: RADIUS,
    borderCurve: 'continuous',
  } as const;
}

/** Glass card (Aurora C-phone); lighter while pressed or focused. */
function SummarySurface({ children }: { children: React.ReactNode }) {
  const surface = useSurfaceStyle();
  const { focus, hover, pressed } = useFocusState();
  const style = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      Math.max(focus.get(), hover.get() * 0.6, pressed.get()),
      [0, 1],
      [colors.scrim.clear, colors.glass.subtle]
    ),
  }));
  return (
    <Glass radius={RADIUS} intensity="regular">
      <Animated.View style={[surface, style]}>{children}</Animated.View>
    </Glass>
  );
}

/** The card's surface without focus states (loading skeleton). */
function StillSurface({ children }: { children: React.ReactNode }) {
  const surface = useSurfaceStyle();
  return (
    <Glass radius={RADIUS} intensity="regular">
      <View style={surface}>{children}</View>
    </Glass>
  );
}
