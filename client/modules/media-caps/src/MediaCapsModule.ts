import { NativeModule, requireNativeModule } from 'expo';

import type { CodecLogEntry, DisplayMode, ExitRecord, MediaCapsReport } from './MediaCaps.types';

type Events = {
  onAudioOutputChange: (event: { reason: string }) => void;
  onDisplayModeChange: (event: DisplayMode) => void;
};

declare class MediaCapsNativeModule extends NativeModule<Events> {
  getCapabilitiesAsync(): Promise<MediaCapsReport>;
  readCodecLogAsync(sinceEpochMs: number): Promise<CodecLogEntry[]>;
  getExitHistoryAsync(max: number): Promise<ExitRecord[]>;
  /** Absent in builds before the pacing rows (an older dev client). */
  getDisplayMode?(): unknown;
}

export default requireNativeModule<MediaCapsNativeModule>('MediaCaps');
