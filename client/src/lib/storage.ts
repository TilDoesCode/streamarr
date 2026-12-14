import { hostProfile } from '@modules/host-system';
import { createMMKV } from 'react-native-mmkv';

import { resolveProfileScope, scopedName } from './profile-scope';

/** Device-wide state (not per person): measurements, caches, crash breadcrumbs. Web: localStorage. */
export const deviceSettings = createMMKV({ id: 'streamarr.device' });

/** The Streamybox profile namespace this JS runtime runs in (none elsewhere). */
export const profileScope = resolveProfileScope(hostProfile ?? { state: 'none' }, deviceSettings);

/** Id of a per-person store (MMKV id, SecureStore key) in the current profile's namespace. */
export function scopedStorageId(base: string): string {
  return scopedName(base, profileScope.scope);
}

/** Per-person preferences (language, performance mode, …): per Streamybox profile, else the device store. */
export const profileSettings = profileScope.scope
  ? createMMKV({ id: scopedStorageId('streamarr.device') })
  : deviceSettings;
