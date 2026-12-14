import type { HostProfile } from '@modules/host-system';

import {
  followProfile,
  onProfileSwitch,
  resetProfileSwitch,
  STOP_BUDGET_MS,
} from '@/lib/profile-switch';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ok = (profileId: string): HostProfile => ({
  state: 'ok',
  profileId,
  name: null,
  generation: null,
});

afterEach(() => {
  resetProfileSwitch();
  jest.useRealTimers();
});

describe('following a Streamybox profile switch', () => {
  it('does nothing while the profile stays the same or cannot be read', async () => {
    const reload = jest.fn(async () => {});
    expect(await followProfile({ startedKey: A, read: () => ok(A), reload })).toBe(false);
    expect(await followProfile({ startedKey: A, read: () => ({ state: 'error' }), reload })).toBe(
      false
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('stops the player first, then reloads once', async () => {
    const order: string[] = [];
    const off = onProfileSwitch(async () => void order.push('stop'));
    const reload = jest.fn(async () => void order.push('reload'));
    expect(await followProfile({ startedKey: A, read: () => ok(B), reload })).toBe(true);
    expect(order).toEqual(['stop', 'reload']);
    expect(await followProfile({ startedKey: A, read: () => ok(B), reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    off();
  });

  it('reloads after the stop budget even if a stop hangs or fails', async () => {
    jest.useFakeTimers();
    onProfileSwitch(() => new Promise<void>(() => {}));
    onProfileSwitch(() => {
      throw new Error('boom');
    });
    const reload = jest.fn(async () => {});
    const done = followProfile({ startedKey: A, read: () => ok(B), reload });
    await jest.advanceTimersByTimeAsync(STOP_BUDGET_MS);
    expect(await done).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
