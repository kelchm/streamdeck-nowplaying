import assert from "node:assert/strict";
import test from "node:test";
import { NowPlayingSession } from "../bin/media/now-playing-session.js";

const track = {
  trackName: "Midnight City",
  artist: ["M83"],
  isPlaying: true,
  canFastForward: true,
  canSkip: true,
  canLike: false,
  canChangeVolume: false,
  canSetOutput: false,
  volume: 50,
  trackDuration: 20_000,
  trackProgress: 1_000,
};

test("owns the native monitor lifecycle and media commands", async () => {
  let mediaCallback;
  let subscribeCount = 0;
  let unsubscribeCount = 0;
  let playPauseCount = 0;
  const seekTargets = [];
  const monitor = {
    async subscribe() {
      subscribeCount += 1;
    },
    async unsubscribe() {
      unsubscribeCount += 1;
    },
    async playPause() {
      playPauseCount += 1;
    },
    async seekTo(target) {
      seekTargets.push(target);
    },
  };
  let now = 1_000;
  let changeCount = 0;
  const logger = {
    error() {},
    warn() {},
  };
  const session = new NowPlayingSession({
    createMonitor(callback) {
      mediaCallback = callback;
      return monitor;
    },
    logger,
    now: () => now,
    onTrackChanged() {
      changeCount += 1;
    },
    unitsPerMillisecond: 1,
  });

  await session.activate();
  assert.equal(subscribeCount, 1);

  mediaCallback(track);
  assert.equal(changeCount, 1);
  assert.equal(session.currentRevision, 1);
  assert.equal(session.getSnapshot().track.trackName, track.trackName);

  now += 250;
  assert.equal(session.getSnapshot().track.trackProgress, 1_250);

  await session.togglePlayback();
  await session.seekByTicks(1);
  await session.seekByTicks(1);
  assert.equal(playPauseCount, 1);
  assert.deepEqual(seekTargets, [6_000, 11_000]);

  await session.deactivate();
  assert.equal(unsubscribeCount, 1);
  assert.equal(session.getSnapshot().track, null);
});
