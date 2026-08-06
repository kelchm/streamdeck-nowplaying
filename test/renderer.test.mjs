import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { createBlank, createFallback, render } from "../bin/renderer.js";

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
  const [left, right] = await Promise.all([
    render(track, "left"),
    render(track, "right"),
  ]);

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
  const image = await render(
    { ...track, trackName: "A", artist: ["B"] },
    "right",
  );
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
  for (const position of ["left", "right"]) {
    for (const image of [
      await createBlank(position),
      await createFallback(position),
    ]) {
      const metadata = await imageMetadata(image);
      assert.equal(metadata.width, 200);
      assert.equal(metadata.height, 100);
    }
  }
});

test("clamps over-duration progress without failing", async () => {
  const image = await render(
    { ...track, trackProgress: track.trackDuration * 2 },
    "right",
  );
  assert.match(image, /^data:image\/jpeg;base64,/);
});
