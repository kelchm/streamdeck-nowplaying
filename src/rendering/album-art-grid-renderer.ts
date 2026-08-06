import sharp from "sharp";
import { resolveImageInput } from "./image-source.js";

const GRID_SIZE = 4;
const KEY_IMAGE_SIZE = 144;
const CANVAS_SIZE = GRID_SIZE * KEY_IMAGE_SIZE;

let cachedSourceKey: string | null | undefined;
let cachedThumbnail: string | undefined;
let cachedTiles: readonly string[] | undefined;
let pendingSourceKey: string | null | undefined;
let pendingThumbnail: string | undefined;
let pendingRender: Promise<readonly string[]> | undefined;

function buildIdleGridSvg(): string {
  const center = CANVAS_SIZE / 2;

  return `<svg width="${CANVAS_SIZE}" height="${CANVAS_SIZE}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CANVAS_SIZE}" height="${CANVAS_SIZE}" fill="#0b0b0b"/>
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

async function sliceGrid(squareImage: Buffer): Promise<readonly string[]> {
  const tilePromises: Promise<string>[] = [];

  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let column = 0; column < GRID_SIZE; column += 1) {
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

async function buildGrid(
  thumbnail: string | undefined,
): Promise<readonly string[]> {
  const squareImage = thumbnail
    ? await sharp(resolveImageInput(thumbnail))
        .rotate()
        .resize(CANVAS_SIZE, CANVAS_SIZE, {
          fit: "cover",
          position: "center",
        })
        .png()
        .toBuffer()
    : await sharp(Buffer.from(buildIdleGridSvg())).png().toBuffer();

  return sliceGrid(squareImage);
}

/** Render one cover as 16 row-major key images for a 4x4 mosaic. */
export function renderAlbumArtGrid(
  thumbnail: string | undefined,
  sourceKey: string | null = thumbnail ?? null,
): Promise<readonly string[]> {
  if (
    sourceKey === cachedSourceKey &&
    thumbnail === cachedThumbnail &&
    cachedTiles
  ) {
    return Promise.resolve(cachedTiles);
  }
  if (
    sourceKey === pendingSourceKey &&
    thumbnail === pendingThumbnail &&
    pendingRender
  ) {
    return pendingRender;
  }

  pendingSourceKey = sourceKey;
  pendingThumbnail = thumbnail;
  const renderPromise = buildGrid(thumbnail).catch(() => buildGrid(undefined));
  pendingRender = renderPromise;

  renderPromise.then(
    (tiles) => {
      if (pendingRender !== renderPromise) return;
      cachedSourceKey = sourceKey;
      cachedThumbnail = thumbnail;
      cachedTiles = tiles;
      pendingSourceKey = undefined;
      pendingThumbnail = undefined;
      pendingRender = undefined;
    },
    () => {
      if (pendingRender !== renderPromise) return;
      pendingSourceKey = undefined;
      pendingThumbnail = undefined;
      pendingRender = undefined;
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
    (coordinates.row % GRID_SIZE) * GRID_SIZE +
    (coordinates.column % GRID_SIZE)
  );
}
