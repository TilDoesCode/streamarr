import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FRAME_RATE_REASONS } from '../engines/types';

const CLIENT = join(__dirname, '..', '..', '..');
const EXO_PLAYER = 'patches/expo-video+57.0.5.patch';
const STREAMYBOX =
  'modules/streamybox-player/android/src/main/java/expo/modules/streamyboxplayer/FrameRateVote.kt';

/** The source as Kotlin: a patch's added lines without their `+`. */
function kotlin(path: string): string {
  return readFileSync(join(CLIENT, path), 'utf8').replace(/^\+/gm, '');
}

/** The rate table and match window a native frame-rate vote snaps with. */
function snapRule(path: string): { rates: string; window: string } {
  const source = kotlin(path);
  const rates = /floatArrayOf\(([^)]*)\)/.exec(source)?.[1]?.replace(/\s/g, '');
  const window = /abs\(it - \w+\) < it \* ([\d.]+f)/.exec(source)?.[1];
  if (!rates || !window) throw new Error(`no snap rule in ${path}`);
  return { rates, window };
}

/** The mode-aware choice's two tests: SurfaceFlinger's exact multiple and an NTSC rate's integer twin. */
function modeRule(path: string): { multiple: string; twin: string } {
  const source = kotlin(path);
  const multiple = /fun isMultiple\(refresh: Float, rate: Float\): Boolean =\s*(.+)$/m
    .exec(source)?.[1]
    ?.trim();
  const twin = /fun ntscTwin\(rate: Float\): Float\? =\s*(.+)$/m.exec(source)?.[1]?.trim();
  if (!multiple || !twin) throw new Error(`no mode rule in ${path}`);
  return { multiple, twin };
}

describe('display frame-rate vote', () => {
  it('snaps the same way for the built-in player and the Streamybox Player', () => {
    const exoPlayer = snapRule(EXO_PLAYER);
    const streamybox = snapRule(STREAMYBOX);
    expect(streamybox).toEqual(exoPlayer);
    expect(exoPlayer.rates.split(',')).toContain('23.976f');
  });

  it('chooses the voted rate from the display modes the same way for both players', () => {
    const exoPlayer = modeRule(EXO_PLAYER);
    const streamybox = modeRule(STREAMYBOX);
    expect(streamybox).toEqual(exoPlayer);
    expect(exoPlayer.multiple).toContain('<= 0.0009f');
    expect(exoPlayer.twin).toContain('rate * 1.001f');
  });

  it('votes the mode-aware rate in both players', () => {
    expect(kotlin(EXO_PLAYER)).toMatch(
      /val \(vote, why, code\) = modeFrameRate\(content\)\s+surface\.setFrameRate\(vote,/
    );
    const view = kotlin(STREAMYBOX.replace('FrameRateVote.kt', 'StreamyboxPlayerView.kt'));
    expect(view).toMatch(/frameRate\.pending\(refreshRates\(\)\)/);
  });

  it('names the choice with the same reason codes in both players, as the Info panel reads them', () => {
    const codes = (source: string) =>
      new Set(
        [...source.matchAll(/, "(multiple|twin|noMode|unknown|none)"\)/g)].map((match) => match[1])
      );
    const exoPlayer = codes(kotlin(EXO_PLAYER));
    const streamybox = codes(kotlin(STREAMYBOX));
    // Only the Streamybox view clears its vote (`none`); ExoPlayer never sends 0.
    streamybox.delete('none');
    expect(streamybox).toEqual(exoPlayer);
    expect(exoPlayer).toEqual(new Set(FRAME_RATE_REASONS.filter((code) => code !== 'none')));
  });

  it('judges an even cadence with the threshold SurfaceFlinger matches modes with', () => {
    const cadence = readFileSync(join(CLIENT, 'src/player/pacing/cadence.ts'), 'utf8');
    expect(cadence).toMatch(/EXACT_MULTIPLE = 0\.0009;/);
    expect(modeRule(STREAMYBOX).multiple).toContain('<= 0.0009f');
  });
});
