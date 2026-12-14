import { useSyncExternalStore } from 'react';

import { profileSettings } from '@/lib/storage';

/** Per device (MMKV), not per account: the player's live stats overlay; off unless turned on in the Info panel. */
export const STATS_OVERLAY_KEY = 'playerStatsOverlay';

export function readStatsOverlay(): boolean {
  return profileSettings.getBoolean(STATS_OVERLAY_KEY) === true;
}

export function writeStatsOverlay(on: boolean): void {
  if (on) profileSettings.set(STATS_OVERLAY_KEY, true);
  else profileSettings.remove(STATS_OVERLAY_KEY);
}

function subscribe(onChange: () => void): () => void {
  const listener = profileSettings.addOnValueChangedListener((key) => {
    if (key === STATS_OVERLAY_KEY) onChange();
  });
  return () => listener.remove();
}

export function useStatsOverlay(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, readStatsOverlay, readStatsOverlay);
  return [on, writeStatsOverlay];
}
