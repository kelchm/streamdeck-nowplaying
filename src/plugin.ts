import { streamDeck } from "@elgato/streamdeck";
import { ActionCoordinator } from "./actions/action-coordinator.js";
import { AlbumArtGridAction } from "./actions/album-art-grid-action.js";
import { LcdAction } from "./actions/lcd-action.js";
import { NowPlayingAction } from "./actions/now-playing-action.js";
import { ACTION_IDS } from "./config.js";

const logger = streamDeck.logger.createScope("NowPlaying");
const coordinator = new ActionCoordinator(logger);

streamDeck.actions.registerAction(new NowPlayingAction(coordinator));
streamDeck.actions.registerAction(
  new AlbumArtGridAction(coordinator, ACTION_IDS.albumArtGrid2x2, 2),
);
streamDeck.actions.registerAction(
  new AlbumArtGridAction(coordinator, ACTION_IDS.albumArtGrid3x3, 3),
);
streamDeck.actions.registerAction(
  new AlbumArtGridAction(coordinator, ACTION_IDS.albumArtGrid4x4, 4),
);
streamDeck.actions.registerAction(new LcdAction(coordinator));

// SDK v3's default settings behavior requires Stream Deck 7.1.
streamDeck.settings.useLegacySettingsBehavior = true;
await streamDeck.connect();
