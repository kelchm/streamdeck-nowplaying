import sharp from "sharp";
import { resolveImageInput } from "./image-source.js";

const GRID_SIZE = 4;
const DEVICE_KEY_SIZE = 96;
const OUTPUT_KEY_SIZE = 144;

// Stream Deck XL's official unit pixel layout places each 96x96 key image
// behind a 32px horizontal gap and a 39px vertical gap. Rendering those gaps
// into the source canvas and then skipping them provides bezel compensation.
const HORIZONTAL_GAP = 32;
const VERTICAL_GAP = 39;
const VIRTUAL_WIDTH =
  GRID_SIZE * DEVICE_KEY_SIZE + (GRID_SIZE - 1) * HORIZONTAL_GAP;
const VIRTUAL_HEIGHT =
  GRID_SIZE * DEVICE_KEY_SIZE + (GRID_SIZE - 1) * VERTICAL_GAP;

let cachedSourceKey: string | null | undefined;
let cachedThumbnail: string | undefined;
let cachedTiles: readonly string[] | undefined;
let pendingSourceKey: string | null | undefined;
let pendingThumbnail: string | undefined;
let pendingRender: Promise<readonly string[]> | undefined;

function buildIdleGridSvg(): string {
  const centerX = VIRTUAL_WIDTH / 2;
  const centerY = VIRTUAL_HEIGHT / 2;
  const scale = VIRTUAL_WIDTH / 576;

  return `<svg width="${VIRTUAL_WIDTH}" height="${VIRTUAL_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${VIRTUAL_WIDTH}" height="${VIRTUAL_HEIGHT}" fill="#0b0b0b"/>
  <circle cx="${centerX}" cy="${centerY}" r="${108 * scale}" fill="#181818" stroke="#343434" stroke-width="${10 * scale}"/>
  <path d="M ${centerX + 32 * scale} ${centerY - 84 * scale} L ${centerX + 90 * scale} ${centerY - 98 * scale}
           V ${centerY - 67 * scale} L ${centerX + 49 * scale} ${centerY - 57 * scale} V ${centerY + 53 * scale}
           C ${centerX + 49 * scale} ${centerY + 77 * scale}, ${centerX + 26 * scale} ${centerY + 97 * scale}, ${centerX - 2 * scale} ${centerY + 97 * scale}
           C ${centerX - 26 * scale} ${centerY + 97 * scale}, ${centerX - 44 * scale} ${centerY + 84 * scale}, ${centerX - 44 * scale} ${centerY + 65 * scale}
           C ${centerX - 44 * scale} ${centerY + 43 * scale}, ${centerX - 20 * scale} ${centerY + 25 * scale}, ${centerX + 6 * scale} ${centerY + 25 * scale}
           C ${centerX + 16 * scale} ${centerY + 25 * scale}, ${centerX + 25 * scale} ${centerY + 27 * scale}, ${centerX + 32 * scale} ${centerY + 31 * scale} Z"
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
            left: column * (DEVICE_KEY_SIZE + HORIZONTAL_GAP),
            top: row * (DEVICE_KEY_SIZE + VERTICAL_GAP),
            width: DEVICE_KEY_SIZE,
            height: DEVICE_KEY_SIZE,
          })
          .resize(OUTPUT_KEY_SIZE, OUTPUT_KEY_SIZE)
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
        .resize(VIRTUAL_WIDTH, VIRTUAL_HEIGHT, {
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
