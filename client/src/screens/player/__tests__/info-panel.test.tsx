import { fireEvent, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

import i18n from '@/i18n';
import { deviceSettings } from '@/lib/storage';
import type { PlaybackController } from '@/player/controller';
import type { EngineSnapshot, EngineStats, PlayerEngine } from '@/player/engines/types';
import { STATS_OVERLAY_KEY } from '@/player/pacing/stats-overlay-setting';
import { renderWithProviders } from '@/../jest/render';

import { PlayerPanels } from '../player-panels';
import { hudLines, StatsHud } from '../stats-hud';
import { pacingOf } from '@/player/pacing/pacing';
import type { PlayerT } from '@/player/use-player-t';

jest.mock('@/player/engines', () => ({ ENGINE_LABELS: { streamybox: 'Streamybox' } }));
jest.mock('@/browse/queries', () => ({
  ...jest.requireActual('@/browse/queries'),
  useVersions: () => ({ data: undefined }),
}));

const mockDisplay = {
  mode: { width: 3840, height: 2160, refreshRate: 60, refreshRates: [24, 25, 30, 50, 60] } as
    object | null,
};
jest.mock('@modules/media-caps/src/MediaCapsModule', () => ({
  getCapabilitiesAsync: () => Promise.reject(new Error('native only')),
  getDisplayMode: () => mockDisplay.mode,
  addListener: () => ({ remove: () => undefined }),
}));

function fakeEngine(stats: EngineStats, frameRate?: number): PlayerEngine {
  const snapshot: EngineSnapshot = {
    state: 'playing',
    position: 10,
    duration: 3600,
    buffered: 40,
    tracks: { audio: [], subtitles: [], ...(frameRate ? { video: { frameRate } } : {}) },
    stats,
  };
  return {
    kind: 'streamybox',
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
  } as unknown as PlayerEngine;
}

function fakeController(engine: PlayerEngine, fps?: number) {
  return {
    engine,
    playback: {
      method: 'direct',
      mediaInfo: { audioTracks: [], subtitleTracks: [], video: { fps } },
    },
    preferences: { engine: 'auto' },
    currentAudio: () => null,
    currentSubtitle: () => null,
    renditionOf: () => undefined,
  } as unknown as PlaybackController;
}

const JUDDER: EngineStats = {
  decoder: 'hevc hwdec=mediacodec',
  droppedFrames: 0,
  outputDroppedFrames: 0,
  decoderDroppedFrames: 0,
  delayedFrames: 0,
  avSyncMs: 3,
  frameRateRequest: { rate: 24, content: 23.976, reason: 'twin' },
};

const os = Platform.OS;
beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  deviceSettings.remove(STATS_OVERLAY_KEY);
  await i18n.changeLanguage('de');
});
afterEach(() => jest.replaceProperty(Platform, 'OS', os));
afterAll(() => i18n.changeLanguage('en'));

describe('Info panel: frame pacing', () => {
  it('keeps the existing rows and adds the pacing section (box at 60 Hz, 23.976 content)', async () => {
    await renderWithProviders(
      <PlayerPanels
        panel="info"
        onClose={jest.fn()}
        controller={fakeController(fakeEngine(JUDDER, 23.976))}
        title="Strange New Worlds"
      />
    );
    for (const label of ['Methode', 'Warum', 'Video', 'Audio', 'Container', 'Player', 'Puffer'])
      expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('Bildwiedergabe')).toBeTruthy();
    expect(screen.getByText('3840 × 2160 · 60 Hz')).toBeTruthy();
    expect(screen.getByText('Bietet 24 · 25 · 30 · 50 · 60 Hz')).toBeTruthy();
    expect(screen.getByText('24 Hz für 23,976-fps-Inhalt · kein 23,976-Hz-Modus')).toBeTruthy();
    expect(screen.getByText('Ruckelt (3:2-Pulldown)')).toBeTruthy();
    expect(screen.getByTestId('player-info-pacing-uneven')).toBeTruthy();
    expect(screen.getByText('0 ausgelassen')).toBeTruthy();
    expect(screen.getByText('Decoder 0 · Ausgabe 0 · verspätet 0')).toBeTruthy();
    expect(screen.getByText('+3 ms')).toBeTruthy();
    expect(screen.getByText(/sehen nur Decoder und Ausgabe/)).toBeTruthy();
  });

  it('uses the server probe until the track reports a rate', async () => {
    await renderWithProviders(
      <PlayerPanels
        panel="info"
        onClose={jest.fn()}
        controller={fakeController(fakeEngine({ droppedFrames: 0 }), 25)}
        title="x"
      />
    );
    expect(screen.getByText('Ungleichmäßig: Bewegungen ruckeln')).toBeTruthy();
  });

  it('shows no verdict without a frame rate', async () => {
    await renderWithProviders(
      <PlayerPanels
        panel="info"
        onClose={jest.fn()}
        controller={fakeController(fakeEngine({}))}
        title="x"
      />
    );
    expect(screen.getByText('Bildrate wird ermittelt')).toBeTruthy();
    expect(screen.getByTestId('player-info-pacing-unknown')).toBeTruthy();
  });

  it('hides display, request and cadence where the display mode is unreadable (Apple, web)', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    await renderWithProviders(
      <PlayerPanels
        panel="info"
        onClose={jest.fn()}
        controller={fakeController(fakeEngine(JUDDER, 23.976))}
        title="x"
      />
    );
    expect(screen.queryByTestId('player-info-pacing-display')).toBeNull();
    expect(screen.queryByTestId('player-info-pacing-cadence')).toBeNull();
    expect(screen.getByTestId('player-info-pacing-frames')).toBeTruthy();
  });

  it('turns the stats overlay on and off and keeps it on the device', async () => {
    await renderWithProviders(
      <PlayerPanels
        panel="info"
        onClose={jest.fn()}
        controller={fakeController(fakeEngine(JUDDER, 23.976))}
        title="x"
      />
    );
    const toggle = screen.getByRole('switch', { name: 'Statistik-Overlay' });
    expect(screen.getByTestId('player-info-overlay-off')).toBeTruthy();
    await fireEvent.press(toggle);
    expect(deviceSettings.getBoolean(STATS_OVERLAY_KEY)).toBe(true);
    expect(screen.getByTestId('player-info-overlay-on')).toBeTruthy();
    await fireEvent.press(toggle);
    expect(deviceSettings.contains(STATS_OVERLAY_KEY)).toBe(false);
  });
});

describe('stats overlay (HUD)', () => {
  const t = (language: string): PlayerT => {
    const translate = i18n.t as unknown as (key: string, options: object) => string;
    return (key, options) => translate(key, { ...options, lng: language, ns: 'player' });
  };

  it('shows four short lines and cannot take focus or touches', async () => {
    await renderWithProviders(<StatsHud engine={fakeEngine(JUDDER, 23.976)} top={100} />);
    const hud = screen.getByTestId('player-stats-hud', { includeHiddenElements: true });
    expect(hud.props.pointerEvents).toBe('none');
    expect(hud.props.focusable).toBe(false);
    expect(
      screen.getByText('23,976 fps → 60 Hz · 3:2-Pulldown', { includeHiddenElements: true })
    ).toBeTruthy();
    expect(screen.getByText('Ausgelassen 0', { includeHiddenElements: true })).toBeTruthy();
    expect(
      screen.getByText('A/V +3 ms · verspätet 0', { includeHiddenElements: true })
    ).toBeTruthy();
    expect(screen.getByText('hevc hwdec=mediacodec', { includeHiddenElements: true })).toBeTruthy();
  });

  it('keeps all four lines while nothing is known yet', () => {
    const empty = pacingOf({ display: null, snapshot: null });
    expect(hudLines(empty, t('en'), 'en')).toEqual(['— fps', 'Dropped —', '—', '—']);
    const known = pacingOf({
      display: { width: 1920, height: 1080, refreshRate: 24, refreshRates: [24, 60] },
      snapshot: fakeEngine({ droppedFrames: 2 }, 24000 / 1001).getSnapshot(),
    });
    expect(hudLines(known, t('en'), 'en')).toEqual([
      '23.976 fps → 24 Hz · 1 frame every 42 s',
      'Dropped 2',
      '—',
      '—',
    ]);
  });
});
