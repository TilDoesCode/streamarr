import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
      /val \(vote, why\) = modeFrameRate\(content\)\s+surface\.setFrameRate\(vote,/
    );
    const view = kotlin(STREAMYBOX.replace('FrameRateVote.kt', 'StreamyboxPlayerView.kt'));
    expect(view).toMatch(/frameRate\.pending\(refreshRates\(\)\)/);
  });
});
