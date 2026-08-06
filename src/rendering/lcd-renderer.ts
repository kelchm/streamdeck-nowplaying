import sharp, { type OverlayOptions } from "sharp";
import type { NowPlayingMessage } from "node-nowplaying";
import type { LcdPosition } from "../types.js";
import { resolveImageInput } from "./image-source.js";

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

const COLOR_TEXT = "#ffffff";
const COLOR_TEXT_SECONDARY = "#B3B3B3";
const COLOR_BAR_BG = "#404040";
const COLOR_BAR_FILL = "#1DB954";

export interface LcdImages {
  left: string;
  right: string;
}

let cachedThumbnailSource: string | undefined;
let cachedArtwork: Buffer | undefined;
let pendingArtworkSource: string | undefined;
let pendingArtwork: Promise<Buffer | undefined> | undefined;

let cachedTextKey: string | undefined;
let cachedTextSvg: string | undefined;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncate(text: string, maxCharacters: number): string {
  return text.length > maxCharacters
    ? `${text.substring(0, maxCharacters - 3)}...`
    : text;
}

function formatArtists(artists: string[] | undefined): string {
  return artists?.join(", ") || "Unknown Artist";
}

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

function buildIdleArtworkSvg(): string {
  return `<svg width="${ARTWORK_SIZE}" height="${LCD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${ARTWORK_SIZE}" height="${LCD_HEIGHT}" fill="#1a1a1a"/>
  <rect x="35" y="35" width="10" height="30" fill="white" opacity="0.6"/>
  <rect x="55" y="35" width="10" height="30" fill="white" opacity="0.6"/>
</svg>`;
}

function getTextSvg(trackName: string, artist: string): string {
  const key = `${trackName}\0${artist}`;
  if (key === cachedTextKey && cachedTextSvg) return cachedTextSvg;

  cachedTextKey = key;
  cachedTextSvg = buildTextSvg(trackName, artist);
  return cachedTextSvg;
}

async function processArtwork(
  thumbnail: string | undefined,
): Promise<Buffer | undefined> {
  if (!thumbnail) return undefined;
  if (thumbnail === cachedThumbnailSource && cachedArtwork) {
    return cachedArtwork;
  }
  if (thumbnail === pendingArtworkSource && pendingArtwork) {
    return pendingArtwork;
  }

  pendingArtworkSource = thumbnail;
  const artworkPromise = sharp(resolveImageInput(thumbnail))
    .rotate()
    .resize(ARTWORK_SIZE, ARTWORK_SIZE, {
      fit: "cover",
      position: "center",
    })
    .png()
    .toBuffer()
    .then<Buffer | undefined>((buffer) => {
      if (pendingArtwork === artworkPromise) {
        cachedThumbnailSource = thumbnail;
        cachedArtwork = buffer;
      }
      return buffer;
    })
    .catch(() => undefined)
    .finally(() => {
      if (pendingArtwork === artworkPromise) {
        pendingArtworkSource = undefined;
        pendingArtwork = undefined;
      }
    });

  pendingArtwork = artworkPromise;
  return artworkPromise;
}

async function composeCanvas(composites: OverlayOptions[]): Promise<Buffer> {
  return sharp({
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
}

async function cropDial(
  fullCanvas: Buffer,
  position: LcdPosition,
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

async function cropBothDials(fullCanvas: Buffer): Promise<LcdImages> {
  const [left, right] = await Promise.all([
    cropDial(fullCanvas, "left"),
    cropDial(fullCanvas, "right"),
  ]);
  return { left, right };
}

/** Render the shared, contiguous 400x100 two-dial visualization once. */
export async function renderLcd(track: NowPlayingMessage): Promise<LcdImages> {
  const composites: OverlayOptions[] = [];
  const artwork = await processArtwork(track.thumbnail);
  if (artwork) composites.push({ input: artwork, left: 0, top: 0 });

  const title = track.trackName || "Unknown Track";
  const artist = formatArtists(track.artist);
  composites.push(
    {
      input: Buffer.from(getTextSvg(title, artist)),
      left: TEXT_X,
      top: 0,
    },
    {
      input: Buffer.from(
        buildProgressBarSvg(track.trackDuration, track.trackProgress),
      ),
      left: TEXT_X,
      top: 0,
    },
  );

  return cropBothDials(await composeCanvas(composites));
}

export async function renderIdleLcd(): Promise<LcdImages> {
  const fullCanvas = await composeCanvas([
    { input: Buffer.from(buildIdleArtworkSvg()), left: 0, top: 0 },
    {
      input: Buffer.from(
        buildTextSvg("No track playing", "Start playing music"),
      ),
      left: TEXT_X,
      top: 0,
    },
    {
      input: Buffer.from(buildProgressBarSvg(undefined, undefined)),
      left: TEXT_X,
      top: 0,
    },
  ]);

  return cropBothDials(fullCanvas);
}

export async function renderFallbackLcd(): Promise<LcdImages> {
  const renderFallback = async (
    position: LcdPosition,
  ): Promise<string> => {
    const message = position === "left" ? "\u266A" : "No Track";
    const fontSize = position === "left" ? 40 : 14;
    const svg = `<svg width="${DIAL_WIDTH}" height="${LCD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${DIAL_WIDTH}" height="${LCD_HEIGHT}" fill="black"/>
  <text x="100" y="55" font-family="Arial" font-size="${fontSize}" fill="#666666" text-anchor="middle">${message}</text>
</svg>`;
    const result = await sharp(Buffer.from(svg)).png().toBuffer();
    return `data:image/png;base64,${result.toString("base64")}`;
  };

  const [left, right] = await Promise.all([
    renderFallback("left"),
    renderFallback("right"),
  ]);
  return { left, right };
}
