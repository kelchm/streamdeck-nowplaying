import assert from "node:assert/strict";
import test from "node:test";

test("loads the node-nowplaying native binding", async () => {
  const module = await import("node-nowplaying");
  assert.equal(typeof module.NowPlaying, "function");
});

test("loads the ESM Stream Deck SDK", async () => {
  const module = await import("@elgato/streamdeck");
  assert.equal(typeof module.SingletonAction, "function");
  assert.equal(typeof module.streamDeck.connect, "function");
});
