import type { EngineEvent, EngineSnapshot, EngineSource, EngineState, EngineTracks } from './types';

type Listener = (event: EngineEvent) => void;

const EMPTY_TRACKS: EngineTracks = { audio: [], subtitles: [] };

/** Clock readings from before a seek arrive for this long at most; then the engine did not seek and its clock counts. */
export const STALE_CLOCK_MS = 5_000;
/** Shorter jumps are not guarded: a keyframe landing could look like the old place. */
const GUARDED_JUMP_SECONDS = 6;

type ClockGuard = { target: number; origins: number[]; until: number };

/** Event fan-out and the last known state shared by every engine. */
export abstract class EngineBase {
  private listeners = new Set<Listener>();
  private snapshot: EngineSnapshot = {
    state: 'idle',
    position: 0,
    duration: 0,
    buffered: 0,
    tracks: EMPTY_TRACKS,
    stats: {},
  };
  private clockGuard: ClockGuard | null = null;
  protected released = false;
  protected source: EngineSource | null = null;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): EngineSnapshot {
    return this.snapshot;
  }

  protected emit(event: EngineEvent): void {
    if (this.released) return;
    const current = this.snapshot;
    switch (event.type) {
      case 'state':
        if (current.state === event.state) return;
        this.snapshot = { ...current, state: event.state };
        break;
      case 'time':
        if (event.observed === false) this.guardSeek(event.position);
        else if (this.staleClock(event.position)) return;
        this.snapshot = {
          ...current,
          position: event.position,
          duration: event.duration || current.duration,
          buffered: event.buffered ?? current.buffered,
        };
        break;
      case 'tracks':
        this.snapshot = { ...current, tracks: event.tracks };
        break;
      case 'stats':
        this.snapshot = { ...current, stats: { ...current.stats, ...event.stats } };
        break;
      default:
        break;
    }
    for (const listener of this.listeners) listener(event);
  }

  private guardSeek(target: number): void {
    const origins = [...(this.clockGuard?.origins ?? []), this.snapshot.position].filter(
      (origin) => Math.abs(origin - target) > GUARDED_JUMP_SECONDS
    );
    this.clockGuard = origins.length
      ? { target, origins, until: Date.now() + STALE_CLOCK_MS }
      : null;
  }

  /** A reading nearer to a place the viewer just left than to the seek's target was sent before the seek. */
  private staleClock(position: number): boolean {
    const guard = this.clockGuard;
    if (!guard) return false;
    const off = Math.abs(position - guard.target);
    if (Date.now() < guard.until && guard.origins.some((from) => Math.abs(position - from) < off))
      return true;
    this.clockGuard = null;
    return false;
  }

  protected setState(state: EngineState): void {
    this.emit({ type: 'state', state });
  }

  protected resetForLoad(source: EngineSource): void {
    this.source = source;
    this.clockGuard = null;
    this.snapshot = {
      state: 'loading',
      position: source.startPosition ?? 0,
      duration: 0,
      buffered: 0,
      tracks: EMPTY_TRACKS,
      stats: {},
    };
    for (const listener of this.listeners) listener({ type: 'state', state: 'loading' });
  }

  release(): void {
    this.released = true;
    this.listeners.clear();
  }
}

/** Minimal external store for engines whose native view is driven by props. */
export class PropsStore<T> {
  private listeners = new Set<() => void>();

  constructor(private value: T) {}

  get = (): T => this.value;

  set(patch: Partial<T>): void {
    this.value = { ...this.value, ...patch };
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}
