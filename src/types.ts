import type { streamDeck } from "@elgato/streamdeck";
import type { NowPlayingMessage } from "node-nowplaying";

export type AlbumArtGridDimension = 2 | 3 | 4;

export interface MediaSnapshot {
  revision: number;
  track: NowPlayingMessage | null;
}

export type PluginLogger = typeof streamDeck.logger;
