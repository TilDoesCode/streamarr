import { cadenceVerdict } from '../cadence';

const NTSC_FILM = 24000 / 1001;

describe('cadence verdict', () => {
  it('23.976 fps at 60 Hz is the uneven 3:2 pulldown the owner saw', () => {
    expect(cadenceVerdict(NTSC_FILM, 60)).toMatchObject({ kind: 'uneven', pulldown: true });
    expect(cadenceVerdict(23.976, 60)).toMatchObject({ kind: 'uneven', pulldown: true });
  });

  it('23.976 fps at 24 Hz repeats one frame about every 41.7 s', () => {
    const verdict = cadenceVerdict(NTSC_FILM, 24);
    expect(verdict).toMatchObject({ kind: 'near', n: 1, slip: 'repeat' });
    expect(verdict?.kind === 'near' && verdict.everySeconds).toBeCloseTo(41.7, 1);
  });

  it('23.976 fps at a 23.976 Hz mode is exact', () => {
    expect(cadenceVerdict(NTSC_FILM, 23.976)).toMatchObject({ kind: 'exact', n: 1 });
    expect(cadenceVerdict(23.976, NTSC_FILM)).toMatchObject({ kind: 'exact', n: 1 });
  });

  it('25 fps at 50 Hz is exact (each frame twice)', () => {
    expect(cadenceVerdict(25, 50)).toEqual({ kind: 'exact', fps: 25, refresh: 50, n: 2 });
  });

  it('25 fps at 60 Hz is uneven but no 3:2 pulldown', () => {
    expect(cadenceVerdict(25, 60)).toMatchObject({ kind: 'uneven', pulldown: false, ratio: 2.4 });
  });

  it('59.94 fps at 60 Hz repeats one frame about every 16.7 s', () => {
    const verdict = cadenceVerdict(60000 / 1001, 60);
    expect(verdict).toMatchObject({ kind: 'near', n: 1, slip: 'repeat' });
    expect(verdict?.kind === 'near' && verdict.everySeconds).toBeCloseTo(16.7, 1);
  });

  it('24 fps at 120 Hz is exact (5 refreshes per frame)', () => {
    expect(cadenceVerdict(24, 120)).toMatchObject({ kind: 'exact', n: 5 });
  });

  it('a display slower than the content skips frames', () => {
    expect(cadenceVerdict(24, NTSC_FILM)).toMatchObject({ kind: 'near', slip: 'skip' });
  });

  it('content faster than the display is uneven, not a guess', () => {
    expect(cadenceVerdict(60, 24)).toMatchObject({ kind: 'uneven', pulldown: false });
  });

  it('hides the verdict when fps or display is unknown', () => {
    expect(cadenceVerdict(undefined, 60)).toBeNull();
    expect(cadenceVerdict(23.976, null)).toBeNull();
    expect(cadenceVerdict(0, 60)).toBeNull();
    expect(cadenceVerdict(Number.NaN, 60)).toBeNull();
    expect(cadenceVerdict(24, Number.POSITIVE_INFINITY)).toBeNull();
  });
});
