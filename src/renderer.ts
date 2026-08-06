import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import sharp, { type OverlayOptions } from "sharp";
import type { NowPlayingMessage } from "node-nowplaying";

// --- Constants ---

const FULL_WIDTH = 400;
const DIAL_WIDTH = 200;
const LCD_HEIGHT = 100;
const ARTWORK_SIZE = 100;
const PADDING = 8;
const TEXT_X = ARTWORK_SIZE + PADDING;
const TEXT_AREA_WIDTH = FULL_WIDTH - TEXT_X - PADDING;
const BAR_WIDTH = TEXT_AREA_WIDTH - PADDING;
const BAR_HEIGHT = 5;
const BAR_Y = 75;
const BAR_RADIUS = 1;
const ALBUM_ART_GRID_SIZE = 4;
const KEY_IMAGE_SIZE = 144;
const ALBUM_ART_CANVAS_SIZE = ALBUM_ART_GRID_SIZE * KEY_IMAGE_SIZE;

const COLOR_TEXT = "#ffffff";
const COLOR_TEXT_SECONDARY = "#B3B3B3";
const COLOR_BAR_BG = "#404040";
const COLOR_BAR_FILL = "#1DB954";

type Position = "left" | "right";

// --- Caches ---

let cachedThumbnailSrc: string | undefined;
let cachedArtBuffer: Buffer | undefined;
let pendingArtworkSrc: string | undefined;
let pendingArtwork: Promise<Buffer | undefined> | undefined;

let cachedTextKey: string | undefined;
let cachedTextSvg: string | undefined;

let cachedGridSourceKey: string | null | undefined;
let cachedGridThumbnail: string | undefined;
let cachedGridTiles: readonly string[] | undefined;
let pendingGridSourceKey: string | null | undefined;
let pendingGridThumbnail: string | undefined;
let pendingGridRender: Promise<readonly string[]> | undefined;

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
    ? `${text.substring(0, maxChars - 3)}...`
    : text;
}

function imageInput(source: string): Buffer | string {
  if (source.startsWith("data:")) {
    const comma = source.indexOf(",");
    if (comma < 0) throw new Error("Invalid artwork data URL");
    return Buffer.from(source.slice(comma + 1), "base64");
  }
  if (source.startsWith("file:")) return fileURLToPath(source);
  if (isAbsolute(source) && existsSync(source)) return source;
  return Buffer.from(source, "base64");
}

function artistString(artist: string[] | undefined): string {
  return artist?.join(", ") || "Unknown Artist";
}

async function cropDial(
  fullCanvas: Buffer,
  position: Position,
): Promise<string> {
  const result = await sharp(fullCanvas, {
    raw: { width: FULL_WIDTH, height: LCD_HEIGHT, channels: 3 },
  })
    .extract({
      left: position === "left" ? 0 : DIAL_WIDTH,
      top: 0,
      width: DIAL_WIDTH,
      height: LCD_HEIGHT,
    })
    .jpeg({ quality: 80 })
    .toBuffer();

  return `data:image/jpeg;base64,${result.toString("base64")}`;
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
      ? Math.max(
          0,
          Math.min(BAR_WIDTH, Math.round((currentTime / duration) * BAR_WIDTH)),
        )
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

function buildBlankAlbumArtGridSvg(): string {
  const center = ALBUM_ART_CANVAS_SIZE / 2;

  return `<svg width="${ALBUM_ART_CANVAS_SIZE}" height="${ALBUM_ART_CANVAS_SIZE}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${ALBUM_ART_CANVAS_SIZE}" height="${ALBUM_ART_CANVAS_SIZE}" fill="#0b0b0b"/>
  <circle cx="${center}" cy="${center}" r="108" fill="#181818" stroke="#343434" stroke-width="10"/>
  <path d="M ${center + 32} ${center - 84} L ${center + 90} ${center - 98}
           V ${center - 67} L ${center + 49} ${center - 57} V ${center + 53}
           C ${center + 49} ${center + 77}, ${center + 26} ${center + 97}, ${center - 2} ${center + 97}
           C ${center - 26} ${center + 97}, ${center - 44} ${center + 84}, ${center - 44} ${center + 65}
           C ${center - 44} ${center + 43}, ${center - 20} ${center + 25}, ${center + 6} ${center + 25}
           C ${center + 16} ${center + 25}, ${center + 25} ${center + 27}, ${center + 32} ${center + 31} Z"
        fill="#777777"/>
</svg>`;
}

// --- Cached render inputs ---

async function processArtwork(
  thumbnail: string | undefined,
): Promise<Buffer | undefined> {
  if (!thumbnail) return undefined;
  if (thumbnail === cachedThumbnailSrc && cachedArtBuffer) {
    return cachedArtBuffer;
  }
  if (thumbnail === pendingArtworkSrc && pendingArtwork) {
    return pendingArtwork;
  }

  pendingArtworkSrc = thumbnail;
  const artworkPromise = sharp(imageInput(thumbnail))
    .rotate()
    .resize(ARTWORK_SIZE, ARTWORK_SIZE, {
      fit: "cover",
      position: "center",
    })
    .png()
    .toBuffer()
    .then<Buffer | undefined>((buffer) => {
      if (pendingArtwork === artworkPromise) {
        cachedThumbnailSrc = thumbnail;
        cachedArtBuffer = buffer;
      }
      return buffer;
    })
    .catch(() => undefined)
    .finally(() => {
      if (pendingArtwork === artworkPromise) {
        pendingArtworkSrc = undefined;
        pendingArtwork = undefined;
      }
    });

  pendingArtwork = artworkPromise;
  return artworkPromise;
}

async function sliceAlbumArtGrid(
  squareImage: Buffer,
): Promise<readonly string[]> {
  const tilePromises: Promise<string>[] = [];

  for (let row = 0; row < ALBUM_ART_GRID_SIZE; row += 1) {
    for (let column = 0; column < ALBUM_ART_GRID_SIZE; column += 1) {
      tilePromises.push(
        sharp(squareImage)
          .extract({
            left: column * KEY_IMAGE_SIZE,
            top: row * KEY_IMAGE_SIZE,
            width: KEY_IMAGE_SIZE,
            height: KEY_IMAGE_SIZE,
          })
          .png()
          .toBuffer()
          .then(
            (tile) => `data:image/png;base64,${tile.toString("base64")}`,
          ),
      );
    }
  }

  return Promise.all(tilePromises);
}

async function buildAlbumArtGrid(
  thumbnail: string | undefined,
): Promise<readonly string[]> {
  const squareImage = thumbnail
    ? await sharp(imageInput(thumbnail))
        .rotate()
        .resize(ALBUM_ART_CANVAS_SIZE, ALBUM_ART_CANVAS_SIZE, {
          fit: "cover",
          position: "center",
        })
        .png()
        .toBuffer()
    : await sharp(Buffer.from(buildBlankAlbumArtGridSvg())).png().toBuffer();

  return sliceAlbumArtGrid(squareImage);
}

function getTextSvg(trackName: string, artist: string): string {
  const key = `${trackName}\0${artist}`;
  if (key === cachedTextKey && cachedTextSvg) return cachedTextSvg;

  cachedTextKey = key;
  cachedTextSvg = buildTextSvg(trackName, artist);
  return cachedTextSvg;
}

// --- Render functions ---

/** Render one half of a shared, contiguous 400x100 two-dial visualization. */
export async function render(
  trackInfo: NowPlayingMessage,
  position: Position,
): Promise<string> {
  const composites: OverlayOptions[] = [];
  const artBuffer = await processArtwork(trackInfo.thumbnail);
  if (artBuffer) composites.push({ input: artBuffer, left: 0, top: 0 });

  const title = trackInfo.trackName || "Unknown Track";
  const artist = artistString(trackInfo.artist);
  composites.push({
    input: Buffer.from(getTextSvg(title, artist)),
    left: TEXT_X,
    top: 0,
  });
  composites.push({
    input: Buffer.from(
      buildProgressBarSvg(trackInfo.trackDuration, trackInfo.trackProgress),
    ),
    left: TEXT_X,
    top: 0,
  });

  const fullCanvas = await sharp({
    create: {
      width: FULL_WIDTH,
      height: LCD_HEIGHT,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .composite(composites)
    .removeAlpha()
    .raw()
    .toBuffer();

  return cropDial(fullCanvas, position);
}

/** Create one half of the shared idle visualization. */
export async function createBlank(position: Position): Promise<string> {
  const textSvg = buildTextSvg("No track playing", "Start playing music");
  const barSvg = buildProgressBarSvg(undefined, undefined);
  const fullCanvas = await sharp({
    create: {
      width: FULL_WIDTH,
      height: LCD_HEIGHT,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .composite([
      { input: Buffer.from(buildBlankArtSvg()), left: 0, top: 0 },
      { input: Buffer.from(textSvg), left: TEXT_X, top: 0 },
      { input: Buffer.from(barSvg), left: TEXT_X, top: 0 },
    ])
    .removeAlpha()
    .raw()
    .toBuffer();

  return cropDial(fullCanvas, position);
}

/** Minimal fallback image when rendering fails. */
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

/**
 * Render one cover as 16 row-major key images for a 4x4 album-art mosaic.
 * Concurrent requests for the same source share one Sharp render operation.
 */
export function renderAlbumArtGrid(
  thumbnail: string | undefined,
  sourceKey: string | null = thumbnail ?? null,
): Promise<readonly string[]> {
  if (
    sourceKey === cachedGridSourceKey &&
    thumbnail === cachedGridThumbnail &&
    cachedGridTiles
  ) {
    return Promise.resolve(cachedGridTiles);
  }
  if (
    sourceKey === pendingGridSourceKey &&
    thumbnail === pendingGridThumbnail &&
    pendingGridRender
  ) {
    return pendingGridRender;
  }

  pendingGridSourceKey = sourceKey;
  pendingGridThumbnail = thumbnail;
  const renderPromise = buildAlbumArtGrid(thumbnail).catch(() =>
    buildAlbumArtGrid(undefined),
  );
  pendingGridRender = renderPromise;

  renderPromise.then(
    (tiles) => {
      if (pendingGridRender !== renderPromise) return;
      cachedGridSourceKey = sourceKey;
      cachedGridThumbnail = thumbnail;
      cachedGridTiles = tiles;
      pendingGridSourceKey = undefined;
      pendingGridThumbnail = undefined;
      pendingGridRender = undefined;
    },
    () => {
      if (pendingGridRender !== renderPromise) return;
      pendingGridSourceKey = undefined;
      pendingGridThumbnail = undefined;
      pendingGridRender = undefined;
    },
  );

  return renderPromise;
}

/** Map an aligned 4x4 block's physical key coordinates to a row-major tile. */
export function albumArtGridTileIndex(
  coordinates: { column: number; row: number } | undefined,
): number | undefined {
  if (
    !coordinates ||
    !Number.isInteger(coordinates.column) ||
    !Number.isInteger(coordinates.row) ||
    coordinates.column < 0 ||
    coordinates.row < 0
  ) {
    return undefined;
  }

  return (
    (coordinates.row % ALBUM_ART_GRID_SIZE) * ALBUM_ART_GRID_SIZE +
    (coordinates.column % ALBUM_ART_GRID_SIZE)
  );
}
