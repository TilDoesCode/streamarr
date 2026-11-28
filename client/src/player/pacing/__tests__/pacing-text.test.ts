import i18n from '@/i18n';
import type { PlayerT } from '@/player/use-player-t';

import { cadenceVerdict } from '../cadence';
import { pacingOf } from '../pacing';
import { cadenceText, formatRate, framesText, requestText } from '../pacing-text';

const t = (language: string): PlayerT => {
  const translate = i18n.t as unknown as (key: string, options: object) => string;
  return (key, options) => translate(key, { ...options, lng: language, ns: 'player' });
};

const UHD60 = { width: 3840, height: 2160, refreshRate: 60, refreshRates: [24, 25, 30, 50, 60] };

describe('pacing text', () => {
  it('formats rates with the locale decimal sign', () => {
    expect(formatRate(24000 / 1001, 'de')).toBe('23,976');
    expect(formatRate(59.94, 'en')).toBe('59.94');
    expect(formatRate(60, 'de')).toBe('60');
  });

  it('names 3:2 pulldown in plain words with the numbers next to it', () => {
    const de = cadenceText(cadenceVerdict(23.976, 60), t('de'), 'de');
    expect(de).toMatchObject({
      tone: 'warn',
      verdict: 'Ruckelt (3:2-Pulldown)',
      short: '3:2-Pulldown',
    });
    expect(de?.detail).toContain('23,976 fps bei 60 Hz');
    const en = cadenceText(cadenceVerdict(23.976, 60), t('en'), 'en');
    expect(en?.verdict).toBe('Judder (3:2 pulldown)');
  });

  it('gives the repeat interval of a near match', () => {
    const de = cadenceText(cadenceVerdict(24000 / 1001, 24), t('de'), 'de');
    expect(de).toMatchObject({ tone: 'info', verdict: 'Fast gleichmäßig' });
    expect(de?.detail).toBe('Alle 42 s wird ein Bild wiederholt: 23,976 fps bei 24 Hz');
    expect(cadenceText(cadenceVerdict(25, 50), t('en'), 'en')).toMatchObject({
      tone: 'ok',
      detail: 'Every frame shows equally long: 50 Hz = 2 × 25 fps',
    });
  });

  it('says what was requested and why', () => {
    const pacing = (request: object | undefined, engineKind: 'streamybox' | 'vlc' = 'streamybox') =>
      pacingOf({
        display: UHD60,
        engineKind,
        snapshot: {
          state: 'playing',
          position: 0,
          duration: 0,
          buffered: 0,
          tracks: { audio: [], subtitles: [] },
          stats: request ? { frameRateRequest: request as never } : {},
        },
      });
    const twin = pacing({ rate: 24, content: 23.976, reason: 'twin' });
    expect(requestText(twin, t('de'), 'de')).toBe(
      '24 Hz für 23,976-fps-Inhalt · kein 23,976-Hz-Modus'
    );
    expect(requestText(twin, t('en'), 'en')).toBe(
      '24 Hz for 23.976 fps content · no 23.976 Hz mode'
    );
    expect(requestText(pacing({ rate: 0, content: 0, reason: 'none' }), t('en'), 'en')).toBe(
      'None'
    );
    expect(requestText(pacing(undefined), t('en'), 'en')).toBeNull();
    expect(requestText(pacing(undefined, 'vlc'), t('en'), 'en')).toMatch(/^None: /);
  });

  it('shows totals, the recent window and the split', () => {
    const base = pacingOf({ display: null, snapshot: null });
    expect(framesText(base, t('en'), 'en')).toBeNull();
    const text = framesText(
      {
        ...base,
        totals: { dropped: 12, decoder: 0, output: 12, delayed: 3 },
        recent: { dropped: 2, seconds: 10 },
        maxConsecutiveDropped: 2,
      },
      t('de'),
      'de'
    );
    expect(text).toEqual([
      '12 ausgelassen · 2 in den letzten 10 s',
      'Decoder 0 · Ausgabe 12 · verspätet 3 · Höchstens 2 am Stück',
    ]);
  });
});
