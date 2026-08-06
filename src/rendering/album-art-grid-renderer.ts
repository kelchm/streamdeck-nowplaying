import sharp from "sharp";
import { resolveImageInput } from "./image-source.js";
import type { KeyGridLayout } from "./key-grid-layout.js";

const MAX_CACHED_GRIDS = 8;

interface CachedGrid {
  readonly thumbnail: string | undefined;
  readonly tiles: readonly string[];
}

interface PendingGrid {
  readonly promise: Promise<readonly string[]>;
  readonly thumbnail: string | undefined;
}

interface CanvasSize {
  readonly height: number;
  readonly width: number;
}

const cachedGrids = new Map<string, CachedGrid>();
const pendingGrids = new Map<string, PendingGrid>();

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

export function keyGridCanvasSize(layout: KeyGridLayout): CanvasSize {
  return {
    width:
      layout.columns * layout.keyWidth + sum(layout.columnGaps),
    height: layout.rows * layout.keyHeight + sum(layout.rowGaps),
  };
}

function axisOffsets(
  count: number,
  keySize: number,
  gaps: readonly number[],
): readonly number[] {
  const offsets = [0];
  for (let index = 0; index < count - 1; index += 1) {
    const currentOffset = offsets[index];
    const gap = gaps[index];
    if (currentOffset === undefined || gap === undefined) {
      throw new RangeError("Key-grid geometry is missing a seam");
    }
    offsets.push(currentOffset + keySize + gap);
  }
  return offsets;
}

function buildIdleGridSvg(layout: KeyGridLayout): string {
  const { width, height } = keyGridCanvasSize(layout);
  const centerX = width / 2;
  const centerY = height / 2;
  const scale = Math.min(width, height) / 576;

  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${width}" height="${height}" fill="#0b0b0b"/>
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

async function sliceGrid(
  canvas: Buffer,
  layout: KeyGridLayout,
): Promise<readonly string[]> {
  const columnOffsets = axisOffsets(
    layout.columns,
    layout.keyWidth,
    layout.columnGaps,
  );
  const rowOffsets = axisOffsets(
    layout.rows,
    layout.keyHeight,
    layout.rowGaps,
  );
  const tilePromises: Promise<string>[] = [];

  for (let row = 0; row < layout.rows; row += 1) {
    for (let column = 0; column < layout.columns; column += 1) {
      const left = columnOffsets[column];
      const top = rowOffsets[row];
      if (left === undefined || top === undefined) {
        throw new RangeError("Key-grid geometry is missing a key position");
      }

      tilePromises.push(
        sharp(canvas)
          .extract({
            left,
            top,
            width: layout.keyWidth,
            height: layout.keyHeight,
          })
          .resize(layout.outputKeyWidth, layout.outputKeyHeight)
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
  layout: KeyGridLayout,
): Promise<readonly string[]> {
  const { width, height } = keyGridCanvasSize(layout);
  const canvas = thumbnail
    ? await sharp(resolveImageInput(thumbnail))
        .rotate()
        .resize(width, height, {
          fit: "cover",
          position: "center",
        })
        .png()
        .toBuffer()
    : await sharp(Buffer.from(buildIdleGridSvg(layout))).png().toBuffer();

  return sliceGrid(canvas, layout);
}

function renderCacheKey(
  sourceKey: string | null,
  layout: KeyGridLayout,
): string {
  return `${sourceKey ?? "idle"}\0${layout.cacheKey}`;
}

function cacheGrid(cacheKey: string, grid: CachedGrid): void {
  cachedGrids.delete(cacheKey);
  cachedGrids.set(cacheKey, grid);

  while (cachedGrids.size > MAX_CACHED_GRIDS) {
    const oldestKey = cachedGrids.keys().next().value as string | undefined;
    if (oldestKey === undefined) return;
    cachedGrids.delete(oldestKey);
  }
}

/** Render one cover as row-major key images for the supplied physical grid. */
export function renderAlbumArtGrid(
  thumbnail: string | undefined,
  sourceKey: string | null,
  layout: KeyGridLayout,
): Promise<readonly string[]> {
  const cacheKey = renderCacheKey(sourceKey, layout);
  const cached = cachedGrids.get(cacheKey);
  if (cached && cached.thumbnail === thumbnail) {
    return Promise.resolve(cached.tiles);
  }

  const pending = pendingGrids.get(cacheKey);
  if (pending && pending.thumbnail === thumbnail) {
    return pending.promise;
  }

  const renderPromise = buildGrid(thumbnail, layout).catch(() =>
    buildGrid(undefined, layout),
  );
  pendingGrids.set(cacheKey, { promise: renderPromise, thumbnail });

  renderPromise.then(
    (tiles) => {
      if (pendingGrids.get(cacheKey)?.promise !== renderPromise) return;
      pendingGrids.delete(cacheKey);
      cacheGrid(cacheKey, { thumbnail, tiles });
    },
    () => {
      if (pendingGrids.get(cacheKey)?.promise === renderPromise) {
        pendingGrids.delete(cacheKey);
      }
    },
  );

  return renderPromise;
}
