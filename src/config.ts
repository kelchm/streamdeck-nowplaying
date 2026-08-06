export const ACTION_IDS = {
  albumArtGrid2x2: "com.streamdeck.nowplaying.album-art-grid-2x2",
  albumArtGrid3x3: "com.streamdeck.nowplaying.album-art-grid-3x3",
  albumArtGrid4x4: "com.streamdeck.nowplaying.album-art-grid",
  lcd: "com.streamdeck.nowplaying.lcd",
  nowPlaying: "com.streamdeck.nowplaying.display",
} as const;

export const ACTION_IMAGE_PATH = "assets/action";
export const RENDER_INTERVAL_MS = 250;
export const SUBSCRIPTION_RETRY_MS = 2_000;
export const SEEK_STEP_MS = 5_000;
export const SEEK_EVENT_GRACE_MS = 1_000;
