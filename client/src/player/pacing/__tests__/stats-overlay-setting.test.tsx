import { act, renderHook } from '@testing-library/react-native';

import { deviceSettings } from '@/lib/storage';

import {
  readStatsOverlay,
  STATS_OVERLAY_KEY,
  useStatsOverlay,
  writeStatsOverlay,
} from '../stats-overlay-setting';

beforeEach(() => deviceSettings.remove(STATS_OVERLAY_KEY));

describe('stats overlay setting', () => {
  it('is off by default', () => {
    expect(readStatsOverlay()).toBe(false);
  });

  it('persists on the device and follows changes live', async () => {
    const { result } = await renderHook(() => useStatsOverlay());
    expect(result.current[0]).toBe(false);
    await act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
    expect(deviceSettings.getBoolean(STATS_OVERLAY_KEY)).toBe(true);
    await act(() => writeStatsOverlay(false));
    expect(result.current[0]).toBe(false);
    expect(deviceSettings.contains(STATS_OVERLAY_KEY)).toBe(false);
  });
});
