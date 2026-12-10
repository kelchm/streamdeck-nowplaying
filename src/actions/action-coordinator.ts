import type { DialRotateEvent, KeyDownEvent } from "@elgato/streamdeck";
import type { NowPlayingMessage } from "node-nowplaying";
import { ACTION_IMAGE_PATH, RENDER_INTERVAL_MS } from "../config.js";
import { NowPlayingSession } from "../media/now-playing-session.js";
import { trackIdentity } from "../media/timeline.js";
import { renderAlbumArtGrid } from "../rendering/album-art-grid-renderer.js";
import {
  findCompleteKeyGridOrigin,
  keyGridTileIndex,
  resolveKeyGridLayout,
  type KeyGridLayout,
} from "../rendering/key-grid-layout.js";
import {
  renderFallbackLcd,
  renderIdleLcd,
  renderLcd,
  type LcdImages,
} from "../rendering/lcd-renderer.js";
import {
  resolveLcdPaneAssignments,
  type LcdPane,
} from "../rendering/lcd-layout.js";
import type {
  AlbumArtGridDimension,
  MediaSnapshot,
  PluginLogger,
} from "../types.js";

type KeyAction = KeyDownEvent["action"];
type DialAction = DialRotateEvent["action"];

interface AlbumArtGridCacheState {
  layoutKey: string;
  sourceKey: string;
  thumbnail: string | undefined;
}

interface LcdUpdate {
  action: DialAction;
  generation: number;
  pane: LcdPane;
}

export class ActionCoordinator {
  private readonly nowPlayingActions = new Map<string, KeyAction>();
  private readonly albumArtGridActions = new Map<string, KeyAction>();
  private readonly albumArtGridDimensions = new Map<
    string,
    AlbumArtGridDimension
  >();
  private readonly lcdActions = new Map<string, DialAction>();

  private readonly nowPlayingCacheKeys = new Map<string, string>();
  private readonly albumArtGridCacheStates = new Map<
    string,
    AlbumArtGridCacheState
  >();
  private readonly updateGenerations = new Map<string, number>();
  private nextUpdateGeneration = 0;

  private readonly mediaSession: NowPlayingSession;
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private renderInFlight = false;
  private renderRequested = false;
  private lastRenderStartedAt = 0;

  public constructor(private readonly logger: PluginLogger) {
    this.mediaSession = new NowPlayingSession({
      logger,
      onTrackChanged: () => this.scheduleRender(),
    });
  }

  public async addNowPlayingAction(action: KeyAction): Promise<void> {
    this.nowPlayingActions.set(action.id, action);
    await this.mediaSession.activate();

    const snapshot = this.mediaSession.getSnapshot();
    try {
      const updated = await this.updateNowPlayingAction(action, snapshot);
      if (updated) {
        this.nowPlayingCacheKeys.set(
          action.id,
          this.getNowPlayingCacheKey(snapshot.track),
        );
      }
    } catch (error) {
      this.nowPlayingCacheKeys.delete(action.id);
      this.logger.error("Now Playing keypad update error:", error);
    }
  }

  public async removeNowPlayingAction(actionId: string): Promise<void> {
    this.nowPlayingActions.delete(actionId);
    this.nowPlayingCacheKeys.delete(actionId);
    this.forgetActionUpdate(actionId);
    await this.deactivateIfUnused();
  }

  public async addAlbumArtGridAction(
    action: KeyAction,
    dimension: AlbumArtGridDimension,
  ): Promise<void> {
    this.albumArtGridActions.set(action.id, action);
    this.albumArtGridDimensions.set(action.id, dimension);
    await this.mediaSession.activate();

    const snapshot = this.mediaSession.getSnapshot();
    if (
      !action.coordinates ||
      action.device.size.columns < dimension ||
      action.device.size.rows < dimension
    ) {
      this.logger.warn(
        `Album Art ${dimension}x${dimension} does not fit this key or device`,
      );
      await action.showAlert();
    }

    await this.updateAlbumArtGridActions(
      snapshot,
      Array.from(this.albumArtGridActions.values()).filter(
        (candidate) =>
          candidate.device.id === action.device.id &&
          this.albumArtGridDimensions.get(candidate.id) === dimension,
      ),
    );
  }

  public async removeAlbumArtGridAction(actionId: string): Promise<void> {
    const action = this.albumArtGridActions.get(actionId);
    const dimension = this.albumArtGridDimensions.get(actionId);
    this.albumArtGridActions.delete(actionId);
    this.albumArtGridDimensions.delete(actionId);
    this.albumArtGridCacheStates.delete(actionId);
    this.forgetActionUpdate(actionId);

    if (action && dimension) {
      await this.updateAlbumArtGridActions(
        this.mediaSession.getSnapshot(),
        Array.from(this.albumArtGridActions.values()).filter(
          (candidate) =>
            candidate.device.id === action.device.id &&
            this.albumArtGridDimensions.get(candidate.id) === dimension,
        ),
      );
    }
    await this.deactivateIfUnused();
  }

  public async addLcdAction(action: DialAction): Promise<void> {
    this.lcdActions.set(action.id, action);
    this.ensureProgressTimer();
    await this.mediaSession.activate();
    await this.updateLcdActionsForDevice(
      action.device.id,
      this.mediaSession.getSnapshot(),
    );
  }

  public async removeLcdAction(actionId: string): Promise<void> {
    const deviceId = this.lcdActions.get(actionId)?.device.id;
    this.lcdActions.delete(actionId);
    this.forgetActionUpdate(actionId);
    if (deviceId) {
      await this.updateLcdActionsForDevice(
        deviceId,
        this.mediaSession.getSnapshot(),
      );
    }
    this.stopProgressTimerIfUnused();
    await this.deactivateIfUnused();
  }

  public togglePlayback(): Promise<void> {
    return this.mediaSession.togglePlayback();
  }

  public seekByTicks(ticks: number): Promise<void> {
    return this.mediaSession.seekByTicks(ticks);
  }

  public scheduleRender(): void {
    if (!this.hasVisibleActions()) return;

    this.renderRequested = true;
    if (this.renderInFlight || this.renderTimer) return;

    const elapsed = Date.now() - this.lastRenderStartedAt;
    const delay = Math.max(0, RENDER_INTERVAL_MS - elapsed);
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      void this.runRenderPass();
    }, delay);
  }

  private hasVisibleActions(): boolean {
    return (
      this.nowPlayingActions.size > 0 ||
      this.albumArtGridActions.size > 0 ||
      this.lcdActions.size > 0
    );
  }

  private async deactivateIfUnused(): Promise<void> {
    if (this.hasVisibleActions()) return;

    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.renderRequested = false;
    this.nowPlayingCacheKeys.clear();
    this.albumArtGridCacheStates.clear();
    await this.mediaSession.deactivate();
  }

  private ensureProgressTimer(): void {
    if (this.progressTimer) return;

    this.progressTimer = setInterval(() => {
      if (this.mediaSession.isPlaying && this.lcdActions.size > 0) {
        this.scheduleRender();
      }
    }, RENDER_INTERVAL_MS);
  }

  private stopProgressTimerIfUnused(): void {
    if (this.lcdActions.size > 0 || !this.progressTimer) return;
    clearInterval(this.progressTimer);
    this.progressTimer = null;
  }

  private async runRenderPass(): Promise<void> {
    if (
      this.renderInFlight ||
      !this.renderRequested ||
      !this.hasVisibleActions()
    ) {
      return;
    }

    this.renderRequested = false;
    this.renderInFlight = true;
    this.lastRenderStartedAt = Date.now();
    const snapshot = this.mediaSession.getSnapshot();

    try {
      await this.updateAllActions(snapshot);
    } catch (error) {
      this.logger.error("Render pass failed:", error);
    } finally {
      this.renderInFlight = false;
      if (this.renderRequested && this.hasVisibleActions()) {
        this.scheduleRender();
      }
    }
  }

  private beginActionUpdate(actionId: string): number {
    const generation = ++this.nextUpdateGeneration;
    this.updateGenerations.set(actionId, generation);
    return generation;
  }

  private isActionUpdateCurrent(
    actionId: string,
    generation: number,
  ): boolean {
    return this.updateGenerations.get(actionId) === generation;
  }

  private forgetActionUpdate(actionId: string): void {
    this.updateGenerations.delete(actionId);
  }

  private isSnapshotCurrent(revision: number): boolean {
    return this.mediaSession.currentRevision === revision;
  }

  private getNowPlayingCacheKey(track: NowPlayingMessage | null): string {
    if (!track || !track.isPlaying) return "idle";
    const artists = track.artist?.join(", ") ?? "";
    return `${track.trackName}\0${artists}\0${track.thumbnail ?? ""}`;
  }

  private getAlbumArtGridCacheState(
    track: NowPlayingMessage | null,
    layoutKey: string,
  ): AlbumArtGridCacheState {
    return {
      layoutKey,
      sourceKey: track?.thumbnail ? trackIdentity(track) : "idle",
      thumbnail: track?.thumbnail,
    };
  }

  private albumArtGridCacheMatches(
    cached: AlbumArtGridCacheState | undefined,
    current: AlbumArtGridCacheState,
  ): boolean {
    return (
      cached?.layoutKey === current.layoutKey &&
      cached?.sourceKey === current.sourceKey &&
      cached.thumbnail === current.thumbnail
    );
  }

  private getAlbumArtGridLayout(
    action: KeyAction,
  ): KeyGridLayout | undefined {
    const dimension = this.albumArtGridDimensions.get(action.id);
    if (!dimension) return undefined;
    const gridSize = { columns: dimension, rows: dimension };
    const peerCoordinates = Array.from(
      this.albumArtGridActions.values(),
    )
      .filter(
        (candidate) =>
          candidate.device.id === action.device.id &&
          this.albumArtGridDimensions.get(candidate.id) === dimension,
      )
      .map((candidate) => candidate.coordinates);
    const origin = findCompleteKeyGridOrigin(
      action.device.size,
      action.coordinates,
      gridSize,
      peerCoordinates,
    );
    if (!origin) return undefined;

    return resolveKeyGridLayout(
      action.device,
      action.coordinates,
      gridSize,
      origin,
    );
  }

  private async updateNowPlayingAction(
    action: KeyAction,
    snapshot: MediaSnapshot,
  ): Promise<boolean> {
    const generation = this.beginActionUpdate(action.id);
    const isCurrent = () =>
      this.isSnapshotCurrent(snapshot.revision) &&
      this.isActionUpdateCurrent(action.id, generation) &&
      this.nowPlayingActions.has(action.id);

    if (!snapshot.track || !snapshot.track.isPlaying) {
      if (!isCurrent()) return false;
      await action.setTitle("\u266A");
      if (!isCurrent()) return false;
      await action.setImage(ACTION_IMAGE_PATH);
      return isCurrent();
    }

    const artists = snapshot.track.artist?.join(", ") || "Unknown";
    if (!isCurrent()) return false;
    await action.setTitle(
      `${snapshot.track.trackName || "Unknown"}\n${artists}`,
    );
    if (!isCurrent()) return false;

    if (snapshot.track.thumbnail) {
      try {
        await action.setImage(snapshot.track.thumbnail);
      } catch {
        if (!isCurrent()) return false;
        await action.setImage(ACTION_IMAGE_PATH);
      }
    } else {
      await action.setImage(ACTION_IMAGE_PATH);
    }

    return isCurrent();
  }

  private async updateAlbumArtGridAction(
    action: KeyAction,
    snapshot: MediaSnapshot,
    layout: KeyGridLayout | undefined = this.getAlbumArtGridLayout(action),
  ): Promise<boolean> {
    const generation = this.beginActionUpdate(action.id);
    const isCurrent = () =>
      this.isSnapshotCurrent(snapshot.revision) &&
      this.isActionUpdateCurrent(action.id, generation) &&
      this.albumArtGridActions.has(action.id);
    const tileIndex = layout
      ? keyGridTileIndex(action.coordinates, layout)
      : undefined;
    if (!layout || tileIndex === undefined) {
      if (!isCurrent()) return false;
      await action.setTitle("");
      if (!isCurrent()) return false;
      await action.setImage(ACTION_IMAGE_PATH);
      return false;
    }

    const state = this.getAlbumArtGridCacheState(
      snapshot.track,
      layout.cacheKey,
    );
    const tiles = await renderAlbumArtGrid(
      state.thumbnail,
      state.sourceKey,
      layout,
    );
    if (!isCurrent()) return false;
    await action.setTitle("");
    if (!isCurrent()) return false;
    const tile = tiles[tileIndex];
    if (!tile) throw new RangeError("Album-art grid tile is unavailable");
    await action.setImage(tile);
    return isCurrent();
  }

  private async updateAlbumArtGridActions(
    snapshot: MediaSnapshot,
    actions: Iterable<KeyAction> = this.albumArtGridActions.values(),
  ): Promise<void> {
    await Promise.all(
      Array.from(actions).map(async (action) => {
        const layout = this.getAlbumArtGridLayout(action);
        const albumArtGridState = this.getAlbumArtGridCacheState(
          snapshot.track,
          layout?.cacheKey ?? "invalid",
        );
        if (
          this.albumArtGridCacheMatches(
            this.albumArtGridCacheStates.get(action.id),
            albumArtGridState,
          )
        ) {
          return;
        }

        try {
          const updated = await this.updateAlbumArtGridAction(
            action,
            snapshot,
            layout,
          );
          if (updated) {
            this.albumArtGridCacheStates.set(action.id, albumArtGridState);
          } else {
            this.albumArtGridCacheStates.delete(action.id);
          }
        } catch (error) {
          this.albumArtGridCacheStates.delete(action.id);
          this.logger.error("Album Art Grid update error:", error);
        }
      }),
    );
  }

  private async createLcdImages(
    track: NowPlayingMessage | null,
  ): Promise<LcdImages> {
    try {
      return !track || !track.isPlaying
        ? await renderIdleLcd()
        : await renderLcd(track);
    } catch (error) {
      this.logger.error("Error rendering LCD images:", error);
      return renderFallbackLcd();
    }
  }

  private async setLcdImage(
    update: LcdUpdate,
    images: LcdImages,
    revision: number,
  ): Promise<void> {
    if (
      !this.isSnapshotCurrent(revision) ||
      !this.isActionUpdateCurrent(update.action.id, update.generation) ||
      !this.lcdActions.has(update.action.id)
    ) {
      return;
    }

    await update.action.setFeedback({ image: images[update.pane] });
  }

  private getLcdPaneAssignments(): ReadonlyMap<string, LcdPane> {
    return resolveLcdPaneAssignments(
      Array.from(this.lcdActions.values(), (action) => ({
        actionId: action.id,
        deviceId: action.device.id,
        column: action.coordinates.column,
      })),
    );
  }

  private async updateAllActions(snapshot: MediaSnapshot): Promise<void> {
    const nowPlayingCacheKey = this.getNowPlayingCacheKey(snapshot.track);
    const nowPlayingUpdates = Array.from(
      this.nowPlayingActions.values(),
    ).map(async (action) => {
      if (this.nowPlayingCacheKeys.get(action.id) === nowPlayingCacheKey) {
        return;
      }

      try {
        const updated = await this.updateNowPlayingAction(action, snapshot);
        if (updated) {
          this.nowPlayingCacheKeys.set(action.id, nowPlayingCacheKey);
        }
      } catch (error) {
        this.nowPlayingCacheKeys.delete(action.id);
        this.logger.error("Now Playing keypad update error:", error);
      }
    });

    const albumArtGridUpdate = this.updateAlbumArtGridActions(snapshot);
    const lcdUpdate = this.updateAllLcdActions(snapshot);
    await Promise.all([
      ...nowPlayingUpdates,
      albumArtGridUpdate,
      lcdUpdate,
    ]);
  }

  private async updateAllLcdActions(snapshot: MediaSnapshot): Promise<void> {
    await this.updateLcdActions(snapshot, this.lcdActions.values());
  }

  private async updateLcdActionsForDevice(
    deviceId: string,
    snapshot: MediaSnapshot,
  ): Promise<void> {
    await this.updateLcdActions(
      snapshot,
      Array.from(this.lcdActions.values()).filter(
        (action) => action.device.id === deviceId,
      ),
    );
  }

  private async updateLcdActions(
    snapshot: MediaSnapshot,
    actions: Iterable<DialAction>,
  ): Promise<void> {
    const paneAssignments = this.getLcdPaneAssignments();
    const updates: LcdUpdate[] = Array.from(actions, (action) => {
      const pane = paneAssignments.get(action.id);
      if (!pane) {
        throw new RangeError("LCD pane assignment is unavailable");
      }

      return {
        action,
        generation: this.beginActionUpdate(action.id),
        pane,
      };
    });
    if (updates.length === 0) return;

    const images = await this.createLcdImages(snapshot.track);
    await Promise.all(
      updates.map((update) =>
        this.setLcdImage(update, images, snapshot.revision).catch((error) =>
          this.logger.error("LCD update error:", error),
        ),
      ),
    );
  }
}
