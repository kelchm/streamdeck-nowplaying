import { NowPlaying } from "node-nowplaying";
import type { NowPlayingMessage } from "node-nowplaying";
import {
  SEEK_EVENT_GRACE_MS,
  SEEK_STEP_MS,
  SUBSCRIPTION_RETRY_MS,
} from "../config.js";
import type { MediaSnapshot, PluginLogger } from "../types.js";
import {
  projectTrackSnapshot,
  timelineUnitsPerMillisecond,
  trackIdentity,
} from "./timeline.js";

type TrackListener = () => void;

interface NowPlayingClient {
  playPause(): Promise<void>;
  seekTo(position: number): Promise<void>;
  subscribe(): Promise<void>;
  unsubscribe(): Promise<void>;
}

export interface NowPlayingSessionOptions {
  createMonitor?: (
    callback: (track: NowPlayingMessage) => void,
  ) => NowPlayingClient;
  logger: PluginLogger;
  now?: () => number;
  onTrackChanged: TrackListener;
  retryDelayMs?: number;
  unitsPerMillisecond?: number;
}

export class NowPlayingSession {
  private readonly createMonitor: NonNullable<
    NowPlayingSessionOptions["createMonitor"]
  >;
  private readonly logger: PluginLogger;
  private readonly now: () => number;
  private readonly onTrackChanged: TrackListener;
  private readonly retryDelayMs: number;
  private readonly unitsPerMillisecond: number;

  private monitor: NowPlayingClient | null = null;
  private track: NowPlayingMessage | null = null;
  private trackReceivedAt = 0;
  private revision = 0;
  private active = false;

  private lifecycleQueue: Promise<void> = Promise.resolve();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private pendingSeekTarget: number | undefined;
  private pendingSeekTrack = "";
  private lastSeekCommandAt = 0;

  public constructor(options: NowPlayingSessionOptions) {
    this.createMonitor =
      options.createMonitor ?? ((callback) => new NowPlaying(callback));
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
    this.onTrackChanged = options.onTrackChanged;
    this.retryDelayMs = options.retryDelayMs ?? SUBSCRIPTION_RETRY_MS;
    this.unitsPerMillisecond =
      options.unitsPerMillisecond ?? timelineUnitsPerMillisecond();
  }

  public get isPlaying(): boolean {
    return this.track?.isPlaying === true;
  }

  public get currentRevision(): number {
    return this.revision;
  }

  public getSnapshot(): MediaSnapshot {
    return {
      revision: this.revision,
      track: projectTrackSnapshot(
        this.track,
        this.trackReceivedAt,
        this.now(),
        this.unitsPerMillisecond,
      ),
    };
  }

  public activate(): Promise<void> {
    this.active = true;
    return this.queueLifecycle(() => this.start());
  }

  public deactivate(): Promise<void> {
    this.active = false;
    this.cancelRetry();
    this.revision += 1;

    return this.queueLifecycle(async () => {
      if (this.active) return;

      this.track = null;
      this.trackReceivedAt = 0;
      this.pendingSeekTarget = undefined;
      this.pendingSeekTrack = "";

      const monitor = this.monitor;
      this.monitor = null;
      if (!monitor) return;

      try {
        await monitor.unsubscribe();
      } catch (error) {
        this.logger.error("Error unsubscribing from media events:", error);
      }
    });
  }

  public async togglePlayback(): Promise<void> {
    if (!this.monitor) return;

    try {
      await this.monitor.playPause();
    } catch (error) {
      this.logger.error("Error toggling playback:", error);
    }
  }

  public async seekByTicks(ticks: number): Promise<void> {
    if (!this.monitor || ticks === 0) return;

    const identity = trackIdentity(this.track);
    const base =
      this.pendingSeekTrack === identity && this.pendingSeekTarget != null
        ? this.pendingSeekTarget
        : (this.track?.trackProgress ?? 0);
    const delta = ticks * SEEK_STEP_MS * this.unitsPerMillisecond;
    const unclampedTarget = base + delta;
    const target = Math.max(
      0,
      this.track?.trackDuration == null
        ? unclampedTarget
        : Math.min(this.track.trackDuration, unclampedTarget),
    );

    this.pendingSeekTarget = target;
    this.pendingSeekTrack = identity;
    this.lastSeekCommandAt = this.now();

    try {
      // Despite its positionMs name, node-nowplaying 0.1.0 passes through the
      // platform-native timeline unit used by trackProgress.
      await this.monitor.seekTo(target);
    } catch (error) {
      this.logger.error("Error seeking:", error);
    }
  }

  private queueLifecycle(operation: () => Promise<void>): Promise<void> {
    this.lifecycleQueue = this.lifecycleQueue.then(operation, operation);
    return this.lifecycleQueue;
  }

  private async start(): Promise<void> {
    if (this.monitor || !this.active) return;

    let monitor: NowPlayingClient;
    try {
      monitor = this.createMonitor((track) => this.receiveTrack(monitor, track));
    } catch (error) {
      this.logger.error("Failed to create media monitor:", error);
      this.scheduleRetry();
      return;
    }

    this.monitor = monitor;
    try {
      await monitor.subscribe();
    } catch (error) {
      if (this.monitor === monitor) this.monitor = null;
      this.logger.error("Failed to subscribe to media events:", error);
      try {
        await monitor.unsubscribe();
      } catch {
        // A failed subscription may not have allocated anything to release.
      }
      this.scheduleRetry();
    }
  }

  private receiveTrack(
    source: NowPlayingClient,
    track: NowPlayingMessage,
  ): void {
    if (this.monitor !== source || !this.active) return;

    const identity = trackIdentity(track);
    if (
      identity !== this.pendingSeekTrack ||
      this.now() - this.lastSeekCommandAt > SEEK_EVENT_GRACE_MS
    ) {
      this.pendingSeekTarget = track.trackProgress;
      this.pendingSeekTrack = identity;
    }

    this.track = track;
    this.trackReceivedAt = this.now();
    this.revision += 1;
    this.onTrackChanged();
  }

  private scheduleRetry(): void {
    if (this.retryTimer || !this.active) return;

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.activate();
    }, this.retryDelayMs);
  }

  private cancelRetry(): void {
    if (!this.retryTimer) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
}
