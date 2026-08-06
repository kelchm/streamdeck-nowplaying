import type { streamDeck } from "@elgato/streamdeck";
import type { NowPlayingMessage } from "node-nowplaying";

type JsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | JsonValue[]
  | { [key: string]: JsonValue };

export type LcdPosition = "left" | "right";

export type AlbumArtGridDimension = 2 | 3 | 4;

export interface LcdSettings {
  [key: string]: JsonValue;
  position?: LcdPosition;
}

export interface MediaSnapshot {
  revision: number;
  track: NowPlayingMessage | null;
}

export type PluginLogger = typeof streamDeck.logger;
