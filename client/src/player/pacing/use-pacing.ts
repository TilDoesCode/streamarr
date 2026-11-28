'use no memo';
// The pacing reads the engine's mutable snapshot on every render: memoising it would freeze the numbers.
import { useEffect, useReducer, useRef } from 'react';

import type { PlayerEngine } from '@/player/engines/types';

import { countersOf, DropWindow } from './drop-window';
import { pacingOf, type Pacing } from './pacing';
import { useDisplayMode } from './use-display-mode';

/** Re-renders at most this often: the panel and the overlay update about once a second. */
const MIN_RENDER_MS = 900;

/** A feed nobody reads keeps counting this long: the overlay hands over to the panel without losing the window. */
const LINGER_MS = 15_000;

type Feed = {
  window: DropWindow;
  users: number;
  stop: () => void;
  idle?: ReturnType<typeof setTimeout>;
};

// One window per engine, fed once however many views read it (Info panel and overlay together).
const feeds = new WeakMap<PlayerEngine, Feed>();

function attach(engine: PlayerEngine): Feed {
  const existing = feeds.get(engine);
  if (existing) {
    existing.users += 1;
    clearTimeout(existing.idle);
    return existing;
  }
  const window = new DropWindow();
  const push = () => window.push(Date.now(), countersOf(engine.getSnapshot().stats));
  push();
  const stop = engine.subscribe((event) => {
    if (event.type === 'stats') push();
  });
  const feed = { window, users: 1, stop };
  feeds.set(engine, feed);
  return feed;
}

function detach(engine: PlayerEngine, feed: Feed): void {
  feed.users -= 1;
  if (feed.users > 0) return;
  feed.idle = setTimeout(() => {
    if (feed.users > 0) return;
    feed.stop();
    feeds.delete(engine);
  }, LINGER_MS);
}

/** The engine's frame pacing, live while `active`; the display mode follows the OS's change events. */
export function usePacing(
  engine: PlayerEngine | null | undefined,
  serverFps: number | null | undefined,
  active: boolean
): Pacing | null {
  const display = useDisplayMode(active);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const renderedAt = useRef(0);

  useEffect(() => {
    if (!engine || !active) return;
    const own = attach(engine);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) return;
      const wait = Math.max(0, renderedAt.current + MIN_RENDER_MS - Date.now());
      timer = setTimeout(() => {
        timer = undefined;
        renderedAt.current = Date.now();
        rerender();
      }, wait);
    };
    const stop = engine.subscribe((event) => {
      if (event.type === 'stats' || event.type === 'tracks' || event.type === 'state') schedule();
    });
    return () => {
      clearTimeout(timer);
      stop();
      detach(engine, own);
    };
  }, [engine, active]);

  if (!engine || !active) return null;
  return pacingOf({
    display,
    snapshot: engine.getSnapshot(),
    engineKind: engine.kind,
    serverFps,
    window: feeds.get(engine)?.window ?? null,
  });
}
