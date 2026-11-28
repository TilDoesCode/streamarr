import { countersOf, DropWindow } from '../drop-window';

describe('dropped-frame window', () => {
  it('needs two samples before it reports a delta', () => {
    const window = new DropWindow();
    expect(window.recent(0)).toBeNull();
    window.push(0, { dropped: 3 });
    expect(window.recent(0)).toBeNull();
    window.push(2_000, { dropped: 5 });
    expect(window.recent(2_000)).toEqual({ dropped: 2, seconds: 2 });
  });

  it('counts the growth over the last ~10 s, split where the engine reports it', () => {
    const window = new DropWindow();
    for (let second = 0; second <= 30; second += 2)
      window.push(second * 1000, {
        dropped: second,
        decoder: second < 20 ? 0 : second - 20,
        output: second,
      });
    // Newest sample at 30 s, base at 20 s: 10 frames dropped, 10 of them by the decoder.
    expect(window.recent(30_000)).toEqual({ dropped: 10, decoder: 10, output: 10, seconds: 10 });
  });

  it('starts a fresh window when a counter goes down (a new load)', () => {
    const window = new DropWindow();
    window.push(0, { dropped: 40 });
    window.push(2_000, { dropped: 42 });
    window.push(4_000, { dropped: 0 });
    expect(window.recent(4_000)).toBeNull();
    window.push(6_000, { dropped: 1 });
    expect(window.recent(6_000)).toEqual({ dropped: 1, seconds: 2 });
  });

  it('leaves out counters one side does not have', () => {
    const window = new DropWindow();
    window.push(0, { dropped: 1 });
    window.push(1_000, { dropped: 1, delayed: 4 });
    expect(window.recent(1_000)).toEqual({ dropped: 0, seconds: 1 });
  });

  it('reads the engine stats', () => {
    expect(
      countersOf({
        droppedFrames: 4,
        decoderDroppedFrames: 1,
        outputDroppedFrames: 3,
        delayedFrames: 9,
      })
    ).toEqual({ dropped: 4, decoder: 1, output: 3, delayed: 9 });
  });
});
