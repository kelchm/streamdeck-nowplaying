import sharp from "sharp";
import type { NowPlayingMessage } from "node-nowplaying";

// --- Constants ---

const DIAL_WIDTH = 200;
const LCD_HEIGHT = 100;
const ARTWORK_SIZE = 100;
const PADDING = 8;
const TEXT_X = ARTWORK_SIZE + PADDING;
const TEXT_AREA_WIDTH = DIAL_WIDTH - PADDING; // text area within single dial
const BAR_WIDTH = TEXT_AREA_WIDTH - PADDING * 2;
const BAR_HEIGHT = 5;
const BAR_Y = 75;
const BAR_RADIUS = 1;

const COLOR_BG = "#000000";
const COLOR_TEXT = "#ffffff";
const COLOR_TEXT_SECONDARY = "#B3B3B3";
const COLOR_BAR_BG = "#404040";
const COLOR_BAR_FILL = "#1DB954";

type Position = "left" | "right";

// --- Caches ---

/** Cache key for the last rendered album art thumbnail. */
let cachedThumbnailSrc: string | undefined;
/** The processed 100x100 PNG buffer for the current thumbnail. */
let cachedArtBuffer: Buffer | undefined;

/** Cache key: "trackName\0artist" */
let cachedTextKey: string | undefined;
/** The rendered SVG string for title + artist (no progress bar). */
let cachedTextSvg: string | undefined;

// --- Helpers ---

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars
    ? text.substring(0, maxChars - 3) + "..."
    : text;
}

function extractImageBuffer(dataUrl: string): Buffer {
  if (dataUrl.startsWith("data:")) {
    return Buffer.from(dataUrl.split(",")[1], "base64");
  }
  return Buffer.from(dataUrl, "base64");
}

function artistString(artist: string | string[] | undefined): string {
  if (Array.isArray(artist)) return artist.join(", ");
  return artist || "Unknown Artist";
}

// --- SVG builders ---

function buildTextSvg(trackName: string, artist: string): string {
  return `<svg width="${TEXT_AREA_WIDTH}" height="${LCD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <style>
    .title { font-family: Arial, sans-serif; font-size: 20px; fill: ${COLOR_TEXT}; }
    .artist { font-family: Arial, sans-serif; font-size: 16px; fill: ${COLOR_TEXT_SECONDARY}; }
  </style>
  <text x="0" y="27" class="title">${escapeXml(truncate(trackName, 28))}</text>
  <text x="0" y="55" class="artist">${escapeXml(truncate(artist, 32))}</text>
</svg>`;
}

function buildProgressBarSvg(
  duration: number | undefined,
  currentTime: number | undefined,
): string {
  const progressWidth =
    duration && duration > 0 && currentTime != null
      ? Math.round((currentTime / duration) * BAR_WIDTH)
      : 0;

  return `<svg width="${TEXT_AREA_WIDTH}" height="${LCD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="${BAR_Y}" width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${BAR_RADIUS}" fill="${COLOR_BAR_BG}"/>
  ${progressWidth > 0 ? `<rect x="0" y="${BAR_Y}" width="${progressWidth}" height="${BAR_HEIGHT}" rx="${BAR_RADIUS}" fill="${COLOR_BAR_FILL}"/>` : ""}
</svg>`;
}

function buildBlankArtSvg(): string {
  return `<svg width="${ARTWORK_SIZE}" height="${LCD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${ARTWORK_SIZE}" height="${LCD_HEIGHT}" fill="#1a1a1a"/>
  <rect x="35" y="35" width="10" height="30" fill="white" opacity="0.6"/>
  <rect x="55" y="35" width="10" height="30" fill="white" opacity="0.6"/>
</svg>`;
}

// --- Render functions ---

/**
 * Process the thumbnail into a 100x100 PNG buffer, with caching.
 * Returns undefined if no thumbnail or processing fails.
 */
async function processArtwork(
  thumbnail: string | undefined,
): Promise<Buffer | undefined> {
  if (!thumbnail) return undefined;

  // Cache hit: same thumbnail source string
  if (thumbnail === cachedThumbnailSrc && cachedArtBuffer) {
    return cachedArtBuffer;
  }

  try {
    const raw = extractImageBuffer(thumbnail);
    const buffer = await sharp(raw)
      .resize(ARTWORK_SIZE, ARTWORK_SIZE, { fit: "cover", position: "center" })
      .png()
      .toBuffer();

    cachedThumbnailSrc = thumbnail;
    cachedArtBuffer = buffer;
    return buffer;
  } catch {
    return undefined;
  }
}

/**
 * Get the text SVG for a track, with caching.
 * Only regenerated when track name or artist changes.
 */
function getTextSvg(trackName: string, artist: string): string {
  const key = `${trackName}\0${artist}`;
  if (key === cachedTextKey && cachedTextSvg) {
    return cachedTextSvg;
  }
  const svg = buildTextSvg(trackName, artist);
  cachedTextKey = key;
  cachedTextSvg = svg;
  return svg;
}

/**
 * Render a single 200x100 dial image for the given track info and position.
 * Only renders the requested half — no full-canvas-then-crop.
 */
export async function render(
  trackInfo: NowPlayingMessage,
  position: Position,
): Promise<string> {
  try {
    const composites: sharp.OverlayOptions[] = [];

    if (position === "left") {
      // Left dial: album art (100x100) + beginning of text area
      const artBuffer = await processArtwork(trackInfo.thumbnail);
      if (artBuffer) {
        composites.push({ input: artBuffer, left: 0, top: 0 });
      }

      // Text + progress bar, offset to start after artwork
      const title = trackInfo.trackName || "Unknown Track";
      const artist = artistString(trackInfo.artist);
      const textSvg = getTextSvg(title, artist);
      composites.push({ input: Buffer.from(textSvg), left: TEXT_X, top: 0 });

      const progressSvg = buildProgressBarSvg(
        trackInfo.trackDuration,
        trackInfo.trackProgress,
      );
      composites.push({
        input: Buffer.from(progressSvg),
        left: TEXT_X,
        top: 0,
      });
    } else {
      // Right dial: continuation of text area (already handled by left in the
      // two-dial layout). Show a simplified view with just track info.
      const title = trackInfo.trackName || "Unknown Track";
      const artist = artistString(trackInfo.artist);
      const textSvg = getTextSvg(title, artist);
      composites.push({ input: Buffer.from(textSvg), left: PADDING, top: 0 });

      const progressSvg = buildProgressBarSvg(
        trackInfo.trackDuration,
        trackInfo.trackProgress,
      );
      composites.push({
        input: Buffer.from(progressSvg),
        left: PADDING,
        top: 0,
      });
    }

    const result = await sharp({
      create: {
        width: DIAL_WIDTH,
        height: LCD_HEIGHT,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .composite(composites)
      .jpeg({ quality: 80 })
      .toBuffer();

    return `data:image/jpeg;base64,${result.toString("base64")}`;
  } catch {
    return createFallback(position);
  }
}

/**
 * Create an idle/no-track-playing image for a single dial.
 */
export async function createBlank(position: Position): Promise<string> {
  try {
    const composites: sharp.OverlayOptions[] = [];

    if (position === "left") {
      composites.push({
        input: Buffer.from(buildBlankArtSvg()),
        left: 0,
        top: 0,
      });

      const textSvg = buildTextSvg("No track playing", "Start playing music");
      composites.push({ input: Buffer.from(textSvg), left: TEXT_X, top: 0 });

      const barSvg = buildProgressBarSvg(undefined, undefined);
      composites.push({ input: Buffer.from(barSvg), left: TEXT_X, top: 0 });
    } else {
      const textSvg = buildTextSvg("No track playing", "Start playing music");
      composites.push({
        input: Buffer.from(textSvg),
        left: PADDING,
        top: 0,
      });

      const barSvg = buildProgressBarSvg(undefined, undefined);
      composites.push({ input: Buffer.from(barSvg), left: PADDING, top: 0 });
    }

    const result = await sharp({
      create: {
        width: DIAL_WIDTH,
        height: LCD_HEIGHT,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .composite(composites)
      .jpeg({ quality: 80 })
      .toBuffer();

    return `data:image/jpeg;base64,${result.toString("base64")}`;
  } catch {
    return createFallback(position);
  }
}

/**
 * Minimal fallback image when everything else fails.
 */
export async function createFallback(position: Position): Promise<string> {
  const message = position === "left" ? "\u266A" : "No Track";
  const fontSize = position === "left" ? 40 : 14;

  const svg = `<svg width="${DIAL_WIDTH}" height="${LCD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${DIAL_WIDTH}" height="${LCD_HEIGHT}" fill="black"/>
  <text x="100" y="55" font-family="Arial" font-size="${fontSize}" fill="#666666" text-anchor="middle">${message}</text>
</svg>`;

  const result = await sharp(Buffer.from(svg)).png().toBuffer();
  return `data:image/png;base64,${result.toString("base64")}`;
}
