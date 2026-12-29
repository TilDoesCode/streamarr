'use no memo';
import type { TFunction } from 'i18next';
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Platform, View } from 'react-native';

import { useVersions } from '@/browse/queries';
import { languageName, plainReasons, versionHeadline } from '@/browse/version-format';
import { Focusable, FocusLift, useInitialFocus } from '@/components/focus';
import { methodTone, SpecLabel } from '@/components/spec';
import { Text } from '@/components/ui/text';
import { VersionPicker } from '@/browse/version-picker';
import { Sheet, SheetItem } from '@/components/ui/sheet';
import type { AudioTrack, PlaybackController, SubtitleTrack } from '@/player/controller';
import { ENGINE_LABELS } from '@/player/engines';
import {
  audioOutputLabel,
  audioSpec,
  audioTransfer,
  betterVersion,
  containerTransfer,
  dolbyVisionLabel,
  subtitleFormat,
  subtitleLabel,
  videoTransfer,
} from '@/player/overlay-labels';
import { usePacing } from '@/player/pacing/use-pacing';
import { useStatsOverlay } from '@/player/pacing/stats-overlay-setting';
import type { Clock } from '@/player/use-clock';
import { usePlayerT, type PlayerT } from '@/player/use-player-t';
import { useShell } from '@/shell/use-shell';
import { colors, fonts } from '@/theme';

import { OverlayToggle, PacingRows } from './pacing-info';

export type PanelKind = 'audio' | 'subtitles' | 'version' | 'quality' | 'engine' | 'info';

// Android TV: a Modal adds a second full-screen window, which pushes the UI to GPU composition over the video.
const inlinePanels = () => Platform.OS === 'android' && Platform.isTV;

export const PANELS: readonly PanelKind[] = [
  'audio',
  'subtitles',
  'version',
  'quality',
  'engine',
  'info',
];

/** Large-shell glass panels (shell px); Info holds its title, the method pill and Close on one line (Q1-01). */
export const PANEL_WIDTH = 520;
export const INFO_PANEL_WIDTH = 700;

/** The open glass panel's width (shell px); null when none is open. */
export const panelWidthOf = (panel: PanelKind | null) =>
  panel === null ? null : panel === 'info' ? INFO_PANEL_WIDTH : PANEL_WIDTH;

const QUALITIES = [null, 2160, 1080, 720, 480] as const;
const ENGINES = ['auto', 'native', 'vlc'] as const;

type Props = {
  panel: PanelKind | null;
  onClose: () => void;
  controller: PlaybackController;
  title: string;
  /** Large shell (TV, web desktop): floating glass panels on the right (Aurora C-player). */
  glass?: boolean;
  clock?: Clock;
  onPanel?: (panel: PanelKind) => void;
  /** Back pressed while a panel is still sliding out (TV): the player's next Back step. */
  onBack?: () => void;
};

/** Language name; the file's title only tells apart two tracks of one language (e.g. a commentary). */
function audioLabel(
  track: AudioTrack,
  tracks: readonly AudioTrack[],
  locale: string,
  pt: PlayerT,
  t: TFunction
): string {
  // With the app's own names (`t`), like the audio chip.
  const language = track.language ? languageName(track.language, locale, t) : '';
  const shared = tracks.filter((item) => item.language === track.language).length > 1;
  if (language && !shared) return language;
  return (
    [language, track.title].filter(Boolean).join(' · ') ||
    pt('trackFallback', { index: track.index })
  );
}

function subtitleDescription(track: SubtitleTrack, pt: PlayerT): string {
  return [subtitleFormat(track.codec), track.forced ? pt('forced') : '']
    .filter(Boolean)
    .join(' · ');
}

/** Audio, subtitle, version, quality, engine and info panels of the player. */
export function PlayerPanels({
  panel,
  onClose,
  controller,
  title,
  glass = false,
  clock,
  onPanel,
  onBack,
}: Props) {
  const pt = usePlayerT();
  const { i18n, t } = useTranslation();
  const locale = i18n.language;
  const playback = controller.playback;
  const info = playback?.mediaInfo;
  const pick = (action: () => Promise<unknown> | void) => {
    onClose();
    void action();
  };

  if (panel === 'version')
    return (
      <VersionPicker
        open
        onClose={onClose}
        workId={playback?.workId}
        title={title}
        currentReleaseId={playback?.version?.releaseId}
        glass={glass}
        inline={inlinePanels()}
        onPlay={(version) => {
          if (version.releaseId && version.releaseId !== playback?.version?.releaseId)
            pick(() => controller.selectVersion(version.releaseId ?? ''));
          else onClose();
        }}
      />
    );

  const audio = controller.currentAudio();
  const subtitle = controller.currentSubtitle();
  const maxHeight = controller.preferences.maxHeight ?? null;
  const engine = controller.preferences.engine ?? 'auto';

  return (
    <Sheet
      open={panel !== null}
      onClose={onClose}
      onBackWhileClosing={onBack}
      inline={inlinePanels()}
      testID={panel ? `player-panel-${panel}` : undefined}
      title={panel ? pt(panel === 'info' ? 'info.title' : `controls.${panel}`) : ''}
      subtitle={
        panel === 'quality'
          ? pt('quality.hint')
          : panel === 'engine'
            ? [
                pt('enginePref.hint'),
                controller.engine?.kind === 'streamybox' ? pt('enginePref.streamybox') : '',
              ]
                .filter(Boolean)
                .join(' ')
            : undefined
      }
      wide={panel === 'info'}
      glass={glass ? { width: panel === 'info' ? INFO_PANEL_WIDTH : PANEL_WIDTH } : false}
      accessory={
        panel === 'info' && playback?.method ? (
          <SpecLabel
            label={pt(`methods.${playback.method as 'direct'}`)}
            tone={methodTone(playback.method)}
          />
        ) : undefined
      }>
      {panel === 'audio'
        ? (info?.audioTracks ?? []).map((track, _index, tracks) => (
            <SheetItem
              key={track.index}
              label={audioLabel(track, tracks, locale, pt, t)}
              description={audioSpec(track, controller.renditionOf(track.index))}
              selected={audio === track.index}
              preferred={audio === track.index}
              onPress={() => pick(() => controller.selectAudio(track))}
            />
          ))
        : null}
      {panel === 'subtitles'
        ? [
            <SheetItem
              key="off"
              label={pt('subtitlesOff')}
              selected={subtitle === null}
              preferred={subtitle === null}
              onPress={() => pick(() => controller.selectSubtitle(null))}
            />,
            ...(info?.subtitleTracks ?? []).map((track, _index, tracks) => (
              <SheetItem
                key={track.index}
                label={subtitleLabel(
                  track,
                  tracks,
                  (code) => languageName(code, locale, t),
                  pt('trackFallback', { index: track.index })
                )}
                description={subtitleDescription(track, pt)}
                inlineDescription={glass}
                selected={subtitle === track.index}
                preferred={subtitle === track.index}
                onPress={() => pick(() => controller.selectSubtitle(track))}
              />
            )),
          ]
        : null}
      {panel === 'quality'
        ? QUALITIES.map((height) => (
            <SheetItem
              key={height ?? 'original'}
              label={height ? pt('quality.height', { height }) : pt('quality.original')}
              selected={maxHeight === height}
              preferred={maxHeight === height}
              onPress={() =>
                pick(() => (maxHeight === height ? undefined : controller.setQuality(height)))
              }
            />
          ))
        : null}
      {panel === 'engine'
        ? ENGINES.map((kind) => (
            <SheetItem
              key={kind}
              label={pt(`enginePref.${kind}`)}
              selected={engine === kind}
              preferred={engine === kind}
              onPress={() =>
                pick(() => (engine === kind ? undefined : controller.setEnginePreference(kind)))
              }
            />
          ))
        : null}
      {panel === 'info' ? (
        <InfoTable controller={controller} clock={clock} onSwitch={() => onPanel?.('version')} />
      ) : null}
    </Sheet>
  );
}

function InfoTable({
  controller,
  clock,
  onSwitch,
}: {
  controller: PlaybackController;
  clock?: Clock;
  onSwitch: () => void;
}) {
  const pt = usePlayerT();
  const { t } = useTranslation();
  const { s, font } = useShell();
  const playback = controller.playback;
  const info = playback?.mediaInfo;
  const versions = useVersions(playback?.workId, !!playback?.workId);
  const better = betterVersion(
    versions.data?.versions ?? [],
    playback?.version?.releaseId,
    playback?.method
  );
  const snapshot = controller.engine?.getSnapshot();
  const stats = snapshot?.stats;
  const shown = snapshot?.tracks.video;
  const dolbyVision =
    controller.engine?.kind === 'streamybox'
      ? dolbyVisionLabel(info?.video, shown && 'output' in shown ? String(shown.output) : null, pt)
      : null;
  const audio = info?.audioTracks?.find((track) => track.index === controller.currentAudio());
  const method = playback?.method;
  const why =
    plainReasons(playback?.decision?.reasons, t).join('\n') ||
    (method ? t(`versions.plain.${method as 'direct'}`) : undefined);
  const ahead = clock ? Math.max(0, Math.round(clock.buffered - clock.position)) : undefined;
  const pacing = usePacing(controller.engine, info?.video?.fps, true);
  const [overlay, setOverlay] = useStatsOverlay();
  const engine = [
    controller.engine ? ENGINE_LABELS[controller.engine.kind] : '',
    stats?.decoder ?? '',
  ]
    .filter(Boolean)
    .join(' · ');
  const rows: [string, string | null | undefined, boolean][] = [
    [pt('info.method'), method ? pt(`methods.${method as 'direct'}`) : null, false],
    [pt('info.why'), why, false],
    [pt('info.video'), videoTransfer(info?.video), true],
    ...(dolbyVision ? [[pt('info.hdr'), dolbyVision, false] as [string, string, boolean]] : []),
    [
      pt('info.audio'),
      audioTransfer(audio, audio ? controller.renditionOf(audio.index) : undefined),
      true,
    ],
    ...(stats?.audioEncoding
      ? [
          [pt('info.audioOut'), audioOutputLabel(stats, pt), true] as [
            string,
            string | null,
            boolean,
          ],
        ]
      : []),
    [pt('info.container'), containerTransfer(info?.container, method), true],
    [
      pt('info.bitrate'),
      info?.bitrateKbps ? `${Math.round(info.bitrateKbps / 100) / 10} Mbit/s` : null,
      true,
    ],
    [pt('info.engine'), engine, false],
    [
      pt('info.buffer'),
      [
        ahead !== undefined ? pt('info.bufferAhead', { seconds: ahead }) : '',
        stats?.droppedFrames !== undefined
          ? pt('info.dropped', { count: stats.droppedFrames })
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
      false,
    ],
  ];
  const text = { fontSize: font(21, 14), lineHeight: font(29, 19) };
  return (
    <View testID="player-info-table" style={{ gap: s(10), paddingBottom: s(8) }}>
      <InfoRows anchor={inlinePanels()} label={pt('info.title')}>
        {rows.map(([label, value, spec]) => (
          <View key={label} style={{ flexDirection: 'row', gap: s(24) }}>
            <Text tone="muted" style={[text, { width: s(150) }]}>
              {label}
            </Text>
            <Text
              style={[
                text,
                { flex: 1, color: colors.foreground.DEFAULT },
                spec && { fontFamily: fonts.mono, fontSize: font(19, 13), letterSpacing: s(0.3) },
              ]}>
              {value || pt('info.unknown')}
            </Text>
          </View>
        ))}
      </InfoRows>
      {pacing ? (
        <InfoRows
          block={inlinePanels()}
          label={pt('info.pacing.title')}
          testID="player-info-pacing-rows">
          <PacingRows pacing={pacing} streamybox={controller.engine?.kind === 'streamybox'} />
        </InfoRows>
      ) : null}
      <OverlayToggle on={overlay} onToggle={() => setOverlay(!overlay)} />
      {better ? (
        <Focusable
          testID="player-info-better"
          role="button"
          onPress={onSwitch}
          accessibilityLabel={pt('info.switch')}>
          <FocusLift kind="none" radius={s(24)}>
            <View
              style={{
                marginTop: s(10),
                padding: s(20),
                borderRadius: s(24),
                backgroundColor: colors.glass.subtle,
                gap: s(8),
              }}>
              <Text style={[text, { color: colors.foreground.DEFAULT }]}>
                {pt('info.better', { version: versionHeadline(better) || better.name })}
              </Text>
              <Text
                style={[text, { color: colors.accent.DEFAULT, fontFamily: fonts.bodySemiBold }]}>
                {pt('info.switch')}
              </Text>
            </View>
          </FocusLift>
        </Focusable>
      ) : null}
    </View>
  );
}

/** Inline panel: no new window takes focus, so the rows hold it (Back closes, ▼ reaches the pacing rows and buttons). */
function InfoRows({
  anchor = false,
  block = anchor,
  label,
  testID = 'player-info-rows',
  children,
}: {
  anchor?: boolean;
  /** A focus stop of its own (TV): ▼ scrolls the panel to it. */
  block?: boolean;
  label: string;
  testID?: string;
  children: ReactNode;
}) {
  const { s } = useShell();
  const ref = useRef<View>(null);
  useInitialFocus(ref, anchor);
  if (!block) return children;
  return (
    <Focusable ref={ref} testID={testID} accessibilityLabel={label} style={{ gap: s(10) }}>
      {children}
    </Focusable>
  );
}
