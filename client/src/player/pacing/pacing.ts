import type { DisplayMode } from '@modules/media-caps';

import type { EngineKind, EngineSnapshot, FrameRateRequest } from '@/player/engines/types';

import { cadenceVerdict, type Cadence } from './cadence';
import type { DropWindow, FrameCounters } from './drop-window';

/** Everything the Info panel's "Frame pacing" section and the stats overlay show, from one engine snapshot. */
export type Pacing = {
  display: DisplayMode | null;
  /** Content frame rate: the playing track's, else the server's probe; null = unknown. */
  fps: number | null;
  request: FrameRateRequest | null;
  /** The engine cannot ask the display for a rate (VLC renders into a TextureView). */
  noVote: boolean;
  cadence: Cadence | null;
  totals: FrameCounters;
  recent: (FrameCounters & { seconds: number }) | null;
  maxConsecutiveDropped?: number;
  frameProcessingOffsetUs?: number;
  avSyncMs?: number;
  decoder?: string;
};

const usable = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export function pacingOf(input: {
  display: DisplayMode | null;
  snapshot: EngineSnapshot | null | undefined;
  engineKind?: EngineKind | null;
  serverFps?: number | null;
  window?: DropWindow | null;
  now?: number;
}): Pacing {
  const { display, snapshot, serverFps } = input;
  const stats = snapshot?.stats ?? {};
  const trackFps = snapshot?.tracks.video?.frameRate;
  const fps = usable(trackFps) ? trackFps : usable(serverFps) ? serverFps : null;
  return {
    display,
    fps,
    request: stats.frameRateRequest ?? null,
    noVote: input.engineKind === 'vlc',
    cadence: cadenceVerdict(fps, display?.refreshRate),
    totals: {
      dropped: stats.droppedFrames,
      decoder: stats.decoderDroppedFrames,
      output: stats.outputDroppedFrames,
      delayed: stats.delayedFrames,
    },
    recent: input.window?.recent(input.now ?? Date.now()) ?? null,
    maxConsecutiveDropped: stats.maxConsecutiveDropped,
    frameProcessingOffsetUs: stats.frameProcessingOffsetUs,
    avSyncMs: stats.avSyncMs,
    decoder: stats.decoder,
  };
}
