import assert from "node:assert/strict";
import test from "node:test";
import {
  projectTrackSnapshot,
  timelineUnitsPerMillisecond,
  trackIdentity,
} from "../bin/media/timeline.js";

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
  trackDuration: 2_000_000,
  trackProgress: 500_000,
};

test("uses the platform-native node-nowplaying timeline units", () => {
  assert.equal(timelineUnitsPerMillisecond("win32"), 10_000);
  assert.equal(timelineUnitsPerMillisecond("linux"), 1_000);
  assert.equal(timelineUnitsPerMillisecond("darwin"), 1);
});

test("identifies tracks by id when available and metadata otherwise", () => {
  assert.equal(trackIdentity({ ...track, id: "track-id" }), "track-id");
  assert.equal(trackIdentity(track), "Midnight City\0M83");
  assert.equal(trackIdentity(null), "");
});

test("projects playback progress using elapsed time and playback rate", () => {
  const projected = projectTrackSnapshot(
    { ...track, playbackRate: 2 },
    1_000,
    1_025,
    10_000,
  );
  assert.equal(projected.trackProgress, 1_000_000);
});

test("clamps projected progress and leaves paused tracks unchanged", () => {
  const completed = projectTrackSnapshot(track, 0, 1_000, 10_000);
  assert.equal(completed.trackProgress, track.trackDuration);

  const paused = projectTrackSnapshot(
    { ...track, isPlaying: false },
    0,
    1_000,
    10_000,
  );
  assert.equal(paused.trackProgress, track.trackProgress);
});
