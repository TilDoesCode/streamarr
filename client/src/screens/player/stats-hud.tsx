'use no memo';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { SPEC_TONES } from '@/components/spec';
import { Text } from '@/components/ui/text';
import type { PlayerEngine } from '@/player/engines/types';
import type { Pacing } from '@/player/pacing/pacing';
import { cadenceText, formatRate, formatSignedMs } from '@/player/pacing/pacing-text';
import { usePacing } from '@/player/pacing/use-pacing';
import { usePlayerT, type PlayerT } from '@/player/use-player-t';
import { useShell } from '@/shell/use-shell';
import { colors, fonts } from '@/theme';

const LINES = 4;

/** The overlay's four lines; every line always exists ("—" while unknown), so the box never changes size. */
export function hudLines(pacing: Pacing, pt: PlayerT, locale: string): string[] {
  const unknown = pt('info.unknown');
  const cadence = cadenceText(pacing.cadence, pt, locale);
  const fps = pacing.fps ? `${formatRate(pacing.fps, locale)} fps` : `${unknown} fps`;
  const hz = pacing.display ? `${formatRate(pacing.display.refreshRate, locale)} Hz` : '';
  const rate = [fps, hz].filter(Boolean).join(' → ');
  const { totals, recent } = pacing;
  const drops =
    typeof totals.dropped !== 'number'
      ? pt('info.pacing.hudDropsTotal', { total: unknown })
      : recent && typeof recent.dropped === 'number'
        ? pt('info.pacing.hudDrops', {
            total: totals.dropped,
            recent: recent.dropped,
            seconds: recent.seconds,
          })
        : pt('info.pacing.hudDropsTotal', { total: totals.dropped });
  const timing = [
    typeof pacing.avSyncMs === 'number'
      ? pt('info.pacing.hudAv', { ms: formatSignedMs(pacing.avSyncMs) })
      : '',
    typeof totals.delayed === 'number' ? pt('info.pacing.hudLate', { count: totals.delayed }) : '',
    typeof pacing.maxConsecutiveDropped === 'number'
      ? pt('info.pacing.maxRun', { count: pacing.maxConsecutiveDropped })
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return [
    cadence ? `${rate} · ${cadence.short}` : rate,
    drops,
    timing || unknown,
    pacing.decoder || unknown,
  ];
}

/** Live stats in a corner while watching: never focusable or touchable, the same size in every state. */
export function StatsHud({
  engine,
  serverFps,
  top,
}: {
  engine: PlayerEngine | null | undefined;
  serverFps?: number | null;
  top: number;
}) {
  const pacing = usePacing(engine, serverFps, true);
  return pacing ? <StatsBox pacing={pacing} top={top} /> : null;
}

function StatsBox({ pacing, top }: { pacing: Pacing; top: number }) {
  const pt = usePlayerT();
  const { i18n } = useTranslation();
  const { large, s, font } = useShell();
  const lines = hudLines(pacing, pt, i18n.language);
  const tone = cadenceText(pacing.cadence, pt, i18n.language)?.tone;
  const size = large
    ? { fontSize: font(18, 12), lineHeight: font(26, 16) }
    : { fontSize: 11, lineHeight: 15 };
  const dot = Math.round(size.fontSize * 0.6);
  return (
    <View
      testID="player-stats-hud"
      pointerEvents="none"
      focusable={false}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{
        position: 'absolute',
        top,
        right: large ? s(64) : 16,
        width: large ? s(500) : 250,
        minHeight: size.lineHeight * LINES + (large ? s(24) : 12),
        paddingHorizontal: large ? s(18) : 9,
        paddingVertical: large ? s(12) : 6,
        borderRadius: large ? s(16) : 8,
        backgroundColor: colors.scrim.DEFAULT,
        borderWidth: 1,
        borderColor: colors.glass.border,
      }}>
      {lines.map((line, index) => (
        <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: dot }}>
          {index === 0 ? (
            <View
              testID={`player-stats-hud-${pacing.cadence?.kind ?? 'unknown'}`}
              style={{
                width: dot,
                height: dot,
                borderRadius: dot / 2,
                backgroundColor: tone ? SPEC_TONES[tone].fg : colors.foreground.subtle,
              }}
            />
          ) : null}
          <Text
            numberOfLines={1}
            style={[
              size,
              {
                flex: 1,
                fontFamily: fonts.mono,
                color: index === 0 ? colors.foreground.DEFAULT : colors.foreground.muted,
              },
            ]}>
            {line}
          </Text>
        </View>
      ))}
    </View>
  );
}
