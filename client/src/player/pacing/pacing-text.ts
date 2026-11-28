import type { SpecTone } from '@/components/spec/spec-model';
import type { PlayerT } from '@/player/use-player-t';

import type { Cadence } from './cadence';
import type { Pacing } from './pacing';

/** A rate as people read it: up to 3 decimals, the locale's decimal sign (23,976 · 59,94 · 60). */
export function formatRate(value: number, locale: string): string {
  const rounded = Math.round(value * 1000) / 1000;
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(rounded);
  } catch {
    return String(rounded);
  }
}

/** A signed whole number of milliseconds (A/V offset): +12 / −8 / 0. */
export function formatSignedMs(ms: number): string {
  const value = Math.round(ms);
  return value > 0 ? `+${value}` : value < 0 ? `−${-value}` : '0';
}

/** Seconds between two slips: one decimal under 10 s, whole seconds above. */
function formatSeconds(seconds: number, locale: string): string {
  return formatRate(seconds < 10 ? Math.round(seconds * 10) / 10 : Math.round(seconds), locale);
}

export const CADENCE_TONES: Record<Cadence['kind'], SpecTone> = {
  exact: 'ok',
  near: 'info',
  uneven: 'warn',
};

export type CadenceText = { tone: SpecTone; verdict: string; detail: string; short: string };

/** Plain-language verdict plus the numbers behind it; null while fps or display is unknown. */
export function cadenceText(
  cadence: Cadence | null,
  pt: PlayerT,
  locale: string
): CadenceText | null {
  if (!cadence) return null;
  const fps = formatRate(cadence.fps, locale);
  const hz = formatRate(cadence.refresh, locale);
  const tone = CADENCE_TONES[cadence.kind];
  if (cadence.kind === 'exact')
    return {
      tone,
      verdict: pt('info.pacing.verdict.exact'),
      detail: pt('info.pacing.explain.exact', { hz, fps, n: cadence.n }),
      short: pt('info.pacing.short.exact'),
    };
  if (cadence.kind === 'near') {
    const seconds = formatSeconds(cadence.everySeconds, locale);
    return {
      tone,
      verdict: pt('info.pacing.verdict.near'),
      detail: pt(`info.pacing.explain.${cadence.slip}`, { seconds, fps, hz }),
      short: pt('info.pacing.short.near', { seconds }),
    };
  }
  const key = cadence.pulldown ? 'pulldown' : 'uneven';
  return {
    tone,
    verdict: pt(`info.pacing.verdict.${key}`),
    detail: pt(`info.pacing.explain.${key}`, { fps, hz }),
    short: pt(`info.pacing.short.${key}`),
  };
}

export function displayText(pacing: Pacing, pt: PlayerT, locale: string): [string, string] {
  const display = pacing.display;
  if (!display) return ['', ''];
  return [
    pt('info.pacing.displayMode', {
      width: display.width,
      height: display.height,
      hz: formatRate(display.refreshRate, locale),
    }),
    display.refreshRates.length
      ? pt('info.pacing.offers', {
          rates: display.refreshRates.map((rate) => formatRate(rate, locale)).join(' · '),
        })
      : '',
  ];
}

/** What the surface asked the display for and why; null = not known yet. */
export function requestText(pacing: Pacing, pt: PlayerT, locale: string): string | null {
  if (pacing.noVote) return pt('info.pacing.noVote');
  const request = pacing.request;
  if (!request) return null;
  if (request.reason === 'none' || request.rate <= 0) return pt('info.pacing.noRequest');
  const fps = formatRate(request.content, locale);
  const base = pt('info.pacing.request', { rate: formatRate(request.rate, locale), fps });
  return `${base} · ${pt(`info.pacing.reasons.${request.reason}`, { fps })}`;
}

const count = (value: number | undefined) => (typeof value === 'number' ? String(value) : '—');

/** Totals, the last ~10 s and the decoder/output split where the engine reports it. */
export function framesText(pacing: Pacing, pt: PlayerT, locale: string): [string, string] | null {
  const { totals, recent } = pacing;
  if (typeof totals.dropped !== 'number') return null;
  const first =
    recent && typeof recent.dropped === 'number'
      ? pt('info.pacing.dropped', {
          total: totals.dropped,
          recent: recent.dropped,
          seconds: recent.seconds,
        })
      : pt('info.pacing.droppedTotal', { total: totals.dropped });
  const second: string[] = [];
  if ([totals.decoder, totals.output, totals.delayed].some((value) => typeof value === 'number'))
    second.push(
      pt('info.pacing.split', {
        decoder: count(totals.decoder),
        output: count(totals.output),
        delayed: count(totals.delayed),
      })
    );
  if (typeof pacing.maxConsecutiveDropped === 'number')
    second.push(pt('info.pacing.maxRun', { count: pacing.maxConsecutiveDropped }));
  if (typeof pacing.frameProcessingOffsetUs === 'number') {
    const ms = formatRate(Math.abs(Math.round(pacing.frameProcessingOffsetUs / 100) / 10), locale);
    second.push(
      pt(pacing.frameProcessingOffsetUs >= 0 ? 'info.pacing.offset' : 'info.pacing.offsetLate', {
        ms,
      })
    );
  }
  return [first, second.join(' · ')];
}

/** Recent drops colour the frames row: any in the last window is worth a look. */
export function framesTone(pacing: Pacing): SpecTone {
  return (pacing.recent?.dropped ?? 0) > 0 ? 'warn' : 'neutral';
}
