import { act, fireEvent, screen } from '@testing-library/react-native';
import { createRef } from 'react';
import { Platform, StyleSheet } from 'react-native';

import i18n from '@/i18n';
import { tvFocus } from '@/components/focus/tv-focus';
import type { PlaybackController } from '@/player/controller';
import type { Clock } from '@/player/use-clock';
import { renderWithProviders } from '@/../jest/render';

import { PlayerOverlay } from '../player-overlay';

type TVEvent = { eventType: string; eventKeyAction?: number };
const mockTV = { listeners: new Set<(event: TVEvent) => void>() };
const mockKeys = {
  listener: null as ((event: { key: string; repeat: number; up?: boolean }) => void) | null,
  capture: [] as string[],
};

jest.mock('@modules/player-keys', () => ({
  playerKeysAvailable: true,
  setKeyCapture: (groups: string[]) => {
    mockKeys.capture = groups;
  },
  addKeyListener: (listener: (event: { key: string; repeat: number }) => void) => {
    mockKeys.listener = listener;
    return { remove: () => undefined };
  },
}));
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return Object.defineProperty(actual, 'useTVEventHandler', {
    value: (listener: (event: TVEvent) => void) => {
      mockTV.listeners.add(listener);
    },
  });
});
jest.mock('expo-video', () => ({ VideoAirPlayButton: () => null }));
jest.mock('@/player/engines', () => ({ ENGINE_LABELS: {} }));
jest.mock('@/components/focus/tv-focus', () => ({
  ...jest.requireActual('@/components/focus/tv-focus'),
  tvFocus: jest.fn(),
}));

const controller = {
  engine: {
    getSnapshot: () => ({ state: 'playing', tracks: { audio: [], subtitles: [] } }),
    Surface: null,
  },
  playback: { method: 'direct', mediaInfo: { audioTracks: [], subtitleTracks: [] } },
  preferences: {},
  paused: false,
  phase: 'playing',
  position: 52,
  duration: 600,
  pictureInPicture: false,
  currentAudio: () => null,
  currentSubtitle: () => null,
  renditionOf: () => undefined,
  seekTo: jest.fn(),
  seekBy: jest.fn(),
  togglePlay: jest.fn(),
  setPaused: jest.fn(),
} as unknown as PlaybackController;

const focusedIds = () =>
  (tvFocus as jest.Mock).mock.calls.map(
    ([target]) => (target as { props?: { testID?: string } } | null)?.props?.testID
  );

/** Native player-keys press (only the key-down reaches JS) while the D-pad is captured. */
const capturedKey = (key: string) => act(async () => mockKeys.listener?.({ key, repeat: 0 }));
const releasedKey = (key: string) =>
  act(async () => mockKeys.listener?.({ key, repeat: 0, up: true }));
/** A react-native-tvos key event as Android reports it (0 = down, 1 = up). */
const tvKey = (eventType: string, eventKeyAction: number) =>
  act(async () => mockTV.listeners.forEach((listener) => listener({ eventType, eventKeyAction })));

function overlay(clock: Clock, backRef = createRef<(() => boolean) | null>()) {
  return (
    <PlayerOverlay
      controller={controller}
      clock={clock}
      title="Big Buck Bunny"
      suspended={false}
      onPanel={jest.fn()}
      onClose={jest.fn()}
      backRef={backRef}
    />
  );
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  (tvFocus as jest.Mock).mockClear();
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.spyOn(Platform, 'isTV', 'get').mockReturnValue(true);
});
afterEach(() => jest.restoreAllMocks());

/** ▲ on the row: native focus moves to the seek bar above it. */
const toSeekBar = () => fireEvent(screen.getByTestId('player-seek'), 'focus', {});

describe('Android TV: the D-pad follows the layout, the seek bar lies above the buttons', () => {
  it('▼ from the seek bar lands on the row and its key-up does not pull focus back', async () => {
    const view = await renderWithProviders(overlay({ position: 52, duration: 600, buffered: 60 }));
    await toSeekBar();
    expect(mockKeys.capture).toContain('dpad');

    // ▼ on the seek bar: player-keys takes the key-down, the key-up still reaches React Native.
    (tvFocus as jest.Mock).mockClear();
    await capturedKey('down');
    await tvKey('down', 1);
    expect(focusedIds()).not.toContain('player-seek');
    expect(focusedIds().at(-1)).toBe('player-toggle');
    expect(mockKeys.capture).not.toContain('dpad');

    // Progress updates afterwards never move focus.
    (tvFocus as jest.Mock).mockClear();
    for (let second = 53; second < 58; second++)
      await view.rerender(overlay({ position: second, duration: 600, buffered: second + 20 }));
    expect(tvFocus).not.toHaveBeenCalled();
    expect(screen.getByTestId('player-overlay')).toBeOnTheScreen();
  });

  it('progress updates while the seek bar holds focus do not re-request focus', async () => {
    const view = await renderWithProviders(overlay({ position: 52, duration: 600, buffered: 60 }));
    await toSeekBar();
    (tvFocus as jest.Mock).mockClear();
    for (let second = 53; second < 58; second++)
      await view.rerender(overlay({ position: second, duration: 600, buffered: second + 20 }));
    expect(tvFocus).not.toHaveBeenCalled();
  });

  it('▲ on the seek bar and ▼ on the row stay where they are: nothing lies beyond', async () => {
    await renderWithProviders(overlay({ position: 52, duration: 600, buffered: 60 }));
    (tvFocus as jest.Mock).mockClear();
    await tvKey('down', 0);
    await tvKey('down', 1);
    expect(tvFocus).not.toHaveBeenCalled();
    await toSeekBar();
    (tvFocus as jest.Mock).mockClear();
    await capturedKey('up');
    await tvKey('up', 1);
    expect(focusedIds()).not.toContain('player-toggle');
    expect(mockKeys.capture).toContain('dpad');
  });
});

describe('scrubbing with ◀/▶ on the seek bar', () => {
  const seekTo = controller.seekTo as jest.Mock;
  beforeEach(() => {
    jest.useFakeTimers();
    seekTo.mockClear();
  });
  afterEach(() => jest.useRealTimers());

  it('shows where it goes, seeks once soon after the last key-up', async () => {
    await renderWithProviders(overlay({ position: 52, duration: 600, buffered: 60 }));
    await act(async () =>
      fireEvent(screen.getByTestId('player-bar'), 'layout', {
        nativeEvent: { layout: { x: 0, y: 800, width: 1700, height: 200 } },
      })
    );
    await toSeekBar();
    await capturedKey('left');
    await releasedKey('left');
    await act(async () => jest.advanceTimersByTime(200));
    await capturedKey('left');
    expect(screen.getByTestId('player-scrub-target')).toHaveTextContent('0:32');
    expect(screen.getByTestId('player-scrub-bubble')).toHaveTextContent(/−0:20/);
    expect(screen.getByTestId('player-seek-from')).toBeTruthy();
    await releasedKey('left');
    expect(seekTo).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(300));
    expect(seekTo.mock.calls).toEqual([[32]]);
    expect(screen.queryByTestId('player-scrub-bubble')).toBeNull();
  });

  it('Back drops the jump and keeps the controls', async () => {
    const backRef = createRef<(() => boolean) | null>();
    await renderWithProviders(overlay({ position: 52, duration: 600, buffered: 60 }, backRef));
    await toSeekBar();
    await capturedKey('right');
    await act(async () => expect(backRef.current?.()).toBe(true));
    await act(async () => jest.advanceTimersByTime(1_000));
    expect(seekTo).not.toHaveBeenCalled();
    expect(screen.getByTestId('player-overlay')).toBeOnTheScreen();
    expect(screen.getByTestId('player-position')).toHaveTextContent('0:52');
  });
});

describe('timeline layers', () => {
  it('draws what the server holds behind the player buffer and the played part', async () => {
    const GET = jest.fn(async () => ({
      data: {
        known: true,
        complete: false,
        ranges: [
          { start: 0, end: 0.4 },
          { start: 0.6, end: 0.7 },
        ],
      },
      response: new Response(null, { status: 200 }),
    }));
    const withServer = {
      ...controller,
      options: { client: { GET } },
      playback: { ...controller.playback, playbackId: 'p1' },
    } as unknown as PlaybackController;
    await renderWithProviders(
      <PlayerOverlay
        controller={withServer}
        clock={{ position: 52, duration: 600, buffered: 90 }}
        title="Big Buck Bunny"
        suspended={false}
        onPanel={jest.fn()}
        onClose={jest.fn()}
        backRef={createRef()}
      />
    );
    await act(async () => undefined);
    expect(GET).toHaveBeenCalledWith(
      '/api/v1/viewer/playback/{playbackId}/buffer',
      expect.anything()
    );
    const held = screen.getAllByTestId('player-seek-held');
    const percent = (value: string) => Math.round(parseFloat(value) * 100) / 100;
    expect(
      held.map((bar) => [percent(bar.props.style.left), percent(bar.props.style.width)])
    ).toEqual([
      [0, 40],
      [60, 10],
    ]);
    expect(StyleSheet.flatten(screen.getByTestId('player-seek-buffered').props.style).width).toBe(
      '15%'
    );
  });
});
