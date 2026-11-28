import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, renderHook } from '@testing-library/react-native';

import type { EngineEvent, EngineSnapshot, PlayerEngine } from '@/player/engines/types';

import { usePacing } from '../use-pacing';

function liveEngine() {
  const listeners = new Set<(event: EngineEvent) => void>();
  let snapshot: EngineSnapshot = {
    state: 'playing',
    position: 0,
    duration: 60,
    buffered: 0,
    tracks: { audio: [], subtitles: [], video: { frameRate: 24 } },
    stats: { droppedFrames: 0 },
  };
  const engine = {
    kind: 'expo-video',
    getSnapshot: () => snapshot,
    subscribe: (listener: (event: EngineEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as PlayerEngine;
  const stats = (droppedFrames: number) => {
    snapshot = { ...snapshot, stats: { droppedFrames } };
    for (const listener of listeners) listener({ type: 'stats', stats: { droppedFrames } });
  };
  return { engine, stats, listeners };
}

beforeEach(() => jest.useFakeTimers({ now: 0 }));
afterEach(() => jest.useRealTimers());

describe('usePacing', () => {
  it('re-reads the engine on its stats events (the engine object itself never changes)', async () => {
    const { engine, stats } = liveEngine();
    const { result } = await renderHook(() => usePacing(engine, null, true));
    expect(result.current?.totals.dropped).toBe(0);
    for (let second = 1; second <= 12; second += 1) {
      await act(async () => {
        jest.setSystemTime(second * 1000);
        stats(second < 6 ? 0 : 3);
        jest.advanceTimersByTime(1000);
      });
    }
    expect(result.current?.totals.dropped).toBe(3);
    expect(result.current?.recent).toMatchObject({ dropped: 3 });
    expect(result.current?.fps).toBe(24);
  });

  it('follows nothing while inactive and lets go of the engine on unmount', async () => {
    const { engine, listeners } = liveEngine();
    const inactive = await renderHook(() => usePacing(engine, null, false));
    expect(inactive.result.current).toBeNull();
    expect(listeners.size).toBe(0);
    const active = await renderHook(() => usePacing(engine, 25, true));
    expect(listeners.size).toBe(2);
    await active.unmount();
    expect(listeners.size).toBe(1);
    jest.advanceTimersByTime(15_000);
    expect(listeners.size).toBe(0);
  });

  it('keeps the window when the overlay hands over to the panel', async () => {
    const { engine, stats } = liveEngine();
    const hud = await renderHook(() => usePacing(engine, null, true));
    for (let second = 1; second <= 10; second += 1)
      await act(async () => {
        jest.setSystemTime(second * 1000);
        stats(second);
      });
    await hud.unmount();
    const panel = await renderHook(() => usePacing(engine, null, true));
    await act(async () => {
      jest.setSystemTime(11_000);
      stats(11);
      jest.advanceTimersByTime(1000);
    });
    expect(panel.result.current?.recent).toMatchObject({ dropped: 9, seconds: 9 });
  });

  it('opts out of the React Compiler, which jest does not run (it would freeze the snapshot read)', () => {
    for (const file of ['../use-pacing.ts', '../../../screens/player/stats-hud.tsx'])
      expect(readFileSync(join(__dirname, file), 'utf8')).toMatch(/^'use no memo';/);
  });
});
