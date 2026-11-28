'use no memo';
import { useTranslation } from 'react-i18next';
import { View, type TextStyle } from 'react-native';

import { Focusable, FocusLift } from '@/components/focus';
import { CircleCheck, Info, TriangleAlert, type LucideIcon } from '@/components/icons';
import { SPEC_TONES } from '@/components/spec';
import type { SpecTone } from '@/components/spec/spec-model';
import { Text } from '@/components/ui/text';
import type { Pacing } from '@/player/pacing/pacing';
import {
  cadenceText,
  displayText,
  formatSignedMs,
  framesText,
  framesTone,
  requestText,
} from '@/player/pacing/pacing-text';
import { usePlayerT } from '@/player/use-player-t';
import { useShell } from '@/shell/use-shell';
import { colors, fonts } from '@/theme';

const TONE_ICONS: Partial<Record<SpecTone, LucideIcon>> = {
  ok: CircleCheck,
  info: Info,
  warn: TriangleAlert,
  bad: TriangleAlert,
};

type RowProps = {
  label: string;
  /** Lines the row always takes, so values that arrive later never resize the panel. */
  lines: number;
  testID?: string;
  children: React.ReactNode;
};

function useRowText() {
  const { s, font } = useShell();
  const text: TextStyle = { fontSize: font(21, 14), lineHeight: font(29, 19) };
  const spec: TextStyle = { fontFamily: fonts.mono, fontSize: font(19, 13), letterSpacing: s(0.3) };
  return { s, text, spec };
}

function Row({ label, lines, testID, children }: RowProps) {
  const { s, text } = useRowText();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: s(24),
        minHeight: (text.lineHeight ?? 0) * lines,
      }}>
      <Text tone="muted" style={[text, { width: s(150) }]}>
        {label}
      </Text>
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

/** The Info panel's "Frame pacing" rows; display, request and cadence only where the display mode is readable (Android). */
export function PacingRows({ pacing, streamybox }: { pacing: Pacing; streamybox: boolean }) {
  const pt = usePlayerT();
  const { i18n } = useTranslation();
  const locale = i18n.language;
  const { s, text, spec } = useRowText();
  const value = [text, { color: colors.foreground.DEFAULT }];
  const muted = [text, spec, { color: colors.foreground.muted }];
  const [mode, offers] = displayText(pacing, pt, locale);
  const request = requestText(pacing, pt, locale);
  const cadence = cadenceText(pacing.cadence, pt, locale);
  const frames = framesText(pacing, pt, locale);
  const Icon = cadence ? TONE_ICONS[cadence.tone] : undefined;
  const iconSize = text.lineHeight ? Math.round(text.lineHeight * 0.8) : 16;
  return (
    <View testID="player-info-pacing" style={{ gap: s(10) }}>
      <Text variant="overline" tone="muted" style={{ marginTop: s(14) }}>
        {pt('info.pacing.title')}
      </Text>
      {pacing.display ? (
        <>
          <Row label={pt('info.pacing.display')} lines={2} testID="player-info-pacing-display">
            <Text style={[value, spec]} numberOfLines={1}>
              {mode}
            </Text>
            <Text style={muted} numberOfLines={1}>
              {offers}
            </Text>
          </Row>
          <Row label={pt('info.pacing.requested')} lines={2} testID="player-info-pacing-request">
            <Text style={value} numberOfLines={2}>
              {request ?? pt('info.unknown')}
            </Text>
          </Row>
          <Row label={pt('info.pacing.cadence')} lines={3} testID="player-info-pacing-cadence">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: s(10) }}>
              <View
                testID={`player-info-pacing-${pacing.cadence?.kind ?? 'unknown'}`}
                style={{ width: iconSize, alignItems: 'center' }}>
                {Icon && cadence ? (
                  <Icon size={iconSize} color={SPEC_TONES[cadence.tone].fg} strokeWidth={2.4} />
                ) : null}
              </View>
              <Text
                style={[
                  text,
                  {
                    flex: 1,
                    fontFamily: fonts.bodySemiBold,
                    color: cadence ? SPEC_TONES[cadence.tone].fg : colors.foreground.muted,
                  },
                ]}
                numberOfLines={1}>
                {cadence?.verdict ?? pt('info.pacing.pending')}
              </Text>
            </View>
            <Text style={[text, { color: colors.foreground.muted }]} numberOfLines={2}>
              {cadence?.detail ?? ''}
            </Text>
          </Row>
        </>
      ) : null}
      <Row label={pt('info.pacing.frames')} lines={3} testID="player-info-pacing-frames">
        <Text
          style={[
            value,
            framesTone(pacing) !== 'neutral' && { color: SPEC_TONES[framesTone(pacing)].fg },
          ]}
          numberOfLines={1}>
          {frames?.[0] ?? pt('info.unknown')}
        </Text>
        <Text style={muted} numberOfLines={2}>
          {frames?.[1] ?? ''}
        </Text>
      </Row>
      {streamybox ? (
        <Row label={pt('info.pacing.avSync')} lines={1} testID="player-info-pacing-av">
          <Text style={[value, spec]} numberOfLines={1}>
            {typeof pacing.avSyncMs === 'number'
              ? pt('info.pacing.avValue', { ms: formatSignedMs(pacing.avSyncMs) })
              : pt('info.unknown')}
          </Text>
        </Row>
      ) : null}
      <Text style={[text, { color: colors.foreground.muted }]}>{pt('info.pacing.note')}</Text>
    </View>
  );
}

/** "Stats overlay  On/Off": a switch row; the state pill keeps one width for both words. */
export function OverlayToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  const pt = usePlayerT();
  const { s, text } = useRowText();
  const tone = on ? SPEC_TONES.ok : SPEC_TONES.neutral;
  return (
    <Focusable
      testID="player-info-overlay"
      role="switch"
      aria-checked={on}
      accessibilityState={{ checked: on }}
      accessibilityLabel={pt('info.pacing.overlay')}
      onPress={onToggle}>
      <FocusLift kind="none" radius={s(24)}>
        <View
          style={{
            marginTop: s(10),
            paddingHorizontal: s(20),
            paddingVertical: s(16),
            borderRadius: s(24),
            backgroundColor: colors.glass.subtle,
            flexDirection: 'row',
            alignItems: 'center',
            gap: s(16),
          }}>
          <View style={{ flex: 1 }}>
            <Text style={[text, { color: colors.foreground.DEFAULT }]}>
              {pt('info.pacing.overlay')}
            </Text>
            <Text style={[text, { color: colors.foreground.muted }]}>
              {pt('info.pacing.overlayHint')}
            </Text>
          </View>
          <View
            testID={`player-info-overlay-${on ? 'on' : 'off'}`}
            style={{
              width: s(84),
              alignItems: 'center',
              paddingVertical: s(6),
              borderRadius: s(16),
              borderWidth: 1,
              borderColor: tone.border,
              backgroundColor: tone.bg,
            }}>
            <Text style={[text, { color: tone.fg, fontFamily: fonts.bodySemiBold }]}>
              {pt(on ? 'info.pacing.on' : 'info.pacing.off')}
            </Text>
          </View>
        </View>
      </FocusLift>
    </Focusable>
  );
}
