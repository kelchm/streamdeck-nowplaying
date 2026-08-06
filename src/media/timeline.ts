import type { NowPlayingMessage } from "node-nowplaying";

export function trackIdentity(track: NowPlayingMessage | null): string {
  if (!track) return "";
  return track.id ?? `${track.trackName}\0${track.artist?.join(",") ?? ""}`;
}

export function timelineUnitsPerMillisecond(
  platform: NodeJS.Platform = process.platform,
): number {
  // node-nowplaying exposes platform-native timeline units: Windows uses
  // 100-nanosecond ticks, Linux uses microseconds, and macOS uses milliseconds.
  if (platform === "win32") return 10_000;
  if (platform === "linux") return 1_000;
  return 1;
}

export function projectTrackSnapshot(
  track: NowPlayingMessage | null,
  receivedAt: number,
  now = Date.now(),
  unitsPerMillisecond = timelineUnitsPerMillisecond(),
): NowPlayingMessage | null {
  if (!track) return null;
  if (!track.isPlaying || track.trackProgress == null) return { ...track };

  const elapsedMs = Math.max(0, now - receivedAt);
  const projectedProgress =
    track.trackProgress +
    elapsedMs * (track.playbackRate ?? 1) * unitsPerMillisecond;
  const trackProgress =
    track.trackDuration == null
      ? projectedProgress
      : Math.min(track.trackDuration, projectedProgress);

  return { ...track, trackProgress };
}
