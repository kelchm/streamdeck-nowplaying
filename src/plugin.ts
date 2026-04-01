import {
  streamDeck,
  SingletonAction,
  type KeyAction,
  type DialAction,
  type KeyDownEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
  type DidReceiveSettingsEvent,
  type DialRotateEvent,
} from "@elgato/streamdeck";
import { NowPlaying } from "node-nowplaying";
import type { NowPlayingMessage } from "node-nowplaying";
import { render, createBlank, createFallback } from "./renderer";

// --- Constants ---

/** Minimum ms between render cycles (throttle media events). */
const RENDER_THROTTLE_MS = 250;

type Position = "left" | "right";

type JsonValue = string | number | boolean | null | undefined | JsonValue[] | { [key: string]: JsonValue };

interface LcdSettings {
  [key: string]: JsonValue;
  position?: Position;
}

// --- State ---

let nowPlayingInstance: NowPlaying | null = null;
let currentTrackInfo: NowPlayingMessage | null = null;

const keypadContexts = new Set<KeyAction>();
const lcdContexts = new Set<DialAction<LcdSettings>>();
const lcdPositions = new Map<string, Position>();

/** Key used to detect whether a re-render is actually needed for keypads. */
let lastKeypadCacheKey = "";
/** Tracks last render timestamp for throttling. */
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let lastRenderTime = 0;

// --- Logging ---

const logger = streamDeck.logger.createScope("NowPlaying");

// --- Media monitoring ---

function initializeNowPlaying(): void {
  if (nowPlayingInstance) return;

  nowPlayingInstance = new NowPlaying((event: NowPlayingMessage) => {
    currentTrackInfo = event;
    scheduleRender();
  });

  nowPlayingInstance.subscribe().catch((err) => {
    logger.error("Failed to subscribe to media events:", err);
  });
}

function teardownNowPlaying(): void {
  if (!nowPlayingInstance) return;
  if (keypadContexts.size > 0 || lcdContexts.size > 0) return;

  nowPlayingInstance.unsubscribe().catch((err) => {
    logger.error("Error unsubscribing:", err);
  });
  nowPlayingInstance = null;
  currentTrackInfo = null;
}

// --- Throttled rendering ---

/**
 * Schedule a render pass. At most one render runs per RENDER_THROTTLE_MS.
 * If an event arrives while throttled, a trailing render is queued.
 */
function scheduleRender(): void {
  const now = Date.now();
  const elapsed = now - lastRenderTime;

  if (elapsed >= RENDER_THROTTLE_MS) {
    lastRenderTime = now;
    updateAllActions();
  } else if (!renderTimer) {
    renderTimer = setTimeout(() => {
      renderTimer = null;
      lastRenderTime = Date.now();
      updateAllActions();
    }, RENDER_THROTTLE_MS - elapsed);
  }
}

// --- Update helpers ---

function keypadCacheKey(info: NowPlayingMessage | null): string {
  if (!info || !info.isPlaying) return "idle";
  const artists = Array.isArray(info.artist)
    ? info.artist.join(", ")
    : (info.artist ?? "");
  return `${info.trackName}\0${artists}\0${info.thumbnail ?? ""}`;
}

async function updateKeypadAction(action: KeyAction): Promise<void> {
  if (!currentTrackInfo || !currentTrackInfo.isPlaying) {
    await action.setTitle("\u266A");
    await action.setImage("assets/action");
    return;
  }

  const { trackName, artist, thumbnail } = currentTrackInfo;
  const artists = Array.isArray(artist)
    ? artist.join(", ")
    : (artist ?? "Unknown");
  await action.setTitle(`${trackName || "Unknown"}\n${artists}`);

  if (thumbnail && thumbnail.length > 0) {
    try {
      await action.setImage(thumbnail);
    } catch {
      await action.setImage("assets/action");
    }
  } else {
    await action.setImage("assets/action");
  }
}

async function updateLCDAction(
  action: DialAction<LcdSettings>,
  position: Position,
): Promise<void> {
  if (!currentTrackInfo || !currentTrackInfo.isPlaying) {
    try {
      const image = await createBlank(position);
      await action.setFeedback({ image });
    } catch (err) {
      logger.error("Error setting blank LCD:", err);
    }
    return;
  }

  try {
    const image = await render(currentTrackInfo, position);
    await action.setFeedback({ image });
  } catch (err) {
    logger.error("Error rendering LCD:", err);
    try {
      const fallback = await createFallback(position);
      await action.setFeedback({ image: fallback });
    } catch (fbErr) {
      logger.error("Error setting fallback:", fbErr);
    }
  }
}

/**
 * Update all visible actions. Keypads are skipped if the cache key
 * hasn't changed (same track, same art). LCDs always re-render
 * because the progress bar is time-dependent.
 */
function updateAllActions(): void {
  // Keypads: skip if nothing visually changed
  const newKeypadKey = keypadCacheKey(currentTrackInfo);
  if (newKeypadKey !== lastKeypadCacheKey) {
    lastKeypadCacheKey = newKeypadKey;
    const keypadUpdates = Array.from(keypadContexts).map((action) =>
      updateKeypadAction(action).catch((err) =>
        logger.error("Keypad update error:", err),
      ),
    );
    Promise.all(keypadUpdates);
  }

  // LCDs: always update (progress bar changes)
  const lcdUpdates = Array.from(lcdContexts).map((action) => {
    const position = lcdPositions.get(action.id) ?? "left";
    return updateLCDAction(action, position).catch((err) =>
      logger.error("LCD update error:", err),
    );
  });
  Promise.all(lcdUpdates);
}

// --- Action registration ---

class KeypadAction extends SingletonAction {
  override readonly manifestId = "com.streamdeck.nowplaying.display";

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    keypadContexts.add(ev.action as KeyAction);
    initializeNowPlaying();
    await updateKeypadAction(ev.action as KeyAction);
  }

  override async onWillDisappear(ev: WillDisappearEvent): Promise<void> {
    keypadContexts.delete(ev.action as KeyAction);
    teardownNowPlaying();
  }

  override async onKeyDown(_ev: KeyDownEvent): Promise<void> {
    if (nowPlayingInstance) {
      await nowPlayingInstance.playPause().catch((err) => {
        logger.error("Error toggling playback:", err);
      });
    }
  }
}

class LCDAction extends SingletonAction<LcdSettings> {
  override readonly manifestId = "com.streamdeck.nowplaying.lcd";

  override async onWillAppear(
    ev: WillAppearEvent<LcdSettings>,
  ): Promise<void> {
    const action = ev.action as DialAction<LcdSettings>;
    const position = (ev.payload.settings?.position as Position) ?? "left";
    lcdPositions.set(action.id, position);
    lcdContexts.add(action);
    initializeNowPlaying();
    await updateLCDAction(action, position);
  }

  override async onWillDisappear(
    ev: WillDisappearEvent<LcdSettings>,
  ): Promise<void> {
    const action = ev.action as DialAction<LcdSettings>;
    lcdContexts.delete(action);
    lcdPositions.delete(action.id);
    teardownNowPlaying();
  }

  override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<LcdSettings>,
  ): Promise<void> {
    const action = ev.action as DialAction<LcdSettings>;
    const position = (ev.payload.settings?.position as Position) ?? "left";
    lcdPositions.set(action.id, position);
    await updateLCDAction(action, position);
  }

  override async onDialRotate(
    ev: DialRotateEvent<LcdSettings>,
  ): Promise<void> {
    if (!nowPlayingInstance) return;
    const ticks = ev.payload.ticks;
    const seekMs = ticks > 0 ? 5000 : -5000;
    const current = currentTrackInfo?.trackProgress ?? 0;
    await nowPlayingInstance.seekTo(current + seekMs).catch((err) => {
      logger.error("Error seeking:", err);
    });
  }
}

// --- Start ---

streamDeck.actions.registerAction(new KeypadAction());
streamDeck.actions.registerAction(new LCDAction());
streamDeck.connect();
