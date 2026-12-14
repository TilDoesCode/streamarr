import { addHostProfileListener, readHostProfile, type HostProfile } from '@modules/host-system';
import { AppState, DevSettings, Platform } from 'react-native';

import { profileChanged } from '@/lib/profile-scope';
import { profileScope } from '@/lib/storage';

type Stop = () => Promise<void> | void;

const stops = new Set<Stop>();
/** How long running work (the player's stop report) may hold up the reload into the other profile. */
export const STOP_BUDGET_MS = 3_000;

/** Runs before the app reloads into another Streamybox profile (the player stops and reports its position). */
export function onProfileSwitch(stop: Stop): () => void {
  stops.add(stop);
  return () => {
    stops.delete(stop);
  };
}

async function reloadApp(): Promise<void> {
  try {
    const Updates = await import('expo-updates');
    await Updates.reloadAsync();
  } catch {
    // Development builds without expo-updates' runtime.
    DevSettings.reload();
  }
}

type Deps = { read: () => HostProfile; reload: () => Promise<void>; startedKey: string };

let switching = false;

/** Reloads the JS app when Streamybox switched profile since it started; true once a reload began. */
export async function followProfile(deps: Partial<Deps> = {}): Promise<boolean> {
  const { read = readHostProfile, reload = reloadApp, startedKey = profileScope.key } = deps;
  if (switching || !profileChanged(startedKey, read())) return false;
  switching = true;
  const settled = Promise.allSettled([...stops].map(async (stop) => stop()));
  await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, STOP_BUDGET_MS))]);
  await reload();
  return true;
}

/** Test hook: forget a reload that began. */
export function resetProfileSwitch(): void {
  switching = false;
  stops.clear();
}

/** Android: follows Streamybox's CHANGED broadcast and re-checks whenever the app comes to the front. */
export function watchProfile(): () => void {
  if (Platform.OS !== 'android') return () => {};
  const follow = () => void followProfile();
  const changed = addHostProfileListener(follow);
  const state = AppState.addEventListener('change', (next) => {
    if (next === 'active') follow();
  });
  return () => {
    changed.remove();
    state.remove();
  };
}
