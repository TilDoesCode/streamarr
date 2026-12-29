import {
  createRef,
  memo,
  useEffect,
  useSyncExternalStore,
  type ComponentType,
  type RefObject,
} from 'react';
import { requireOptionalNativeModule } from 'expo';
import { Platform, StyleSheet, View } from 'react-native';
import {
  createVideoPlayer,
  VideoView,
  type AudioTrack,
  type SubtitleTrack,
  type VideoPlayer,
} from 'expo-video';

import { colors } from '@/theme';

import type { EngineHealth } from '../health/types';
import { effectiveMuted } from '../test-muted';
import { EngineBase, PropsStore } from './base';
import { START_TOLERANCE, StartSeek } from './start-seek';
import type { EngineSource, EngineTrack, PlayerEngine, SurfaceProps, SystemCause } from './types';
import {
  failureReason,
  isFailedLoad,
  loadErrorPart,
  ownFailure,
  subtitleCode,
  systemCause,
  toHealth,
  toStats,
  type NativeError,
  type NativeLoadError,
  type NativeProbe,
} from './native-probe';

type Subscription = { remove(): void };

function sameTrack(a: AudioTrack | SubtitleTrack | null, b: AudioTrack | SubtitleTrack): boolean {
  if (!a) return false;
  if (a.id !== undefined && b.id !== undefined) return a.id === b.id;
  return a.language === b.language && a.label === b.label;
}

const share = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;

// Picture-in-picture and AirPlay on phones/tablets; TV has neither.
const PIP = (Platform.OS === 'android' || Platform.OS === 'ios') && !Platform.isTV;
const AIRPLAY = Platform.OS === 'ios' && !Platform.isTV;

type SurfaceHooks = {
  onFirstFrame: () => void;
  onPip: (active: boolean) => void;
  /** The VideoView shows this player (mounted) or no longer does. */
  onAttach: (attached: boolean) => void;
  view: RefObject<VideoView | null>;
  /** Black over the picture until a start position is reached (the new item's frame 0 must not show, R5). */
  cover: PropsStore<{ covered: boolean }>;
};

function createExpoVideoSurface(
  player: VideoPlayer,
  { onFirstFrame, onPip, onAttach, view, cover }: SurfaceHooks
): ComponentType<SurfaceProps> {
  function ExpoVideoSurface({ style, fit }: SurfaceProps) {
    const { covered } = useSyncExternalStore(cover.subscribe, cover.get);
    useEffect(() => {
      onAttach(true);
      return () => onAttach(false);
    }, []);
    return (
      <>
        <VideoView
          ref={view}
          player={player}
          style={style}
          nativeControls={false}
          allowsVideoFrameAnalysis={false}
          contentFit={fit ?? 'contain'}
          allowsPictureInPicture={PIP}
          startsPictureInPictureAutomatically={PIP}
          onPictureInPictureStart={() => onPip(true)}
          onPictureInPictureStop={() => onPip(false)}
          onFirstFrameRender={onFirstFrame}
        />
        {covered ? (
          <View testID="engine-start-cover" style={[StyleSheet.absoluteFill, styles.cover]} />
        ) : null}
      </>
    );
  }
  return memo(ExpoVideoSurface);
}

const styles = StyleSheet.create({ cover: { backgroundColor: colors.video } });

/** Time events while playing; the clock shows whole seconds. */
/** The patched native module (Android): stream links replaced under a playing source. */
const nativeVideo =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<{ setStreamRewrite?: (from: string, to: string) => void }>(
        'ExpoVideo'
      )
    : null;
const TIME_UPDATE_SECONDS = 0.5;
/** AVPlayer: count frames with an AVPlayerItemVideoOutput (S6 measures its cost on Apple TV). */
const FRAME_COUNTER = true;
/** A pause this soon after picture-in-picture closed was the window's ✕ (A16). */
const PIP_CLOSE_MS = 2_000;
/** Exo: a seek lands on a keyframe this near its target; an exact one first decodes everything from the keyframe on. */
const SEEK_TOLERANCE = { toleranceBefore: 2.5, toleranceAfter: 2.5 };
/** A resume may repeat a moment, never skip one. */
const START_SEEK_TOLERANCE = { toleranceBefore: 2.5, toleranceAfter: 0 };
/** Exo reports "ready" just before "playing": a player that stays silent this long is paused. */
const PLAYING_GRACE_MS = 300;

/** expo-video (ExoPlayer on Android, AVPlayer on Apple). */
export class ExpoVideoEngine extends EngineBase implements PlayerEngine {
  readonly kind = 'expo-video' as const;
  private readonly player: VideoPlayer = createVideoPlayer(null);
  private readonly subscriptions: Subscription[] = [];
  private playingGrace: ReturnType<typeof setTimeout> | undefined;
  private ready = false;
  private loaded = false;
  private wantPlay = false;
  /** The last native status: a readyToPlay right after loading without playing is a starved self-pause (D19). */
  private nativeStatus: string = 'idle';
  private start = new StartSeek(0, () => undefined);
  /** Paused by the OS (call, other audio, headphones, lock); a resume the OS allows plays again. */
  private systemPause: SystemCause | null = null;
  private pipClosedAt = 0;
  /** When the player stopped while the app wanted it to play (the cause may follow, e.g. PiP ✕ on iOS). */
  private strayPauseAt = 0;
  private readonly cover = new PropsStore({ covered: false });
  /** Shut down behind a card: native status, time, error and end events of the unloaded item are not the playback's. */
  private unloaded = false;
  /** Subtitle renditions that already failed for this source (one notice, not one per retried segment). */
  private failedText = new Set<string>();
  private externalDevice: string | undefined;
  /** Subtitle lift (Q2-02): what the overlay wants, what the native player has, and whether a VideoView shows it. */
  private subtitleLift = 0;
  private sentLift = 0;
  private subtitleCeiling = 0;
  private sentCeiling = 0;
  private views = 0;
  /** iOS: AVPlayer crashes when a file item's text style rules go back to nil (iOS 26.5, DL-C1), so downloads get no lift. */
  private liftBlocked = false;

  constructor() {
    super();
    const player = this.player;
    player.timeUpdateEventInterval = TIME_UPDATE_SECONDS;
    player.keepScreenOnWhilePlaying = true;
    player.muted = effectiveMuted(false);
    if (AIRPLAY) player.allowsExternalPlayback = true;
    this.subscriptions.push(
      player.addListener('statusChange', ({ status, error }) => {
        if (this.unloaded) return;
        const previous = this.nativeStatus;
        this.nativeStatus = status;
        if (status === 'error') {
          const native = ownFailure(error as NativeError | undefined);
          this.emit({
            type: 'error',
            reason: failureReason(native, this.ready, this.source?.kind === 'hls'),
            status: native?.httpStatus ?? undefined,
          });
          this.setState('error');
        } else if (status === 'loading') {
          if (this.ready) this.emit({ type: 'buffering', buffering: true });
          this.setState(this.ready ? 'buffering' : 'loading');
        } else if (status === 'readyToPlay') {
          // Starved AVPlayer stops waiting by itself: no "buffering over", no pause — the stall goes on (S9c D19).
          const starved = this.ready && previous === 'loading' && this.wantPlay && !player.playing;
          if (starved && Platform.OS === 'ios') return void this.emit({ type: 'stalledPause' });
          if (this.ready) this.emit({ type: 'buffering', buffering: false });
          this.ready = true;
          if (this.loaded) this.applyStart();
          if (starved) this.awaitPlaying();
          else this.setState(player.playing ? 'playing' : 'paused');
        }
      }),
      player.addListener('playingChange', ({ isPlaying }) => {
        // Android keeps posting time updates while paused; each one wakes the JS thread.
        player.timeUpdateEventInterval = isPlaying ? TIME_UPDATE_SECONDS : 0;
        if (this.getSnapshot().state === 'ended' && !isPlaying) return;
        if (!isPlaying && this.wantPlay) this.strayPauseAt = Date.now();
        if (!isPlaying && Date.now() - this.pipClosedAt < PIP_CLOSE_MS)
          this.onSystem(true, 'pipClosed');
        if (player.status === 'readyToPlay') this.setState(isPlaying ? 'playing' : 'paused');
      }),
      (player as unknown as NativeProbe).addListener('systemPlayback', ({ paused, cause }) =>
        this.onSystem(paused, cause)
      ),
      (player as unknown as NativeProbe).addListener('loadError', (event) =>
        this.onLoadError(event)
      ),
      player.addListener('isExternalPlaybackActiveChange', ({ isExternalPlaybackActive }) =>
        this.onExternal(isExternalPlaybackActive)
      ),
      player.addListener('timeUpdate', ({ currentTime, bufferedPosition }) => {
        if (this.unloaded) return;
        // Before the start seek the clock still reads 0; the snapshot keeps the start position.
        if (this.start.pending && !this.start.applied) return;
        this.start.time(currentTime);
        // A start that never reached its target keeps the cover (S9c seg_corrupt), until the clock is there after all.
        const there = currentTime >= this.start.target - START_TOLERANCE;
        if (!this.start.pending && (!this.start.failed || there)) this.uncover();
        this.emit({
          type: 'time',
          position: currentTime,
          duration: player.duration,
          buffered: bufferedPosition,
        });
      }),
      player.addListener('playToEnd', () => {
        // Android has no current-item check: an emptied Exo playlist ends too (R10).
        if (this.unloaded) return;
        this.setState('ended');
        this.emit({ type: 'ended' });
      }),
      player.addListener('sourceLoad', () => this.emitTracks()),
      player.addListener('availableAudioTracksChange', () => this.emitTracks()),
      player.addListener('audioTrackChange', () => this.emitTracks()),
      player.addListener('availableSubtitleTracksChange', () => this.emitTracks()),
      player.addListener('subtitleTrackChange', () => this.emitTracks()),
      player.addListener('videoTrackChange', () => this.emitTracks())
    );
  }

  private awaitPlaying(): void {
    clearTimeout(this.playingGrace);
    this.playingGrace = setTimeout(() => {
      if (this.released || this.unloaded || this.player.status !== 'readyToPlay') return;
      this.setState(this.player.playing ? 'playing' : 'paused');
    }, PLAYING_GRACE_MS);
  }

  private tolerate(tolerance: typeof SEEK_TOLERANCE): void {
    if (Platform.OS === 'android') this.player.seekTolerance = tolerance;
  }

  readonly supportsPictureInPicture = PIP;
  readonly supportsAirPlay = AIRPLAY;
  private readonly view = createRef<VideoView>();
  readonly Surface = createExpoVideoSurface(this.player, {
    onFirstFrame: () => this.emit({ type: 'firstFrame' }),
    onPip: (active) => {
      if (!active) this.pipClosedAt = Date.now();
      this.emit({ type: 'pip', active });
      // iOS pauses on the window's ✕ first and reports the end of picture-in-picture after the animation.
      const stopped = !this.player.playing && this.player.status === 'readyToPlay';
      if (!active && stopped && Date.now() - this.strayPauseAt < PIP_CLOSE_MS)
        this.onSystem(true, 'pipClosed');
    },
    onAttach: (attached) => {
      this.views += attached ? 1 : -1;
      this.sendLift();
    },
    view: this.view,
    cover: this.cover,
  });

  private uncover(): void {
    if (this.cover.get().covered) this.cover.set({ covered: false });
  }

  /** A media request failed and the player retries or drops it: subtitles fail on their own, the rest is a retry (C22, R7). */
  private onLoadError(error: NativeLoadError): void {
    if (this.unloaded || !isFailedLoad(error)) return;
    const part = loadErrorPart(error);
    if (part === 'text') {
      const key = (error.uri ?? '').replace(/\/[^/]*$/, '');
      if (this.failedText.has(key)) return;
      this.failedText.add(key);
      this.emit({ type: 'subtitleError', code: subtitleCode(error.status) });
      return;
    }
    // A transfer that broke off mid-answer (-1005) is the S6t aborted audio rendition's signature; a timeout is not.
    const brokeOff = error.domain === 'NSURLErrorDomain' && error.code === -1005;
    this.emit({
      type: 'loadRetry',
      status: error.status ?? 0,
      audio: part === 'audio',
      ...(brokeOff ? { brokeOff } : {}),
    });
  }

  /** ExoPlayer retries a refused stream link every second; its next open reads the same bytes from the new one. */
  rewriteSource(from: string, to: string): boolean {
    if (!nativeVideo?.setStreamRewrite) return false;
    nativeVideo.setStreamRewrite(from, to);
    return true;
  }

  startPictureInPicture(): void {
    if (PIP) void this.view.current?.startPictureInPicture().catch(() => undefined);
  }

  stopPictureInPicture(): void {
    if (PIP) void this.view.current?.stopPictureInPicture().catch(() => undefined);
  }

  /** A pause or resume the app did not ask for; the controller adopts it with its cause (A12–A14, A16, A19). */
  private onSystem(paused: boolean, cause: string): void {
    if (paused) {
      if (!this.wantPlay) return;
      this.wantPlay = false;
      this.strayPauseAt = 0;
      this.systemPause = systemCause(cause, Platform.isTV);
      this.emit({ type: 'userPlayback', paused: true, cause: this.systemPause ?? undefined });
      // After a starved self-stop (`stalledPause`) the state still read "buffering": now it is a pause (review 9 P3-4).
      if (this.player.status === 'readyToPlay' && !this.player.playing) this.setState('paused');
    } else if (cause === 'resume' && this.systemPause) {
      // The OS ended the interruption and allows the playback to continue (end of a call).
      this.play();
      this.emit({ type: 'userPlayback', paused: false });
    } else if (cause === 'remote' && !this.wantPlay) {
      // Play from the system controls or a media key: the player already plays, the app adopts it.
      this.wantPlay = true;
      this.systemPause = null;
      this.emit({ type: 'userPlayback', paused: false });
    }
  }

  private onExternal(active: boolean): void {
    this.emit({ type: 'external', active, device: active ? this.externalDevice : undefined });
    if (active)
      void this.readHealth().then(() => {
        if (this.player.isExternalPlaybackActive && this.externalDevice)
          this.emit({ type: 'external', active: true, device: this.externalDevice });
      });
  }

  /** The patched expo-video's probe (state-matrix § 2 a); an unpatched build reports nothing (no rule runs). */
  async readHealth(): Promise<EngineHealth> {
    const probe = this.player as unknown as NativeProbe;
    if (this.released || typeof probe.readHealthAsync !== 'function') return {};
    const raw = await probe.readHealthAsync(FRAME_COUNTER);
    if (typeof raw?.externalDevice === 'string') this.externalDevice = raw.externalDevice;
    const stats = toStats(raw);
    if (!this.released && Object.keys(stats).length) this.emit({ type: 'stats', stats });
    return toHealth(raw);
  }

  private emitTracks(): void {
    try {
      this.readTracks();
    } catch {
      // expo-video's track lists can throw ConcurrentModificationException while ExoPlayer updates them.
      setTimeout(() => {
        if (this.released) return;
        try {
          this.readTracks();
        } catch {
          // Still changing: the track events that follow read them again; a timer throw would end the app.
        }
      }, 100);
    }
  }

  private readTracks(): void {
    const player = this.player;
    const audio: EngineTrack[] = player.availableAudioTracks.map((track, index) => ({
      id: `a${index}`,
      // `name` is the HLS NAME / file title; ExoPlayer's `label` is only the localised language.
      label: track.name || track.label || track.language || `#${index + 1}`,
      language: track.language || undefined,
      selected: sameTrack(player.audioTrack, track),
    }));
    const subtitles: EngineTrack[] = player.availableSubtitleTracks.map((track, index) => ({
      id: `s${index}`,
      label: track.label || track.name || track.language || `#${index + 1}`,
      language: track.language || undefined,
      selected: sameTrack(player.subtitleTrack, track),
    }));
    const video = player.videoTrack;
    this.emit({
      type: 'tracks',
      tracks: {
        audio,
        subtitles,
        video: video
          ? {
              width: video.size.width,
              height: video.size.height,
              codec: video.mimeType ?? undefined,
              bitrate: video.bitrate ?? undefined,
              frameRate: video.frameRate ?? undefined,
              range: video.videoRange,
            }
          : undefined,
      },
    });
  }

  load(source: EngineSource): void {
    const fileItem = Platform.OS === 'ios' && source.uri.startsWith('file:');
    // The lift is taken back while the previous (streamed) item is still current, never on the file item.
    if (fileItem && !this.liftBlocked) {
      this.liftBlocked = true;
      this.sendLift();
    }
    this.liftBlocked = fileItem;
    this.unloaded = false;
    this.resetForLoad(source);
    this.ready = false;
    this.loaded = false;
    this.wantPlay = true;
    const player = this.player;
    this.start.cancel();
    this.failedText = new Set();
    this.cover.set({ covered: (source.startPosition ?? 0) > 0 });
    this.tolerate(START_SEEK_TOLERANCE);
    this.start = new StartSeek(source.startPosition ?? 0, (position) => {
      player.currentTime = position;
      // Paused at the start no time event follows: the seeked frame is the one to show.
      if (!this.wantPlay) this.uncover();
    });
    void player
      .replaceAsync({ uri: source.uri, contentType: source.kind === 'hls' ? 'hls' : 'progressive' })
      .then(() => {
        if (this.released || this.source !== source) return;
        this.loaded = true;
        this.sendLift();
        if (!this.start.pending) {
          if (this.wantPlay) player.play();
        } else if (player.status === 'readyToPlay') this.applyStart();
      })
      .catch((error: Error) => {
        if (this.released || this.source !== source) return;
        this.emit({ type: 'error', reason: error.message });
        this.setState('error');
      });
  }

  /** AVPlayer can drop a seek issued before the item is ready, so the start waits for readyToPlay. */
  private applyStart(): void {
    if (!this.start.pending || this.start.applied) return;
    this.start.ready();
    if (this.wantPlay) this.player.play();
  }

  play(): void {
    this.wantPlay = true;
    this.systemPause = null;
    this.strayPauseAt = 0;
    if (this.start.pending && !this.start.applied) return;
    if (this.getSnapshot().state === 'ended') this.player.currentTime = 0;
    this.player.play();
  }

  setMuted(muted: boolean): void {
    this.player.muted = effectiveMuted(muted);
  }

  pause(): void {
    // The app's own pause wins: an OS "may resume" after it must not start the picture again.
    this.wantPlay = false;
    if (this.start.applied) this.uncover();
    this.systemPause = null;
    this.strayPauseAt = 0;
    this.player.pause();
  }

  startSettled(): boolean {
    return !this.start.pending;
  }

  seek(position: number): void {
    this.start.cancel();
    this.uncover();
    this.tolerate(SEEK_TOLERANCE);
    this.player.currentTime = Math.max(0, position);
    // The next time event is up to 0.5 s away (none while paused): the clock jumps to the target now.
    const { duration, buffered } = this.getSnapshot();
    this.emit({
      type: 'time',
      position: Math.max(0, position),
      duration,
      buffered,
      observed: false,
    });
  }

  setAudioTrack(id: string): void {
    const track = this.player.availableAudioTracks[Number(id.slice(1))];
    if (track) this.player.audioTrack = track;
  }

  setSubtitleTrack(id: string | null): void {
    this.player.subtitleTrack =
      id === null ? null : (this.player.availableSubtitleTracks[Number(id.slice(1))] ?? null);
  }

  /** The patched player moves the cues (Exo: SubtitleView padding, AVPlayer: text style rules) and keeps the lift. */
  setSubtitleLift(fraction: number, ceiling = 0): void {
    this.subtitleLift = share(fraction);
    this.subtitleCeiling = this.subtitleLift > 0 ? share(ceiling) : 0;
    this.sendLift();
  }

  private sendLift(): void {
    const probe = this.player as unknown as NativeProbe;
    if (this.released || this.views <= 0 || typeof probe.setSubtitleLift !== 'function') return;
    const lift = this.liftBlocked ? 0 : this.subtitleLift;
    const ceiling = this.liftBlocked ? 0 : this.subtitleCeiling;
    if (lift === this.sentLift && ceiling === this.sentCeiling) return;
    this.sentLift = lift;
    this.sentCeiling = ceiling;
    // Only AVPlayer anchors a cue's top and needs the ceiling; Exo's call takes the lift alone.
    if (Platform.OS !== 'ios') return probe.setSubtitleLift(lift);
    try {
      probe.setSubtitleLift(lift, ceiling);
    } catch {
      probe.setSubtitleLift(lift);
    }
  }

  /** A terminal card: stop decoding and loading (the source is unloaded); the card's Retry loads it again (S6u). */
  async shutdown(): Promise<void> {
    this.unloaded = true;
    this.wantPlay = false;
    this.start.cancel();
    this.player.pause();
    void this.player.replaceAsync(null).catch(() => undefined);
  }

  release(): void {
    this.systemPause = null;
    clearTimeout(this.playingGrace);
    super.release();
    for (const subscription of this.subscriptions) subscription.remove();
    this.player.release();
  }
}
