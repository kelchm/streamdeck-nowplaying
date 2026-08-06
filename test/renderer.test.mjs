import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import {
  albumArtGridTileIndex,
  renderAlbumArtGrid,
} from "../bin/rendering/album-art-grid-renderer.js";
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
  const tiles = await renderAlbumArtGrid(undefined);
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
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      const expected = row * 4 + column;
      assert.equal(albumArtGridTileIndex({ row, column }), expected);
      assert.equal(albumArtGridTileIndex({ row, column: column + 4 }), expected);
    }
  }

  assert.equal(albumArtGridTileIndex(undefined), undefined);
  assert.equal(albumArtGridTileIndex({ row: -1, column: 0 }), undefined);
});
