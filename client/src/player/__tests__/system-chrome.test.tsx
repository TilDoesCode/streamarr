import { act, render } from '@testing-library/react-native';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { immersive, ImmersiveSystemBars } from '@/player/system-chrome';

const mockBars: { status: boolean[]; navigation: boolean[] } = { status: [], navigation: [] };

jest.mock('expo-status-bar', () => ({
  StatusBar: ({ hidden }: { hidden: boolean }) => {
    mockBars.status.push(hidden);
    return null;
  },
}));
const mockSetOptions = jest.fn();
jest.mock('expo-router', () => ({ useNavigation: () => ({ setOptions: mockSetOptions }) }));
jest.mock('expo-navigation-bar', () => ({
  NavigationBar: ({ hidden }: { hidden: boolean }) => {
    mockBars.navigation.push(hidden);
    return null;
  },
}));

describe('immersive (PLAYERUX)', () => {
  it.each([
    ['iPhone playing', 'ios', false, false, 'active', true],
    ['Android phone playing', 'android', false, false, 'active', true],
    ['iOS control centre pulled down (inactive)', 'ios', false, false, 'inactive', true],
    ['in the background', 'ios', false, false, 'background', false],
    ['picture in picture', 'android', false, true, 'active', false],
    ['Apple TV', 'ios', true, false, 'active', false],
    ['Android TV', 'android', true, false, 'active', false],
    ['web', 'web', false, false, 'active', false],
  ] as const)('%s → %s', (_name, os, isTV, pip, appState, hidden) => {
    expect(immersive({ os, isTV }, { pip, appState })).toBe(hidden);
  });
});

describe('ImmersiveSystemBars', () => {
  let listener: ((state: AppStateStatus) => void) | undefined;
  beforeEach(() => {
    mockBars.status = [];
    mockBars.navigation = [];
    mockSetOptions.mockClear();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
      listener = handler as (state: AppStateStatus) => void;
      return { remove: () => (listener = undefined) } as ReturnType<
        typeof AppState.addEventListener
      >;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('iOS: the screen option hides the status bar; shown in the background, in PiP and after unmount', async () => {
    const hidden = () => mockSetOptions.mock.calls.at(-1)?.[0].statusBarHidden;
    const screen = await render(<ImmersiveSystemBars />);
    expect(hidden()).toBe(true);
    await act(async () => listener?.('background'));
    expect(hidden()).toBe(false);
    await act(async () => listener?.('active'));
    expect(hidden()).toBe(true);
    await screen.rerender(<ImmersiveSystemBars pip />);
    expect(hidden()).toBe(false);
    await screen.rerender(<ImmersiveSystemBars />);
    expect(hidden()).toBe(true);
    await screen.unmount();
    expect(hidden()).toBe(false);
    expect(listener).toBeUndefined();
    expect(mockBars).toEqual({ status: [], navigation: [] });
  });

  it('Android phone: status and navigation bar hidden together, back in the background; no screen option', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await render(<ImmersiveSystemBars />);
    expect(mockBars.status.at(-1)).toBe(true);
    expect(mockBars.navigation.at(-1)).toBe(true);
    await act(async () => listener?.('background'));
    expect(mockBars.status.at(-1)).toBe(false);
    expect(mockBars.navigation.at(-1)).toBe(false);
    expect(mockSetOptions).not.toHaveBeenCalled();
  });

  it('TV renders nothing', async () => {
    jest.spyOn(Platform, 'isTV', 'get').mockReturnValue(true);
    await render(<ImmersiveSystemBars />);
    expect(mockBars.status).toEqual([]);
    expect(mockBars.navigation).toEqual([]);
    expect(mockSetOptions).not.toHaveBeenCalled();
  });
});
