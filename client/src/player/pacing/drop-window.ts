import type { EngineStats } from '@/player/engines/types';

/** The frame counters the window follows; absent = the engine does not report that one. */
export type FrameCounters = {
  dropped?: number;
  decoder?: number;
  output?: number;
  delayed?: number;
};

type Sample = { at: number; counters: FrameCounters };

export const RECENT_WINDOW_MS = 10_000;
const KEYS = ['dropped', 'decoder', 'output', 'delayed'] as const;

export function countersOf(stats: EngineStats): FrameCounters {
  return {
    dropped: stats.droppedFrames,
    decoder: stats.decoderDroppedFrames,
    output: stats.outputDroppedFrames,
    delayed: stats.delayedFrames,
  };
}

/** Counter growth over the last ~10 s; a counter that went down (a new load, a new mpv) starts a fresh window. */
export class DropWindow {
  private samples: Sample[] = [];

  push(at: number, counters: FrameCounters): void {
    const last = this.samples.at(-1);
    if (last && KEYS.some((key) => (counters[key] ?? 0) < (last.counters[key] ?? 0)))
      this.samples = [];
    this.samples.push({ at, counters });
    // Keep one sample at or before the window's start as the base.
    const start = at - RECENT_WINDOW_MS;
    while (this.samples.length > 2 && (this.samples[1]?.at ?? Infinity) <= start)
      this.samples.shift();
  }

  /** Growth since the newest sample at or before `now − 10 s` (else the oldest kept); null before two samples. */
  recent(now: number): (FrameCounters & { seconds: number }) | null {
    const last = this.samples.at(-1);
    if (!last || this.samples.length < 2) return null;
    const start = now - RECENT_WINDOW_MS;
    const base =
      [...this.samples].reverse().find((sample) => sample.at <= start) ?? this.samples[0];
    if (!base || base === last) return null;
    const delta: FrameCounters & { seconds: number } = {
      seconds: Math.round((last.at - base.at) / 1000),
    };
    for (const key of KEYS) {
      const to = last.counters[key];
      const from = base.counters[key];
      if (typeof to === 'number' && typeof from === 'number') delta[key] = to - from;
    }
    return delta;
  }

  clear(): void {
    this.samples = [];
  }
}
