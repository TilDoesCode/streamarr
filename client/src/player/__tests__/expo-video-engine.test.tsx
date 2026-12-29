import { act, render } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { ExpoVideoEngine } from '../engines/expo-video-engine';

type Listener = (event: Record<string, unknown>) => void;

// A fake expo-video mockPlayer that records seeks and play/pause in call order.
class FakePlayer {
  calls: string[] = [];
  status = 'idle';
  playing = false;
  listeners = new Map<string, Listener[]>();
  resolveReplace: () => void = () => undefined;
  availableAudioTracks = [];
  availableSubtitleTracks = [];
  audioTrack = null;
  subtitleTrack = null;
  videoTrack = null;
  duration = 600;
  timeUpdateEventInterval = 0;
  set currentTime(value: number) {
    this.calls.push(`seek ${value}`);
  }
  addListener(name: string, listener: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
    return { remove: () => undefined };
  }
  replaceAsync() {
    return new Promise<void>((resolve) => (this.resolveReplace = resolve));
  }
  play() {
    this.calls.push('play');
  }
  pause() {
    this.calls.push('pause');
  }
  release() {}
  fire(name: string, event: Record<string, unknown>) {
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }
  ready() {
    this.status = 'readyToPlay';
    this.fire('statusChange', { status: 'readyToPlay' });
  }
}

let mockPlayer: FakePlayer;
jest.mock('expo-video', () => ({
  createVideoPlayer: () => mockPlayer,
  VideoView: () => null,
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function engineWith(startPosition?: number) {
  mockPlayer = new FakePlayer();
  const engine = new ExpoVideoEngine();
  engine.load({ uri: 'https://dev.test/v.m3u8', kind: 'hls', startPosition });
  return engine;
}

it('plays as soon as the source is loaded when there is no start position', async () => {
  engineWith(0);
  mockPlayer.resolveReplace();
  await flush();
  expect(mockPlayer.calls).toEqual(['play']);
});

it('waits for readyToPlay, seeks to the start, then plays', async () => {
  engineWith(96);
  mockPlayer.resolveReplace();
  await flush();
  expect(mockPlayer.calls).toEqual([]);
  mockPlayer.ready();
  expect(mockPlayer.calls).toEqual(['seek 96', 'play']);
});

it('applies the start when readyToPlay came before the source finished loading', async () => {
  engineWith(96);
  mockPlayer.ready();
  expect(mockPlayer.calls).toEqual([]);
  mockPlayer.resolveReplace();
  await flush();
  expect(mockPlayer.calls).toEqual(['seek 96', 'play']);
});

it('holds play() until the start landed and plays once', async () => {
  const engine = engineWith(96);
  engine.play();
  mockPlayer.resolveReplace();
  await flush();
  expect(mockPlayer.calls).toEqual([]);
  mockPlayer.ready();
  expect(mockPlayer.calls).toEqual(['seek 96', 'play']);
});

it('keeps a pause from before readyToPlay: seeks but does not play', async () => {
  const engine = engineWith(96);
  engine.pause();
  mockPlayer.resolveReplace();
  await flush();
  mockPlayer.ready();
  expect(mockPlayer.calls).toEqual(['pause', 'seek 96']);
});

it('posts time events twice a second while playing and none while paused (Q1-25)', () => {
  const engine = engineWith(0);
  expect(mockPlayer.timeUpdateEventInterval).toBe(0.5);
  mockPlayer.ready();
  mockPlayer.fire('playingChange', { isPlaying: false });
  expect(mockPlayer.timeUpdateEventInterval).toBe(0);
  mockPlayer.fire('playingChange', { isPlaying: true });
  expect(mockPlayer.timeUpdateEventInterval).toBe(0.5);
  engine.release();
});

it('a seek while paused still moves the clock without time events', () => {
  const engine = engineWith(0);
  mockPlayer.ready();
  const times: number[] = [];
  engine.subscribe((event) => {
    if (event.type === 'time') times.push(event.position);
  });
  engine.seek(120);
  expect(times).toEqual([120]);
  expect(engine.getSnapshot().position).toBe(120);
  engine.release();
});

it('a seek while playing moves the clock at once instead of after the next time event (review S1)', () => {
  const engine = engineWith(0);
  mockPlayer.ready();
  mockPlayer.playing = true;
  const times: number[] = [];
  engine.subscribe((event) => {
    if (event.type === 'time') times.push(event.position);
  });
  engine.seek(720);
  expect(times).toEqual([720]);
  engine.release();
});

it('an expo-video build without the S6 patch reports no health, so no watchdog rule runs', async () => {
  const engine = engineWith(0);
  await expect(engine.readHealth()).resolves.toEqual({});
  engine.release();
});

it('the probe tick fills the stats the Info panel reads (S6v: dropped frames, decoder on Exo)', async () => {
  const engine = engineWith(0);
  Object.assign(mockPlayer, {
    readHealthAsync: async () => ({
      framesPresented: 266,
      framesDropped: 4,
      decoderName: 'c2.android.hevc.decoder',
    }),
  });
  await engine.readHealth();
  expect(engine.getSnapshot().stats).toEqual({
    droppedFrames: 4,
    totalFrames: 266,
    decoder: 'c2.android.hevc.decoder',
  });
  engine.release();
});

it('S6w R9: the decoder name leaves the stats once Exo reports none (new item, step-down, released decoder)', async () => {
  const engine = engineWith(0);
  let name = 'c2.android.hevc.decoder';
  Object.assign(mockPlayer, {
    readHealthAsync: async () => ({ framesPresented: 10, framesDropped: 0, decoderName: name }),
  });
  await engine.readHealth();
  expect(engine.getSnapshot().stats.decoder).toBe('c2.android.hevc.decoder');
  name = '';
  await engine.readHealth();
  expect(engine.getSnapshot().stats.decoder).toBeUndefined();
  engine.release();
});

describe('start cover (S9b: the new item\'s frame 0 must not show under "Resuming at …")', () => {
  const covered = (engine: ExpoVideoEngine) =>
    (engine as unknown as { cover: { get(): { covered: boolean } } }).cover.get().covered;

  it('stays black from the load until the clock reached the start position', async () => {
    const engine = engineWith(41);
    expect(covered(engine)).toBe(true);
    const { queryByTestId } = await render(<engine.Surface />);
    expect(queryByTestId('engine-start-cover')).not.toBeNull();
    mockPlayer.resolveReplace();
    await flush();
    mockPlayer.ready();
    expect(mockPlayer.calls).toEqual(['seek 41', 'play']);
    mockPlayer.fire('timeUpdate', { currentTime: 0.2, bufferedPosition: 0 });
    expect(covered(engine)).toBe(true);
    await act(async () =>
      mockPlayer.fire('timeUpdate', { currentTime: 41.1, bufferedPosition: 50 })
    );
    expect(covered(engine)).toBe(false);
    expect(queryByTestId('engine-start-cover')).toBeNull();
    engine.release();
  });

  it('S9c seg_corrupt: a start seek that never lands (the clock stays at 0:00) keeps the cover: no frozen 0:00 frame', async () => {
    const engine = engineWith(48);
    mockPlayer.resolveReplace();
    await flush();
    mockPlayer.ready();
    // AVPlayer cannot read the segment at 0:48: the item sits at 0:00 through both seek tries.
    for (let tick = 0; tick < 12; tick++)
      mockPlayer.fire('timeUpdate', { currentTime: 0, bufferedPosition: 0 });
    expect(mockPlayer.calls.filter((call) => call.startsWith('seek'))).toEqual([
      'seek 48',
      'seek 48',
    ]);
    expect(covered(engine)).toBe(true);
    // A seek of the viewer (or a reload) takes over: the cover goes with it.
    engine.seek(60);
    expect(covered(engine)).toBe(false);
    engine.release();
  });

  it('a start judged lost on stale readings uncovers once the clock is at its target (device: black to the end)', async () => {
    const engine = engineWith(148);
    mockPlayer.resolveReplace();
    await flush();
    mockPlayer.ready();
    // The seek takes longer than the settle window (a rotation at the start): stale readings, both tries used up.
    for (let tick = 0; tick < 12; tick++)
      mockPlayer.fire('timeUpdate', { currentTime: 0.4, bufferedPosition: 0 });
    expect(covered(engine)).toBe(true);
    await act(async () =>
      mockPlayer.fire('timeUpdate', { currentTime: 150.2, bufferedPosition: 160 })
    );
    expect(covered(engine)).toBe(false);
    engine.release();
  });

  it('startSettled: false while the start seek is applied and checked, true once it landed or gave up', async () => {
    expect(engineWith(0).startSettled()).toBe(true);
    const landing = engineWith(41);
    expect(landing.startSettled()).toBe(false);
    mockPlayer.resolveReplace();
    await flush();
    mockPlayer.ready();
    mockPlayer.fire('timeUpdate', { currentTime: 0.2, bufferedPosition: 0 });
    expect(landing.startSettled()).toBe(false);
    mockPlayer.fire('timeUpdate', { currentTime: 41.1, bufferedPosition: 50 });
    expect(landing.startSettled()).toBe(true);
    landing.release();

    const lost = engineWith(48);
    mockPlayer.resolveReplace();
    await flush();
    mockPlayer.ready();
    for (let tick = 0; tick < 12; tick++)
      mockPlayer.fire('timeUpdate', { currentTime: 0, bufferedPosition: 0 });
    expect(lost.startSettled()).toBe(true);
    lost.release();
  });

  it('never covers a start from the beginning', () => {
    const engine = engineWith(0);
    expect(covered(engine)).toBe(false);
    engine.release();
  });

  it('a paused start shows the seeked frame at once (no time event follows)', async () => {
    const engine = engineWith(41);
    engine.pause();
    mockPlayer.resolveReplace();
    await flush();
    mockPlayer.ready();
    expect(covered(engine)).toBe(false);
    engine.release();
  });

  it('a viewer seek ends the cover', () => {
    const engine = engineWith(41);
    engine.seek(80);
    expect(covered(engine)).toBe(false);
    engine.release();
  });
});

describe('ExoPlayer seeks (Android)', () => {
  const ready = async (start = 0) => {
    const engine = engineWith(start);
    mockPlayer.resolveReplace();
    await flush();
    mockPlayer.playing = true;
    mockPlayer.ready();
    return engine;
  };
  beforeEach(() => jest.replaceProperty(Platform, 'OS', 'android'));
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('a skip may land on a keyframe near its target; a resume never lands past it', async () => {
    const engine = await ready(96);
    const tolerance = () => (mockPlayer as unknown as { seekTolerance: object }).seekTolerance;
    expect(tolerance()).toEqual({ toleranceBefore: 2.5, toleranceAfter: 0 });
    engine.seek(86);
    expect(tolerance()).toEqual({ toleranceBefore: 2.5, toleranceAfter: 2.5 });
    expect(mockPlayer.calls.at(-1)).toBe('seek 86');
  });

  it('"ready" just before "playing" is no pause; a player that stays silent is one', async () => {
    const engine = await ready();
    jest.useFakeTimers();
    const states: string[] = [];
    engine.subscribe((event) => event.type === 'state' && states.push(event.state));
    const rebuffer = () => {
      mockPlayer.playing = false;
      mockPlayer.status = 'loading';
      mockPlayer.fire('statusChange', { status: 'loading' });
      mockPlayer.ready();
    };
    rebuffer();
    mockPlayer.playing = true;
    mockPlayer.fire('playingChange', { isPlaying: true });
    jest.advanceTimersByTime(1_000);
    expect(states).toEqual(['buffering', 'playing']);
    rebuffer();
    jest.advanceTimersByTime(300);
    expect(states.at(-1)).toBe('paused');
  });
});
