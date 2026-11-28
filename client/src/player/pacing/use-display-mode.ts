import { useSyncExternalStore } from 'react';

import { addDisplayModeListener, getDisplayMode, type DisplayMode } from '@modules/media-caps';

let current: DisplayMode | null | undefined;
const subscribers = new Set<() => void>();
let native: { remove(): void } | null = null;

function read(): DisplayMode | null {
  if (current === undefined) current = getDisplayMode();
  return current;
}

function subscribe(onChange: () => void): () => void {
  subscribers.add(onChange);
  // The cache is fresh only while the native listener runs: re-read when the first view subscribes.
  if (!native) {
    current = getDisplayMode();
    native = addDisplayModeListener((next) => {
      current = next ?? getDisplayMode();
      for (const notify of [...subscribers]) notify();
    });
  }
  return () => {
    subscribers.delete(onChange);
    if (subscribers.size || !native) return;
    native.remove();
    native = null;
    current = undefined;
  };
}

const none = () => () => undefined;
const nothing = () => null;

/** The app display's mode, live while `active` (Android); null on Apple and web, where the pacing rows stay hidden. */
export function useDisplayMode(active = true): DisplayMode | null {
  return useSyncExternalStore(active ? subscribe : none, active ? read : nothing, nothing);
}
