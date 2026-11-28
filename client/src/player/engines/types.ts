import type { ComponentType } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { EngineHealth } from '../health/types';

/** Engine implementations behind the one player interface. */
/** Why the OS paused or took over playback, as a native engine reports it (T10). */
export type SystemCause =
  | 'call'
  | 'otherAudio'
  | 'headphones'
  | 'audioOutput'
  | 'locked'
  | 'background'
  | 'pipClosed'
  | 'airplayLost'
  | 'otherTab';

export type EngineKind = 'expo-video' | 'vlc' | 'web' | 'streamybox';

export type EngineState =
  'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error';

export type EngineTrack = {
  /** Engine-specific id used by `setAudioTrack` / `setSubtitleTrack`. */
  id: string;
  label: string;
  language?: string;
  codec?: string;
  /** A forced-narrative subtitle (Safari exposes HLS FORCED=YES renditions as kind "forced"). */
  forced?: boolean;
  selected: boolean;
};

export type EngineVideoInfo = {
  width?: number;
  height?: number;
  codec?: string;
  bitrate?: number;
  frameRate?: number;
  /** `sdr`, `pq` or `hlg` when the engine reports the video range. */
  range?: string;
};

export type EngineTracks = {
  audio: EngineTrack[];
  subtitles: EngineTrack[];
  video?: EngineVideoInfo;
};

/** Why the native player asked the display for its rate (both players' `modeFrameRate` codes; `none` = cleared). */
export const FRAME_RATE_REASONS = ['multiple', 'twin', 'noMode', 'unknown', 'none'] as const;
export type FrameRateReason = (typeof FRAME_RATE_REASONS)[number];

/** What the video surface last told the display: `rate` Hz (0 = no request) for `content` fps. */
export type FrameRateRequest = { rate: number; content: number; reason: FrameRateReason };

export type EngineStats = {
  decoder?: string;
  droppedFrames?: number;
  totalFrames?: number;
  /** Frames the output dropped (mpv `frame-drop-count`); Streamybox stats v2. */
  outputDroppedFrames?: number;
  /** Frames the decoder dropped (mpv `decoder-frame-drop-count`); Streamybox stats v2. */
  decoderDroppedFrames?: number;
  /** Frames shown late (mpv `vo-delayed-frame-count`); Streamybox stats v2. */
  delayedFrames?: number;
  /** Audio/video offset in ms as the player measures it; Streamybox stats v2. */
  avSyncMs?: number;
  /** The player's measured video frame rate (mpv `estimated-vf-fps`); Streamybox stats v2. */
  estimatedFps?: number;
  /** Longest run of dropped frames (DecoderCounters); Exo only. */
  maxConsecutiveDropped?: number;
  /** Mean time a frame was ready before its due time, µs (negative = late); Exo only. */
  frameProcessingOffsetUs?: number;
  frameRateRequest?: FrameRateRequest;
  bandwidth?: number;
  /** What the audio output receives: `pcm` (decoded) or the bitstream codec (`eac3`, `truehd` …); Exo only. */
  audioEncoding?: string;
  audioChannels?: number;
  /** AudioTrack underruns of this playback (audible dropouts); Exo only. */
  audioUnderruns?: number;
  /** Audio timestamp jumps over 200 ms the sink resynchronised; Exo only. */
  audioResyncs?: number;
};

export type EngineEvent =
  | { type: 'state'; state: EngineState }
  /** `observed: false`: a position the engine did not read off its clock (its requested start, a seek target). */
  | { type: 'time'; position: number; duration: number; buffered?: number; observed?: false }
  | { type: 'buffering'; buffering: boolean }
  | { type: 'tracks'; tracks: EngineTracks }
  | { type: 'firstFrame' }
  /** `status`: HTTP status of the failed media request when the engine knows it (0 = no answer). */
  | { type: 'error'; reason: string; status?: number }
  | { type: 'ended' }
  | { type: 'pip'; active: boolean }
  /** Paused or resumed outside the app's controls; `cause` when the OS did it (call, headphones, lock …). */
  | { type: 'userPlayback'; paused: boolean; cause?: SystemCause }
  /** AirPlay / external playback took over the picture (`device`: the receiver's name when known). */
  | { type: 'external'; active: boolean; device?: string }
  /** An audio rendition failed to load; `code` is the server's error code when known. */
  | { type: 'audioError'; code: string }
  /** A media request failed and the engine retries it on its own (hls.js non-fatal load errors, R7). */
  /** `brokeOff`: the transfer started and broke off (AVPlayer NSURL -1005), unlike a request that never answered. */
  | { type: 'loadRetry'; status?: number; audio?: boolean; brokeOff?: boolean }
  /** The subtitles failed to load or parse; the playback itself goes on (C22, C23). */
  | { type: 'subtitleError'; code: string }
  /** The engine reopens its own source (VLC without direct rendering): a fresh load, not a stall. */
  | { type: 'reload' }
  /** AVPlayer gave up waiting in a stall and stopped itself (loading → readyToPlay, not playing): still the stall (D19). */
  | { type: 'stalledPause' }
  /** The browser refused to start with sound (`muted`) or at all (`blocked`). */
  | { type: 'autoplay'; result: 'muted' | 'blocked' }
  | { type: 'stats'; stats: EngineStats };

export type EngineSource = {
  uri: string;
  /** HLS master playlist (remux/transcode) or a progressive file (direct play). */
  kind: 'progressive' | 'hls';
  /** Seconds. */
  startPosition?: number;
  title?: string;
  /** Keep the old picture until the new source shows one (a server switch under the switching card, E18). */
  keepLastFrame?: boolean;
  /** The file's own subtitle track to show from the first frame, 1-based in file order (mpv `sid`); 0 = none. */
  subtitle?: number;
  /** The server's probe of the video frame rate (fps): engines that vote the display rate use it until the player reports one. */
  frameRate?: number;
};

export type EngineSnapshot = {
  state: EngineState;
  position: number;
  duration: number;
  buffered: number;
  tracks: EngineTracks;
  stats: EngineStats;
};

export type SurfaceProps = { style?: StyleProp<ViewStyle>; fit?: 'contain' | 'cover' };

/** One playback engine: commands in, events out, and the view that renders its picture. */
export interface PlayerEngine {
  readonly kind: EngineKind;
  readonly Surface: ComponentType<SurfaceProps>;
  load(source: EngineSource): void;
  play(): void;
  pause(): void;
  /** Seconds. */
  seek(position: number): void;
  /** False while the engine still applies or checks its own start seek (the load's start position); absent = none. */
  startSettled?(): boolean;
  setAudioTrack(id: string): void;
  /** `null` turns subtitles off. */
  setSubtitleTrack(id: string | null): void;
  /** Keeps subtitle cues above the bottom `fraction` of the picture (the visible control bar) and below `ceiling` (the
   * centre controls, a share from the top); 0 = their own place / no ceiling. */
  setSubtitleLift?(fraction: number, ceiling?: number): void;
  setMuted?(muted: boolean): void;
  /** Picture-in-picture (iPhone/iPad and Android phones, expo-video): entered by `startPictureInPicture` or on leaving the app. */
  readonly supportsPictureInPicture?: boolean;
  startPictureInPicture?(): void;
  /** Leaves picture-in-picture (a terminal failure shows its card in the app's window, A17). */
  stopPictureInPicture?(): void;
  /** AirPlay route picker (AVPlayer on iPhone/iPad). */
  readonly supportsAirPlay?: boolean;
  subscribe(listener: (event: EngineEvent) => void): () => void;
  getSnapshot(): EngineSnapshot;
  /** Health probe for the watchdog (state-matrix § 2 a); engines without one get clock rules only. */
  readHealth?(): Promise<EngineHealth>;
  /** Later opens of `from` go to `to` (the same file under a fresh stream link); false = this engine reloads instead. */
  rewriteSource?(from: string, to: string): boolean;
  /** Stops decoding before the Surface unmounts (libVLC must not be released while it decodes). */
  shutdown?(): Promise<void>;
  release(): void;
}
