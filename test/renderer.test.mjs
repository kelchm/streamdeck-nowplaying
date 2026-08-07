import assert from "node:assert/strict";
import test from "node:test";
import { DeviceType } from "@elgato/streamdeck";
import sharp from "sharp";
import {
  keyGridCanvasSize,
  renderAlbumArtGrid,
} from "../bin/rendering/album-art-grid-renderer.js";
import {
  findCompleteKeyGridOrigin,
  keyGridTileIndex,
  resolveKeyGridLayout,
} from "../bin/rendering/key-grid-layout.js";
import {
  renderFallbackLcd,
  renderIdleLcd,
  renderLcd,
} from "../bin/rendering/lcd-renderer.js";

const track = {
  trackName: "Midnight & <City>",
  artist: ["M83"],
  isPlaying: true,
  canFastForward: true,
  canSkip: true,
  canLike: false,
  canChangeVolume: false,
  canSetOutput: false,
  volume: 50,
  trackDuration: 200_000,
  trackProgress: 100_000,
};

const albumArtGridSize = { columns: 4, rows: 4 };
const streamDeckXl = {
  type: DeviceType.StreamDeckXL,
  size: { columns: 8, rows: 4 },
};

function requireLayout(
  device,
  coordinates,
  gridSize = albumArtGridSize,
  origin = { column: 0, row: 0 },
) {
  const layout = resolveKeyGridLayout(
    device,
    coordinates,
    gridSize,
    origin,
  );
  assert.ok(layout, "expected the grid to fit on the device");
  return layout;
}

const xlLeftLayout = requireLayout(streamDeckXl, { column: 0, row: 0 });

async function imageMetadata(dataUrl) {
  const buffer = imageBuffer(dataUrl);
  return sharp(buffer).metadata();
}

function imageBuffer(dataUrl) {
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

test("renders both halves of the contiguous LCD canvas", async () => {
  const { left, right } = await renderLcd(track);

  for (const image of [left, right]) {
    assert.match(image, /^data:image\/jpeg;base64,/);
    const metadata = await imageMetadata(image);
    assert.equal(metadata.width, 200);
    assert.equal(metadata.height, 100);
  }

  // The right half must be a continuation, not a duplicate of the left image.
  assert.notEqual(left, right);

  // SVG overlays can promote Sharp's canvas to RGBA. The renderer must remove
  // alpha before handing raw pixels to the three-channel crop pipeline.
  const { data, info } = await sharp(imageBuffer(right))
    .raw()
    .toBuffer({ resolveWithObject: true });
  const topRow = data.subarray(0, info.width * info.channels);
  assert.ok(
    Math.max(...topRow) < 16,
    "the empty top row should remain black instead of showing channel stripes",
  );
});

test("right dial continues rather than restarting short metadata", async () => {
  const { right: image } = await renderLcd({
    ...track,
    trackName: "A",
    artist: ["B"],
  });
  const { data, info } = await sharp(imageBuffer(image))
    .raw()
    .toBuffer({ resolveWithObject: true });

  let brightestTextPixel = 0;
  for (let y = 8; y < 62; y += 1) {
    for (let x = 0; x < 80; x += 1) {
      const offset = (y * info.width + x) * info.channels;
      for (let channel = 0; channel < 3; channel += 1) {
        brightestTextPixel = Math.max(
          brightestTextPixel,
          data[offset + channel],
        );
      }
    }
  }

  assert.ok(
    brightestTextPixel < 16,
    "short metadata should end on the left dial instead of restarting on the right",
  );
});

test("renders complete idle and fallback states", async () => {
  for (const images of [await renderIdleLcd(), await renderFallbackLcd()]) {
    for (const image of Object.values(images)) {
      const metadata = await imageMetadata(image);
      assert.equal(metadata.width, 200);
      assert.equal(metadata.height, 100);
    }
  }
});

test("clamps over-duration progress without failing", async () => {
  const { right: image } = await renderLcd({
    ...track,
    trackProgress: track.trackDuration * 2,
  });
  assert.match(image, /^data:image\/jpeg;base64,/);
});

test("renders a complete 4x4 album-art mosaic", async () => {
  const source = Buffer.from(`<svg width="576" height="576" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="288" height="288" fill="#ff0000"/>
    <rect x="288" y="0" width="288" height="288" fill="#00ff00"/>
    <rect x="0" y="288" width="288" height="288" fill="#0000ff"/>
    <rect x="288" y="288" width="288" height="288" fill="#ffff00"/>
  </svg>`);
  const tiles = await renderAlbumArtGrid(
    `data:image/svg+xml;base64,${source.toString("base64")}`,
    "quadrant-test",
    xlLeftLayout,
  );

  assert.equal(tiles.length, 16);
  for (const tile of tiles) {
    assert.match(tile, /^data:image\/png;base64,/);
    const metadata = await imageMetadata(tile);
    assert.equal(metadata.width, 144);
    assert.equal(metadata.height, 144);
  }

  async function centerPixel(tileIndex) {
    const { data, info } = await sharp(imageBuffer(tiles[tileIndex]))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const offset = (72 * info.width + 72) * info.channels;
    return Array.from(data.subarray(offset, offset + 3));
  }

  assert.deepEqual(await centerPixel(0), [255, 0, 0]);
  assert.deepEqual(await centerPixel(3), [0, 255, 0]);
  assert.deepEqual(await centerPixel(12), [0, 0, 255]);
  assert.deepEqual(await centerPixel(15), [255, 255, 0]);
});

test("removes the Stream Deck XL gaps between visible key regions", async () => {
  const keyRects = [];
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      keyRects.push(
        `<rect x="${column * 128}" y="${row * 135}" width="96" height="96" fill="#0000ff"/>`,
      );
    }
  }

  const source = Buffer.from(`<svg width="480" height="501" xmlns="http://www.w3.org/2000/svg">
    <rect width="480" height="501" fill="#ff00ff"/>
    ${keyRects.join("\n")}
  </svg>`);
  const tiles = await renderAlbumArtGrid(
    `data:image/svg+xml;base64,${source.toString("base64")}`,
    "bezel-compensation-test",
    xlLeftLayout,
  );

  for (const tile of tiles) {
    const { data } = await sharp(imageBuffer(tile))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let offset = 0; offset < data.length; offset += 3) {
      assert.deepEqual(
        Array.from(data.subarray(offset, offset + 3)),
        [0, 0, 255],
      );
    }
  }
});

test("renders one shared 4x4 idle image when artwork is unavailable", async () => {
  const tiles = await renderAlbumArtGrid(undefined, "idle", xlLeftLayout);
  assert.equal(tiles.length, 16);
  for (const tile of tiles) {
    const metadata = await imageMetadata(tile);
    assert.equal(metadata.width, 144);
    assert.equal(metadata.height, 144);
  }
  assert.ok(
    new Set(tiles).size > 1,
    "the shared idle artwork should contain visible content across the grid",
  );
});

test("maps both aligned Stream Deck XL halves to the same tile layout", () => {
  const rightLayout = requireLayout(
    streamDeckXl,
    { column: 4, row: 0 },
    albumArtGridSize,
    { column: 4, row: 0 },
  );
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      const expected = row * 4 + column;
      assert.equal(
        keyGridTileIndex({ row, column }, xlLeftLayout),
        expected,
      );
      assert.equal(
        keyGridTileIndex({ row, column: column + 4 }, rightLayout),
        expected,
      );
    }
  }

  assert.equal(keyGridTileIndex(undefined, xlLeftLayout), undefined);
  assert.equal(
    keyGridTileIndex({ row: -1, column: 0 }, xlLeftLayout),
    undefined,
  );
});

test("uses the Stream Deck + XL's non-uniform physical seams", async () => {
  const layout = requireLayout(
    {
      type: DeviceType.StreamDeckPlusXL,
      size: { columns: 9, rows: 4 },
    },
    { column: 4, row: 0 },
    albumArtGridSize,
    { column: 4, row: 0 },
  );

  assert.deepEqual(layout.columnGaps, [31, 32, 31]);
  assert.deepEqual(layout.rowGaps, [32, 30, 32]);
  assert.deepEqual(keyGridCanvasSize(layout), { width: 542, height: 542 });

  const keyRects = [];
  let top = 0;
  for (let row = 0; row < layout.rows; row += 1) {
    let left = 0;
    for (let column = 0; column < layout.columns; column += 1) {
      keyRects.push(
        `<rect x="${left}" y="${top}" width="${layout.keyWidth}" height="${layout.keyHeight}" fill="#0000ff"/>`,
      );
      left += layout.keyWidth + (layout.columnGaps[column] ?? 0);
    }
    top += layout.keyHeight + (layout.rowGaps[row] ?? 0);
  }

  const source = Buffer.from(`<svg width="542" height="542" xmlns="http://www.w3.org/2000/svg">
    <rect width="542" height="542" fill="#ff00ff"/>
    ${keyRects.join("\n")}
  </svg>`);
  const tiles = await renderAlbumArtGrid(
    `data:image/svg+xml;base64,${source.toString("base64")}`,
    "plus-xl-seam-test",
    layout,
  );

  for (const tile of tiles) {
    const { data } = await sharp(imageBuffer(tile))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let offset = 0; offset < data.length; offset += 3) {
      assert.deepEqual(
        Array.from(data.subarray(offset, offset + 3)),
        [0, 0, 255],
      );
    }
  }
});

test("supports arbitrary grid sizes with a no-gap unknown-device fallback", async () => {
  const layout = requireLayout(
    {
      type: DeviceType.VirtualStreamDeck,
      size: { columns: 6, rows: 4 },
    },
    { column: 3, row: 2 },
    { columns: 3, rows: 2 },
    { column: 3, row: 2 },
  );

  assert.deepEqual(layout.columnGaps, [0, 0]);
  assert.deepEqual(layout.rowGaps, [0]);
  assert.deepEqual(keyGridCanvasSize(layout), { width: 432, height: 288 });
  assert.equal(keyGridTileIndex({ column: 5, row: 3 }, layout), 5);

  const tiles = await renderAlbumArtGrid(undefined, "virtual-idle", layout);
  assert.equal(tiles.length, 6);
});

test("resolves published key geometry for smaller Stream Deck models", () => {
  const classic = requireLayout(
    {
      type: DeviceType.StreamDeck,
      size: { columns: 5, rows: 3 },
    },
    { column: 2, row: 2 },
    { columns: 3, rows: 3 },
  );
  assert.equal(classic.keyWidth, 72);
  assert.deepEqual(classic.columnGaps, [25, 25]);
  assert.deepEqual(classic.rowGaps, [25, 25]);
  assert.deepEqual(keyGridCanvasSize(classic), { width: 266, height: 266 });

  const mini = requireLayout(
    {
      type: DeviceType.StreamDeckMini,
      size: { columns: 3, rows: 2 },
    },
    { column: 1, row: 1 },
    { columns: 2, rows: 2 },
  );
  assert.equal(mini.keyWidth, 80);
  assert.deepEqual(mini.columnGaps, [28]);
  assert.deepEqual(mini.rowGaps, [28]);

  const streamDeckPlus = requireLayout(
    {
      type: DeviceType.StreamDeckPlus,
      size: { columns: 4, rows: 2 },
    },
    { column: 3, row: 1 },
    { columns: 2, rows: 2 },
    { column: 2, row: 0 },
  );
  assert.equal(streamDeckPlus.keyWidth, 120);
  assert.deepEqual(streamDeckPlus.columnGaps, [99]);
  assert.deepEqual(streamDeckPlus.rowGaps, [40]);

  const neo = requireLayout(
    {
      type: DeviceType.StreamDeckNeo,
      size: { columns: 4, rows: 2 },
    },
    { column: 3, row: 1 },
    { columns: 2, rows: 2 },
    { column: 2, row: 0 },
  );
  assert.equal(neo.keyWidth, 96);
  assert.deepEqual(neo.columnGaps, [32]);
  assert.deepEqual(neo.rowGaps, [30]);
});

test("rejects a grid that would overflow the device edge", () => {
  const layout = resolveKeyGridLayout(
    {
      type: DeviceType.StreamDeckPlusXL,
      size: { columns: 9, rows: 4 },
    },
    { column: 8, row: 0 },
    albumArtGridSize,
    { column: 8, row: 0 },
  );

  assert.equal(layout, undefined);
});

function rectangleCoordinates(origin, size) {
  const coordinates = [];
  for (let row = 0; row < size.rows; row += 1) {
    for (let column = 0; column < size.columns; column += 1) {
      coordinates.push({
        column: origin.column + column,
        row: origin.row + row,
      });
    }
  }
  return coordinates;
}

test("discovers arbitrary origins for mixed-size grids on one page", () => {
  const deviceSize = { columns: 8, rows: 4 };
  const fourByFourSize = { columns: 4, rows: 4 };
  const twoByTwoSize = { columns: 2, rows: 2 };
  const fourByFourCoordinates = rectangleCoordinates(
    { column: 0, row: 0 },
    fourByFourSize,
  );
  const twoByTwoCoordinates = rectangleCoordinates(
    { column: 5, row: 1 },
    twoByTwoSize,
  );

  assert.deepEqual(
    findCompleteKeyGridOrigin(
      deviceSize,
      { column: 2, row: 3 },
      fourByFourSize,
      fourByFourCoordinates,
    ),
    { column: 0, row: 0 },
  );
  assert.deepEqual(
    findCompleteKeyGridOrigin(
      deviceSize,
      { column: 6, row: 2 },
      twoByTwoSize,
      twoByTwoCoordinates,
    ),
    { column: 5, row: 1 },
  );
});

test("discovers a complete 3x3 grid beginning at column two", () => {
  const gridSize = { columns: 3, rows: 3 };
  const coordinates = rectangleCoordinates(
    { column: 2, row: 0 },
    gridSize,
  );

  assert.deepEqual(
    findCompleteKeyGridOrigin(
      { columns: 8, rows: 4 },
      { column: 3, row: 1 },
      gridSize,
      coordinates,
    ),
    { column: 2, row: 0 },
  );
});

test("keeps adjacent staggered grids as separate mosaics", () => {
  const gridSize = { columns: 2, rows: 2 };
  const coordinates = [
    ...rectangleCoordinates({ column: 0, row: 0 }, gridSize),
    ...rectangleCoordinates({ column: 2, row: 1 }, gridSize),
  ];

  assert.deepEqual(
    findCompleteKeyGridOrigin(
      { columns: 8, rows: 4 },
      { column: 3, row: 2 },
      gridSize,
      coordinates,
    ),
    { column: 2, row: 1 },
  );
});

test("rejects incomplete grids instead of duplicating their tiles", () => {
  assert.equal(
    findCompleteKeyGridOrigin(
      { columns: 8, rows: 4 },
      { column: 6, row: 1 },
      { columns: 2, rows: 2 },
      [
        { column: 6, row: 0 },
        { column: 6, row: 1 },
        { column: 6, row: 2 },
        { column: 6, row: 3 },
      ],
    ),
    undefined,
  );
});
