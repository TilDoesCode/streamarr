import {
  detailLines,
  failureCardFrame,
  recentEntries,
  technicalSummary,
} from '@/screens/player/failure-details';

const AVPLAYER =
  'AVFoundationErrorDomain -11819 (NSOSStatusErrorDomain -12938) [application/vnd.apple.mpegurl] ' +
  '{2026-12-14 20:01:12 +0000 · https://box.local/stream/abc/seg-41.ts · status 404 · domain CoreMediaErrorDomain\n' +
  '2026-12-14 20:01:14 +0000 · https://box.local/stream/abc/seg-41.ts · status 404 · domain CoreMediaErrorDomain\n' +
  '2026-12-14 20:01:17 +0000 · https://box.local/stream/abc/seg-42.ts · status -12660 · domain CoreMediaErrorDomain}' +
  ': Cannot Complete Action';

describe('failureCardFrame', () => {
  const s = (value: number) => value * 0.5;
  const none = { top: 0, bottom: 0, left: 0, right: 0 };

  it.each([
    ['small phone landscape', false, 667, 375, { top: 0, bottom: 21, left: 44, right: 44 }, true],
    ['small phone portrait', false, 375, 667, { top: 20, bottom: 0, left: 0, right: 0 }, false],
    ['big phone landscape', false, 932, 430, { top: 0, bottom: 21, left: 59, right: 59 }, true],
    ['Android TV (960 dp)', true, 960, 540, none, false],
    ['short desktop browser', true, 1280, 420, none, true],
  ])('%s: tight = %#', (_name, large, width, height, insets, tight) => {
    const frame = failureCardFrame({ large, window: { width, height }, insets, s, pad: 8 });
    expect(frame.tight).toBe(tight);
    expect(frame.maxHeight).toBe(height - insets.top - insets.bottom - 16);
    expect(frame.maxWidth).toBe(width - insets.left - insets.right - 16);
  });

  it('never negative', () => {
    const frame = failureCardFrame({
      large: false,
      window: { width: 10, height: 10 },
      insets: none,
      s,
      pad: 20,
    });
    expect(frame).toEqual({ tight: true, maxHeight: 0, maxWidth: 0 });
  });
});

describe('technicalSummary', () => {
  it('drops the AVPlayer error log and keeps code and message on one line', () => {
    const { summary, clipped } = technicalSummary(`Reason: ${AVPLAYER}`);
    expect(summary).toBe(
      'Reason: AVFoundationErrorDomain -11819 (NSOSStatusErrorDomain -12938) [application/vnd.apple.mpegurl]: Cannot Complete Action'
    );
    expect(summary).not.toContain('\n');
    expect(clipped).toBe(true);
  });

  it('a short reason stays as it is', () => {
    expect(technicalSummary('Reason: start_timeout')).toEqual({
      summary: 'Reason: start_timeout',
      clipped: false,
    });
  });

  it('line breaks become spaces and count as clipped (Details has the original)', () => {
    expect(technicalSummary('first\n  second')).toEqual({ summary: 'first second', clipped: true });
  });

  it('long text ends at a word with an ellipsis within the limit', () => {
    const text = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ');
    const { summary, clipped } = technicalSummary(text, 80);
    expect(clipped).toBe(true);
    expect(summary.length).toBeLessThanOrEqual(80);
    expect(summary.endsWith('…')).toBe(true);
    expect(summary).toMatch(/word\d+…$/);
  });

  it('one long token is cut hard', () => {
    const { summary } = technicalSummary('x'.repeat(500), 50);
    expect(summary).toBe(`${'x'.repeat(49)}…`);
  });
});

describe('recentEntries', () => {
  it.each([
    [8, 3, 5],
    [8, 2, 6],
    [3, 3, 0],
    [1, 3, 0],
    [0, 3, 0],
  ])('%i entries, limit %i: %i hidden, the newest shown', (count, limit, hidden) => {
    const entries = Array.from({ length: count }, (_, index) => index);
    const result = recentEntries(entries, limit);
    expect(result.hidden).toBe(hidden);
    expect(result.shown).toEqual(entries.slice(hidden));
  });

  it('a negative limit shows nothing', () => {
    expect(recentEntries([1, 2], -1)).toEqual({ shown: [], hidden: 2 });
  });
});

describe('detailLines', () => {
  it('splits on line breaks, drops empty lines and wraps long lines at a space', () => {
    const lines = detailLines(AVPLAYER, 72);
    expect(lines.length).toBeGreaterThan(4);
    expect(lines.every((line) => line.length <= 72)).toBe(true);
    expect(lines.every((line) => line.trim().length > 0)).toBe(true);
    expect(lines.join(' ').replace(/\s+/g, ' ')).toBe(AVPLAYER.replace(/\s+/g, ' '));
  });

  it('a token longer than the width is cut', () => {
    expect(detailLines('a'.repeat(25), 10)).toEqual([
      'a'.repeat(10),
      'a'.repeat(10),
      'a'.repeat(5),
    ]);
  });

  it('nothing for blank text', () => {
    expect(detailLines(' \n\n ')).toEqual([]);
  });
});
