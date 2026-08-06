import {
  streamDeck,
  SingletonAction,
  type DialAction,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type KeyAction,
  type KeyDownEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { NowPlaying } from "node-nowplaying";
import type { NowPlayingMessage } from "node-nowplaying";
import {
  albumArtGridTileIndex,
  createBlank,
  createFallback,
  render,
  renderAlbumArtGrid,
} from "./renderer.js";

// --- Constants ---

/** Maximum render frequency for media events and the LCD progress clock. */
const RENDER_INTERVAL_MS = 250;
const SUBSCRIBE_RETRY_MS = 2_000;
const SEEK_STEP_MS = 5_000;

type Position = "left" | "right";

type JsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | JsonValue[]
  | { [key: string]: JsonValue };

interface LcdSettings {
  [key: string]: JsonValue;
  position?: Position;
}

interface AlbumArtGridCacheState {
  sourceKey: string;
  thumbnail: string | undefined;
}

// --- State ---

let nowPlayingInstance: NowPlaying | null = null;
let currentTrackInfo: NowPlayingMessage | null = null;
let currentTrackReceivedAt = 0;
let mediaRevision = 0;

// The SDK constructs a new ActionContext for willDisappear, so contexts must
// be keyed by their stable IDs rather than stored by object identity.
const keypadContexts = new Map<string, KeyAction>();
const albumArtGridContexts = new Map<string, KeyAction>();
const lcdContexts = new Map<string, DialAction<LcdSettings>>();
const lcdPositions = new Map<string, Position>();
const keypadCacheKeys = new Map<string, string>();
const albumArtGridCacheStates = new Map<string, AlbumArtGridCacheState>();
const actionUpdateGenerations = new Map<string, number>();
let nextActionUpdateGeneration = 0;

let lifecycleQueue: Promise<void> = Promise.resolve();
let subscribeRetryTimer: ReturnType<typeof setTimeout> | null = null;

let renderTimer: ReturnType<typeof setTimeout> | null = null;
let progressTimer: ReturnType<typeof setInterval> | null = null;
let renderInFlight = false;
let renderRequested = false;
let lastRenderStartedAt = 0;

let pendingSeekTarget: number | undefined;
let pendingSeekTrack = "";
let lastSeekCommandAt = 0;

// --- Logging ---

const logger = streamDeck.logger.createScope("NowPlaying");

// --- Shared helpers ---

function hasVisibleActions(): boolean {
  return (
    keypadContexts.size > 0 ||
    albumArtGridContexts.size > 0 ||
    lcdContexts.size > 0
  );
}

function parsePosition(value: unknown): Position {
  return value === "right" ? "right" : "left";
}

function trackIdentity(info: NowPlayingMessage | null): string {
  if (!info) return "";
  return info.id ?? `${info.trackName}\0${info.artist?.join(",") ?? ""}`;
}

function timeUnitsPerMillisecond(): number {
  // node-nowplaying exposes platform-native timeline units: Windows uses
  // 100-nanosecond ticks, Linux uses microseconds, and macOS uses milliseconds.
  if (process.platform === "win32") return 10_000;
  if (process.platform === "linux") return 1_000;
  return 1;
}

function beginActionUpdate(actionId: string): number {
  const generation = ++nextActionUpdateGeneration;
  actionUpdateGenerations.set(actionId, generation);
  return generation;
}

function isCurrentActionUpdate(actionId: string, generation: number): boolean {
  return actionUpdateGenerations.get(actionId) === generation;
}

function queueLifecycle(operation: () => Promise<void>): Promise<void> {
  lifecycleQueue = lifecycleQueue.then(operation, operation);
  return lifecycleQueue;
}

// --- Media monitoring ---

function scheduleSubscriptionRetry(): void {
  if (subscribeRetryTimer || !hasVisibleActions()) return;

  subscribeRetryTimer = setTimeout(() => {
    subscribeRetryTimer = null;
    void initializeNowPlaying();
  }, SUBSCRIBE_RETRY_MS);
}

function initializeNowPlaying(): Promise<void> {
  return queueLifecycle(async () => {
    if (nowPlayingInstance || !hasVisibleActions()) return;

    let instance: NowPlaying;
    try {
      instance = new NowPlaying((event: NowPlayingMessage) => {
        if (nowPlayingInstance !== instance || !hasVisibleActions()) return;

        const identity = trackIdentity(event);
        if (
          identity !== pendingSeekTrack ||
          Date.now() - lastSeekCommandAt > 1_000
        ) {
          pendingSeekTarget = event.trackProgress;
          pendingSeekTrack = identity;
        }

        currentTrackInfo = event;
        currentTrackReceivedAt = Date.now();
        mediaRevision += 1;
        scheduleRender();
      });
    } catch (err) {
      logger.error("Failed to create media monitor:", err);
      scheduleSubscriptionRetry();
      return;
    }

    nowPlayingInstance = instance;
    try {
      await instance.subscribe();
    } catch (err) {
      if (nowPlayingInstance === instance) nowPlayingInstance = null;
      logger.error("Failed to subscribe to media events:", err);
      try {
        await instance.unsubscribe();
      } catch {
        // The failed subscription may not have allocated anything to release.
      }
      scheduleSubscriptionRetry();
    }
  });
}

function teardownNowPlaying(): Promise<void> {
  if (hasVisibleActions()) return Promise.resolve();

  if (subscribeRetryTimer) {
    clearTimeout(subscribeRetryTimer);
    subscribeRetryTimer = null;
  }
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }

  renderRequested = false;
  mediaRevision += 1;

  return queueLifecycle(async () => {
    // An action may have appeared while teardown was waiting in the queue.
    if (hasVisibleActions()) {
      ensureProgressTimer();
      scheduleRender();
      return;
    }

    currentTrackInfo = null;
    currentTrackReceivedAt = 0;
    keypadCacheKeys.clear();
    albumArtGridCacheStates.clear();
    pendingSeekTarget = undefined;
    pendingSeekTrack = "";

    const instance = nowPlayingInstance;
    nowPlayingInstance = null;
    if (!instance) return;

    try {
      await instance.unsubscribe();
    } catch (err) {
      logger.error("Error unsubscribing from media events:", err);
    }
  });
}

function ensureProgressTimer(): void {
  if (progressTimer) return;

  progressTimer = setInterval(() => {
    if (currentTrackInfo?.isPlaying && lcdContexts.size > 0) {
      scheduleRender();
    }
  }, RENDER_INTERVAL_MS);
}

function stopProgressTimerIfUnused(): void {
  if (lcdContexts.size === 0 && progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
}

// --- Serialized, throttled rendering ---

function scheduleRender(): void {
  renderRequested = true;
  if (renderInFlight || renderTimer) return;

  const elapsed = Date.now() - lastRenderStartedAt;
  const delay = Math.max(0, RENDER_INTERVAL_MS - elapsed);
  renderTimer = setTimeout(() => {
    renderTimer = null;
    void runRenderPass();
  }, delay);
}

async function runRenderPass(): Promise<void> {
  if (renderInFlight || !renderRequested || !hasVisibleActions()) return;

  renderRequested = false;
  renderInFlight = true;
  lastRenderStartedAt = Date.now();
  const revision = mediaRevision;
  const snapshot = currentTrackSnapshot();

  try {
    await updateAllActions(snapshot, revision);
  } catch (err) {
    logger.error("Render pass failed:", err);
  } finally {
    renderInFlight = false;
    if (renderRequested && hasVisibleActions()) scheduleRender();
  }
}

function currentTrackSnapshot(): NowPlayingMessage | null {
  const info = currentTrackInfo;
  if (!info) return null;
  if (!info.isPlaying || info.trackProgress == null) return { ...info };

  const elapsedMs = Math.max(0, Date.now() - currentTrackReceivedAt);
  const rate = info.playbackRate ?? 1;
  const projected =
    info.trackProgress + elapsedMs * rate * timeUnitsPerMillisecond();
  const progress =
    info.trackDuration == null
      ? projected
      : Math.min(info.trackDuration, projected);

  return { ...info, trackProgress: progress };
}

// --- Update helpers ---

function keypadCacheKey(info: NowPlayingMessage | null): string {
  if (!info || !info.isPlaying) return "idle";
  const artists = info.artist?.join(", ") ?? "";
  return `${info.trackName}\0${artists}\0${info.thumbnail ?? ""}`;
}

function albumArtGridCacheState(
  info: NowPlayingMessage | null,
): AlbumArtGridCacheState {
  return {
    sourceKey: info?.thumbnail ? trackIdentity(info) : "idle",
    thumbnail: info?.thumbnail,
  };
}

function albumArtGridCacheMatches(
  cached: AlbumArtGridCacheState | undefined,
  current: AlbumArtGridCacheState,
): boolean {
  return (
    cached?.sourceKey === current.sourceKey &&
    cached.thumbnail === current.thumbnail
  );
}

async function updateKeypadAction(
  action: KeyAction,
  info: NowPlayingMessage | null,
  revision: number,
): Promise<boolean> {
  const generation = beginActionUpdate(action.id);
  const isCurrent = () =>
    revision === mediaRevision &&
    isCurrentActionUpdate(action.id, generation) &&
    keypadContexts.has(action.id);

  if (!info || !info.isPlaying) {
    if (!isCurrent()) return false;
    await action.setTitle("\u266A");
    if (!isCurrent()) return false;
    await action.setImage("assets/action");
    return isCurrent();
  }

  const artists = info.artist?.join(", ") || "Unknown";
  if (!isCurrent()) return false;
  await action.setTitle(`${info.trackName || "Unknown"}\n${artists}`);
  if (!isCurrent()) return false;

  if (info.thumbnail) {
    try {
      await action.setImage(info.thumbnail);
    } catch {
      if (!isCurrent()) return false;
      await action.setImage("assets/action");
    }
  } else {
    await action.setImage("assets/action");
  }

  return isCurrent();
}

async function updateAlbumArtGridAction(
  action: KeyAction,
  info: NowPlayingMessage | null,
  revision: number,
): Promise<boolean> {
  const tileIndex = albumArtGridTileIndex(action.coordinates);
  if (tileIndex == null) {
    logger.warn("Album Art 4x4 action has no valid physical coordinates");
    await action.showAlert();
    return false;
  }

  const generation = beginActionUpdate(action.id);
  const state = albumArtGridCacheState(info);
  const tiles = await renderAlbumArtGrid(state.thumbnail, state.sourceKey);
  const isCurrent = () =>
    revision === mediaRevision &&
    isCurrentActionUpdate(action.id, generation) &&
    albumArtGridContexts.has(action.id);

  if (!isCurrent()) return false;
  await action.setTitle("");
  if (!isCurrent()) return false;
  await action.setImage(tiles[tileIndex]);
  return isCurrent();
}

async function createLCDImage(
  info: NowPlayingMessage | null,
  position: Position,
): Promise<string> {
  try {
    return !info || !info.isPlaying
      ? await createBlank(position)
      : await render(info, position);
  } catch (err) {
    logger.error(`Error rendering ${position} LCD image:`, err);
    return createFallback(position);
  }
}

async function setLCDImage(
  action: DialAction<LcdSettings>,
  image: string,
  revision: number,
  generation: number,
): Promise<void> {
  if (
    revision !== mediaRevision ||
    !isCurrentActionUpdate(action.id, generation) ||
    !lcdContexts.has(action.id)
  ) {
    return;
  }
  await action.setFeedback({ image });
}

async function updateLCDAction(
  action: DialAction<LcdSettings>,
  position: Position,
  info: NowPlayingMessage | null,
  revision: number,
): Promise<void> {
  const generation = beginActionUpdate(action.id);
  const image = await createLCDImage(info, position);
  await setLCDImage(action, image, revision, generation);
}

async function updateAllActions(
  info: NowPlayingMessage | null,
  revision: number,
): Promise<void> {
  const key = keypadCacheKey(info);
  const keypadUpdates = Array.from(keypadContexts.values()).map(
    async (action) => {
      if (keypadCacheKeys.get(action.id) === key) return;
      try {
        const updated = await updateKeypadAction(action, info, revision);
        if (updated) keypadCacheKeys.set(action.id, key);
      } catch (err) {
        keypadCacheKeys.delete(action.id);
        logger.error("Keypad update error:", err);
      }
    },
  );

  // Render each unique dial position once, then broadcast it to every matching
  // action. This keeps paired displays identical and avoids duplicate Sharp work.
  const lcdUpdates = (["left", "right"] as const).map(async (position) => {
    const actions = Array.from(lcdContexts.values()).filter(
      (action) => (lcdPositions.get(action.id) ?? "left") === position,
    );
    if (actions.length === 0) return;

    const generations = new Map(
      actions.map((action) => [action.id, beginActionUpdate(action.id)]),
    );
    const image = await createLCDImage(info, position);
    await Promise.all(
      actions.map((action) =>
        setLCDImage(
          action,
          image,
          revision,
          generations.get(action.id)!,
        ).catch((err) => logger.error("LCD update error:", err)),
      ),
    );
  });

  const gridState = albumArtGridCacheState(info);
  const albumArtGridUpdates = Array.from(
    albumArtGridContexts.values(),
  ).map(async (action) => {
    if (albumArtGridCacheMatches(albumArtGridCacheStates.get(action.id), gridState)) {
      return;
    }
    try {
      const updated = await updateAlbumArtGridAction(action, info, revision);
      if (updated) albumArtGridCacheStates.set(action.id, gridState);
    } catch (err) {
      albumArtGridCacheStates.delete(action.id);
      logger.error("Album Art 4x4 update error:", err);
    }
  });

  await Promise.all([
    ...keypadUpdates,
    ...lcdUpdates,
    ...albumArtGridUpdates,
  ]);
}

// --- Action registration ---

class KeypadAction extends SingletonAction {
  override readonly manifestId = "com.streamdeck.nowplaying.display";

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    const action = ev.action as KeyAction;
    keypadContexts.set(action.id, action);
    await initializeNowPlaying();
    await updateKeypadAction(action, currentTrackSnapshot(), mediaRevision);
  }

  override async onWillDisappear(ev: WillDisappearEvent): Promise<void> {
    const id = ev.action.id;
    keypadContexts.delete(id);
    keypadCacheKeys.delete(id);
    actionUpdateGenerations.delete(id);
    await teardownNowPlaying();
  }

  override async onKeyDown(_ev: KeyDownEvent): Promise<void> {
    if (!nowPlayingInstance) return;
    try {
      await nowPlayingInstance.playPause();
    } catch (err) {
      logger.error("Error toggling playback:", err);
    }
  }
}

class AlbumArtGridAction extends SingletonAction {
  override readonly manifestId =
    "com.streamdeck.nowplaying.album-art-grid";

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    const action = ev.action as KeyAction;
    albumArtGridContexts.set(action.id, action);

    if (action.device.size.rows < 4 || action.device.size.columns < 4) {
      logger.warn(
        "Album Art 4x4 requires a device with at least four rows and columns",
      );
      await action.showAlert();
    }

    await initializeNowPlaying();
    const info = currentTrackSnapshot();
    const revision = mediaRevision;
    const updated = await updateAlbumArtGridAction(action, info, revision);
    if (updated) {
      albumArtGridCacheStates.set(action.id, albumArtGridCacheState(info));
    }
  }

  override async onWillDisappear(ev: WillDisappearEvent): Promise<void> {
    const id = ev.action.id;
    albumArtGridContexts.delete(id);
    albumArtGridCacheStates.delete(id);
    actionUpdateGenerations.delete(id);
    await teardownNowPlaying();
  }

  override async onKeyDown(_ev: KeyDownEvent): Promise<void> {
    if (!nowPlayingInstance) return;
    try {
      await nowPlayingInstance.playPause();
    } catch (err) {
      logger.error("Error toggling playback:", err);
    }
  }
}

class LCDAction extends SingletonAction<LcdSettings> {
  override readonly manifestId = "com.streamdeck.nowplaying.lcd";

  override async onWillAppear(
    ev: WillAppearEvent<LcdSettings>,
  ): Promise<void> {
    const action = ev.action as DialAction<LcdSettings>;
    const position = parsePosition(ev.payload.settings?.position);
    lcdContexts.set(action.id, action);
    lcdPositions.set(action.id, position);
    ensureProgressTimer();
    await initializeNowPlaying();
    await updateLCDAction(
      action,
      position,
      currentTrackSnapshot(),
      mediaRevision,
    );
  }

  override async onWillDisappear(
    ev: WillDisappearEvent<LcdSettings>,
  ): Promise<void> {
    const id = ev.action.id;
    lcdContexts.delete(id);
    lcdPositions.delete(id);
    actionUpdateGenerations.delete(id);
    stopProgressTimerIfUnused();
    await teardownNowPlaying();
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<LcdSettings>,
  ): Promise<void> {
    const action = ev.action as DialAction<LcdSettings>;
    const position = parsePosition(ev.payload.settings?.position);
    lcdPositions.set(action.id, position);
    await updateLCDAction(
      action,
      position,
      currentTrackSnapshot(),
      mediaRevision,
    );
  }

  override async onDialRotate(
    ev: DialRotateEvent<LcdSettings>,
  ): Promise<void> {
    if (!nowPlayingInstance || ev.payload.ticks === 0) return;

    const info = currentTrackInfo;
    const identity = trackIdentity(info);
    const base =
      pendingSeekTrack === identity && pendingSeekTarget != null
        ? pendingSeekTarget
        : (info?.trackProgress ?? 0);
    const delta =
      ev.payload.ticks * SEEK_STEP_MS * timeUnitsPerMillisecond();
    const unclampedTarget = base + delta;
    const target = Math.max(
      0,
      info?.trackDuration == null
        ? unclampedTarget
        : Math.min(info.trackDuration, unclampedTarget),
    );

    pendingSeekTarget = target;
    pendingSeekTrack = identity;
    lastSeekCommandAt = Date.now();

    try {
      // Despite its positionMs name, node-nowplaying 0.1.0 passes through the
      // platform-native timeline unit used by trackProgress.
      await nowPlayingInstance.seekTo(target);
    } catch (err) {
      logger.error("Error seeking:", err);
    }
  }
}

// --- Start ---

streamDeck.actions.registerAction(new KeypadAction());
streamDeck.actions.registerAction(new AlbumArtGridAction());
streamDeck.actions.registerAction(new LCDAction());
streamDeck.connect();
