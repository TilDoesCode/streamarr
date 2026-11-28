/** SurfaceFlinger's exact-multiple threshold (RefreshRateSelector::getFrameRateDivisor), as both native votes use it. */
export const EXACT_MULTIPLE = 0.0009;
/** r/n this close to f (share of f) is one repeated or skipped frame now and then, not a broken cadence. */
const NEAR_SHARE = 0.002;
/** 24p on 60 Hz: refresh / fps ≈ 2.5 is the 3:2 pulldown. */
const PULLDOWN_RATIO = 2.5;
const PULLDOWN_TOLERANCE = 0.01;

export type Cadence =
  /** Every frame shows for `n` refreshes. */
  | { kind: 'exact'; fps: number; refresh: number; n: number }
  /** Even except one frame `repeated` (display faster) or `skipped` (slower) every `everySeconds`. */
  | {
      kind: 'near';
      fps: number;
      refresh: number;
      n: number;
      everySeconds: number;
      slip: 'repeat' | 'skip';
    }
  /** Frames show for differing numbers of refreshes: visible judder. */
  | { kind: 'uneven'; fps: number; refresh: number; ratio: number; pulldown: boolean };

const usable = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** How `fps` content lands on a display refreshing at `refresh` Hz; null when either is unknown (never guessed). */
export function cadenceVerdict(
  fps: number | null | undefined,
  refresh: number | null | undefined
): Cadence | null {
  if (!usable(fps) || !usable(refresh)) return null;
  const ratio = refresh / fps;
  const n = Math.round(ratio);
  if (n >= 1 && Math.abs(ratio - n) <= EXACT_MULTIPLE) return { kind: 'exact', fps, refresh, n };
  if (n >= 1) {
    const shown = refresh / n;
    const gap = shown - fps;
    if (Math.abs(gap) <= fps * NEAR_SHARE)
      return {
        kind: 'near',
        fps,
        refresh,
        n,
        everySeconds: 1 / Math.abs(gap),
        slip: gap > 0 ? 'repeat' : 'skip',
      };
  }
  return {
    kind: 'uneven',
    fps,
    refresh,
    ratio,
    pulldown: Math.abs(ratio - PULLDOWN_RATIO) <= PULLDOWN_TOLERANCE,
  };
}
