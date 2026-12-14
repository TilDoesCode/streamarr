import type { HostProfile } from '@modules/host-system';

import {
  LEGACY_OWNER_KEY,
  profileChanged,
  resolveProfileScope,
  scopedName,
  UNAVAILABLE_SCOPE,
} from '@/lib/profile-scope';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ok = (profileId: string): HostProfile => ({
  state: 'ok',
  profileId,
  name: null,
  generation: null,
});

function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getString: (key: string) => values.get(key),
    set: (key: string, value: string) => void values.set(key, value),
  };
}

describe('Streamybox profile scope', () => {
  it('keeps today’s stores and writes nothing where there is no profile contract', () => {
    const store = memory();
    expect(resolveProfileScope({ state: 'none' }, store)).toEqual({
      scope: null,
      separated: false,
      key: 'none',
    });
    expect(store.values.size).toBe(0);
  });

  it('lets the first profile seen adopt the existing data, once', () => {
    const store = memory();
    expect(resolveProfileScope(ok(A), store)).toEqual({ scope: null, separated: true, key: A });
    expect(store.values.get(LEGACY_OWNER_KEY)).toBe(A);
    expect(resolveProfileScope(ok(B), store)).toEqual({ scope: B, separated: true, key: B });
    expect(resolveProfileScope(ok(A), store).scope).toBeNull();
    expect(store.values.get(LEGACY_OWNER_KEY)).toBe(A);
  });

  it('opens an empty namespace, never another profile’s, while the contract cannot be read', () => {
    const store = memory();
    store.set(LEGACY_OWNER_KEY, A);
    expect(resolveProfileScope({ state: 'error' }, store)).toEqual({
      scope: UNAVAILABLE_SCOPE,
      separated: true,
      key: 'error',
    });
    expect(store.values.get(LEGACY_OWNER_KEY)).toBe(A);
  });

  it('namespaces store ids and keys only inside a profile', () => {
    expect(scopedName('streamarr.accounts', null)).toBe('streamarr.accounts');
    expect(scopedName('streamarr.tokens.x1', B)).toBe(`streamarr.tokens.x1.p-${B}`);
    expect(scopedName('streamarr.tokens.x1', B)).toMatch(/^[\w.-]+$/);
  });

  it('reloads for another profile, not for a read failure', () => {
    expect(profileChanged(A, ok(A))).toBe(false);
    expect(profileChanged(A, ok(B))).toBe(true);
    expect(profileChanged(A, { state: 'error' })).toBe(false);
    expect(profileChanged('error', ok(A))).toBe(true);
    expect(profileChanged('none', { state: 'none' })).toBe(false);
  });
});
