import { act, renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { getDisplayMode, parseDisplayMode, type DisplayMode } from '@modules/media-caps';

import { useDisplayMode } from '../use-display-mode';

const mockNative = {
  mode: null as unknown,
  listeners: new Set<(event: unknown) => void>(),
  subscribed: 0,
};

jest.mock('@modules/media-caps/src/MediaCapsModule', () => ({
  getCapabilitiesAsync: () => Promise.reject(new Error('native only')),
  getDisplayMode: () => mockNative.mode,
  addListener: (name: string, listener: (event: unknown) => void) => {
    if (name !== 'onDisplayModeChange') return { remove: () => undefined };
    mockNative.subscribed += 1;
    mockNative.listeners.add(listener);
    return {
      remove: () => {
        mockNative.subscribed -= 1;
        mockNative.listeners.delete(listener);
      },
    };
  },
}));

const UHD60: DisplayMode = {
  width: 3840,
  height: 2160,
  refreshRate: 60,
  refreshRates: [24, 25, 30, 50, 60],
};

describe('display mode parsing', () => {
  it('reads the native map and sorts the offered rates', async () => {
    expect(parseDisplayMode({ ...UHD60, refreshRates: [60, 24, 50, 25, 30] })).toEqual(UHD60);
  });

  it('drops anything malformed instead of guessing', async () => {
    expect(parseDisplayMode(null)).toBeNull();
    expect(parseDisplayMode({ width: 3840, height: 2160 })).toBeNull();
    expect(parseDisplayMode({ ...UHD60, refreshRate: 0 })).toBeNull();
    expect(parseDisplayMode({ ...UHD60, refreshRates: [60, 'x', -1, Number.NaN] })).toEqual({
      ...UHD60,
      refreshRates: [60],
    });
    expect(parseDisplayMode({ ...UHD60, refreshRates: undefined })).toEqual({
      ...UHD60,
      refreshRates: [],
    });
  });
});

describe('useDisplayMode', () => {
  const os = Platform.OS;
  afterEach(() => {
    jest.replaceProperty(Platform, 'OS', os);
    mockNative.mode = null;
  });

  it('is null on Apple and web: the rows stay hidden', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    mockNative.mode = UHD60;
    expect(getDisplayMode()).toBeNull();
    const { result } = await renderHook(() => useDisplayMode());
    expect(result.current).toBeNull();
    expect(mockNative.subscribed).toBe(0);
  });

  it('follows the display while mounted on Android and lets go afterwards', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockNative.mode = UHD60;
    const { result, unmount } = await renderHook(() => useDisplayMode());
    expect(result.current).toEqual(UHD60);
    expect(mockNative.subscribed).toBe(1);
    const uhd24 = { ...UHD60, refreshRate: 24 };
    await act(() => mockNative.listeners.forEach((listener) => listener(uhd24)));
    expect(result.current).toEqual(uhd24);
    await unmount();
    expect(mockNative.subscribed).toBe(0);
  });

  it('reads nothing while inactive', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockNative.mode = UHD60;
    const { result } = await renderHook(() => useDisplayMode(false));
    expect(result.current).toBeNull();
    expect(mockNative.subscribed).toBe(0);
  });
});
