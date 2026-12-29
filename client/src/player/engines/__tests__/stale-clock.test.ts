import { EngineBase, STALE_CLOCK_MS } from '../base';

class FakeEngine extends EngineBase {
  constructor(position: number) {
    super();
    this.clock(position);
  }
  clock(position: number) {
    this.emit({ type: 'time', position, duration: 600 });
  }
  seek(position: number) {
    this.emit({ type: 'time', position, duration: 600, observed: false });
  }
  get at() {
    return this.getSnapshot().position;
  }
}

describe('clock readings sent before a seek', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('never pull the clock back to the old place', () => {
    const engine = new FakeEngine(100);
    const seen = jest.fn();
    engine.subscribe(seen);
    engine.seek(90);
    engine.clock(100.4);
    expect(engine.at).toBe(90);
    expect(seen).toHaveBeenCalledTimes(1);
    engine.clock(88.2);
    engine.clock(100);
    expect(engine.at).toBe(100);
  });

  it('are known from every place left since the last landing', () => {
    const engine = new FakeEngine(100);
    engine.seek(130);
    engine.seek(120);
    engine.clock(100.3);
    engine.clock(130.1);
    expect(engine.at).toBe(120);
    engine.clock(121);
    expect(engine.at).toBe(121);
  });

  it('a seek back to where it started lands at once', () => {
    const engine = new FakeEngine(100);
    engine.seek(130);
    engine.seek(100);
    engine.clock(100.5);
    expect(engine.at).toBe(100.5);
  });

  it('count again when the engine never seeked', () => {
    const engine = new FakeEngine(100);
    engine.seek(90);
    jest.advanceTimersByTime(STALE_CLOCK_MS);
    engine.clock(105);
    expect(engine.at).toBe(105);
  });

  it('short jumps are not guarded', () => {
    const engine = new FakeEngine(100);
    engine.seek(96);
    engine.clock(99);
    expect(engine.at).toBe(99);
  });
});
