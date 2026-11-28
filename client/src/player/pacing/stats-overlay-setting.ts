import { useSyncExternalStore } from 'react';

import { deviceSettings } from '@/lib/storage';

/** Per device (MMKV), not per account: the player's live stats overlay; off unless turned on in the Info panel. */
export const STATS_OVERLAY_KEY = 'playerStatsOverlay';

export function readStatsOverlay(): boolean {
  return deviceSettings.getBoolean(STATS_OVERLAY_KEY) === true;
}

export function writeStatsOverlay(on: boolean): void {
  if (on) deviceSettings.set(STATS_OVERLAY_KEY, true);
  else deviceSettings.remove(STATS_OVERLAY_KEY);
}

function subscribe(onChange: () => void): () => void {
  const listener = deviceSettings.addOnValueChangedListener((key) => {
    if (key === STATS_OVERLAY_KEY) onChange();
  });
  return () => listener.remove();
}

export function useStatsOverlay(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, readStatsOverlay, readStatsOverlay);
  return [on, writeStatsOverlay];
}
