import type {
  CodecLogEntry,
  DeviceProfile,
  DisplayMode,
  ExitRecord,
  MediaCapsReport,
} from './src/MediaCaps.types';
import { Platform } from 'react-native';

import MediaCaps from './src/MediaCapsModule';
import { buildDeviceProfile, type ProfileOptions } from './src/profile';

export * from './src/MediaCaps.types';
export {
  buildDeviceProfile,
  chooseDecoders,
  passthroughDiagnosis,
  SOFTWARE_MAX_HEIGHT,
} from './src/profile';
export type { DecoderChoice, PassthroughDiagnosis, ProfileOptions } from './src/profile';

/** Raw decoder, display and audio-output capabilities of this device. */
export function getCapabilitiesAsync(): Promise<MediaCapsReport> {
  return MediaCaps.getCapabilitiesAsync();
}

/** Dev diagnostics: this process's codec events via logcat (Android 13+ asks the user once; empty elsewhere). */
export function readCodecLogAsync(sinceEpochMs: number): Promise<CodecLogEntry[]> {
  return MediaCaps.readCodecLogAsync(sinceEpochMs);
}

/** Why this app's last processes ended, newest first (Android 11+; empty on Apple and web). */
export function getExitHistoryAsync(max = 5): Promise<ExitRecord[]> {
  return MediaCaps.getExitHistoryAsync(max);
}

/** Capabilities plus the DeviceProfile to send with `POST /api/v1/viewer/playback`. */
export async function getDeviceProfileAsync(
  options: ProfileOptions
): Promise<{ report: MediaCapsReport; profile: DeviceProfile }> {
  const report = await getCapabilitiesAsync();
  return { report, profile: buildDeviceProfile(report, options) };
}

/** Android: the audio output changed (device, HDMI plug/EDID, surround setting); a no-op elsewhere. */
export function addAudioOutputListener(listener: () => void): { remove(): void } {
  if (Platform.OS !== 'android' || typeof MediaCaps.addListener !== 'function')
    return { remove: () => undefined };
  return MediaCaps.addListener('onAudioOutputChange', listener);
}

/** Reads a native display-mode map; anything malformed is null (the rows stay hidden, nothing is guessed). */
export function parseDisplayMode(raw: unknown): DisplayMode | null {
  if (!raw || typeof raw !== 'object') return null;
  const { width, height, refreshRate, refreshRates } = raw as Record<string, unknown>;
  const positive = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;
  if (!positive(width) || !positive(height) || !positive(refreshRate)) return null;
  const rates = Array.isArray(refreshRates) ? refreshRates.filter(positive) : [];
  return { width, height, refreshRate, refreshRates: [...rates].sort((a, b) => a - b) };
}

/** Android: the app display's mode now; null on Apple, web and builds without the call. */
export function getDisplayMode(): DisplayMode | null {
  if (Platform.OS !== 'android' || typeof MediaCaps.getDisplayMode !== 'function') return null;
  try {
    return parseDisplayMode(MediaCaps.getDisplayMode());
  } catch {
    return null;
  }
}

/** Android: the display switched mode (a frame-rate match, HDMI re-plug, a new resolution); a no-op elsewhere. */
export function addDisplayModeListener(listener: (mode: DisplayMode | null) => void): {
  remove(): void;
} {
  if (Platform.OS !== 'android' || typeof MediaCaps.addListener !== 'function')
    return { remove: () => undefined };
  return MediaCaps.addListener('onDisplayModeChange', (event) => listener(parseDisplayMode(event)));
}
