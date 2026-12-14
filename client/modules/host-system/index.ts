import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type HostTheme = 'default' | 'streamybox';

/** Hardware facts read once at startup (Android); every field may be missing on other hosts. */
export type HostDevice = {
  socModel?: string | null;
  hardware?: string | null;
  boardPlatform?: string | null;
  totalMemoryMb?: number;
  lowRam?: boolean;
  cores?: number;
  maxCpuMhz?: number;
  /** Developer options "Animator duration scale"; 0 = animations removed. */
  animatorScale?: number;
  mediaPerformanceClass?: number;
};

/**
 * Streamybox current-profile contract v1. `none`: not a Streamybox with the contract (or no grant), so the app keeps
 * one shared state; `error`: the contract exists but could not be read; `ok`: the profile's stable opaque id.
 */
export type HostProfile =
  | { state: 'none' }
  | { state: 'error' }
  | { state: 'ok'; profileId: string; name: string | null; generation: string | null };

type Subscription = { remove(): void };

type HostSystemModule = {
  theme?: string;
  device?: HostDevice;
  profile?: unknown;
  readProfile?: () => unknown;
  addListener?: (event: 'onProfileChanged', listener: () => void) => Subscription;
};

// Android only; every other platform (and a build without the module) is a plain host.
const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<HostSystemModule>('HostSystem') : null;

/** Theme of the system the app runs in, resolved synchronously at startup. */
export const hostTheme: HostTheme = native?.theme === 'streamybox' ? 'streamybox' : 'default';

/** Hardware of the host (empty off Android or without the module). */
export const hostDevice: HostDevice = native?.device ?? {};

export function parseHostProfile(value: unknown): HostProfile {
  const raw = (value ?? {}) as Record<string, unknown>;
  if (raw.state === 'error') return { state: 'error' };
  if (
    raw.state !== 'ok' ||
    typeof raw.profileId !== 'string' ||
    !/^[0-9a-f]{16,64}$/.test(raw.profileId)
  )
    return { state: 'none' };
  return {
    state: 'ok',
    profileId: raw.profileId,
    name: typeof raw.name === 'string' ? raw.name : null,
    generation: typeof raw.generation === 'string' ? raw.generation : null,
  };
}

/** The Streamybox profile this JS runtime started in (synchronous, read once). */
export const hostProfile: HostProfile = parseHostProfile(native?.profile);

/** Reads the current Streamybox profile again (synchronous binder call; `none` off Streamybox). */
export function readHostProfile(): HostProfile {
  try {
    return parseHostProfile(native?.readProfile?.());
  } catch {
    return { state: 'error' };
  }
}

/** Streamybox committed a profile switch, rename, add or delete; the listener re-reads the profile. */
export function addHostProfileListener(listener: () => void): Subscription {
  return native?.addListener?.('onProfileChanged', listener) ?? { remove() {} };
}
