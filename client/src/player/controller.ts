import NetInfo from '@react-native-community/netinfo';
import { AppState, Platform, type NativeEventSubscription } from 'react-native';

import { isAppError, toAppError, type AppError, type ErrorParams } from '@/api/errors';
import { serverKey } from '@/api/server-url';
import { deviceBandwidthKbps } from '@/diagnostics/device-bandwidth';
import { noteAudioTracks, rememberAudioLanguage } from '@/player/audio-preference';
import { renditionFor, type AudioRendition } from '@/player/audio-renditions';
import {
  createEngine,
  streamyboxAvailable,
  vlcAvailable,
  type EngineKind,
  type EngineState,
  type PlayerEngine,
} from '@/player/engines';
import { START_TOLERANCE } from '@/player/engines/start-seek';
import { StartAdvance } from '@/player/start-advance';
import {
  getPlayback,
  mediaUrl,
  type StartRequest,
  startPlayback,
  stopPlayback,
  switchPlayback,
  TICKS_PER_SECOND,
  waitForPlayback,
  type Playback,
  type PlaybackPreferences,
  type PlaybackSwitch,
} from '@/player/playback-api';
import { subtitleForAudio } from '@/player/forced-subtitle';
import { clock } from '@/player/format';
import { HealthMonitor, HEALTH_TICK_MS } from '@/player/health/monitor';
import { watchContext } from '@/player/health/context';
import type { EngineHealth } from '@/player/health/types';
import { localPlayback } from '@/player/local-playback';
import { ProgressQueue, reportOf, type ProgressAnswer } from '@/player/progress-queue';
import { followServerTracks } from '@/player/server-tracks';
import type {
  AudioSwitchSample,
  AudioTrack,
  ControllerOptions,
  ControllerPhase,
  FailedState,
  NetworkSource,
  Notice,
  NoticeKind,
  OfferKind,
  PendingAudio,
  PlaybackOffer,
  SubtitleTrack,
} from '@/player/controller-types';
import { SubtitleRetry } from '@/player/subtitle-retry';
import { SystemPlayback } from '@/player/system-playback';
import { otherAudioTrack, requestPreferencesOf, startRequestOf } from '@/player/start-request';
import {
  dolbyVisionPlayerChoice,
  isDolbyVisionDirect,
  rememberBuiltInPlayer,
  withDolbyVision,
} from '@/player/streamybox';
import { storedCapabilityOverrides } from '@/player/capability-overrides';
import { NetworkWatch } from '@/player/network-watch';
import { frameHeight } from '@/player/overlay-labels';
import {
  audioEvidenceOf,
  GoneCheck,
  LostWatch,
  signalsOf,
  subtitleStalls,
  type PlayerSignals,
} from '@/player/recovery/lost-request';
import { missingLanguages, rankingLanguage, viewerLanguages } from '@/player/version-languages';
import {
  DeliveryState,
  issueFailure,
  recentIssue,
  type DeliveryIssue,
} from '@/player/recovery/delivery';
import { currentAudioOf, currentSubtitleOf, localTrackId } from '@/player/local-tracks';
import { apiFailure } from '@/player/recovery/api-failure';
import { classify, type Classified } from '@/player/recovery/classify';
import {
  EMPTY_END_MS,
  END_MARGIN_SECONDS,
  FULL_BUFFER_SECONDS,
  INCIDENT_RESET_MS,
  LOAD_RETRY_RECENT_MS,
  AUDIO_RELOAD_MS,
  STALL_NUDGE_MS,
  RESUME_REVALIDATE_MS,
  SEEK_DEBOUNCE_MS,
  SEEK_REBUFFER_MS,
  SETTLE_MS,
  SPINNER_MS,
  START_BUDGET_MS,
} from '@/player/recovery/budgets';
import { cardActions, type Attempt, type LadderStep } from '@/player/recovery/ladder';
import { nextVersion } from '@/player/recovery/other-version';
import {
  RecoveryRunner,
  type FailureExtra,
  type Recovery,
  type StepTracks,
} from '@/player/recovery/runner';
import { AutoRetry } from '@/player/recovery/auto-retry';
import {
  endsAgain,
  engineEnd,
  lostOnServer,
  serverLength,
  shortFile,
  transportEnd,
} from '@/player/recovery/early-end';
import { RepairHold, REPAIR_POLL_MS, repairAborted } from '@/player/recovery/repair';
import {
  damagedAgain,
  lostPlayback,
  startStuck,
  stallFailure,
  type LoadRetry,
} from '@/player/recovery/stall';
import {
  lowerHeightOf,
  StallHistory,
  slowStart,
  throughputOk,
  switchesBack,
  tickRules,
  titleLength,
} from '@/player/recovery/tick';
import { StepBudget } from '@/player/recovery/step-budget';
import { statusOf, type PlayerStatus } from '@/player/recovery/status';
import { effectiveMuted } from '@/player/test-muted';

export type {
  AudioSwitchSample,
  AudioTrack,
  ControllerOptions,
  ControllerPhase,
  FailedState,
  NetworkSource,
  Notice,
  NoticeKind,
  OfferKind,
  PlaybackOffer,
  SubtitleTrack,
} from '@/player/controller-types';
export type { StatusHint } from '@/player/recovery/runner';
export type { PlayerStatus } from '@/player/recovery/status';
export {
  EMPTY_END_MS,
  HINT_MS,
  ONLINE_SETTLE_MS,
  RESUME_REVALIDATE_MS,
  SEEK_DEBOUNCE_MS,
  SETTLE_MS,
  SPINNER_MS,
  STALL_LADDER_MS,
  START_BUDGET_MS,
  STATE_BUDGET_MS,
  SUBTITLE_RETRY_MS,
  SYSTEM_PAUSE_MS,
} from '@/player/recovery/budgets';
/** While offline the network state is read again this often: a late or missed NetInfo event must not hold the hint (S6v). */
const NETWORK_RECHECK_MS = 3_000;

const NETINFO: NetworkSource = {
  subscribe: (listener) =>
    NetInfo.addEventListener((state) => listener(state.isConnected !== false, state.type)),
  refresh: () => NetInfo.fetch().then((state) => state.isConnected !== false),
};

const MIN_RESUME_SECONDS = 30;
/** A download's first seconds: a smaller position than the stored one is not saved by itself. */
const LOCAL_SETTLE_MS = 10_000;
/** A download's own failure classes (engine, decoder, media, client); the rest name a network or a server. */
const LOCAL_CATEGORIES: ReadonlySet<string> = new Set(['T6', 'T7', 'T8', 'T11']);

const HEARTBEAT_MS = 10_000;
/** How long leaving the player waits for its stop report (a slow server must not hold the screen). */
const STOP_REPORT_MS = 3_000;
/** An in-session audio switch that has not played on by then falls back to `/switch`. */
export const AUDIO_SWITCH_TIMEOUT_MS = 8_000;
/** Audio switch measurements kept for diagnostics (newest last). */
export const AUDIO_SWITCH_SAMPLES = 20;
/** Failures of a new source that a viewer's switch caused: slow, broken on the server, or unplayable here. */
const STEADY_STATES = new Set<EngineState>(['playing', 'paused', 'buffering', 'ended']);
const BROKEN_PICTURE = new Set(['picture_black', 'picture_frozen', 'video_stalled']);
/** A step's own source work: where it resumes, the viewer's tracks, and its budget's abort signal. */
type StepContext = { position: number; tracks: StepTracks | null; signal: AbortSignal };

/** After the engine says a stall is over, this step of the clock confirms it (time events come every 0.25–0.5 s). */
const RESUMED_STEP_S = 0.2;
/** A new source's start without moving frames keeps the spinner at most this long (the watchdog judges well before). */
const PICTURE_CONFIRM_MS = 15_000;
/** A clock that stood this long under a waiting engine is a stall, whatever path led there (V2 D19: a resume after a lock). */
const STARVED_MS = 2_000;
/** A direct play's stream link refused with these: its capability ended on the server, the file is still there. */
const STREAM_REFUSED: ReadonlySet<number> = new Set([401, 403, 404, 410]);
/** A fresh stream link gets this long before the normal recovery (with its message) takes over. */
export const STREAM_REFRESH_MS = 20_000;
/** A link refused again this soon after a renewal is no expiry: the normal recovery decides. */
const STREAM_RENEWED_MS = 60_000;

/** Frames the Streamybox Player keeps dropping this long: the built-in player is offered (never switched to unasked). */
export const STREAMYBOX_SLOW_MS = 20_000;
/** An offer goes away on its own after this long; playback never waits for it. */
export const OFFER_MS = 15_000;

/** Containers whose length libVLC guesses from the bytes (the server's `mediaInfo.container` family names). */
const GUESSED_CONTAINERS = new Set(['mpeg', 'ts', 'vob', 'mpegts']);

/** After the automatic new starts "start again" already failed: a 404 is a missing file, a 401/403 a refused one (V2, review 10). */
function afterRestarts(failure: Classified, tried: readonly Attempt[]): string {
  const restarted = tried.some((attempt) => attempt.step === 'N' && attempt.category === 'T2');
  if (!restarted || failure.category !== 'T2') return failure.code;
  // The new starts asked the API with this session: a session problem would have ended on the sign-in card (T3).
  if (failure.status === 401 || failure.status === 403) return 'stream_forbidden';
  return failure.code === 'unknown_stream' && failure.status === 404
    ? 'stream_missing'
    : failure.code;
}

/** The viewer's (or the server's) subtitle as its position among the file's embedded tracks: shown from the load on. */
export function embeddedSubtitle(playback: Playback, tracks: StepTracks | null): number {
  if (playback.method !== 'direct') return 0;
  const embedded = (playback.mediaInfo?.subtitleTracks ?? []).filter(
    (track) => track.deliveredAs === 'embedded'
  );
  const wanted = embedded.findIndex((track) =>
    tracks ? track.index === tracks.subtitle : track.selected
  );
  return wanted + 1;
}

/** A lost stream, the session or a wait (busy server, another device, the system) is no fault of the Streamybox Player. */
const NOT_STREAMYBOX = new Set(['T2', 'T3', 'T4', 'T9', 'T10']);

/** One playback on this device: server start flow, engine, switches, step-down and progress reporting. */
export class PlaybackController {
  private phaseNow: ControllerPhase = 'starting';
  playback: Playback | null = null;
  engine: PlayerEngine | null = null;
  /** Server states in order of appearance (stepper). */
  states: string[] = [];
  failure: FailedState | null = null;
  notice: Notice | null = null;
  offer: PlaybackOffer | null = null;
  private pausedNow = false;
  ended = false;
  pictureInPicture = false;
  private reportedAt = 0;
  preferences: PlaybackPreferences;
  private version = 0;
  private listeners = new Set<() => void>();
  /** Inside an engine event: listeners hear once at its end (a native burst must not re-render per call, S6v). */
  private notifyDepth = 0;
  private dirty = false;
  /** The last sign pointing at the sound (audio request, broken-off AVPlayer transfer) and a damaged place (S9c). */
  private audioSignAt = 0;
  /** When the last reload step attached its source; 0 once a picture came (S9c D36). */
  private reloadAt = 0;
  private damagedAt: { position: number; at: number } | null = null;
  /** Method and release of the source attached last. */
  private attachedSource = '';
  /** The last stall, step or load: a dropped subtitle comes back only a healthy minute after it (S4p R1). */
  private troubleAt = 0;
  /** Stall starts and long rebuffers for the repeated-stall rule (C03, C08). */
  private readonly stalls = new StallHistory();
  private readonly repairHold = new RepairHold();
  /** The current stall waits for a moving server repair (C04). */
  private repairHolding = false;
  private repairPolledAt = 0;
  /** While offline the network is read again on a timer (S6v). */
  private readonly networkWatch: NetworkWatch;
  /** Asks the server whether the playback still exists (lost requests, stalls), one request at a time. */
  private readonly lostWatch = new LostWatch(
    {
      // A download's playback id is unknown to the server: nothing to ask.
      playbackId: () => (this.options.local ? null : (this.playback?.playbackId ?? null)),
      busy: () =>
        this.closed || this.phase !== 'playing' || !!this.runner.current || !!this.streamRenewal,
      signals: () => this.signals(),
      restart: () =>
        this.runner.handle(
          { category: 'T2', code: 'playback_not_found' },
          { position: this.resumePosition }
        ),
    },
    new GoneCheck((playbackId) => this.alive({ playbackId } as Playback))
  );
  private abort = new AbortController();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private engineOff: (() => void) | null = null;
  private serverTracksOff: (() => void) | null = null;
  private appState: NativeEventSubscription | null = null;
  private lastGoodPosition = 0;
  /** A download: where the viewer asked to be (the resume choice or a seek); reloads never go below it. */
  private localTarget = 0;
  /** A download: "From the start" or a seek; the viewer's own smaller positions are saved at once. */
  private explicitStart = false;
  private localSessionAt = 0;
  /** A download's start report waits until its start target is reached. */
  private startDeferred = false;
  /** A download: the start target or the explicit seek that has not landed yet (±3 s, as StartSeek); each seek replaces it. */
  private localLanding: { target: number; seek: number; start: boolean } | null = null;
  private localSeeks = 0;
  /** A download: the engine the viewer picked in this playback (the record's engine otherwise). */
  private localEngine: 'auto' | 'native' | 'vlc' = 'auto';
  /** The viewer's last switch until its new source shows a picture. */
  private switchedFrom: {
    playback: Playback;
    position: number;
    preferences: PlaybackPreferences;
    tracks: StepTracks;
  } | null = null;
  /** Start position not yet reached: reports never go below it, so a failed start keeps the resume point. */
  private startFloor: number | null = null;
  /** "From the beginning" over a saved position: that start at 0 has to land too (a stale clock is no place to save). */
  private startOver = false;
  /** Proves a start an engine overshot (a keyframe past the target) by 5 s of playback at normal speed. */
  private readonly startAdvance = new StartAdvance();
  private noticeId = 0;
  private lastError = '';
  private lastErrorStatus: number | undefined;
  private resumeChoice: ((seconds: number) => void) | null = null;
  /** Saved position offered in the `resume` phase. */
  resumeSeconds = 0;
  readonly audioSwitches: AudioSwitchSample[] = [];
  private pendingAudio: PendingAudio | null = null;
  private lastAudioError: string | null = null;
  /** The subtitle selection an in-session audio switch ends with (kept, or the new language's forced track). */
  private keptSubtitle: { id: string | null; until: number } | null = null;
  readonly progress: ProgressQueue;
  /** The device has no network (NetInfo); playback keeps its engine and waits. */
  offline = false;
  private offlineSince = 0;
  get systemPaused(): boolean {
    return this.system.paused;
  }

  get external(): { device?: string } | null {
    return this.system.external;
  }

  /** Pauses by the OS and AirPlay (A12–A18). */
  readonly system = new SystemPlayback({
    engine: () => this.engine,
    terminal: () => this.closed || this.phase === 'failed' || this.phase === 'stopped',
    paused: () => this.paused,
    follow: (paused) => {
      this.paused = paused;
      // A pause with a cause (background, call) during a stall ends the stall: no budget runs while paused.
      if (paused) this.clearStall(false);
      // Play from the system controls after the end: the element plays again, so "Finished" goes (E07).
      if (!paused) this.ended = false;
      if (!paused) this.starved(true);
    },
    adoptable: () =>
      this.pictured &&
      !this.ended &&
      !this.stallSince &&
      !this.runner.current &&
      this.phase === 'playing',
    ended: () => this.ended,
    report: () => this.report('progress'),
    changed: () => this.changed(),
  });
  /** The browser started muted or refused to start. */
  autoplay: 'muted' | 'blocked' | null = null;
  /** Sound is off (the viewer, or the browser's muted autoplay). */
  muted = effectiveMuted(false);
  private blockedAt: number | null = null;
  /** Where and when the source ended early: another end there is the repeat (C32), elsewhere a cut stream. */
  /** `playlist`: the engine's playlist itself stopped short (hls.js without ENDLIST), not the file's data (V2 C12). */
  private earlyEndAt: { position: number; at: number; playlist?: boolean } | null = null;
  /** The engine is retrying a failed media request on its own (status of the last one). */
  private loadRetry: LoadRetry | null = null;
  /** Own answers, the start of a media break and the server's delivery issues (S6t, B15). */
  private readonly delivery = new DeliveryState();
  /** The device's network kind (wifi, cellular …) and when it last changed (a handover is the connection's). */
  private networkKind: string | null = null;
  private networkChangedAt = 0;
  /** Another tab started while this one was still starting: it comes up paused with the notice. */
  private yieldPending = false;
  /** The budget of a viewer's switch (or its restore): no server progress for a minute ends it (S9a P8). */
  private switchBudget: StepBudget | null = null;
  private pendingSeek: { target: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private streamyboxSlow: ReturnType<typeof setTimeout> | null = null;
  private streamRenewal: { reload: boolean } | null = null;
  private streamRenewedAt = 0;
  private offerTimer: ReturnType<typeof setTimeout> | null = null;
  private offerId = 0;
  /** The built-in player is offered once per playback. */
  private builtInOffered = false;
  private readonly subtitleRetry = new SubtitleRetry({
    current: () => this.currentSubtitle(),
    release: () => this.playback?.version?.releaseId ?? null,
    show: (index) => {
      const id = this.localTrackId('subtitle', index);
      if (id !== null) this.engine?.setSubtitleTrack(id);
      return id !== null;
    },
    healthySince: () =>
      this.phase === 'playing' && this.pictured && !this.stallSince && !this.runner.current
        ? this.troubleAt
        : 0,
  });
  private readonly undeliverableNoted = new Set<number>();
  private readonly runner: RecoveryRunner;
  /** Where the viewer chose to start (resume prompt): a restart before the first picture keeps it. */
  private chosenStart: number | null = null;
  /** Releases the ladder's "other version" step already played or tried. */
  private readonly triedReleases = new Set<string>();
  private readonly autoRetry = new AutoRetry();
  /** The current source showed a picture (first frame or a moving clock). */
  private pictured = false;
  /** The engine reported the current load ready (playing/paused); a picture or a duration count as well. */
  private engineReady = false;
  private startNoticeShown = false;
  private loadingSince = 0;
  /** The viewer turned the subtitles off (a forced one the engine shows by itself stays off). */
  private subtitlesOff = false;
  /** The buffer end of the current source and when it last grew (a slow conversion still delivers, S9b C08). */
  private loadProgress = { buffered: 0, at: 0 };
  private lastTimeAt = 0;
  private stallSince = 0;
  /** Stops the polls of the first start when the card takes over (B16). */
  private startAbort: AbortController | null = null;
  private seekAt = 0;
  private loadPosition = 0;
  /** The last clock reading of this source: a picture is a clock that runs, never one jump (S9a START). */
  private lastClock: number | null = null;
  private liveSeekTried = false;
  private stallAfterSeek = false;
  /** The stall counts for the repeated-stall rule. */
  private stallCounts = false;
  /** Subtitles turned off quietly in this stall to see whether they block AVPlayer (S4n, S9c D19). */
  private stallSubtitle: { index: number | null; id: string } | null = null;
  /** This stall's budget already started over for the subtitles (S9c D20). */
  private stallRenewed = false;
  /** The app is in the foreground (its last AppState change). */
  private appActive = true;
  /** A step's new source waits for its frame counter to move before the spinner goes (V2 VLC step-down). */
  private confirmFrames = false;
  private confirmingSince = 0;
  private frameBase: number | undefined;
  /** The engine said the stall is over ("buffering over", "playing"): the clock's first step confirms it (V2 D19). */
  private stallResumed = false;
  /** The clock's last position and when it last changed: a starved engine has a clock that stands (V2 D19). */
  private clockLast = -1;
  private clockMovedAt = 0;
  /** One number per stall: its budget rules move `stallSince`, the nudge stays bound to the stall (review 10 P3-1). */
  private stallSerial = 0;
  /** The version the viewer asked for; dropped when it turned out to be another title's (B19). */
  private wantedRelease: string | undefined;
  /** The last start failed only because its version was another title's: it starts again without one. */
  private releaseMixUp = false;
  /** The stall continues a wait the viewer already saw; when the last spinner wait ended (V2 spinner gaps). */
  private stallCarried = false;
  private waitEndedAt = 0;
  /** The engine paused itself in this stall and was asked to play again (D19). */
  private stallNudged = false;
  private stallPosition = 0;
  private readonly monitor: HealthMonitor;
  private settleUntil = 0;
  private picturedAt = 0;
  /** A seek the clock has not passed yet. */
  private seekTarget: number | null = null;
  private stateSince = 0;
  private statusTicker: ReturnType<typeof setInterval> | null = null;
  private networkOff: (() => void) | null = null;
  /** Starts ask with the Dolby Vision profile for the Streamybox Player until it fails once. */
  private dolbyVision: boolean;
  private readonly dolbyVisionProfile: ControllerOptions['profile'] | null;

  constructor(readonly options: ControllerOptions) {
    this.dolbyVision = !!options.dolbyVision && streamyboxAvailable();
    this.dolbyVisionProfile = this.dolbyVision ? withDolbyVision(options.profile) : null;
    this.wantedRelease = options.releaseId;
    this.preferences = { engine: 'auto', ...options.preferences };
    this.progress = new ProgressQueue(
      options.accountId,
      options.client,
      serverKey(options.serverUrl)
    );
    this.progress.onAnswer = (answer) => this.onProgressAnswer(answer);
    this.progress.onRefused = (error) => this.onSignedOut(error);
    this.runner = new RecoveryRunner({
      situation: () => ({
        attached: !!this.engine,
        online: !this.offline,
        canLowerQuality: this.lowerHeight() !== null,
        revision: this.playback?.revision ?? 0,
        playbackId: this.playback?.playbackId ?? undefined,
        audioFallback: !!this.playback?.audioFallback,
        audioRenditions:
          this.engine?.kind === 'expo-video' &&
          Platform.OS === 'ios' &&
          !!this.playback?.audioRenditions?.length,
        audioEvidence: audioEvidenceOf(
          this.audioSignAt,
          recentIssue(this.relevantIssues(), Date.now()),
          this.monitor.finding?.verdict
        ),
        otherAudio: (this.playback?.mediaInfo?.audioTracks?.length ?? 0) > 1,
        local: !!this.options.local,
        localFallback:
          !!this.options.local && !this.localVlc && this.engine?.kind !== 'vlc' && vlcAvailable(),
      }),
      resumePosition: () => this.resumePosition,
      tracks: () => this.viewerTracks(),
      run: (step, recovery, signal) => this.runStep(step, recovery, signal),
      stepError: (error) => this.failureOf(error),
      giveUp: (failure, extra, tried) => this.giveUp(failure, extra, tried),
      changed: () => {
        if (this.runner.current) this.troubleAt = Date.now();
        this.tickStatus();
        this.changed();
      },
    });
    this.monitor = new HealthMonitor({
      engine: () => this.engine,
      closed: () => this.closed,
      context: (health) => this.healthContext(health),
      stall: () => (this.nearEnd() ? this.finish() : this.startStall()),
      starved: () => this.starved(),
      escalate: (verdict, resumeAt) =>
        this.nearEnd()
          ? this.finish()
          : this.mediaFailure(classify({ kind: 'watchdog', verdict }), {
              // Frames below a start position never reached (a live window) are no place to resume (S9a D10).
              position: this.startFloor !== null ? undefined : resumeAt,
            }),
      changed: () => {
        this.watchStreamyboxSlow();
        this.changed();
      },
    });
    this.networkWatch = new NetworkWatch(
      (options.network ?? NETINFO).refresh,
      () => this.onNetwork(true),
      NETWORK_RECHECK_MS
    );
    // Known from the first moment: an offline start waits for the network instead of failing (A24).
    this.networkOff = (options.network ?? NETINFO).subscribe((online, kind) =>
      this.onNetwork(online, kind)
    );
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  /** A download from this device plays: no server playback, versions, quality or server health (DL). */
  get isLocal(): boolean {
    return !!this.options.local;
  }

  private changed(): void {
    this.version += 1;
    if (this.notifyDepth) {
      this.dirty = true;
      return;
    }
    for (const listener of this.listeners) listener();
  }

  /** Runs one engine event; whatever it changed reaches the listeners once (S6v "Maximum update depth"). */
  private batched(run: () => void): void {
    this.notifyDepth += 1;
    try {
      run();
    } finally {
      this.notifyDepth -= 1;
      if (!this.notifyDepth && this.dirty) {
        this.dirty = false;
        for (const listener of this.listeners) listener();
      }
    }
  }

  get phase(): ControllerPhase {
    return this.phaseNow;
  }

  /** A phase change breaks a start's playback proof: its 5 s begin again. */
  set phase(phase: ControllerPhase) {
    if (phase !== this.phaseNow) this.startAdvance.reset();
    this.phaseNow = phase;
  }

  get paused(): boolean {
    return this.pausedNow;
  }

  /** A pause (the viewer, the system, autoplay) breaks a start's playback proof, with or without readings. */
  set paused(paused: boolean) {
    if (paused !== this.pausedNow) this.startAdvance.reset();
    this.pausedNow = paused;
  }

  get closed(): boolean {
    return this.abort.signal.aborted;
  }

  get position(): number {
    // A download's start or seek that has not landed yet is where the viewer is.
    if (this.localLanding) return this.localLanding.target;
    // A debounced seek target or an unreached start position is where the viewer is (D31, S9a2 START).
    return this.pendingSeek?.target ?? this.startFloor ?? this.engine?.getSnapshot().position ?? 0;
  }

  /** Where a switch continues: a loading or failed engine may already report 0. */
  get resumePosition(): number {
    if (this.localLanding) return this.localLanding.target;
    const snapshot = this.engine?.getSnapshot();
    if (!snapshot || this.startFloor !== null) return this.lastGoodPosition;
    if (!STEADY_STATES.has(snapshot.state)) return this.lastGoodPosition;
    // Starved time events: trust the engine clock, but not further ahead than the starvation lasted (S9b R4).
    const native = this.monitor.nativeClock;
    const now = Date.now();
    const starved = (now - this.lastTimeAt) / 1000 + 1;
    return native &&
      now - native.at <= 2 * HEALTH_TICK_MS &&
      native.position - snapshot.position <= starved
      ? Math.max(snapshot.position, native.position)
      : snapshot.position;
  }

  get duration(): number {
    const engine = this.engine?.getSnapshot().duration ?? 0;
    const ticks = this.playback?.mediaInfo?.durationTicks ?? 0;
    // libVLC estimates an MPEG-PS/TS file's length from its bytes: there the server's length wins (S9c, review 8 P3-3).
    const guessed =
      this.engine?.kind === 'vlc' &&
      this.playback?.method === 'direct' &&
      GUESSED_CONTAINERS.has(this.playback?.mediaInfo?.container ?? '');
    return titleLength(engine, ticks / TICKS_PER_SECOND, guessed);
  }

  async start(): Promise<void> {
    const startAbort = new AbortController();
    this.startAbort = startAbort;
    const stop = () => startAbort.abort();
    this.abort.signal.addEventListener('abort', stop);
    try {
      await this.begin(undefined, undefined, startAbort.signal);
    } catch (error) {
      // Closed, or the card already said that the start got stuck (B16).
      if (this.closed || this.phase === 'failed') return;
      this.onApiFailure(error);
    } finally {
      this.abort.signal.removeEventListener('abort', stop);
      if (this.startAbort === startAbort) this.startAbort = null;
    }
  }

  /** The start flow; `resumeAt` skips the resume question (a restart before the first picture keeps the choice). */
  private async begin(
    resumeAt?: number,
    releaseId?: string,
    signal: AbortSignal = this.abort.signal
  ): Promise<void> {
    const startSeconds = resumeAt ?? this.options.startSeconds ?? 0;
    // Nothing played yet: a failed start is retried at the asked position, and "What was tried" says so (S9c E10).
    if (!this.pictured) this.lastGoodPosition = startSeconds;
    if (this.options.local) return this.beginLocal(resumeAt, startSeconds);
    const requested = releaseId ?? this.wantedRelease;
    let created: Playback;
    try {
      created = await startPlayback(
        this.options.client,
        this.startRequest(startSeconds, null, requested, null),
        signal
      );
    } catch (error) {
      if (isAppError(error) && this.mixedUp(requested, error.code, error.params))
        return this.begin(resumeAt, undefined, signal);
      throw error;
    }
    let ready = await this.wait(created, true, signal, requested);
    if (!ready && this.releaseMixUp) {
      this.releaseMixUp = false;
      return this.begin(resumeAt, undefined, signal);
    }
    if (!ready || this.phase === 'failed') return;
    const asked = Date.now();
    const position = resumeAt ?? (await this.askResume(ready, startSeconds));
    if (this.closed) return;
    this.chosenStart = position;
    // A prompt left open long enough for the server to end the idle playback starts anew at the choice (E17).
    if (Date.now() - asked >= RESUME_REVALIDATE_MS && !(await this.alive(ready))) {
      const again = await startPlayback(
        this.options.client,
        this.startRequest(position, null, ready.version?.releaseId ?? releaseId, ready),
        signal
      );
      ready = await this.wait(again, true, signal);
      if (!ready) return;
    }
    await this.attach(ready, position);
    this.beginSession();
  }

  /** A download: the saved file is ready at once; the resume question uses the newer of the local and server position. */
  private async beginLocal(resumeAt: number | undefined, startSeconds: number): Promise<void> {
    const ready = localPlayback(this.options.local!, this.options.workId);
    this.onPlayback(ready);
    const position = resumeAt ?? (await this.askResume(ready, startSeconds));
    if (this.closed) return;
    this.chosenStart = position;
    this.localTarget = position;
    this.localSessionAt = Date.now();
    await this.attach(ready, position);
    this.beginSession();
  }

  /** The one start body: same work and release, the viewer's tracks, the position and the preferences. */
  private startRequest(
    position: number,
    tracks: StepTracks | null,
    releaseId: string | null | undefined,
    base: Playback | null = this.playback,
    languages: Partial<PlaybackPreferences> = {}
  ): StartRequest {
    const request = startRequestOf({
      position,
      tracks,
      releaseId,
      base,
      workId: this.options.workId,
      device: (this.dolbyVision && this.dolbyVisionProfile) || this.options.profile,
      preferences: this.preferences,
      languages,
    });
    const measuredBandwidthKbps = deviceBandwidthKbps(this.options.serverUrl);
    return measuredBandwidthKbps ? { ...request, measuredBandwidthKbps } : request;
  }

  private async alive(playback: Playback): Promise<boolean> {
    try {
      await getPlayback(this.options.client, playback.playbackId ?? '', this.abort.signal);
      return true;
    } catch (error) {
      const status = toAppError(error).status;
      return status !== 404 && status !== 410;
    }
  }

  /** Heartbeats and app state, once per controller. */
  private beginSession(): void {
    this.report('start');
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => this.report('progress'), HEARTBEAT_MS);
    this.appState = AppState.addEventListener('change', (state) => {
      this.appActive = state === 'active';
      // Time in the background never counts against a stall or start budget.
      this.restartClocks();
      this.networkWatch.setBackground(state === 'background');
      if (state === 'active') {
        this.starved();
        void this.progress.flush();
        return void this.revalidate();
      }
      this.report('progress');
      // Leaving the app while playing enters picture-in-picture, which keeps playing.
      if (state === 'background' && !(this.engine?.supportsPictureInPicture && !this.paused))
        this.setPaused(true);
    });
  }

  private onNetwork(online: boolean, kind?: string): void {
    if (kind && kind !== this.networkKind) {
      if (this.networkKind) this.networkChangedAt = Date.now();
      this.networkKind = kind;
    }
    // A local file plays on without the network: no offline hint, no budget changes.
    if (online === !this.offline || this.closed || this.options.local) return;
    this.offline = !online;
    this.offlineSince = online ? 0 : Date.now();
    this.networkWatch.set(this.offline && !this.closed);
    // An outage never counts against a stall or start budget: back online, the clocks start over (no step-down).
    this.restartClocks();
    this.autoRetry.cancel();
    if (online) {
      this.runner.online();
      if (this.phase === 'failed' && this.failure?.category === 'T1')
        this.autoRetry.schedule(
          () => !this.offline && this.phase === 'failed' && this.failure?.category === 'T1',
          () => this.retry(true)
        );
      void this.revalidate();
    }
    this.tickStatus();
    this.changed();
  }

  private restartClocks(): void {
    const now = Date.now();
    // Time away (the background, an outage) proves no start: its 5 s of playback begin again.
    this.startAdvance.reset();
    if (this.stallSince) this.stallSince = now;
    if (this.loadingSince) this.loadingSince = now;
    if (this.reloadAt) this.reloadAt = now;
    if (this.seekTarget !== null) this.seekAt = now;
    // A start state's budget starts over too: an outage while the server starts is not the server stuck (review B4).
    if (this.stateSince) this.stateSince = now;
  }

  /** After a long background or an outage: a playback the server ended starts again at the position (A09, B24). */
  async revalidate(): Promise<void> {
    const id = this.playback?.playbackId;
    if (!id || !this.engine || this.phase !== 'playing' || this.runner.current) return;
    if (this.options.local) return;
    const lost = await lostOnServer(this.options.client, id, this.abort.signal);
    if (lost && !this.closed && this.playback?.playbackId === id)
      this.runner.handle(lost.failure, lost.extra);
  }

  private askResume(ready: Playback, fallback: number): Promise<number> {
    const saved = (ready.resumePositionTicks ?? 0) / TICKS_PER_SECOND;
    const duration = (ready.mediaInfo?.durationTicks ?? 0) / TICKS_PER_SECOND;
    const ask =
      this.options.startSeconds === undefined &&
      saved >= MIN_RESUME_SECONDS &&
      (!duration || saved < duration - MIN_RESUME_SECONDS);
    if (!ask) return Promise.resolve(fallback);
    this.resumeSeconds = saved;
    this.phase = 'resume';
    this.changed();
    return new Promise((resolve) => {
      this.resumeChoice = resolve;
    });
  }

  chooseStart(resume: boolean): void {
    const choose = this.resumeChoice;
    this.resumeChoice = null;
    this.startOver = !!choose && !resume;
    // Choosing where to start is the viewer starting here: it wins over another tab's earlier start (S4q R6).
    if (choose && this.yieldPending) this.setPaused(false);
    if (choose && !resume) this.explicitStart = true;
    choose?.(resume ? this.resumeSeconds : 0);
  }

  /** Polls a start or switch until ready; a failure ends the playback with the server's actions. */
  private async wait(
    created: Playback,
    failPlayback = true,
    signal: AbortSignal = this.abort.signal,
    requested?: string
  ): Promise<Playback | null> {
    const ready = await waitForPlayback(
      this.options.client,
      created,
      (update) => this.onPlayback(update),
      signal
    );
    if (ready.state !== 'failed') return ready;
    if (this.mixedUp(requested, ready.error?.code, ready.error?.params)) {
      this.releaseMixUp = true;
      return null;
    }
    if (!failPlayback) {
      this.lastError = ready.error?.code ?? 'playback_failed';
      this.lastErrorStatus = undefined;
      return null;
    }
    // A step's switch that failed must not leave the phase on "switching" (the viewer's own picks would be refused).
    if (this.phase === 'switching') this.phase = this.engine ? 'playing' : 'starting';
    this.onFailedPlayback(ready);
    return null;
  }

  /** The asked version is another title's (a screen that kept the previous title's id, B19): the title's own pick, silently. */
  private mixedUp(
    requested: string | undefined,
    code: string | null | undefined,
    params: ErrorParams | null | undefined
  ): boolean {
    if (!requested || code !== 'release_not_found' || params?.reason !== 'otherTitle') return false;
    console.warn(
      `[player] release ${requested} belongs to another title than ${this.options.workId}`
    );
    this.wantedRelease = undefined;
    return true;
  }

  /** The server failed the playback: its source is gone, so the ladder can only start anew or give up. */
  private onFailedPlayback(failed: Playback): void {
    const code = failed.error?.code ?? 'playback_failed';
    this.runner.handle(classify({ kind: 'api', code }), {
      params: failed.error?.params ?? undefined,
      serverActions: failed.suggestedActions ?? undefined,
      detached: true,
    });
  }

  private fail(failure: FailedState): void {
    this.runner.cancel();
    // The player never shows the generic "something went wrong": a client exception has its own text.
    this.failure =
      failure.code === 'unknown' ? { ...failure, code: 'player_internal_error' } : failure;
    this.phase = 'failed';
    // A notice of the incident ("switched to another version") would contradict the card (Q2-09).
    this.notice = null;
    // The card cannot show in picture-in-picture: back to the app's window, where it waits (A17).
    if (this.pictureInPicture) this.engine?.stopPictureInPicture?.();
    this.stopStatusTicker();
    this.clearStreamyboxSlow();
    this.clearOffer();
    this.monitor.stop();
    void this.engine?.shutdown?.();
    this.engine?.pause();
    this.changed();
  }

  private giveUp(given: Classified, extra: FailureExtra, tried: Attempt[]): void {
    const failure = this.localClass(given);
    const code = afterRestarts(failure, tried);
    this.fail({
      code,
      params: extra.params,
      status: extra.status,
      category: failure.category,
      actions:
        code === 'download_file_missing'
          ? ['removeDownload']
          : this.localActions(cardActions(failure.category, code, extra.serverActions)),
      tried,
      hint: extra.hint,
      ...(failure.detail ? { detail: failure.detail } : null),
    });
  }

  /** A download offers no other version or quality; VLC only where the file plays natively now. */
  private localActions(actions: string[]): string[] {
    if (!this.options.local) return actions;
    const vlc = this.engine?.kind !== 'vlc' && vlcAvailable();
    return actions.filter(
      (action) => action === 'retry' || (action === 'useVlc' && vlc) || action === 'back'
    );
  }

  /** Any thrown error as a ladder failure; client exceptions get their own code, never "unknown". */
  private failureOf(error: unknown): { failure: Classified; extra: FailureExtra } {
    if (this.phase === 'switching') this.phase = this.engine ? 'playing' : 'starting';
    const { failure, extra } = apiFailure(error);
    return { failure: this.localClass(failure), extra };
  }

  private onApiFailure(error: unknown): void {
    const { failure, extra } = this.failureOf(error);
    this.runner.handle(failure, extra);
  }

  /** "Try now" on a waiting hint. */
  recoverNow(): void {
    if (!this.offline) this.runner.runNow();
  }

  /** The viewer's audio and subtitle right now (server indexes), kept through every recovery step. */
  private viewerTracks(): StepTracks {
    // While the quiet subtitle try runs, the viewer's subtitles are still theirs: every step takes them back (P2-2).
    const subtitle = this.stallSubtitle ? this.stallSubtitle.index : this.currentSubtitle();
    return { audio: this.currentAudio(), subtitle };
  }

  /** One ladder step; false when it changed nothing. */
  private async runStep(
    step: LadderStep,
    recovery: Recovery,
    signal: AbortSignal
  ): Promise<boolean> {
    const context: StepContext = { position: recovery.position, tracks: recovery.tracks, signal };
    if (this.options.local) return this.localStep(step, recovery);
    if (step === 'R') {
      if (!this.playback || !this.engine) return false;
      await this.attach(this.playback, recovery.position, recovery.tracks);
      this.reloadAt = Date.now();
      return true;
    }
    if (step === 'N') {
      // After a failed other-version start, its release is the one to start (review B5).
      await this.newStart(context, recovery.releaseId);
      return true;
    }
    if (step === 'Q') {
      const maxHeight = this.lowerHeight();
      if (maxHeight === null || !this.playback?.playbackId) return false;
      await this.serverSwitch({ preferences: { ...this.preferences, maxHeight } }, context);
      return true;
    }
    if (step === 'S') return this.stepDown(recovery.failure.code, context);
    if (step === 'A') return this.audioFallback(context);
    if (step === 'V') return this.otherVersion(context);
    return false;
  }

  /** A download: reload (R) or start the file again (N); a native engine that cannot play it tries VLC once (S, V). */
  private async localStep(step: LadderStep, recovery: Recovery): Promise<boolean> {
    if (step === 'R' || step === 'N') {
      const playback = this.playback ?? localPlayback(this.options.local!, this.options.workId);
      // Never back below where the viewer asked to be (a reload before the start seek landed reads 0).
      const position = Math.max(recovery.position, this.localTarget);
      await this.attach(playback, position, recovery.tracks);
      if (step === 'R') this.reloadAt = Date.now();
      return true;
    }
    const vlc = !this.localVlc && this.engine?.kind !== 'vlc' && vlcAvailable();
    if ((step === 'S' || step === 'V') && vlc && this.playback) {
      this.localVlc = true;
      if (__DEV__) console.warn('[player] download plays in VLC after', recovery.failure);
      const position = Math.max(recovery.position, this.localTarget);
      await this.attach(this.localPlaybackFor('vlc'), position, recovery.tracks);
      return true;
    }
    return false;
  }

  /** A file on disk knows no network or server: such a failure is the engine's own. */
  private localClass(failure: Classified): Classified {
    if (!this.options.local || LOCAL_CATEGORIES.has(failure.category)) return failure;
    if (failure.code === 'download_file_missing') return failure;
    return {
      category: 'T7',
      code: this.engine?.kind === 'vlc' ? 'vlc_error' : 'engine_error',
      detail: [failure.code, failure.detail].filter(Boolean).join(': '),
    };
  }

  /** A download's failure: a missing file ends on its card at once, anything else takes the ladder's local steps. */
  private localFailure(failure: Classified, extra: FailureExtra = {}): void {
    const local = this.localClass(failure);
    const verify = this.options.local?.verify;
    if (!verify) return this.runner.handle(local, extra);
    void verify().then(
      (present) => {
        if (this.closed || this.phase === 'failed') return;
        if (present) return this.runner.handle(local, extra);
        this.giveUp({ category: 'T2', code: 'download_file_missing' }, extra, this.runner.attempts);
      },
      () => this.runner.handle(local, extra)
    );
  }

  /** The download's playback as `engine` plays it (its own subtitle list), same playback id. */
  private localPlaybackFor(engine: 'native' | 'vlc'): Playback {
    const rebuilt = localPlayback(this.options.local!, this.options.workId, Date.now(), engine);
    const next = { ...rebuilt, playbackId: this.playback?.playbackId ?? rebuilt.playbackId };
    this.onPlayback(next);
    return next;
  }

  /** The local file plays in VLC after the native engine failed it. */
  private localVlc = false;

  /** Ladder step A: the server converts the audio to AAC stereo for the rest of the playback (B13). */
  private async audioFallback(context: StepContext): Promise<boolean> {
    if (!this.playback?.playbackId) return false;
    // Already converted and still no sound: another audio track of this version (S9c D36).
    if (this.playback.audioFallback) {
      const other = otherAudioTrack(this.playback, this.currentAudio());
      if (!other) return false;
      const ok = await this.serverSwitch({ audioStreamIndex: other.index }, context);
      if (ok) this.showNotice('otherAudioTrack', { language: other.language ?? '' });
      return true;
    }
    const ok = await this.serverSwitch({ audioFallback: true }, context);
    if (ok) this.showNotice('audioFallback');
    return true;
  }

  /** The server lost the playback (idle expiry, restart, B13 `playbackAlive`): a silent new start at the position. */
  private onProgressAnswer({
    report,
    playbackAlive,
    deliveryIssues,
    sentAt,
  }: ProgressAnswer): void {
    // A local playback id is unknown to the server: its answers say nothing about this file.
    if (this.options.local) return;
    const id = this.playback?.playbackId ?? null;
    if (this.delivery.answered(sentAt ?? Date.now(), report.playbackId, id, deliveryIssues ?? []))
      this.onDeliveryIssues();
    if (playbackAlive !== false || report.event === 'stop' || this.closed) return;
    const playback = this.playback;
    if (!playback?.playbackId || report.playbackId !== playback.playbackId) return;
    if (!this.engine || this.phase !== 'playing' || this.runner.current) return;
    this.runner.handle({ category: 'T2', code: 'playback_not_found' }, { quiet: true });
  }

  /**
   * A direct play whose stream link the server refused (its capability ended, the Core reuses one for up to 24 h): a new
   * start in the background while the buffer plays, then the engine reads on from the fresh link (ExoPlayer in place,
   * others reload at the position). True = it took over; `fail` runs the normal recovery when the renewal fails.
   */
  private renewStream(
    reload: boolean,
    fail: (failure: Classified) => void,
    status?: number
  ): boolean {
    const playback = this.playback;
    if (this.closed || this.phase !== 'playing' || this.runner.current || !this.engine)
      return false;
    // A download's file has no stream link: its failures take the local paths.
    if (this.options.local) return false;
    if (playback?.method !== 'direct' || !playback.url || !playback.playbackId) return false;
    if (this.streamRenewal) {
      this.streamRenewal.reload ||= reload;
      return true;
    }
    // Late retries of the replaced link are expected; a refused fresh link that stopped the engine is a real failure.
    if (Date.now() - this.streamRenewedAt < STREAM_RENEWED_MS) return !reload;
    const renewal = { reload };
    this.streamRenewal = renewal;
    const failure: Classified = {
      category: 'T2',
      code: 'unknown_stream',
      ...(status ? { status } : {}),
    };
    void this.renewedPlayback(playback, renewal).then((ok) => {
      this.streamRenewal = null;
      if (!ok && !this.closed && this.playback === playback && !this.runner.current) fail(failure);
    });
    return true;
  }

  private async renewedPlayback(
    previous: Playback,
    renewal: { reload: boolean }
  ): Promise<boolean> {
    const position = this.resumePosition;
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), STREAM_REFRESH_MS);
    const cancel = () => budget.abort();
    this.abort.signal.addEventListener('abort', cancel);
    let fresh: Playback | null = null;
    try {
      const request = this.startRequest(
        position,
        this.viewerTracks(),
        previous.version?.releaseId ?? this.wantedRelease,
        previous
      );
      fresh = await waitForPlayback(
        this.options.client,
        await startPlayback(this.options.client, request, budget.signal),
        () => undefined,
        budget.signal
      );
      if (this.closed || this.playback !== previous) return true;
      const same =
        fresh.state === 'ready' &&
        fresh.method === 'direct' &&
        !!fresh.url &&
        fresh.version?.releaseId === previous.version?.releaseId;
      if (!same) return false;
      const from = mediaUrl(this.options.serverUrl, previous.url ?? '');
      const to = mediaUrl(this.options.serverUrl, fresh.url ?? '');
      const inPlace = !renewal.reload && (from === to || !!this.engine?.rewriteSource?.(from, to));
      if (inPlace) {
        this.playback = fresh;
        this.changed();
      } else await this.attach(fresh, this.resumePosition, this.viewerTracks());
      fresh = null;
      if (previous.playbackId)
        void stopPlayback(this.options.client, previous.playbackId).catch(() => undefined);
      this.report('start');
      this.streamRenewedAt = Date.now();
      console.info(
        `[player] stream link renewed at ${position.toFixed(1)} s (${inPlace ? 'in place' : 'reload'})`
      );
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      this.abort.signal.removeEventListener('abort', cancel);
      if (fresh?.playbackId)
        void stopPlayback(this.options.client, fresh.playbackId).catch(() => undefined);
    }
  }

  /** The account's session ended elsewhere (refresh refused): the same card as a refused heartbeat (S9b A05). */
  endSession(error: { code: string; params?: AppError['params'] }): void {
    this.onSignedOut({ code: error.code, params: error.params ?? {}, status: 401 });
  }

  /** An error thrown outside React while this playback runs (crash-guard): the player's own card, never a crashed app. */
  internalFailure(error: Error): void {
    if (this.closed || this.phase === 'failed') return;
    if (__DEV__) console.warn('[player] uncaught error during playback', error);
    this.runner.handle({
      category: 'T11',
      code: 'player_internal_error',
      detail: `${error.name}: ${error.message}`.slice(0, 300),
    });
  }

  /** A heartbeat refused for good (session ended, password change): pause where it is and say so (A03, A05, A07). */
  private onSignedOut(error: Pick<AppError, 'code' | 'params' | 'status'>): void {
    // A download keeps playing; its reports wait in the queue for the next sign-in.
    if (this.closed || this.phase === 'failed' || this.options.local) return;
    const failure = classify({ kind: 'api', code: error.code, status: error.status || undefined });
    if (failure.category !== 'T3') return;
    // The refused report stays queued for this account (24 h) and is sent once it signs in again.
    this.paused = true;
    this.engine?.pause();
    this.giveUp(failure, { params: error.params, status: error.status }, this.runner.attempts);
  }

  /** Subtitles failed to load or parse (C22, C23): off with a notice, one retry later; never a reason to stop. */
  private onSubtitleError(code: string, shown?: number): void {
    if (this.closed || this.phase !== 'playing') return;
    // A timeout while the video itself is starved is the same stall, never the subtitles' fault (S9c D19).
    if (code === 'subtitle_timeout' && this.stallSince && shown === undefined) return;
    const failed = this.subtitleRetry.fail(shown);
    if (!failed) return;
    // The server's pick must not be re-applied over the failed track right after a load.
    this.serverTracksOff?.();
    this.engine?.setSubtitleTrack(null);
    // AVPlayer waits for the subtitle segment: without it the stall gets a fresh budget, once (S9b2 C22, S9c D20).
    this.freshStallBudget();
    this.showNotice('subtitleFailed', {
      index: `${failed.index}`,
      code,
      retry: failed.retryLater ? 'later' : '',
    });
  }

  /** AVPlayer may wait for a subtitle segment: off quietly as the first try, the stall gets a fresh budget (S4n). */
  private subtitlesOffInStall(): void {
    const id = this.engine?.getSnapshot().tracks.subtitles.find((track) => track.selected)?.id;
    if (id == null) return;
    // An engine subtitle the server does not list has no index: it goes off and comes back all the same (P3-2).
    this.stallSubtitle = { index: this.currentSubtitle(), id };
    this.serverTracksOff?.();
    this.engine?.setSubtitleTrack(null);
    this.freshStallBudget();
  }

  /** The subtitles were taken out of a stall: its budget starts over once, never per subtitle failure (S9c D20). */
  private freshStallBudget(): void {
    if (!this.stallSince || this.stallRenewed) return;
    this.stallRenewed = true;
    this.stallCarried = true;
    this.stallSince = Date.now();
  }

  /** The stall went on without them: it is the video's, the viewer's subtitles come back with the ladder (S9c D19). */
  private subtitlesBackInStall(): void {
    const off = this.stallSubtitle;
    this.stallSubtitle = null;
    if (off) this.engine?.setSubtitleTrack(off.id);
  }

  /** Every stall end that is not the picture coming back: the quietly removed subtitles return first (P2-2). */
  private leaveStall(): void {
    this.subtitlesBackInStall();
    this.stallSince = 0;
  }

  /** A seek inside a stall: the jump is no progress; a seek stall at the new place, the quiet subtitle try undone (review 9 P2-2). */
  private stallSeeked(target: number): void {
    this.subtitlesBackInStall();
    this.stallSince = this.seekAt;
    this.stallAfterSeek = true;
    this.stallCounts = false;
    this.stallResumed = false;
    this.stallPosition = target;
  }

  /** What the player sees now, for the AVPlayer subtitle and lost-request rules (recovery/lost-request). */
  private signals(): PlayerSignals {
    return signalsOf(this.engine, this.paused);
  }

  /** A selected subtitle the server cannot deliver to this device is said at once, with VLC when it could (C24). */
  private noteUndeliverable(playback: Playback): void {
    const track = playback.mediaInfo?.subtitleTracks?.find(
      (item) => item.selected && item.deliveredAs === 'none'
    );
    if (!track || this.undeliverableNoted.has(track.index)) return;
    this.undeliverableNoted.add(track.index);
    const vlc =
      playback.engine !== 'vlc' &&
      (this.options.profile.engines ?? []).some((engine) => engine.engine === 'vlc');
    this.showNotice('subtitleNotDeliverable', { index: `${track.index}`, vlc: vlc ? 'vlc' : '' });
  }

  /** Ladder step V: the best other version this device plays, at the same position. */
  private async otherVersion(context: StepContext): Promise<boolean> {
    if (this.wantedRelease) this.triedReleases.add(this.wantedRelease);
    // Track indexes belong to a release: the new one picks by the viewer's languages (S9b2 D36).
    const wanted = viewerLanguages(this.playback, this.currentAudio(), this.currentSubtitle());
    const releaseId = await nextVersion(
      this.options.client,
      this.playback?.workId ?? this.options.workId,
      this.options.profile,
      this.triedReleases,
      context.signal,
      rankingLanguage(wanted.audio)
    );
    if (!releaseId || this.closed) return false;
    this.triedReleases.add(releaseId);
    this.runner.choose(releaseId);
    await this.newStart({ ...context, tracks: null }, releaseId, wanted.preferences);
    if (this.playback?.version?.releaseId === releaseId)
      this.showNotice('otherVersion', missingLanguages(wanted, this.playback));
    return true;
  }

  /** A new playback at the position with the same release, tracks and preferences (ladder step N, V). */
  private async newStart(
    context: StepContext,
    releaseId?: string,
    languages?: Partial<PlaybackPreferences>
  ): Promise<void> {
    const { position, tracks, signal } = context;
    if (!this.engine) {
      this.states = [];
      this.phase = 'starting';
      this.changed();
      return this.begin(this.chosenStart ?? undefined, releaseId, signal);
    }
    const previous = this.playback;
    if (previous?.playbackId)
      await stopPlayback(this.options.client, previous.playbackId).catch(() => undefined);
    const created = await startPlayback(
      this.options.client,
      this.startRequest(
        position,
        tracks,
        releaseId ?? previous?.version?.releaseId ?? this.wantedRelease,
        previous,
        languages
      ),
      signal
    );
    // The old picture stays while the new playback prepares (no stepper); each new server state extends the step's budget.
    let state = created.state;
    const progress = (update: Playback) => {
      if (update.state === state) return;
      state = update.state;
      this.runner.progress();
    };
    let ready = await waitForPlayback(this.options.client, created, progress, signal);
    if (this.closed || signal.aborted) return;
    if (ready.state === 'failed') return this.onFailedPlayback(ready);
    // The audio conversion is part of the viewing, not of one server playback: the new one converts too.
    if (previous?.audioFallback && !ready.audioFallback && ready.playbackId) {
      const converted = await switchPlayback(
        this.options.client,
        ready.playbackId,
        { audioFallback: true, positionTicks: Math.round(position * TICKS_PER_SECOND) },
        signal
      );
      this.runner.progress();
      ready = await waitForPlayback(this.options.client, converted, progress, signal);
      if (this.closed || signal.aborted) return;
      if (ready.state === 'failed') return this.onFailedPlayback(ready);
    }
    await this.attach(ready, position);
    this.report('start');
  }

  /** Retry from the card: a new start at the last good position without the resume question (E09); `auto` keeps the incident's budget. */
  retry(auto = false): boolean {
    if (this.closed || this.phase !== 'failed') return false;
    if (!auto) this.runner.reset();
    this.failure = null;
    this.phase = this.engine ? 'playing' : 'starting';
    this.runner.start('N', { category: 'T11', code: 'retry' }, this.lastGoodPosition);
    this.tickStatus();
    this.changed();
    return true;
  }

  /** One quality step below what plays now, or null at the bottom (ladder step Q). */
  private lowerHeight(): number | null {
    const info = this.playback?.mediaInfo?.video;
    const height = frameHeight(this.engine?.getSnapshot().tracks.video);
    return lowerHeightOf(height ?? info?.deliveredHeight ?? info?.height ?? 0, this.preferences);
  }

  private onPlayback(update: Playback): void {
    this.playback = update;
    if (update.state && this.states.at(-1) !== update.state) {
      if (this.phase === 'switching') this.switchBudget?.extend();
      this.states = [...this.states, update.state];
      this.stateSince = Date.now();
      this.tickStatus();
    }
    this.changed();
  }

  private engineFor(playback: Playback): EngineKind {
    if (this.options.local) {
      // The record's engine; only the viewer's own pick in this playback or the one fallback changes it.
      const picked = this.localEngine;
      const vlc =
        picked === 'vlc' || (picked !== 'native' && (this.localVlc || playback.engine === 'vlc'));
      return vlc && vlcAvailable() ? 'vlc' : this.options.nativeEngine;
    }
    if (playback.engine === 'vlc') return 'vlc';
    // Only a start with the Dolby Vision profile gets a Profile 5/7 file direct: it never reaches the built-in engine.
    if (this.dolbyVision && isDolbyVisionDirect(playback)) return 'streamybox';
    return this.options.nativeEngine;
  }

  /** Frame drops below the ladder threshold that last: the built-in player is offered. */
  private watchStreamyboxSlow(): void {
    const slow =
      this.monitor.finding?.verdict === 'slideshow' &&
      this.dolbyVision &&
      this.engine?.kind === 'streamybox';
    if (!slow) return this.clearStreamyboxSlow();
    this.streamyboxSlow ??= setTimeout(() => {
      this.streamyboxSlow = null;
      if (this.monitor.finding?.verdict === 'slideshow') this.offerBuiltInPlayer();
    }, STREAMYBOX_SLOW_MS);
  }

  /** Stutter in the Streamybox Player: the viewer decides (owner decision 2026-11-06), once per playback. */
  private offerBuiltInPlayer(): void {
    if (this.builtInOffered || this.closed || this.runner.current) return;
    if (!this.dolbyVision || this.engine?.kind !== 'streamybox') return;
    this.builtInOffered = true;
    this.showOffer('builtInPlayer');
  }

  private showOffer(kind: OfferKind): void {
    this.clearOffer();
    this.offerId += 1;
    this.offer = { kind, id: this.offerId };
    this.offerTimer = setTimeout(() => this.declineOffer(), OFFER_MS);
    this.changed();
  }

  private clearOffer(): void {
    if (this.offerTimer) clearTimeout(this.offerTimer);
    this.offerTimer = null;
    this.offer = null;
  }

  /** "Continue": this playback moves to the built-in player at its position; "Always" keeps that for this device. */
  acceptOffer(): void {
    const kind = this.offer?.kind;
    this.clearOffer();
    if (kind === 'rememberBuiltInPlayer') {
      rememberBuiltInPlayer();
      return this.changed();
    }
    if (kind !== 'builtInPlayer' || this.closed || !this.dolbyVision) return this.changed();
    if (this.engine?.kind !== 'streamybox') return this.changed();
    this.leaveDolbyVision(
      { category: 'T5', code: 'playback_slideshow' },
      this.resumePosition,
      true
    );
    if (dolbyVisionPlayerChoice(storedCapabilityOverrides()) !== 'off')
      this.showOffer('rememberBuiltInPlayer');
  }

  /** "No", Back, or the offer timed out: nothing changes. */
  declineOffer(): void {
    if (!this.offer) return;
    this.clearOffer();
    this.changed();
  }

  private clearStreamyboxSlow(): void {
    if (this.streamyboxSlow) clearTimeout(this.streamyboxSlow);
    this.streamyboxSlow = null;
  }

  /** The Streamybox Player failed (or the viewer chose): a new start at the position with the normal profile on the built-in engine. */
  private leaveDolbyVision(
    failure: Classified,
    position = this.resumePosition,
    chosen = false
  ): void {
    this.dolbyVision = false;
    this.clearStreamyboxSlow();
    if (__DEV__ && !chosen)
      console.warn('[player] Streamybox Player failed, playing here', failure);
    this.phase = this.engine ? 'playing' : 'starting';
    this.runner.start('N', failure, position);
    if (!chosen) this.showNotice('dolbyVisionFallback');
  }

  /** Loads `playback` at `position`; `tracks` (a reload) puts the viewer's audio/subtitle back over the server's pick. */
  private async attach(
    playback: Playback,
    position: number,
    tracks: StepTracks | null = null
  ): Promise<void> {
    // The old picture stays under the switching card, unless it is the broken picture being replaced (review R5).
    const failed = this.runner.current?.failure.code ?? '';
    const keepLastFrame = this.phase === 'switching' && !BROKEN_PICTURE.has(failed);
    // A step's new source: its start alone is no picture yet (libVLC's clock may run over black, V2).
    this.confirmFrames = !!this.runner.current?.running;
    this.confirmingSince = 0;
    const kind = this.engineFor(playback);
    let engine = this.engine;
    if (!engine || engine.kind !== kind) {
      this.engineOff?.();
      this.system.engineGone();
      const old = engine;
      await old?.shutdown?.();
      if (old) setTimeout(() => old.release(), 500);
      engine = createEngine(kind);
      this.engine = engine;
      this.engineOff = engine.subscribe((event) =>
        this.batched(() => {
          if (event.type === 'error' && this.pendingAudio?.engineId)
            this.settleAudio(false, event.reason);
          else if (event.type === 'error') this.onEngineError(event.reason, event.status);
          else if (event.type === 'subtitleError') this.onSubtitleError(event.code);
          else if (event.type === 'loadRetry') {
            const at = Date.now();
            // A run of status-less retries (AVPlayer -1005) starts a break; own answers after it prove the server (S6t).
            this.delivery.retriedAfter(this.loadRetry, at, event.status, !!event.audio);
            this.loadRetry = { status: event.status ?? 0, audio: !!event.audio, at };
            // An outage breaks every request: no sign about the sound (P2-3).
            if ((event.audio || event.brokeOff) && !this.offline) this.audioSignAt = at;
            // The server gave up waiting for this segment (504, its 25 s budget): act at once (S9c D19).
            if (event.status === 504 && this.stallSince && !this.runner.current) {
              this.leaveStall();
              this.mediaFailure(
                stallFailure(this.loadRetry, at, this.stallAfterSeek, this.engine?.kind ?? 'web')
              );
            }
            // A refused direct-play link while the buffer plays: a fresh link in the background (2026-11-06).
            const renewing =
              !event.audio &&
              STREAM_REFUSED.has(event.status ?? 0) &&
              this.renewStream(false, (failure) => this.mediaFailure(failure), event.status);
            // 404/410 on a media request: lost playback or (AVPlayer, no URI) a subtitle segment — the server decides (S4p).
            if (!renewing && !event.audio && lostPlayback(event.status) && !this.runner.current)
              void this.lostWatch.lostRequest();
            this.changed();
          } else if (event.type === 'audioError') {
            if (this.pendingAudio?.engineId) this.settleAudio(false, event.code);
          } else if (event.type === 'ended') this.onEnded();
          // JS timers stop while the activity is paused (picture-in-picture); time events keep coming.
          else if (event.type === 'time') {
            // Only the engine's own clock counts (a landing, a good position, a running clock); the rest only shows.
            if (event.observed === false) return this.changed();
            this.lastTimeAt = Date.now();
            if (event.buffered !== undefined && event.buffered > this.loadProgress.buffered + 0.25)
              this.loadProgress = { buffered: event.buffered, at: Date.now() };
            const lastGood = this.lastGoodPosition;
            // A start lands within ±3 s of its target (as the start checks), or by playing on past it at normal speed.
            if (
              this.startFloor !== null &&
              (Math.abs(event.position - this.startFloor) <= START_TOLERANCE ||
                this.playsOnPast(this.startFloor, event.position))
            )
              this.startFloor = null;
            if (
              STEADY_STATES.has(this.engine?.getSnapshot().state ?? 'idle') &&
              this.startFloor === null
            )
              this.lastGoodPosition = event.position;
            // A download's reading before its start or seek landed is no good position; its start report waits for it.
            if (!this.localLanded(event.position)) this.lastGoodPosition = lastGood;
            else if (this.startDeferred) {
              this.startDeferred = false;
              void this.report('start', event.position);
            }
            this.autoplayResumed(event.position);
            this.audioPlaying(event.position);
            if (!this.pictured && this.clockRuns(event.position)) this.onPicture(true);
            this.keepLivePosition(event.position, event.duration);
            this.onClock(event.position);
            if (this.pictureInPicture && Date.now() - this.reportedAt >= HEARTBEAT_MS)
              this.report('progress');
          } else if (event.type === 'buffering') {
            if (event.buffering) this.startStall();
            else this.stallMayEnd();
          } else if (event.type === 'autoplay') {
            this.autoplay = event.result;
            if (event.result === 'muted') this.muted = true;
            if (event.result === 'blocked') {
              this.paused = true;
              this.blockedAt = this.engine?.getSnapshot().position ?? 0;
            }
            this.changed();
          } else if (event.type === 'pip') {
            this.pictureInPicture = event.active;
            this.changed();
          } else if (event.type === 'reload') {
            // The engine reopens its own source: a fresh load with its start budget, not a stall (VLC, D23).
            this.startAdvance.reset();
            this.pictured = false;
            this.engineReady = false;
            this.loadingSince = Date.now();
            this.clearStall(false);
            this.monitor.newSource();
            this.changed();
          } else if (event.type === 'external') this.system.onExternal(event.active, event.device);
          else if (event.type === 'userPlayback')
            this.system.onUserPlayback(event.paused, event.cause);
          else if (event.type === 'stalledPause') this.onStalledPause();
          else if (
            event.type === 'state' ||
            event.type === 'tracks' ||
            event.type === 'firstFrame'
          ) {
            if (event.type === 'firstFrame') this.onPicture();
            if (event.type === 'state') this.onEngineState(event.state);
            if (event.type === 'tracks') {
              this.audioConfirmed(event.tracks.audio);
              this.holdSubtitle(event.tracks.subtitles);
            }
            if (event.type !== 'state') this.changed();
          }
        })
      );
    }
    // Another way to play or another release: the old file's early end and damaged place are not this source's (S6x).
    const source = `${playback.method}|${playback.version?.releaseId ?? ''}`;
    if (source !== this.attachedSource) {
      this.earlyEndAt = null;
      this.damagedAt = null;
    }
    this.attachedSource = source;
    this.playback = playback;
    this.repairHold.seen(playback.repair);
    this.noteUndeliverable(playback);
    // Every release that played counts as tried for the "other version" step.
    if (playback.version?.releaseId) this.triedReleases.add(playback.version.releaseId);
    noteAudioTracks(playback.version?.releaseId, playback.mediaInfo?.audioTracks?.length ?? 2);
    this.endSwitch();
    this.switchedFrom = null;
    this.phase = 'playing';
    if (this.yieldPending) {
      this.yieldPending = false;
      this.system.pausedFor('otherTab');
      this.showNotice('otherTab');
    }
    this.ended = false;
    this.lastGoodPosition = position;
    this.startFloor = position > 0 || this.startOver ? position : null;
    this.pictured = false;
    // A fresh load starts at 0 by itself; any other start position has to land first.
    if (this.options.local && position > 0) this.awaitLocalLanding(position, true);
    else this.localLanding = null;
    this.engineReady = false;
    this.loadingSince = Date.now();
    this.troubleAt = Date.now();
    this.stalls.clear();
    this.stallSubtitle = null;
    this.reloadAt = 0;
    this.loadProgress = { buffered: position, at: 0 };
    this.loadPosition = position;
    this.lastClock = null;
    this.clockMovedAt = Date.now();
    this.liveSeekTried = false;
    this.stallSince = 0;
    this.seekTarget = null;
    this.monitor.newSource();
    this.startAdvance.reset();
    this.settle();
    this.runner.attached();
    this.monitor.start();
    this.tickStatus();
    this.applyServerTracks(engine, playback, tracks);
    try {
      engine.load({
        uri: mediaUrl(this.options.serverUrl, playback.url ?? ''),
        kind: playback.method === 'direct' ? 'progressive' : 'hls',
        startPosition: position || undefined,
        keepLastFrame,
        subtitle: embeddedSubtitle(playback, tracks),
        frameRate: playback.mediaInfo?.video?.fps ?? undefined,
      });
    } catch (error) {
      // An engine that cannot take the source must not play the old one on (S9a E09): it stops, the card follows.
      engine.pause();
      void engine.shutdown?.();
      if (engine.kind !== 'streamybox') throw error;
      const reason = error instanceof Error ? error.message : String(error);
      return this.leaveDolbyVision({ category: 'T11', code: 'player_load_failed', detail: reason });
    }
    if (this.paused) engine.pause();
    else engine.play();
    this.changed();
  }

  private applyServerTracks(
    engine: PlayerEngine,
    playback: Playback,
    viewer: StepTracks | null = null
  ): void {
    this.keptSubtitle = null;
    this.serverTracksOff?.();
    const done = followServerTracks(engine, playback, viewer, {
      localTrackId: (kind, index, tracks) => this.localTrackId(kind, index, tracks),
      current: () => this.playback === playback,
      ended: () => {
        if (this.serverTracksOff === done) this.serverTracksOff = null;
      },
    });
    this.serverTracksOff = done;
  }

  private report(
    event: 'start' | 'progress' | 'stop',
    position = this.resumePosition
  ): Promise<void> {
    if (this.options.local && !this.localReportable(position)) {
      if (event === 'start') this.startDeferred = true;
      return Promise.resolve();
    }
    const report = reportOf(event, this.playback, position, this.duration);
    // Before the start landed nothing moves the resume point: no heartbeats, start and stop keep the chosen one.
    if (!report || (event === 'progress' && this.startFloor !== null)) return Promise.resolve();
    this.reportedAt = Date.now();
    this.options.onPosition?.(position, this.duration, this.explicitStart);
    const local = this.options.local;
    return local
      ? this.progress.report(report, { queueOnly: local.offline() })
      : this.progress.report(report);
  }

  private awaitLocalLanding(target: number, start = false): void {
    this.localSeeks += 1;
    this.localLanding = { target, seek: this.localSeeks, start };
  }

  /** True once a download's pending start or seek landed within ±3 s of its target (always for a stream). */
  private localLanded(position: number): boolean {
    const landing = this.localLanding;
    if (!landing) return true;
    if (landing.seek !== this.localSeeks) return false;
    // Its start lands as a stream's (the start floor), also past the target by playing on; a seek within ±3 s.
    if (
      landing.start
        ? this.startFloor !== null
        : Math.abs(position - landing.target) > START_TOLERANCE
    )
      return false;
    this.localLanding = null;
    return true;
  }

  /** A download's position counts once its start target or seek landed, in the first 10 s never below the stored one. */
  private localReportable(position: number): boolean {
    // Not landed yet: nothing is reported or saved, the last valid or chosen position stays.
    if (this.localLanding) return false;
    if (this.explicitStart) return true;
    if (this.startFloor !== null) return false;
    const young = Date.now() - this.localSessionAt < LOCAL_SETTLE_MS;
    return !(young && position < this.options.local!.resumeSeconds);
  }

  private onEnded(): void {
    const { position, duration } = this.engine?.getSnapshot() ?? { position: 0, duration: 0 };
    if (this.ended || this.phase !== 'playing') return;
    const firstEnd = this.recentEarlyEnd();
    const end = engineEnd({
      position,
      duration: this.duration,
      engineDuration: duration,
      loadPosition: this.loadPosition,
      blank:
        !this.pictured && !!this.loadingSince && Date.now() - this.loadingSince >= EMPTY_END_MS,
      pictured: this.pictured,
      ready: this.engineReady || this.pictured || duration > 0,
      startFloor: this.startFloor ?? 0,
      firstEnd,
    });
    if (end?.kind === 'empty')
      this.runner.handle({ category: 'T8', code: 'empty_media' }, { position: 0 });
    else if (end?.kind === 'end') this.finish();
    else if (end) {
      const early = () => void this.earlyEnd(end.endAt, end.firstEnd);
      // mpv plays its cache out after a refused reconnect and then reports an end: a fresh link first (box 13:52).
      if (this.engine?.kind === 'streamybox' && this.renewStream(true, early)) return;
      early();
    }
  }

  /** Where the last early end of this incident was (forgotten after INCIDENT_RESET_MS). */
  private recentEarlyEnd(): number | undefined {
    if (this.earlyEndAt && Date.now() - this.earlyEndAt.at > INCIDENT_RESET_MS)
      this.earlyEndAt = null;
    return this.earlyEndAt?.position;
  }

  /** A stall at the end of the engine's finite length, short of the server's: the playlist stops there (S9c C12, hls.js). */
  private playlistEnd(): number | null {
    const snapshot = this.engine?.getSnapshot();
    const server = (this.playback?.mediaInfo?.durationTicks ?? 0) / TICKS_PER_SECOND;
    const known = snapshot?.duration ?? 0;
    if (!snapshot || !server || !Number.isFinite(known) || known <= 0) return null;
    if (known >= server - END_MARGIN_SECONDS) return null;
    return snapshot.position >= known - END_MARGIN_SECONDS ? snapshot.position : null;
  }

  /** An end before the duration: offline or cut elsewhere is transport, a gone playback restarts, else the file is short. */
  private async earlyEnd(endAt: number, firstEnd?: number, playlist = false): Promise<void> {
    const transport = transportEnd(this.offline, endAt, firstEnd);
    if (transport) return this.runner.handle(transport, { position: endAt });
    // A complete, verified file ends where it ends.
    if (this.options.local) return this.finish();
    const confirmed = await serverLength(this.options.client, this.playback, this.abort.signal);
    if (this.closed) return;
    if ('lost' in confirmed) return this.runner.handle(confirmed.lost, { position: endAt });
    if (this.ended) return;
    const length = confirmed.length || this.duration;
    const short = shortFile(endAt, length);
    if (!short) return this.finish();
    this.earlyEndAt = { position: endAt, at: Date.now(), playlist };
    // A stall there after the reload is damaged data in a file (S9c seg_corrupt); a short playlist just ends there again.
    if (!playlist) this.damagedAt = { position: endAt, at: Date.now() };
    this.runner.handle(short.failure, short.extra);
  }

  /** The last seconds of the title: a stall, a frozen clock or a picture/sound verdict there ends it (review B3). */
  private nearEnd(): boolean {
    const duration = this.duration;
    return this.pictured && duration > 0 && this.resumePosition >= duration - END_MARGIN_SECONDS;
  }

  private finish(): void {
    this.ended = true;
    this.clearStall(false);
    this.report('progress', this.duration);
    this.changed();
  }

  private onEngineError(reason: string, status?: number): void {
    const engine = this.engine;
    if (!engine || this.closed || this.runner.replacing) return;
    if (this.phase === 'failed' || this.phase === 'switching') return;
    // A missing last segment or a short tail of the title: the end is reached, not a failure (C13, S9b C12).
    if (this.nearEnd()) return this.finish();
    const failure = classify({ kind: 'engine', engine: engine.kind, reason, status });
    // mpv plays its cache out and reports an early end; the reload of the same link is then refused: renew (box 13:34).
    const refused = STREAM_REFUSED.has(status ?? 0);
    if (refused && this.runner.current?.failure.code === 'end_of_stream') this.runner.cancel();
    if (refused && this.renewStream(true, () => this.mediaFailure(failure), status)) return;
    this.mediaFailure(failure);
  }

  /** A start the engine overshot (a keyframe past the target): 5 s of normal-speed playback at or past it land it there. */
  private playsOnPast(target: number, position: number): boolean {
    const engine = this.engine;
    const counts =
      this.phase === 'playing' &&
      !this.paused &&
      !this.stallSince &&
      engine?.getSnapshot().state === 'playing' &&
      (engine.startSettled?.() ?? true);
    if (!counts) {
      this.startAdvance.reset();
      return false;
    }
    if (!this.startAdvance.playing(target, position, Date.now())) return false;
    if (position < target - START_TOLERANCE) return false;
    this.startAdvance.reset();
    console.info(
      `[player] start gate opened by playback at ${position.toFixed(1)} s, target ${target.toFixed(1)} s`
    );
    return true;
  }

  /** An engine that plays a live window below the load position (Safari without ENDLIST): back to the position, once. */
  private keepLivePosition(position: number, duration: number): void {
    const floor = this.startFloor;
    if (floor === null || !this.pictured || this.liveSeekTried || Number.isFinite(duration)) return;
    if (position >= floor - 3) return;
    this.liveSeekTried = true;
    this.startAdvance.reset();
    this.engine?.seek(floor);
  }

  /** Two clock readings a little apart in forward order: frames are playing (hls.js reports 0:00 before its start seek). */
  private clockRuns(position: number): boolean {
    const previous = this.lastClock;
    this.lastClock = position;
    return previous !== null && position > previous && position - previous <= 3;
  }

  private onPicture(fromClock = false): void {
    if (this.pictured) return;
    this.pictured = true;
    this.picturedAt = Date.now();
    // A step's source: its spinner ran until this frame, a stall right now continues it (not a normal start's).
    if (this.confirmFrames) this.waitEndedAt = Date.now();
    // Only a start read from the clock (libVLC's "first frame", a time event) can be black; a frame counter confirms it.
    const inferred = fromClock || this.engine?.kind === 'vlc';
    if (this.confirmFrames && inferred && this.engine?.readHealth)
      this.confirmingSince = Date.now();
    this.confirmFrames = false;
    this.frameBase = undefined;
    this.reloadAt = 0;
    this.troubleAt = Date.now();
    this.loadingSince = 0;
    this.runner.recovered();
    if (this.options.startNotice && !this.startNoticeShown) {
      this.startNoticeShown = true;
      this.showNotice(this.options.startNotice);
    }
    // The first frame while the engine still loads (an hls.js reload at a playlist's end): the tick arms it after 2 s (V2 C12).
    this.clockMovedAt = Date.now();
    this.tickStatus();
    this.changed();
  }

  /** The spinner after a step stays until the new source's frame counter moves (or the engine counts none, or 4 s). */
  private confirmPicture(frames: number | undefined): void {
    if (!this.confirmingSince) return;
    const moved = frames === undefined || (this.frameBase !== undefined && frames > this.frameBase);
    // Held until the watchdog's own verdict or a step takes over: no black gap between them (review 10 P3-2).
    const taken = !!this.monitor.finding || !!this.runner.current;
    if (!moved && !taken && Date.now() - this.confirmingSince < PICTURE_CONFIRM_MS) {
      this.frameBase ??= frames;
      return;
    }
    this.confirmingSince = 0;
    this.changed();
  }

  private onEngineState(state: EngineState): void {
    // Not playing for a moment (paused, buffering, loading): a start's playback proof begins again.
    if (state !== 'playing') this.startAdvance.reset();
    if (state === 'playing' || state === 'paused') this.engineReady = true;
    // The same state again (VLC sends ~56 `buffering` after a seek) changes nothing.
    if (state === 'buffering' || (state === 'loading' && this.pictured)) return this.startStall();
    if (state === 'playing') {
      this.stallMayEnd();
      this.system.onPlaying();
    } else if (state === 'paused') {
      // A real pause (the viewer, a media key, the OS): AVPlayer's own stop in a stall is `stalledPause` (D19).
      this.clearStall(false);
      // Paused by the viewer, a source that is ready to play counts as loaded (no picture event while paused).
      if (this.paused && !this.pictured && this.phase === 'playing') this.onPicture();
      this.system.onPaused();
    } else if (state === 'ended' || state === 'error') this.clearStall(false);
    this.changed();
  }

  /** "Buffering over" or "playing" ends a stall only once the clock moves from here (V2: AVPlayer flickers to playing, D19). */
  private stallMayEnd(): void {
    if (!this.stallSince) return;
    this.stallResumed = true;
    this.stallPosition = this.engine?.getSnapshot().position ?? this.stallPosition;
  }

  /** One rule for every path (resume, unlock, a missed event): wanting to play into a starved engine is a stall (V2 D19). */
  private starved(now = false): void {
    const state = this.engine?.getSnapshot().state;
    const waiting = state === 'buffering' || (state === 'loading' && this.pictured);
    if (!waiting || this.stallSince || this.paused || this.ended || this.phase !== 'playing')
      return;
    // A seek has its own stall rule (D29): its wait is a seek stall, never counted.
    if (this.seekTarget !== null) return;
    // A transition that knows the engine waits arms at once; the tick waits for a clock that stood STARVED_MS.
    if (this.runner.current || (!now && Date.now() - this.clockMovedAt < STARVED_MS)) return;
    this.startStall();
  }

  /** AVPlayer gave up waiting: the stall goes on; play once more if no system pause explains it meanwhile (D19). */
  private onStalledPause(): void {
    const engine = this.engine;
    const stall = this.stallSerial;
    if (!this.stallSince || this.stallNudged || !engine) return;
    this.stallNudged = true;
    // Longer than the patch's 0.3 s check for a system cause (headphones, interruption, AirPlay lost).
    setTimeout(() => {
      const quiet =
        this.engine === engine &&
        !this.closed &&
        !!this.stallSince &&
        this.stallSerial === stall &&
        !this.paused &&
        !this.system.paused &&
        !this.system.external &&
        !this.pictureInPicture &&
        this.appActive;
      if (quiet) engine.play();
    }, STALL_NUDGE_MS);
  }

  private startStall(afterSeek = false): void {
    this.startAdvance.reset();
    // Starving again inside a running stall: "it may be over" is withdrawn (review 9 P2-1).
    if (this.stallSince) return void (this.stallResumed = false);
    if (!this.pictured) return;
    this.lostWatch.stallStarted();
    this.stallSince = Date.now();
    this.stallSerial += 1;
    this.stallNudged = false;
    this.stallRenewed = false;
    // A wait the viewer just saw (loading, a step, a stall) goes on: the spinner stays, no 1 s gap (V2 turns 4, 5).
    this.stallCarried = this.stallSince - this.waitEndedAt < SPINNER_MS;
    this.stallResumed = false;
    this.troubleAt = this.stallSince;
    this.stallPosition = this.engine?.getSnapshot().position ?? 0;
    this.stallAfterSeek = afterSeek || this.stallSince - this.seekAt < 2 * SPINNER_MS;
    this.stallCounts = !this.stallAfterSeek && this.sourceLooksSlow();
    if (this.stallCounts) this.stalls.started(this.stallSince);
    this.repairHold.stallStarted();
    if (this.playback?.method === 'direct') void this.refreshRepair();
    this.tickStatus();
    this.changed();
  }

  /** Not right after a start or a seek, and not with a well-filled buffer (a busy decoder). */
  private sourceLooksSlow(): boolean {
    const { buffered = 0, position = 0 } = this.engine?.getSnapshot() ?? {};
    const begun = Math.max(this.seekAt, this.picturedAt);
    return this.stallSince - begun >= SEEK_REBUFFER_MS && buffered - position < FULL_BUFFER_SECONDS;
  }

  /** The server's repair of this release, for the stall budget: its ETA while it moves, or that it gave up (C04). */
  private repairTick(now: number): { repairEtaMs?: number | null; repairAborted?: boolean } {
    const repair = this.playback?.repair;
    this.repairHolding = false;
    if (!this.stallSince) return {};
    if (repairAborted(repair?.state)) return { repairAborted: true };
    if (!this.repairHold.holds(repair)) return {};
    this.repairHolding = true;
    if (now - this.repairPolledAt >= REPAIR_POLL_MS) void this.refreshRepair();
    return { repairEtaMs: repair?.etaSeconds == null ? null : repair.etaSeconds * 1000 };
  }

  /** A direct play that stalls may wait on a Usenet repair: the playback says so (C04). */
  private async refreshRepair(): Promise<void> {
    const playback = this.playback;
    if (!playback?.playbackId || this.options.local) return;
    this.repairPolledAt = Date.now();
    try {
      const fresh = await getPlayback(this.options.client, playback.playbackId, this.abort.signal);
      if (this.playback === playback && fresh.playbackId === playback.playbackId) {
        this.playback = { ...playback, repair: fresh.repair ?? null };
        this.repairHold.seen(fresh.repair);
      }
      this.changed();
    } catch {
      // Unknown repair state: the stall says what it can.
    }
  }

  /** The stall is over; `pictureBack` only when the picture runs again (a pause, an error or an end is no verdict). */
  private clearStall(pictureBack: boolean): void {
    if (!this.stallSince) return;
    if (this.stallCounts) this.stalls.ended(Date.now(), this.stallSince);
    // The picture came back once the subtitles were off: they blocked the player (C22, said and counted now).
    const off = this.stallSubtitle;
    if (off && pictureBack && !this.paused) {
      this.stallSubtitle = null;
      if (off.index !== null) this.onSubtitleError('subtitle_timeout', off.index);
    } else this.leaveStall();
    // A stall the viewer saw: a new one right after continues it.
    if (Date.now() - this.stallSince >= SPINNER_MS || this.stallCarried)
      this.waitEndedAt = Date.now();
    this.stallSince = 0;
    this.troubleAt = Date.now();
    this.tickStatus();
    this.changed();
  }

  /** Clock progress: ends a pending seek and a stall nobody cleared (hls.js nudges, D04). */
  private onClock(position: number): void {
    const target = this.seekTarget;
    if (target !== null && position >= target + 0.25) {
      this.seekTarget = null;
      this.settle();
      this.changed();
    }
    // A clock that steps back (an hls.js nudge, AVPlayer's keyframe snap) is no progress (review 9 M40).
    if (position > this.clockLast) this.clockMovedAt = Date.now();
    this.clockLast = position;
    // Played from outside the app after the end (a media key, the browser's controls): no "Finished" over it (V2 E07).
    if (this.ended && this.engine?.getSnapshot().state === 'playing' && this.duration)
      if (position < this.duration - END_MARGIN_SECONDS) this.playedAfterEnd();
    // After "buffering over" / "playing" any real step of the clock ends it; without that signal a whole second.
    const moved = position - this.stallPosition;
    if (this.stallSince && (moved >= 1 || (this.stallResumed && moved >= RESUMED_STEP_S)))
      this.clearStall(true);
  }

  /** The watchdog waits after a load, a seek or a track switch. */
  private settle(): void {
    this.settleUntil = Date.now() + SETTLE_MS;
    this.monitor.reset();
  }

  /** The watchdog's guards right now (state-matrix § 2 a). */
  private healthContext(health: EngineHealth) {
    this.system.probed(health);
    this.confirmPicture(health.framesPresented);
    return watchContext(health, this.engine?.getSnapshot().state, this.playback?.mediaInfo, {
      stalled: !!this.stallSince,
      wantsPlayback: this.phase === 'playing' && this.pictured && !this.paused && !this.ended,
      // A renewal in the background is a step too: the watchdog does not judge the old link's picture (K31).
      busy: !!this.runner.current || !!this.streamRenewal || this.offline,
      pictureInPicture: this.pictureInPicture,
      settling: Date.now() < this.settleUntil || this.seekTarget !== null,
    });
  }

  /** A reload still black after AUDIO_RELOAD_MS while its sound requests failed again: the audio path, now (S9c D36). */
  private reloadSilent(now: number): boolean {
    return (
      !!this.reloadAt &&
      !this.pictured &&
      !!this.loadingSince &&
      now - this.reloadAt >= AUDIO_RELOAD_MS &&
      this.audioSignAt > this.reloadAt
    );
  }

  private startBudget(): number {
    return this.playback?.method === 'direct' ? START_BUDGET_MS.progressive : START_BUDGET_MS.hls;
  }

  /** Runs once a second while something is loading, stalled or recovering: hint thresholds and ladder triggers. */
  private tickStatus(): void {
    const active =
      !this.closed &&
      this.phase !== 'failed' &&
      ((!!this.loadingSince && !this.pictured) ||
        !!this.stallSince ||
        !!this.runner.current ||
        (this.seekTarget !== null && !this.paused) ||
        (this.phase === 'starting' && !!this.stateSince));
    if (!active) return this.stopStatusTicker();
    this.statusTicker ??= setInterval(() => this.statusTick(), 1_000);
  }

  private stopStatusTicker(): void {
    if (this.statusTicker) clearInterval(this.statusTicker);
    this.statusTicker = null;
  }

  private statusTick(): void {
    const now = Date.now();
    this.lostWatch.stallTick(this.stallSince, now, this.offline);
    const state = this.states.at(-1) ?? '';
    if (this.phase === 'starting' && startStuck(state, this.stateSince, now, this.offline)) {
      this.startAbort?.abort();
      return this.giveUp(
        { category: 'T6', code: 'start_stuck' },
        { serverActions: ['retry', 'otherVersion'], params: { state } },
        this.runner.attempts
      );
    }
    const recovery = this.runner.current;
    // A step that already ran (the source reloaded) does not hold the budgets: a reload without a picture fails again.
    const ready = !(recovery && !recovery.running) && !this.offline && this.phase === 'playing';
    const { seekStall, rule } = tickRules({
      now,
      ready,
      calm: ready && !this.paused && !recovery?.running,
      seeking: this.seekTarget !== null,
      seekAt: this.seekAt,
      stallSince: this.stallSince,
      loadingSince: this.loadingSince,
      pictured: this.pictured,
      startBudget: this.startBudget(),
      converting: this.playback?.method === 'transcode',
      progressAt: this.loadProgress.at,
      nearEnd: this.nearEnd(),
      offline: this.offline,
      ...this.repairTick(now),
      repeated: this.stalls.repeated(
        now,
        this.stallCounts ? this.stallSince : 0,
        this.playback?.method === 'transcode',
        throughputOk(this.monitor.last.bandwidthBps, this.playback?.mediaInfo?.bitrateKbps)
      ),
    });
    if (seekStall) this.startStall(true);
    if (ready && this.reloadSilent(now)) {
      this.reloadAt = 0;
      this.loadingSince = 0;
      this.mediaFailure({ category: 'T7', code: 'audio_rendition_failed' });
    } else if (rule === 'pictureTimeout' || rule === 'conversionTimeout') {
      this.loadingSince = 0;
      this.mediaFailure(
        rule === 'pictureTimeout'
          ? { category: 'T7', code: 'picture_timeout' }
          : { category: 'T5', code: 'segment_timeout' }
      );
    } else if (rule === 'finish') this.finish();
    else if (
      rule === 'stallLadder' &&
      subtitleStalls(this.signals(), {
        retrying: !!this.loadRetry && now - this.loadRetry.at < LOAD_RETRY_RECENT_MS,
        issue: !!recentIssue(this.relevantIssues(), now),
      }) &&
      !this.stallSubtitle
    )
      this.subtitlesOffInStall();
    else if (rule === 'repairAborted') {
      this.leaveStall();
      this.mediaFailure({ category: 'T8', code: 'repair_failed' });
    } else if (rule === 'stallLadder') {
      const endAt = this.playlistEnd();
      this.leaveStall();
      this.stalls.clear();
      // Like Exo's early end: the server does not send the rest of this video (reload, then another version).
      if (endAt !== null) void this.earlyEnd(endAt, this.recentEarlyEnd(), true);
      else
        this.mediaFailure(
          stallFailure(this.loadRetry, now, this.stallAfterSeek, this.engine?.kind ?? 'web')
        );
    } else if (rule === 'offline') this.runner.expireOffline(now - this.offlineSince);
    this.tickStatus();
    this.changed();
  }

  /** Spinner, hint and actions over the picture (state-matrix § 2 c); a download offers nothing the server would do. */
  get status(): PlayerStatus {
    const status = this.serverStatus();
    if (!this.options.local) return status;
    return { ...status, actions: status.actions.filter((action) => !SERVER_ONLY.has(action)) };
  }

  private serverStatus(): PlayerStatus {
    return statusOf({
      now: Date.now(),
      phase: this.phase,
      offline: this.offline,
      recovery: this.runner.current,
      loadingSince: this.pictured ? 0 : this.loadingSince,
      confirmingPicture: !!this.confirmingSince,
      stallSince: this.stallSince,
      stallCarried: this.stallCarried,
      seekAt: this.seekAt,
      seeking: this.seekTarget !== null,
      paused: this.paused,
      systemPaused: this.system.paused,
      systemCause: this.system.cause,
      external: this.system.external,
      autoplay: this.autoplay,
      health: this.monitor.finding,
      frozenAt: this.monitor.watchdog.lastGoodPosition ?? 0,
      serverState: this.states.at(-1) ?? '',
      serverStateSince: this.stateSince,
      method: this.playback?.method,
      bitrateKbps: this.playback?.mediaInfo?.bitrateKbps,
      bandwidthBps: this.monitor.last.bandwidthBps,
      fetch: this.monitor.last.fetch,
      conversionRate: this.monitor.last.conversionRate,
      slowConversion:
        slowStart({
          now: Date.now(),
          loadingSince: this.pictured ? 0 : this.loadingSince,
          startBudget: this.startBudget(),
          converting: this.playback?.method === 'transcode',
          progressAt: this.loadProgress.at,
          pictured: this.pictured,
        }) === 'slow',
      repairing: this.repairHolding,
      serverRetry:
        this.loadRetry && Date.now() - this.loadRetry.at < LOAD_RETRY_RECENT_MS
          ? this.loadRetry
          : null,
    });
  }

  /** The watchdog's finding below the ladder threshold (hint only). */
  get health() {
    return this.monitor.finding;
  }

  unmute(): void {
    this.setMuted(false);
  }

  /** Every mute and unmute (overlay button, key, hint) goes through here, so the muted-autoplay hint clears with it. */
  setMuted(muted: boolean): void {
    this.engine?.setMuted?.(muted);
    this.muted = effectiveMuted(muted);
    if (!muted && this.autoplay === 'muted') this.autoplay = null;
    this.changed();
  }

  /** A blocked autoplay that starts anyway (media key, system controls): the hint and the pause go. */
  private autoplayResumed(position: number): void {
    if (this.autoplay !== 'blocked' || this.blockedAt === null) return;
    if (this.engine?.getSnapshot().state !== 'playing' || Math.abs(position - this.blockedAt) < 0.5)
      return;
    this.autoplay = null;
    this.blockedAt = null;
    this.paused = false;
    this.changed();
  }

  /** The status hint's "Lower quality": one step below what plays now. */
  lowerQuality(): Promise<boolean> {
    return this.setQuality(this.lowerHeight() ?? 480);
  }

  private showNotice(kind: NoticeKind, params?: ErrorParams): void {
    this.noticeId += 1;
    this.notice = { kind, params, id: this.noticeId };
    this.changed();
  }

  /** Another tab of this browser started playing (web, F12): pause here and say why. */
  yieldToOtherTab(): void {
    if (this.paused || this.closed) return;
    // Still starting or switching: the newest start wins, so this one comes up paused with the notice (S4n).
    if (this.phase === 'starting' || this.phase === 'resume' || this.phase === 'switching') {
      this.paused = true;
      this.engine?.pause();
      this.yieldPending = true;
      this.changed();
      return;
    }
    if (this.phase !== 'playing') return;
    this.setPaused(true);
    // The toast goes; the reason stays on the paused picture until Play (S9c F12).
    this.system.pausedFor('otherTab');
    this.showNotice('otherTab');
  }

  dismissNotice(): void {
    this.notice = null;
    this.changed();
  }

  /** Playback error on this device: continue with the next method of the server's ranking; false = nothing ran. */
  async stepDown(reason?: string, step?: StepContext): Promise<boolean> {
    const playback = this.playback;
    if (!playback?.playbackId || this.closed || this.phase === 'switching') return false;
    const from = playback.method ?? '';
    const context = step ?? {
      position: this.resumePosition,
      tracks: this.viewerTracks(),
      signal: this.abort.signal,
    };
    const ok = await this.serverSwitch({ stepDown: true }, context);
    if (ok) {
      this.showNotice('stepDown', {
        from,
        to: this.playback?.method ?? '',
        engine: this.playback?.engine === 'vlc' && playback.engine !== 'vlc' ? 'vlc' : '',
        reason: reason ?? '',
        at: clock(context.position),
      });
    }
    return ok;
  }

  /** Server switch at the position; without `step` it is the viewer's own (refused while switching, cancels recovery). */
  async serverSwitch(body: PlaybackSwitch, step?: StepContext): Promise<boolean> {
    const playback = this.playback;
    if (!playback?.playbackId || this.closed || this.options.local) return false;
    if (!step) {
      if (this.phase === 'switching') return false;
      this.runner.cancel();
    }
    const position = step?.position ?? this.resumePosition;
    const previousPreferences = this.preferences;
    // What the viewer hears and reads now, incl. picks made in the engine: a restore brings exactly these back (B19).
    const previousTracks = this.viewerTracks();
    if (body.preferences) this.preferences = body.preferences;
    this.phase = 'switching';
    this.states = [];
    this.changed();
    const signal = step?.signal ?? this.beginSwitch().signal;
    try {
      // Same release: keep the tracks, a client-side subtitle pick is unknown to the server.
      const viewer = step ? step.tracks : this.viewerTracks();
      const tracks =
        body.releaseId || !playback.mediaInfo || !viewer
          ? {}
          : {
              ...(viewer.audio === null ? {} : { audioStreamIndex: viewer.audio }),
              subtitleStreamIndex: viewer.subtitle ?? -1,
            };
      const single = !body.releaseId && (playback.mediaInfo?.audioTracks?.length ?? 2) <= 1;
      const switched = await switchPlayback(this.options.client, playback.playbackId, {
        ...tracks,
        ...body,
        ...(body.preferences ? { preferences: this.requestPreferences(single) } : {}),
        positionTicks: Math.round(position * TICKS_PER_SECOND),
      });
      const ready = await this.wait(switched, !!step, signal);
      if (!ready) {
        // The new revision failed (start_timeout, capacity …): the old source still plays, so it simply stays (B19).
        if (!step && this.oldSourcePlays()) {
          this.keepOldSource(playback, previousPreferences);
          return false;
        }
        if (!step)
          await this.restore(playback, position, previousPreferences, signal, previousTracks);
        return false;
      }
      if (signal.aborted) throw signal.reason;
      await this.attach(ready, position);
      if (!step)
        this.switchedFrom = {
          playback,
          position,
          preferences: previousPreferences,
          tracks: previousTracks,
        };
      return true;
    } catch (error) {
      if (this.closed) return false;
      // A step that ran out of its budget: the runner turns it into the next failure.
      if (step?.signal.aborted) throw error;
      // The viewer's switch never got ready: the old playback is switched away, so the ladder starts anew there.
      if (!step && signal.aborted) {
        this.phase = 'playing';
        this.runner.handle({ category: 'T6', code: 'step_timeout' }, { detached: true, position });
        return false;
      }
      const appError = toAppError(error);
      if (step) {
        // A recovery step that could not switch: the old source is broken, so the ladder goes on.
        this.phase = 'playing';
        this.onApiFailure(error);
        return false;
      }
      this.lastError = appError.code;
      this.lastErrorStatus = appError.status;
      const category = classify({
        kind: 'api',
        code: appError.code,
        status: appError.status,
      }).category;
      // The request never changed the playback (no network, refused request): the old source plays on (B18, B20).
      if (category === 'T1' || category === 'T11' || category === 'T9') {
        this.preferences = previousPreferences;
        this.phase = 'playing';
        this.showNotice('switchFailed', {
          code: appError.code,
          ...(appError.status ? { status: `${appError.status}` } : {}),
        });
        return false;
      }
      await this.restore(playback, position, previousPreferences, signal, previousTracks);
      return false;
    }
  }

  /** A refused user switch: go back to what played before and say why. */
  private async restore(
    previous: Playback,
    position: number,
    preferences: PlaybackPreferences,
    signal: AbortSignal,
    tracks: StepTracks
  ): Promise<void> {
    this.preferences = preferences;
    const code = this.lastError || 'playback_failed';
    try {
      // The server does not switch a failed playback, so start a new one with the previous choices.
      if (previous.playbackId)
        await stopPlayback(this.options.client, previous.playbackId).catch(() => undefined);
      const switched = await startPlayback(
        this.options.client,
        this.startRequest(position, tracks, previous.version?.releaseId, previous),
        signal
      );
      const ready = await this.wait(switched, true, signal);
      if (!ready) return;
      await this.attach(ready, position);
      const status = this.lastErrorStatus;
      this.showNotice(
        'switchFailed',
        status === undefined ? { code } : { code, status: `${status}` }
      );
    } catch (error) {
      if (this.closed) return;
      // A switch budget that ran out aborted the restore: its own card, never "aborted" (review R4).
      const { failure, extra } = this.failureOf(signal.aborted ? signal.reason : error);
      this.giveUp(failure, extra, this.runner.attempts);
    }
  }

  /** The engine still shows the source from before a switch (it was never told to load another one). */
  private oldSourcePlays(): boolean {
    const state = this.engine?.getSnapshot().state;
    return this.pictured && (state === 'playing' || state === 'paused' || state === 'buffering');
  }

  /** A failed switch whose old source still plays: back to it with the previous choices, and say why. */
  private keepOldSource(previous: Playback, preferences: PlaybackPreferences): void {
    this.endSwitch();
    this.playback = previous;
    this.preferences = preferences;
    this.states = [];
    this.phase = 'playing';
    this.showNotice('switchFailed', { code: this.lastError || 'start_timeout' });
  }

  /** Issues of this playback that concern what plays now: the failing rendition only (S4n). */

  private relevantIssues(): DeliveryIssue[] {
    const audio = this.playback?.mediaInfo?.audioTracks?.find(
      (track) => track.index === this.currentAudio()
    );
    return this.delivery.relevant({
      playbackId: this.playback?.playbackId ?? null,
      audioRendition: audio?.renditionId ?? null,
      subtitleIndex: this.currentSubtitle(),
    });
  }

  /** B15: the server says which part failed; an audio rendition takes the audio path at once while playback is stuck. */
  private onDeliveryIssues(): void {
    const issue = recentIssue(this.relevantIssues(), Date.now());
    if (!issue || this.closed || this.phase !== 'playing' || this.runner.current) return;
    if (issue.kind === 'subtitleRendition' && this.currentSubtitle() !== null)
      return this.onSubtitleError('subtitle_unavailable');
    // The sound is broken: while stuck, or while the picture plays without it (S9c D36: never "the server had a problem").
    const silent = this.monitor.finding?.verdict === 'audio-silent';
    if (issue.kind === 'audioRendition' && (this.stallSince || silent))
      this.mediaFailure(issueFailure(issue)!);
  }

  /** A viewer's switch whose new source fails before its first picture: back to the previous choice (S9a2 B13b). */
  private mediaFailure(failure: Classified, extra?: FailureExtra): void {
    if (this.options.local) return this.localFailure(failure, extra);
    const at = extra?.position ?? (this.stallPosition || this.resumePosition);
    // Stutter is no failure of the Streamybox Player: the viewer is asked instead of switched (owner decision 2026-11-06).
    if (
      this.dolbyVision &&
      this.engine?.kind === 'streamybox' &&
      failure.code === 'playback_slideshow'
    )
      return this.offerBuiltInPlayer();
    if (
      this.dolbyVision &&
      this.engine?.kind === 'streamybox' &&
      !this.offline &&
      !NOT_STREAMYBOX.has(failure.category)
    )
      return this.leaveDolbyVision(failure, at);
    // The reload at a short playlist's end waits there again: the same end, another version next (V2 C12).
    const playlistEnd = this.earlyEndAt?.playlist ? this.recentEarlyEnd() : undefined;
    if (endsAgain(failure, playlistEnd, at)) {
      this.stallSince = 0;
      this.loadingSince = 0;
      return void this.earlyEnd(at, playlistEnd, true);
    }
    failure = damagedAgain(failure, this.damagedAt, at, Date.now());
    if (failure.code === 'media_damaged') this.damagedAt = { position: at, at: Date.now() };
    // A break while online and the server answers is the stream's delivery (S6t); a server-reported issue decides (B15).
    const now = Date.now();
    const breaking = this.loadRetry?.status === 0 && now - this.loadRetry.at < LOAD_RETRY_RECENT_MS;
    failure = this.delivery.refine(failure, {
      online: !this.offline,
      breaking,
      networkChangedAt: this.networkChangedAt,
      issue: recentIssue(this.relevantIssues(), now),
    });
    const from = this.switchedFrom;
    if (!from || !switchesBack(this.pictured, failure.category))
      return this.runner.handle(failure, extra);
    this.switchedFrom = null;
    this.lastError = failure.code;
    this.lastErrorStatus = undefined;
    this.phase = 'switching';
    this.changed();
    void this.restore(
      from.playback,
      from.position,
      from.preferences,
      this.beginSwitch().signal,
      from.tracks
    );
  }

  /** A viewer's switch gets a step's budget (recovery/step-budget). */
  private beginSwitch(): StepBudget {
    this.endSwitch();
    this.switchBudget = new StepBudget();
    return this.switchBudget;
  }

  private endSwitch(): void {
    this.switchBudget?.end();
    this.switchBudget = null;
  }

  private localTrackId(
    kind: 'audio' | 'subtitle',
    index: number,
    tracks = this.engine?.getSnapshot().tracks
  ): string | null {
    return localTrackId(this.playback, kind, index, tracks);
  }

  /** Server audio index currently heard (engine selection for local tracks). */
  currentAudio(): number | null {
    if (this.pendingAudio) return this.pendingAudio.sample.to;
    return currentAudioOf(this.playback, this.engine?.getSnapshot().tracks.audio ?? []);
  }

  /** Server subtitle index currently shown, `null` = off. */
  currentSubtitle(): number | null {
    const engineTracks = this.engine?.getSnapshot().tracks.subtitles ?? [];
    return currentSubtitleOf(this.playback, engineTracks, this.subtitlesOff);
  }

  /** The session rendition that delivers server audio track `index`, if any. */
  renditionOf(index: number): AudioRendition | undefined {
    return renditionFor(this.playback, index);
  }

  async selectAudio(track: AudioTrack): Promise<void> {
    await this.pickAudio(track);
    this.runner.retrack(this.viewerTracks());
  }

  private async pickAudio(track: AudioTrack): Promise<void> {
    this.settle();
    if (this.pendingAudio || track.index === this.currentAudio()) return;
    this.serverTracksOff?.();
    const from = this.currentAudio();
    const local = this.localTrackId('audio', track.index);
    const language = this.renditionOf(track.index)?.language ?? track.language;
    const subtitle = subtitleForAudio(
      this.playback,
      this.currentSubtitle(),
      language,
      this.preferences
    );
    // The rule turned the forced subtitle off: off it stays, also where the engine shows the file's forced track itself.
    if (subtitle.changes) this.subtitlesOff = subtitle.index === null;
    // A subtitle that must change but cannot change in the engine (burned in, not delivered) needs `/switch`.
    const subtitleLocal =
      subtitle.index === null ? null : this.localTrackId('subtitle', subtitle.index);
    const inEngine =
      !subtitle.changes ||
      (!subtitle.burnedIn && (subtitle.index === null || subtitleLocal !== null));
    if (inEngine && local !== null && !renditionFor(this.playback, track.index)) {
      this.engine?.setAudioTrack(local);
      if (subtitle.changes) this.keepSubtitle(subtitleLocal);
      this.rememberAudio(track);
      this.changed();
      return;
    }
    let fallback: string | undefined;
    if (inEngine && renditionFor(this.playback, track.index)) {
      // No engine track for the rendition (not listed yet, or no match): straight to `/switch`.
      const result =
        local === null
          ? 'no_engine_track'
          : await this.switchAudio(
              'session',
              from,
              track.index,
              local,
              undefined,
              subtitle.changes ? subtitleLocal : undefined
            );
      if (result === true) return void this.rememberAudio(track);
      if (this.closed) return;
      fallback = result;
    }
    const switched = this.switchAudio('server', from, track.index, null, fallback);
    const ok = await this.serverSwitch({
      audioStreamIndex: track.index,
      subtitleStreamIndex: subtitle.index ?? -1,
    });
    if (!ok) this.settleAudio(false);
    else this.rememberAudio(track);
    // The in-session switch did not confirm: say that the stream restarted for the new audio (D32).
    if (ok && fallback) this.showNotice('audioRestarted');
    await switched;
  }

  /** No remembered audio language for a single-audio release: there is nothing to choose. */
  private requestPreferences(singleAudio: boolean): PlaybackPreferences {
    return requestPreferencesOf(this.preferences, singleAudio);
  }

  /** Engine subtitle `id` to show after an audio pick; AVPlayer's own automatic selection is overridden. */
  private keepSubtitle(id: string | null): void {
    this.keptSubtitle = { id, until: Date.now() + AUDIO_SWITCH_TIMEOUT_MS };
    this.engine?.setSubtitleTrack(id);
  }

  /** The rendition's BCP-47 language when there is one ("en" rather than the file's "eng"). */
  private rememberAudio(track: AudioTrack): void {
    const language = this.renditionOf(track.index)?.language ?? track.language;
    rememberAudioLanguage(this.options.accountId, language);
  }

  /** Starts measuring an audio switch; in the session it also asks the engine for track `engineId`. */
  private switchAudio(
    via: AudioSwitchSample['via'],
    from: number | null,
    to: number,
    engineId: string | null,
    fallback?: string,
    subtitleId?: string | null
  ): Promise<true | string> {
    const sample: AudioSwitchSample = {
      via,
      from,
      to,
      positionBefore: this.resumePosition,
      ...(fallback ? { fallback } : {}),
    };
    this.audioSwitches.push(sample);
    this.audioSwitches.splice(0, this.audioSwitches.length - AUDIO_SWITCH_SAMPLES);
    this.lastAudioError = null;
    return new Promise((resolve) => {
      // A server switch runs its own start flow; this guard only frees the switch lock.
      const timeout = AUDIO_SWITCH_TIMEOUT_MS * (engineId === null ? 4 : 1);
      const timer = setTimeout(() => this.settleAudio(false, 'audio_switch_timeout'), timeout);
      this.pendingAudio = {
        sample,
        at: Date.now(),
        engineId,
        confirmed: false,
        settle: (ok) => {
          clearTimeout(timer);
          resolve(ok ? true : (this.lastAudioError ?? 'audio_switch_failed'));
        },
      };
      if (engineId !== null) {
        const subtitles = this.engine?.getSnapshot().tracks.subtitles ?? [];
        const keep = subtitles.find((track) => track.selected)?.id ?? null;
        this.keptSubtitle = {
          id: subtitleId === undefined ? keep : subtitleId,
          until: Date.now() + AUDIO_SWITCH_TIMEOUT_MS,
        };
        this.engine?.setAudioTrack(engineId);
        if (subtitleId !== undefined && subtitleId !== keep)
          this.engine?.setSubtitleTrack(subtitleId);
      }
      this.changed();
    });
  }

  private settleAudio(ok: boolean, reason?: string): void {
    const pending = this.pendingAudio;
    if (!pending) return;
    this.pendingAudio = null;
    if (reason) this.lastAudioError = reason;
    if (!ok && reason) pending.sample.error = reason;
    pending.settle(ok);
    this.changed();
  }

  private audioConfirmed(tracks: readonly { id: string; selected: boolean }[]): void {
    const pending = this.pendingAudio;
    if (!pending?.engineId || pending.confirmed) return;
    pending.confirmed = tracks.find((track) => track.selected)?.id === pending.engineId;
    // Paused, the clock does not move: the engine's confirmation completes the switch.
    if (pending.confirmed && this.paused) this.completeAudio(this.position);
  }

  /** The new track plays on: the clock moved after the engine confirmed it (session) or the source started (server). */
  private audioPlaying(position: number): void {
    const pending = this.pendingAudio;
    if (!pending || this.engine?.getSnapshot().state !== 'playing') return;
    const ready = pending.engineId
      ? pending.confirmed
      : this.phase === 'playing' && this.startFloor === null;
    if (ready) this.completeAudio(position);
  }

  private completeAudio(position: number): void {
    const pending = this.pendingAudio;
    if (!pending) return;
    pending.sample.ms = Date.now() - pending.at;
    pending.sample.positionAfter = position;
    this.settleAudio(true);
  }

  /** AVPlayer re-runs its automatic media selection on an audio pick and drops or adds subtitles: put ours in place. */
  private holdSubtitle(subtitles: readonly { id: string; selected: boolean }[]): void {
    const kept = this.keptSubtitle;
    if (!kept) return;
    if (Date.now() > kept.until) return void (this.keptSubtitle = null);
    const selected = subtitles.find((track) => track.selected)?.id ?? null;
    if (selected !== kept.id) this.engine?.setSubtitleTrack(kept.id);
  }

  async selectSubtitle(track: SubtitleTrack | null): Promise<void> {
    await this.pickSubtitle(track);
    this.runner.retrack(this.viewerTracks());
  }

  private async pickSubtitle(track: SubtitleTrack | null): Promise<void> {
    this.settle();
    this.subtitleRetry.clear();
    this.keptSubtitle = null;
    this.subtitlesOff = !track;
    this.serverTracksOff?.();
    const burnedIn = this.playback?.mediaInfo?.subtitleTracks?.some(
      (item) => item.selected && item.deliveredAs === 'burnedIn'
    );
    if (!track) {
      if (burnedIn) {
        await this.serverSwitch({ subtitleStreamIndex: -1 });
        return;
      }
      this.engine?.setSubtitleTrack(null);
      this.changed();
      return;
    }
    const local = this.localTrackId('subtitle', track.index);
    if (local !== null && !burnedIn) {
      this.engine?.setSubtitleTrack(local);
      this.changed();
      return;
    }
    await this.serverSwitch({ subtitleStreamIndex: track.index });
  }

  selectVersion(releaseId: string): Promise<boolean> {
    return this.serverSwitch({ releaseId });
  }

  /** `null` = original quality. */
  setQuality(maxHeight: number | null): Promise<boolean> {
    return this.serverSwitch({ preferences: { ...this.preferences, maxHeight } });
  }

  /** The player's engine menu: native or VLC plays only that engine for this playback, auto lets the best player win again. */
  setEnginePreference(engine: 'auto' | 'native' | 'vlc'): Promise<boolean> {
    if (this.options.local) return this.switchLocalEngine(engine);
    return this.serverSwitch({
      preferences: { ...this.preferences, engine, forceEngine: engine !== 'auto' },
    });
  }

  /** A download changes engines in place: the same file at the same position in the other player. */
  private async switchLocalEngine(engine: 'auto' | 'native' | 'vlc'): Promise<boolean> {
    if (!this.playback || this.closed || (engine === 'vlc' && !vlcAvailable())) return false;
    const tracks = this.viewerTracks();
    const position = this.resumePosition;
    this.localVlc = false;
    this.localEngine = engine;
    this.preferences = { ...this.preferences, engine, forceEngine: engine !== 'auto' };
    const kind = engine === 'auto' ? this.options.local!.engine : engine;
    await this.attach(this.localPlaybackFor(kind), position, tracks);
    return true;
  }

  /** The card's "Use VLC" for a download: the same playback in that engine at its position. */
  retryLocalWith(engine: 'native' | 'vlc'): boolean {
    if (!this.options.local || this.closed || this.phase !== 'failed') return false;
    this.runner.reset();
    this.failure = null;
    this.phase = 'playing';
    void this.switchLocalEngine(engine);
    this.changed();
    return true;
  }

  setPaused(paused: boolean): void {
    if (!paused) {
      // The viewer's own Play here is the newest start: a pending yield to another tab is over (S4q R6).
      this.yieldPending = false;
      this.system.clear();
      if (this.autoplay === 'blocked') this.autoplay = null;
      // Play after the end (a remote's ▶, the card's Play) starts the title again, never a frozen last frame (E07).
      if (this.ended) return this.replay();
    }
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.engine?.pause();
      this.report('progress');
    } else {
      this.engine?.play();
      // Resume into a buffer that ran dry while paused (V2: unlock, "Weiter"): the spinner and its budget at once.
      this.starved(true);
    }
    this.changed();
  }

  togglePlay(): void {
    if (this.ended) return this.replay();
    this.setPaused(!this.paused);
  }

  /** The engine plays again after the end without the app: the end card and up-next go, a new viewing starts. */
  private playedAfterEnd(): void {
    this.ended = false;
    this.paused = false;
    this.report('progress', 0);
    this.changed();
  }

  replay(): void {
    this.ended = false;
    this.seekTo(0);
    // Below the server's resume threshold at once: the completed playback starts a new viewing (B8).
    this.report('progress', 0);
    this.paused = false;
    this.engine?.play();
    this.changed();
  }

  seekTo(target: number): void {
    const engine = this.engine;
    if (!engine) return;
    const duration = this.duration;
    const clamped = Math.max(0, duration ? Math.min(target, duration - 1) : target);
    // A seek after the end plays on from there: the end card and up-next go (S6x).
    this.ended = false;
    this.startFloor = null;
    this.startAdvance.reset();
    const seeking = this.seekTarget !== null && !this.paused;
    this.seekAt = Date.now();
    this.seekTarget = clamped;
    // A download: the viewer's own place, also below the old one, once the seek landed.
    if (this.options.local) {
      this.explicitStart = true;
      this.localTarget = clamped;
      this.awaitLocalLanding(clamped);
    }
    if (this.stallSince) this.stallSeeked(clamped);
    this.monitor.nativeClock = null;
    this.monitor.watchdog.reset();
    // A step that waits resumes where the viewer is now, not where the failure was (review B4).
    this.runner.reposition(clamped);
    if (this.pendingSeek) clearTimeout(this.pendingSeek.timer);
    this.pendingSeek = null;
    // A transcode restarts ffmpeg for every far seek, and a running seek is loading: quick repeats become one (D31).
    if (this.playback?.method === 'transcode' || seeking) {
      const timer = setTimeout(() => {
        this.pendingSeek = null;
        if (this.engine === engine && !this.closed) engine.seek(clamped);
      }, SEEK_DEBOUNCE_MS);
      this.pendingSeek = { target: clamped, timer };
    } else engine.seek(clamped);
    this.tickStatus();
    this.changed();
  }

  seekBy(delta: number): void {
    this.seekTo(this.position + delta);
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    const position = this.ended ? this.duration : this.resumePosition;
    this.abort.abort();
    this.runner.cancel();
    // A viewer's switch in flight stops with the player (its requests use the switch budget's signal).
    this.switchBudget?.cancel();
    this.switchBudget = null;
    this.subtitleRetry.clear();
    if (this.pendingSeek) clearTimeout(this.pendingSeek.timer);
    this.clearStreamyboxSlow();
    this.clearOffer();
    this.autoRetry.cancel();
    this.stopStatusTicker();
    this.networkOff?.();
    this.networkWatch.stop();
    this.monitor.stop();
    this.system.engineGone();
    this.settleAudio(false);
    this.chooseStart(false);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.serverTracksOff?.();
    this.appState?.remove();
    this.engineOff?.();
    const { engine, playback } = this;
    // The stop report lands before stop() resolves, so the watch refetch after it sees the final position.
    const stopped =
      engine && playback ? settleWithin(this.report('stop', position), STOP_REPORT_MS) : null;
    if (!stopped && playback?.playbackId && !this.options.local)
      await stopPlayback(this.options.client, playback.playbackId).catch(() => undefined);
    this.options.local?.release?.();
    await Promise.all([engine?.shutdown?.(), stopped]);
    this.phase = 'stopped';
    this.changed();
    if (engine) setTimeout(() => engine.release(), 500);
  }
}

/** Hint actions only the server can carry out (a quality or another version of a stream). */
const SERVER_ONLY: ReadonlySet<string> = new Set(['lowerQuality', 'otherVersion']);

/** Resolves when `work` settles or after `ms`, whichever comes first; never rejects. */
export function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}
