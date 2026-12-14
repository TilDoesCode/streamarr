import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { Dimensions, Platform, StyleSheet } from 'react-native';

import i18n from '@/i18n';
import { renderWithProviders } from '@/../jest/render';
import { row } from '@/../jest/player/matrix';
import type { PlayerStatus } from '@/player/recovery/status';
import { vlcOffered } from '@/screens/player/card-actions';
import { PlayScreen } from '@/screens/player/play-screen';
import { largeHeaderBottom } from '@/screens/player/header-geometry';
import { createDesign } from '@/theme';

// Rows A15, B07/B10, E01, E02, E07, E09–E11, E16 as the viewer sees them: the real PlayScreen, a driven controller (V1).

/** The controller the screen creates: only what the screen reads, driven by the test. */
class MockPlayer {
  static all: MockPlayer[] = [];
  static throwOnCreate = false;
  phase = 'starting';
  paused = false;
  ended = false;
  pictureInPicture = false;
  notice: object | null = null;
  failure: object | null = null;
  states: string[] = [];
  resumeSeconds = 0;
  /** The title's length as the controller knows it (0 = the clock's). */
  duration = 0;
  playback: object | null = null;
  preferences: object = { engine: 'auto' };
  engine = null;
  status: PlayerStatus = { spinner: false, hint: null, actions: [] };
  private version = 0;
  private listeners = new Set<() => void>();
  constructor(
    readonly options: {
      profile: unknown;
      workId?: string;
      releaseId?: string;
      preferences?: object;
    }
  ) {
    if (MockPlayer.throwOnCreate) throw new Error('engine module missing');
    this.preferences = { engine: 'auto', ...options.preferences };
    MockPlayer.all.push(this);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getVersion = () => this.version;
  update(over: Partial<MockPlayer>) {
    Object.assign(this, over);
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }
  start = jest.fn(async () => undefined);
  stop = jest.fn(async () => undefined);
  retry = jest.fn(() => true);
  dismissNotice = jest.fn(() => this.update({ notice: null }));
  setPaused = jest.fn();
  yieldToOtherTab = jest.fn();
  endSession = jest.fn();
}

const mockProps: {
  panels?: { panel: unknown };
  picker?: { open: boolean };
  overlay?: { onPanel(kind: string): void };
  endCard?: { onBack(): void };
} = {};
const mockCaps = jest.fn<Promise<{ profile: object }>, []>(async () => ({ profile: {} }));
const mockClock = { position: 0, duration: 0 };
const mockNext: { current: object | null } = { current: null };
const mockRouter = { back: jest.fn(), replace: jest.fn(), canGoBack: () => true };

let mockWindow: { width: number; height: number; scale: number; fontScale: number } | undefined;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => {
  const actual = jest.requireActual('react-native/Libraries/Utilities/useWindowDimensions');
  return { __esModule: true, default: () => mockWindow ?? actual.default() };
});

const START_PARAMS = { playbackId: 'new', workId: 'tmdb-movie-1', title: 'Sintel' };
let mockParams: Record<string, string> = START_PARAMS;
const mockChrome = { inset: 0 };
jest.mock('@/player/fullscreen', () => ({
  ...jest.requireActual('@/player/fullscreen'),
  isFullscreen: () => mockChrome.inset > 0,
  fullscreenChromeInset: (fullscreen: boolean) => (fullscreen ? mockChrome.inset : 0),
}));

const mockBack: { current: (() => boolean) | null } = { current: null };
/** The phone's turn back to portrait: pending until the test resolves it (Q2-07). */
const mockTurn = { calls: [] as string[], resolve: () => undefined as void };
jest.mock('@/player/orientation', () => ({
  screenOrientation: () => new Promise(() => undefined),
  lockPlayerLandscape: () => ({
    restore: () => {
      mockTurn.calls.push('restore');
      return new Promise<void>((resolve) => {
        mockTurn.resolve = () => {
          mockTurn.calls.push('portrait');
          resolve();
        };
      });
    },
    release: () => void mockTurn.calls.push('release'),
  }),
}));

jest.mock('@/player/controller', () => ({
  PlaybackController: function MockController(options: { profile: unknown }) {
    return new MockPlayer(options);
  },
}));
const mockVlc = { available: false };
jest.mock('@/player/engines', () => ({
  nativeCandidates: () => ['web'],
  vlcAvailable: () => mockVlc.available,
}));
jest.mock('@/player/device-profile', () => ({ loadDeviceCaps: () => mockCaps() }));
jest.mock('@/player/use-clock', () => ({
  usePlayerClock: () => ({ clock: mockClock, onVisibleChange: () => undefined }),
}));
const mockAccount = {
  id: 'a1',
  serverUrl: 'http://dev.test',
  signedIn: true,
  mustChangePassword: false,
};
jest.mock('@/accounts/accounts-provider', () => ({
  useActiveAccount: () => ({ account: mockAccount, client: {} }),
}));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({
    getState: () => ({ routes: [] }),
    dispatch: jest.fn(),
    setOptions: jest.fn(),
  }),
  useRouter: () => mockRouter,
}));
jest.mock('expo-router/react-navigation', () => ({
  ...jest.requireActual('expo-router/react-navigation'),
  usePreventRemove: () => undefined,
}));
jest.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
const mockServiceLine = {
  text: null as string | null,
  outage: null as { title: string; message: string } | null,
};
jest.mock('@/diagnostics/service-status-ui', () => ({
  usePlaybackOutage: () => mockServiceLine.outage,
  ServiceStatusLine: ({ testID }: { testID?: string }) => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
    return mockServiceLine.text ? <Text testID={testID}>{mockServiceLine.text}</Text> : null;
  },
}));
jest.mock('@/browse/queries', () => ({ invalidateWatchQueries: async () => undefined }));
jest.mock('@/browse/version-picker', () => ({
  VersionPicker: (props: { open: boolean }) => {
    mockProps.picker = props;
    return null;
  },
}));
jest.mock('@/screens/player/player-panels', () => ({
  PlayerPanels: (props: { panel: unknown }) => {
    mockProps.panels = props;
    return null;
  },
}));
jest.mock('@/navigation/screen-title', () => ({ useScreenTitle: () => undefined }));
jest.mock('@/screens/player/player-overlay', () => ({
  PlayerOverlay: (props: { onPanel(kind: string): void }) => {
    mockProps.overlay = props;
    return null;
  },
}));
jest.mock('@/screens/player/up-next', () => ({
  ...jest.requireActual('@/screens/player/up-next'),
  useNextEpisode: () => mockNext.current,
  EndCard: (props: { onBack(): void }) => {
    mockProps.endCard = props;
    return null;
  },
}));
jest.mock('@/screens/player/player-tv-back', () => ({
  ...jest.requireActual('@/screens/player/player-tv-back'),
  usePlayerBack: (onBack: () => boolean) => void (mockBack.current = onBack),
  leavePlayer: () => mockRouter.back(),
}));

const running: PlayerStatus = { spinner: false, hint: null, actions: [] };

async function open() {
  await renderWithProviders(<PlayScreen />);
  await act(async () => undefined);
  return MockPlayer.all.at(-1)!;
}

const change = (c: MockPlayer, over: Partial<MockPlayer>) => act(async () => c.update(over));

const failed = (over: object = {}) => ({
  phase: 'failed',
  failure: { code: 'playback_failed', category: 'T6', actions: ['retry'], tried: [], ...over },
});

beforeEach(async () => {
  MockPlayer.all = [];
  MockPlayer.throwOnCreate = false;
  mockCaps.mockImplementation(async () => ({ profile: {} }));
  mockClock.position = 0;
  mockClock.duration = 0;
  mockNext.current = null;
  mockWindow = undefined;
  mockChrome.inset = 0;
  mockParams = START_PARAMS;
  mockTurn.calls = [];
  mockVlc.available = false;
  mockBack.current = null;
  mockAccount.mustChangePassword = false;
  mockRouter.replace.mockClear();
  await i18n.changeLanguage('en');
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('PlayScreen cards, stepper and notices (verify V1 WEAK rows)', () => {
  row(
    'E01',
    'the start card shows the stepper with the explanation of the running step',
    async () => {
      const c = await open();
      await change(c, { states: ['queued', 'resolving'] });
      expect(screen.getByTestId('play-starting-card')).toBeOnTheScreen();
      expect(screen.getByTestId('play-step-resolving')).toBeOnTheScreen();
      expect(screen.getByTestId('play-step-explain')).toHaveTextContent(
        'Checking that every part of this version is available.'
      );
    }
  );

  row(
    'E01',
    'a failed start keeps its stepper under Details, without the explanation (PLAYERUX)',
    async () => {
      const c = await open();
      await change(c, { states: ['queued', 'resolving'], ...failed() });
      expect(screen.getByTestId('play-error-card')).toBeOnTheScreen();
      expect(screen.queryByTestId('play-stepper')).toBeNull();
      await act(async () => fireEvent.press(screen.getByTestId('play-error-details-toggle')));
      expect(screen.getByTestId('play-stepper')).toBeOnTheScreen();
      expect(screen.queryByTestId('play-step-explain')).toBeNull();
    }
  );

  row('E02', 'a start state past its budget: the start card says why', async () => {
    const c = await open();
    await change(c, {
      states: ['planning'],
      status: {
        spinner: true,
        hint: { key: 'startSlow', params: { cause: 'preparing' } },
        actions: [],
      },
    });
    expect(screen.getByTestId('play-starting-startSlow')).toHaveTextContent(
      /^Starting takes longer than usual\. \S/
    );
  });

  row('E02', 'a viewer switch that takes long: the switching card says why', async () => {
    const c = await open();
    await change(c, {
      phase: 'switching',
      states: ['planning'],
      status: {
        spinner: false,
        hint: { key: 'startSlow', params: { cause: 'converting' } },
        actions: [],
      },
    });
    expect(screen.getByTestId('play-switching')).toBeOnTheScreen();
    expect(screen.getByTestId('play-switching-startSlow')).toHaveTextContent(
      /Starting takes longer than usual/
    );
  });

  row('E07', 'the up-next countdown stands still while the playback is paused', async () => {
    jest.useFakeTimers();
    mockNext.current = { workId: 'tmdb-tv-1-s1e2', title: 'S1 E2', playTitle: 'Show S1 E2' };
    mockClock.duration = 600;
    mockClock.position = 590;
    const c = await open();
    await change(c, { phase: 'playing', status: running, paused: true });
    const countdown = () => screen.getByTestId('player-up-next-countdown');
    expect(countdown()).toHaveTextContent('Starts in 10 seconds');
    await act(async () => jest.advanceTimersByTime(5_000));
    expect(countdown()).toHaveTextContent('Starts in 10 seconds');
    await change(c, { paused: false });
    await act(async () => jest.advanceTimersByTime(3_000));
    expect(countdown()).toHaveTextContent('Starts in 7 seconds');
  });

  row(
    'E07',
    "VLC guesses 1:49:42 for a 3:00 MPEG-PS: up-next counts from the controller's 3:00, not from the guess (review 8 R29)",
    async () => {
      jest.useFakeTimers();
      mockNext.current = { workId: 'tmdb-tv-1-s1e2', title: 'S1 E2', playTitle: 'Show S1 E2' };
      mockClock.duration = 6582;
      mockClock.position = 170;
      const c = await open();
      await change(c, { phase: 'playing', status: running, duration: 180 });
      expect(screen.getByTestId('player-up-next-countdown')).toHaveTextContent(
        'Starts in 10 seconds'
      );
    }
  );

  row(
    'E09',
    'the card lists what was tried with the positions, and Retry resumes in place',
    async () => {
      const c = await open();
      const at = { at: 0, revision: 0, category: 'T6', code: 'server_error' };
      await change(c, {
        ...failed({
          tried: [
            { ...at, step: 'R', position: 754 },
            { ...at, step: 'N', position: 754 },
            { ...at, step: 'S', position: 754 },
          ],
        }),
      });
      expect(screen.getByTestId('play-error-tried')).toHaveTextContent(/What was tried/);
      expect(screen.getByTestId('play-error-tried-R')).toHaveTextContent(/^Reloaded at 12:34 · /);
      expect(screen.getByTestId('play-error-tried-N')).toHaveTextContent(/^Restarted at 12:34 · /);
      expect(screen.getByTestId('play-error-tried-S')).toHaveTextContent(/^Another way to play · /);
      await act(async () => fireEvent.press(screen.getByText('Try again')));
      expect(c.retry).toHaveBeenCalledTimes(1);
      // Resumed by the same controller at its last good position: no new start flow.
      expect(MockPlayer.all).toHaveLength(1);
    }
  );

  const pressSignIn = async () => {
    await act(async () => fireEvent.press(screen.getByText('Sign in again')));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  };

  row(
    'A07',
    'a password change due mid-play: the card\'s Sign in opens "Change password" for this account (review 7 M08)',
    async () => {
      mockAccount.mustChangePassword = true;
      const c = await open();
      await change(
        c,
        failed({ code: 'password_change_required', category: 'T3', actions: ['signIn'] })
      );
      await pressSignIn();
      expect(mockRouter.replace).toHaveBeenLastCalledWith({
        pathname: '/sign-in/change-password',
        params: { account: 'a1' },
      });
    }
  );

  row('A07', "a sign-out mid-play: the card's Sign in opens the profiles", async () => {
    const c = await open();
    await change(c, failed({ code: 'session_ended', category: 'T3', actions: ['signIn'] }));
    await pressSignIn();
    expect(mockRouter.replace).toHaveBeenLastCalledWith('/profiles');
  });

  it('the card offers "Show server status" before Back; it leaves for the diagnostics screen', async () => {
    const c = await open();
    await change(c, failed({ code: 'usenet_unreachable' }));
    const labels = screen.getAllByRole('button').map((button) => button.props.accessibilityLabel);
    const status = labels.indexOf('Show server status');
    expect(status).toBeGreaterThan(labels.indexOf('Try again'));
    expect(labels.indexOf('Go back')).toBe(status + 1);
    expect(screen.queryByTestId('play-error-service')).toBeNull();
    await act(async () => fireEvent.press(screen.getByText('Show server status')));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(mockRouter.replace).toHaveBeenLastCalledWith('/connection');
  });

  it('a server-side outage is named on the card', async () => {
    mockServiceLine.text = 'Usenet provider outage · It’s the server, not your device.';
    try {
      const c = await open();
      await change(c, failed({ code: 'usenet_unreachable' }));
      expect(screen.getByTestId('play-error-service')).toHaveTextContent(/Usenet provider outage/);
    } finally {
      mockServiceLine.text = null;
    }
  });

  describe('a server-side outage that explains the failure leads the card', () => {
    const OUTAGE = {
      title: 'Server-side outage',
      message:
        'Usenet provider outage. Playback doesn’t work right now. It’s the server, not your device.',
    };
    const cardButtons = () =>
      within(screen.getByTestId('play-error-actions')).getAllByRole('button');
    const labels = () => cardButtons().map((button) => button.props.accessibilityLabel);
    const releaseDead = {
      code: 'release_dead',
      actions: ['otherVersion', 'retry'],
      params: { reason: 'release_dead' },
      hint: { key: 'otherVersion' },
    };
    afterEach(() => {
      mockServiceLine.outage = null;
      mockServiceLine.text = null;
    });

    it("without an outage the card is unchanged: the code's text, Other version first", async () => {
      const c = await open();
      await change(c, failed(releaseDead));
      expect(screen.queryByText(OUTAGE.title)).toBeNull();
      expect(labels()).toEqual([
        'Choose another version',
        'Try again',
        'Show server status',
        'Go back',
      ]);
    });

    it('with an outage: outage headline and message, Server status first, Other version only low', async () => {
      mockServiceLine.outage = OUTAGE;
      mockServiceLine.text = 'Usenet provider outage · It’s the server, not your device.';
      const c = await open();
      await change(c, failed(releaseDead));
      expect(screen.getByText(OUTAGE.title)).toBeOnTheScreen();
      expect(screen.getByText(OUTAGE.message)).toBeOnTheScreen();
      expect(labels()).toEqual([
        'Show server status',
        'Try again',
        'Choose another version',
        'Go back',
      ]);
      // The outage is the body now: no footnote line, no "pick another version" hint or release reason.
      expect(screen.queryByTestId('play-error-service')).toBeNull();
      expect(screen.queryByTestId('play-error-hint')).toBeNull();
      expect(screen.queryByTestId('play-error-reason')).toBeNull();
      await act(async () => fireEvent.press(screen.getByText('Show server status')));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(mockRouter.replace).toHaveBeenLastCalledWith('/connection');
    });

    it('TV: initial focus on "Show server status" during an outage', async () => {
      jest.spyOn(Platform, 'isTV', 'get').mockReturnValue(true);
      mockServiceLine.outage = OUTAGE;
      const c = await open();
      await change(c, failed({ code: 'usenet_unreachable', actions: ['retry'] }));
      const [first, ...rest] = cardButtons();
      expect(first!.props.accessibilityLabel).toBe('Show server status');
      expect(first!.props.hasTVPreferredFocus).toBe(true);
      expect(rest.map((button) => button.props.hasTVPreferredFocus)).not.toContain(true);
    });

    it('a sign-out is not explained by an outage: the card stays as it is', async () => {
      mockServiceLine.outage = OUTAGE;
      const c = await open();
      await change(c, failed({ code: 'session_ended', category: 'T3', actions: ['signIn'] }));
      expect(screen.queryByText(OUTAGE.title)).toBeNull();
      expect(labels()[0]).toBe('Sign in again');
    });
  });

  row('E09', 'nothing tried (a start refused at once): no "What was tried"', async () => {
    const c = await open();
    await change(c, failed());
    expect(screen.queryByTestId('play-error-tried')).toBeNull();
  });

  it('Back closes an open panel first, then hides the overlay, and only then leaves the player (owner, 2026-10-30)', async () => {
    // TV: Back leaves at once (a phone first turns back to portrait, Q2-07).
    jest.spyOn(Platform, 'isTV', 'get').mockReturnValue(true);
    mockRouter.back.mockClear();
    const c = await open();
    await change(c, { phase: 'playing' });
    // The overlay's own Back: hides it while it shows (PlayerOverlay backRef).
    let overlayShown = true;
    const overlay = mockProps.overlay as unknown as {
      backRef: { current: (() => boolean) | null };
    };
    overlay.backRef.current = () => {
      if (!overlayShown) return false;
      overlayShown = false;
      return true;
    };
    await act(async () => mockProps.overlay?.onPanel('info'));
    expect(mockProps.panels?.panel).toBe('info');

    await act(async () => void mockBack.current?.());
    expect(mockProps.panels?.panel).toBeNull();
    expect(overlayShown).toBe(true);
    expect(mockRouter.back).not.toHaveBeenCalled();

    await act(async () => void mockBack.current?.());
    expect(overlayShown).toBe(false);
    expect(mockRouter.back).not.toHaveBeenCalled();

    await act(async () => void mockBack.current?.());
    // The screen leaves one frame later (closeAfterFrame).
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
  });

  row('E10', 'an open panel and the version picker close when the playback fails', async () => {
    const c = await open();
    await change(c, {
      phase: 'playing',
      status: { spinner: true, hint: { key: 'buffering' }, actions: ['otherVersion'] },
    });
    await act(async () => fireEvent.press(screen.getByTestId('player-status-action-otherVersion')));
    await act(async () => mockProps.overlay?.onPanel('audio'));
    expect(mockProps.picker?.open).toBe(true);
    expect(mockProps.panels?.panel).toBe('audio');
    await change(c, failed());
    expect(screen.getByTestId('play-error-card')).toBeOnTheScreen();
    expect(mockProps.panels?.panel).toBeNull();
    expect(mockProps.picker?.open).toBe(false);
  });

  row('E11', 'a notice goes after 6 s on touch', async () => {
    jest.useFakeTimers();
    const c = await open();
    await change(c, { phase: 'playing', status: running, notice: { kind: 'otherTab', id: 1 } });
    await act(async () => jest.advanceTimersByTime(5_900));
    expect(c.dismissNotice).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(200));
    expect(c.dismissNotice).toHaveBeenCalledTimes(1);
  });

  row('E11', 'a notice stays 8 s on TV', async () => {
    jest.useFakeTimers();
    jest.spyOn(Platform, 'isTV', 'get').mockReturnValue(true);
    const c = await open();
    await change(c, { phase: 'playing', status: running, notice: { kind: 'otherTab', id: 1 } });
    await act(async () => jest.advanceTimersByTime(7_900));
    expect(c.dismissNotice).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(200));
    expect(c.dismissNotice).toHaveBeenCalledTimes(1);
  });

  row(
    'E16',
    'capabilities that fail to load: the player starts with the conservative profile',
    async () => {
      mockCaps.mockImplementation(async () => {
        throw new Error('MediaCodecList unavailable');
      });
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const c = await open();
      expect(c.options.profile).toMatchObject({
        engines: [
          expect.objectContaining({ videoCodecs: [expect.objectContaining({ codec: 'h264' })] }),
        ],
      });
      expect(c.start).toHaveBeenCalled();
      expect(screen.queryByTestId('play-error-card')).toBeNull();
    }
  );

  row(
    'E16',
    'a player that cannot be created: its own card, never "Something went wrong"',
    async () => {
      MockPlayer.throwOnCreate = true;
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      await open();
      expect(screen.getByTestId('play-error-card')).toBeOnTheScreen();
      expect(screen.getByText('The player hit an internal error')).toBeOnTheScreen();
      expect(screen.queryByText('Something went wrong')).toBeNull();
      expect(screen.getByText(/player_internal_error/)).toBeOnTheScreen();
    }
  );

  row(
    'A15',
    'picture-in-picture hides the notices and the status layer; leaving it shows them again',
    async () => {
      const c = await open();
      await change(c, {
        phase: 'playing',
        status: { spinner: true, hint: { key: 'buffering' }, actions: [] },
        notice: { kind: 'otherTab', id: 1 },
      });
      expect(screen.getByTestId('player-notice-otherTab')).toBeOnTheScreen();
      expect(screen.getByTestId('player-status')).toBeOnTheScreen();
      await change(c, { pictureInPicture: true });
      expect(screen.queryByTestId('player-notice-otherTab')).toBeNull();
      expect(screen.queryByTestId('player-status')).toBeNull();
      await change(c, { pictureInPicture: false });
      expect(screen.getByTestId('player-notice-otherTab')).toBeOnTheScreen();
    }
  );

  it.each([
    ['iPad landscape', 1180, 820],
    ['iPad portrait', 820, 1180],
  ])(
    "E06 %s: the paused hint starts below the header's title line, never over it (V2 turn 3)",
    async (_name, width, height) => {
      mockWindow = { width, height, scale: 2, fontScale: 1 };
      const c = await open();
      await change(c, {
        phase: 'playing',
        paused: true,
        status: {
          spinner: false,
          hint: { key: 'pausedBySystem', params: { cause: 'pipClosed' } },
          actions: ['resume'],
        },
      });
      await act(async () =>
        (
          mockProps.overlay as unknown as { onVisibleChange(visible: boolean): void }
        ).onVisibleChange(true)
      );
      const style = StyleSheet.flatten(screen.getByTestId('player-status').props.style);
      // The overlay's large header: top max(inset, s(64)), a 64 pt button row, 14 gap, a 68 pt title line.
      const s = (value: number) => value * Math.max(0.6, width / 1920);
      expect(style.paddingTop).toBeGreaterThanOrEqual(s(64) + s(64) + s(14) + s(68));
    }
  );

  it.each([
    ['iPhone landscape', 844, 390, 2],
    ['iPhone portrait', 390, 844, 3],
    ['iPad landscape', 1180, 820, 3],
    ['TV', 1920, 1080, 3],
  ])(
    'E09 %s: the failure card fits — the newest steps of "What was tried", the rest counted and listed under Details (V2, PLAYERUX)',
    async (_name, width, height, lines) => {
      mockWindow = { width, height, scale: 2, fontScale: 1 };
      const c = await open();
      const at = { at: 0, revision: 0, category: 'T6', code: 'server_error' };
      await change(c, {
        ...failed({
          tried: [
            { ...at, step: 'R', position: 754 },
            { ...at, step: 'N', position: 754 },
            { ...at, step: 'S', position: 754 },
            { ...at, step: 'V', position: 754 },
          ],
        }),
      });
      expect(screen.queryAllByTestId(/^play-error-tried-[RNSV]$/)).toHaveLength(lines);
      expect(screen.getByTestId('play-error-tried-V')).toBeOnTheScreen();
      expect(screen.queryByTestId('play-error-tried-R')).toBeNull();
      expect(screen.getByTestId('play-error-tried-more')).toHaveTextContent(
        `+${4 - lines} more under Details`
      );
      await act(async () => fireEvent.press(screen.getByTestId('play-error-details-toggle')));
      expect(screen.queryAllByTestId(/^play-error-details-tried-[RNSV]$/)).toHaveLength(4);
      expect(screen.queryAllByTestId(/^play-error-tried-[RNSV]$/)).toHaveLength(lines);
    }
  );

  describe('a very long native error and 8 recovery steps (PLAYERUX)', () => {
    const LOG = Array.from(
      { length: 12 },
      (_, index) =>
        `2026-12-14 20:01:${10 + index} +0000 · https://box.local/stream/abc/seg-${40 + index}.ts · status 404 · domain CoreMediaErrorDomain`
    ).join('\n');
    const DETAIL = `AVFoundationErrorDomain -11819 (NSOSStatusErrorDomain -12938) [application/vnd.apple.mpegurl] {${LOG}}: Cannot Complete Action`;
    const at = { at: 0, revision: 0, category: 'T6', code: 'server_error' };
    const steps = ['W', 'R', 'N', 'R', 'S', 'Q', 'V', 'G'];
    const extreme = () =>
      failed({
        code: 'engine_error',
        category: 'T7',
        actions: ['otherVersion', 'lowerQuality', 'useVlc', 'retry'],
        params: { reason: DETAIL },
        detail: DETAIL,
        hint: { key: 'otherVersion' },
        tried: steps.map((step, index) => ({ ...at, step, position: 60 * index })),
      });

    it.each([
      ['small phone landscape', 667, 375, 2],
      ['phone portrait', 390, 844, 3],
      ['tablet', 1180, 820, 3],
      ['TV', 1920, 1080, 3],
    ])(
      '%s: the card is capped to the window, the reason clamped, the actions pinned outside the scroll',
      async (_name, width, height, lines) => {
        mockWindow = { width, height, scale: 2, fontScale: 1 };
        const c = await open();
        await change(c, { states: ['queued', 'resolving', 'planning', 'starting'], ...extreme() });
        const card = StyleSheet.flatten(screen.getByTestId('play-error-card').props.style);
        expect(card.maxHeight).toBeLessThanOrEqual(height);
        expect(card.width).toBeLessThanOrEqual(width);
        const reason = screen.getByTestId('play-error-reason');
        expect(reason.props.numberOfLines).toBe(lines);
        expect(reason).not.toHaveTextContent(/seg-41/);
        expect(within(screen.getByTestId('play-error-body')).queryAllByRole('button')).toHaveLength(
          1
        );
        expect(
          within(screen.getByTestId('play-error-actions')).getAllByRole('button').length
        ).toBeGreaterThanOrEqual(4);
        expect(screen.queryAllByTestId(/^play-error-tried-[A-Z]$/)).toHaveLength(lines);
        expect(screen.getByTestId('play-error-tried-more')).toHaveTextContent(
          `+${8 - lines} more under Details`
        );
        expect(screen.queryByTestId('play-stepper')).toBeNull();
        expect(screen.queryByTestId('play-error-details')).toBeNull();
      }
    );

    it('Details: the full native text (selectable), the start steps and every step; the card width stays', async () => {
      mockWindow = { width: 667, height: 375, scale: 2, fontScale: 1 };
      const c = await open();
      await change(c, { states: ['queued', 'resolving', 'planning'], ...extreme() });
      const width = () =>
        StyleSheet.flatten(screen.getByTestId('play-error-card').props.style).width;
      const before = width();
      const toggle = screen.getByTestId('play-error-details-toggle');
      expect(toggle.props.accessibilityState).toMatchObject({ expanded: false });
      await act(async () => fireEvent.press(toggle));
      expect(
        screen.getByTestId('play-error-details-toggle').props.accessibilityState
      ).toMatchObject({ expanded: true });
      expect(width()).toBe(before);
      const message = within(screen.getByTestId('play-error-details-message')).getByText(/seg-51/);
      expect(message.props.selectable).toBe(true);
      expect(screen.getByTestId('play-stepper')).toBeOnTheScreen();
      expect(screen.queryAllByTestId(/^play-error-details-tried-[A-Z]$/)).toHaveLength(8);
      await act(async () => fireEvent.press(screen.getByTestId('play-error-details-toggle')));
      expect(screen.queryByTestId('play-error-details')).toBeNull();
    });

    it('TV: every line of the native text is a focus stop, the primary action keeps the initial focus', async () => {
      jest.spyOn(Platform, 'isTV', 'get').mockReturnValue(true);
      mockWindow = { width: 1920, height: 1080, scale: 1, fontScale: 1 };
      const c = await open();
      await change(c, extreme());
      const [first] = within(screen.getByTestId('play-error-actions')).getAllByRole('button');
      expect(first!.props.hasTVPreferredFocus).toBe(true);
      await act(async () => fireEvent.press(screen.getByTestId('play-error-details-toggle')));
      const stops = screen.queryAllByTestId(/^play-error-details-line-\d+$/);
      expect(stops.length).toBeGreaterThan(12);
      expect(stops.every((stop) => stop.props.focusable !== false)).toBe(true);
      expect(screen.getByTestId('play-error-details-tried-stop')).toBeOnTheScreen();
    });
  });

  it('E06 iPad Safari in full screen: the hint moves down by the Safari chrome like the overlay header (review 10 P3-6)', async () => {
    mockChrome.inset = 40;
    mockWindow = { width: 1180, height: 820, scale: 2, fontScale: 1 };
    const c = await open();
    await change(c, {
      phase: 'playing',
      paused: true,
      status: {
        spinner: false,
        hint: { key: 'pausedBySystem', params: { cause: 'pipClosed' } },
        actions: ['resume'],
      },
    });
    await act(async () =>
      (mockProps.overlay as unknown as { onVisibleChange(visible: boolean): void }).onVisibleChange(
        true
      )
    );
    const top = StyleSheet.flatten(screen.getByTestId('player-status').props.style).paddingTop;
    const s = (value: number) => Math.round(value * Math.max(0.6, 1180 / 1920) * 2) / 2;
    expect(top).toBeGreaterThanOrEqual(largeHeaderBottom(0, s, 40) + s(16));
  });

  it.each([
    ['iPhone landscape', 844, 390, 'md'],
    ['iPhone portrait', 390, 844, 'xl'],
  ] as const)(
    'E09 %s: the failure card padding (compact in landscape, review 10 Y12, Y25)',
    async (_name, width, height, space) => {
      mockWindow = { width, height, scale: 3, fontScale: 1 };
      const c = await open();
      await change(c, failed());
      const style = StyleSheet.flatten(screen.getByTestId('play-error-card').props.style);
      const design = createDesign('phone', width, height);
      expect(style.paddingVertical).toBe(design.space[space]);
      expect(style.gap).toBe(space === 'md' ? design.space.sm : design.space.lg);
    }
  );

  it.each([
    ['without a version', undefined],
    ['with its own version', 'r-lighthouse'],
  ])(
    "B02 a deep link to another title (%s) while the player is open never sends the previous title's version (B19)",
    async (_name, next) => {
      mockParams = { ...START_PARAMS, releaseId: 'r-sintel' };
      await open();
      expect(MockPlayer.all.at(-1)!.options).toMatchObject({
        workId: 'tmdb-movie-1',
        releaseId: 'r-sintel',
      });
      mockParams = {
        playbackId: 'new',
        workId: 'tmdb-tv-7-s1e10',
        title: 'Lighthouse',
        ...(next ? { releaseId: next } : {}),
      };
      await act(async () => screen.rerender(<PlayScreen />));
      await act(async () => undefined);
      const latest = MockPlayer.all.at(-1)!.options;
      expect(latest.workId).toBe('tmdb-tv-7-s1e10');
      expect(latest.releaseId).toBe(next);
    }
  );

  it("B02 the viewer picks another version in the player: the new start asks for it, the route's version is gone (B19 control)", async () => {
    mockParams = { ...START_PARAMS, releaseId: 'r-sintel' };
    await open();
    await act(async () =>
      (mockProps.picker as unknown as { onPlay(version: { releaseId: string }): void }).onPlay({
        releaseId: 'r-other',
      })
    );
    await act(async () => undefined);
    expect(MockPlayer.all.at(-1)!.options.releaseId).toBe('r-other');
  });

  it.each([
    ['iPhone landscape', 844, 390, true],
    ['iPhone portrait', 390, 844, false],
    ['iPad landscape', 1180, 820, false],
  ])(
    'E09 %s: a start that failed with its stepper and 4 steps — the stepper waits under Details, a short window drops the icon, keeps the cause, the actions and 2 lines (V2 turn 5, PLAYERUX)',
    async (_name, width, height, short) => {
      mockWindow = { width, height, scale: 2, fontScale: 1 };
      const c = await open();
      const at = { at: 0, revision: 0, category: 'T2', code: 'unknown_stream' };
      await change(c, {
        states: ['queued', 'resolving', 'preparing'],
        ...failed({
          code: 'stream_missing',
          category: 'T2',
          actions: ['otherVersion'],
          tried: [
            { ...at, step: 'R', position: 10 },
            { ...at, step: 'S', position: 10 },
            { ...at, step: 'N', position: 10 },
            { ...at, step: 'S', position: 10 },
          ],
        }),
      });
      expect(screen.getByText('Video file missing on the server')).toBeOnTheScreen();
      expect(screen.getByText('Choose another version')).toBeOnTheScreen();
      expect(screen.queryByTestId('play-stepper')).toBeNull();
      expect(!!screen.queryByTestId('play-error-icon')).toBe(!short);
      expect(screen.queryAllByTestId(/^play-error-tried-[RNSV]$/)).toHaveLength(short ? 2 : 3);
    }
  );

  describe('every close turns the phone back to portrait before the screen goes (Q2-07)', () => {
    const navigated = () =>
      mockRouter.back.mock.calls.length + mockRouter.replace.mock.calls.length;
    const frame = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    // A phone held portrait (the player locks landscape on it); the effect reads Dimensions too.
    beforeEach(() => {
      mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
      jest
        .spyOn(Dimensions, 'get')
        .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
    });

    it.each([
      [
        '✕ in the overlay',
        async () => {
          await act(async () => (mockProps.overlay as unknown as { onClose(): void }).onClose());
        },
      ],
      [
        'Back (hardware, gesture, Menu)',
        async () => {
          await act(async () => void mockBack.current?.());
        },
      ],
      [
        "the failure card's Back",
        async (c: MockPlayer) => {
          await change(c, failed());
          await act(async () => fireEvent.press(screen.getByText('Go back')));
        },
      ],
      [
        'the end card\'s "Back to details"',
        async (c: MockPlayer) => {
          mockClock.duration = 600;
          mockClock.position = 600;
          await change(c, { phase: 'playing', status: running, ended: true });
          await act(async () => mockProps.endCard?.onBack());
        },
      ],
    ] as const)(
      '%s: turn first, navigate once the phone is portrait, free rotation last',
      async (_name, closeBy) => {
        mockRouter.back.mockClear();
        const c = await open();
        await change(c, { phase: 'playing', status: running });
        await closeBy(c);
        await frame();
        expect(mockTurn.calls).toEqual(['restore']);
        expect(navigated()).toBe(0);
        await act(async () => mockTurn.resolve());
        await frame();
        expect(navigated()).toBe(1);
        await screen.unmount();
        expect(mockTurn.calls).toEqual(['restore', 'portrait', 'release']);
      }
    );

    it('a second ✕ while the first close turns the phone does nothing more', async () => {
      mockRouter.back.mockClear();
      const c = await open();
      await change(c, { phase: 'playing', status: running });
      const overlay = mockProps.overlay as unknown as { onClose(): void };
      await act(async () => overlay.onClose());
      await act(async () => overlay.onClose());
      await act(async () => mockTurn.resolve());
      await frame();
      expect(mockTurn.calls.filter((call) => call === 'restore')).toHaveLength(1);
      expect(navigated()).toBe(1);
    });

    it('up-next starts the next episode in the player: no turn to portrait', async () => {
      jest.useFakeTimers();
      mockNext.current = { workId: 'tmdb-tv-1-s1e2', title: 'S1 E2', playTitle: 'Show S1 E2' };
      mockClock.duration = 600;
      mockClock.position = 590;
      const c = await open();
      await change(c, { phase: 'playing', status: running });
      await act(async () => fireEvent.press(screen.getByTestId('player-up-next-play')));
      expect(mockRouter.replace).toHaveBeenCalledTimes(1);
      expect(mockTurn.calls).not.toContain('restore');
    });
  });

  it('E09 no notice is drawn over the failure card (Q2-09)', async () => {
    const c = await open();
    await change(c, { ...failed(), notice: { kind: 'otherVersion', id: 1 } });
    expect(screen.getByTestId('play-error-card')).toBeOnTheScreen();
    expect(screen.queryByTestId('player-notice-otherVersion')).toBeNull();
  });

  row('B07', 'the failure card says why the server cannot convert (reason line)', async () => {
    const c = await open();
    await change(
      c,
      failed({ code: 'transcoding_unavailable', params: { reason: 'ffmpeg_unavailable' } })
    );
    expect(screen.getByTestId('play-error-reason')).toHaveTextContent(
      'The server’s video converter isn’t installed.'
    );
  });

  row(
    'B10',
    'an unknown params.reason shows its code on the card; none shows no reason line',
    async () => {
      const c = await open();
      await change(c, failed({ params: { reason: 'start_timeout' } }));
      expect(screen.getByTestId('play-error-reason')).toHaveTextContent('Reason: start_timeout');
      await change(c, failed());
      expect(screen.queryByTestId('play-error-reason')).toBeNull();
    }
  );
});

describe('"Play with VLC" on the failure card (best player wins, v0.17.0 QA)', () => {
  it('vlcOffered: the engine the failed playback ran on decides, a forced pick only without a start answer', () => {
    expect(vlcOffered(true, { engine: 'vlc' }, { engine: 'auto' })).toBe(false);
    expect(vlcOffered(true, { engine: 'native' }, { engine: 'vlc', forceEngine: true })).toBe(true);
    expect(vlcOffered(true, { engine: null }, undefined)).toBe(true);
    expect(vlcOffered(true, {}, { engine: 'vlc', forceEngine: true })).toBe(false);
    expect(vlcOffered(true, { engine: null }, { engine: 'vlc', forceEngine: true })).toBe(false);
    expect(vlcOffered(true, {}, { engine: 'auto' })).toBe(true);
    expect(vlcOffered(true, null, { engine: 'vlc', forceEngine: true })).toBe(false);
    expect(vlcOffered(true, null, { engine: 'vlc' })).toBe(true);
    expect(vlcOffered(true, undefined, undefined)).toBe(true);
    expect(vlcOffered(false, { engine: 'native' }, undefined)).toBe(false);
  });

  const pictureFailed = failed({
    code: 'picture_failed',
    category: 'T7',
    actions: ['otherVersion', 'useVlc'],
  });

  beforeEach(() => {
    mockVlc.available = true;
  });

  it('an unforced native playback that failed still offers VLC', async () => {
    const c = await open();
    await change(c, { ...pictureFailed, playback: { engine: 'native' } });
    expect(screen.getByText('Play with VLC')).toBeOnTheScreen();
  });

  it('a native playback that failed with VLC preferred still offers VLC (VLC never ran)', async () => {
    const c = await open();
    await change(c, {
      ...pictureFailed,
      playback: { engine: 'native' },
      preferences: { engine: 'vlc', forceEngine: true },
    });
    expect(screen.getByText('Play with VLC')).toBeOnTheScreen();
  });

  it('a VLC playback the best player chose (not forced) that failed does not offer VLC', async () => {
    const c = await open();
    await change(c, { ...pictureFailed, playback: { engine: 'vlc' } });
    expect(screen.getByText('Choose another version')).toBeOnTheScreen();
    expect(screen.queryByText('Play with VLC')).toBeNull();
  });

  it('a VLC start the viewer forced from this card does not offer the same VLC attempt again', async () => {
    const c = await open();
    await change(c, pictureFailed);
    await act(async () => fireEvent.press(screen.getByText('Play with VLC')));
    const forced = MockPlayer.all.at(-1)!;
    expect(forced).not.toBe(c);
    expect(forced.preferences).toMatchObject({ engine: 'vlc', forceEngine: true });
    await change(forced, { ...pictureFailed, playback: { engine: 'vlc' } });
    expect(screen.queryByText('Play with VLC')).toBeNull();
  });

  it('a forced VLC start whose failed answer names no engine does not offer VLC (final4)', async () => {
    const c = await open();
    await change(c, pictureFailed);
    await act(async () => fireEvent.press(screen.getByText('Play with VLC')));
    const forced = MockPlayer.all.at(-1)!;
    expect(forced.preferences).toMatchObject({ engine: 'vlc', forceEngine: true });
    await change(forced, {
      ...pictureFailed,
      playback: { workId: 'tmdb-movie-1', method: 'direct' },
    });
    expect(screen.getByText('Choose another version')).toBeOnTheScreen();
    expect(screen.queryByText('Play with VLC')).toBeNull();
  });

  it('a native start whose failed answer names no engine, without a forced VLC pick, still offers VLC', async () => {
    const c = await open();
    await change(c, { ...pictureFailed, playback: { workId: 'tmdb-movie-1', method: 'direct' } });
    expect(c.preferences).not.toMatchObject({ forceEngine: true });
    expect(screen.getByText('Play with VLC')).toBeOnTheScreen();
  });

  it('a forced VLC start that failed before any start answer does not offer VLC either', async () => {
    const c = await open();
    await change(c, { ...pictureFailed, preferences: { engine: 'vlc', forceEngine: true } });
    expect(c.playback).toBeNull();
    expect(screen.queryByText('Play with VLC')).toBeNull();
  });
});
