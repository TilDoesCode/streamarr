import type { HostProfile } from '@modules/host-system';

/** Global key: the Streamybox profile that adopted the un-namespaced (pre-profile) stores, written once. */
export const LEGACY_OWNER_KEY = 'streamybox.legacyProfile';
/** Namespace while the contract exists but cannot be read: empty, never another profile's data. */
export const UNAVAILABLE_SCOPE = 'unavailable';

export type ProfileScope = {
  /** Suffix of every per-person store; null = the un-namespaced stores (other hosts, and the adopting profile). */
  scope: string | null;
  /** Streamybox with the contract: downloads of other profiles stay hidden from this one. */
  separated: boolean;
  /** Identity of the profile the JS runtime started in (`none`, `error` or the profile id). */
  key: string;
};

type MarkerStore = {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
};

export function profileKey(profile: HostProfile): string {
  return profile.state === 'ok' ? profile.profileId : profile.state;
}

/** Resolves the namespace at startup; the first profile seen on a Streamybox keeps the existing data. */
export function resolveProfileScope(profile: HostProfile, store: MarkerStore): ProfileScope {
  if (profile.state === 'none') return { scope: null, separated: false, key: 'none' };
  if (profile.state === 'error') return { scope: UNAVAILABLE_SCOPE, separated: true, key: 'error' };
  let owner = store.getString(LEGACY_OWNER_KEY);
  if (!owner) {
    store.set(LEGACY_OWNER_KEY, profile.profileId);
    owner = profile.profileId;
  }
  return {
    scope: owner === profile.profileId ? null : profile.profileId,
    separated: true,
    key: profile.profileId,
  };
}

/** `streamarr.accounts` → `streamarr.accounts.p-<profile>` (MMKV ids, SecureStore keys). */
export function scopedName(base: string, scope: string | null): string {
  return scope ? `${base}.p-${scope}` : base;
}

/** A switch to another profile (or from an unreadable to a readable one) reopens every store. */
export function profileChanged(startedKey: string, now: HostProfile): boolean {
  return now.state !== 'error' && profileKey(now) !== startedKey;
}
