import {
  SingletonAction,
  type KeyDownEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { ACTION_IDS } from "../config.js";
import type { ActionCoordinator } from "./action-coordinator.js";

export class NowPlayingAction extends SingletonAction {
  public override readonly manifestId = ACTION_IDS.nowPlaying;

  public constructor(private readonly coordinator: ActionCoordinator) {
    super();
  }

  public override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    await this.coordinator.addNowPlayingAction(ev.action);
  }

  public override async onWillDisappear(
    ev: WillDisappearEvent,
  ): Promise<void> {
    await this.coordinator.removeNowPlayingAction(ev.action.id);
  }

  public override async onKeyDown(_ev: KeyDownEvent): Promise<void> {
    await this.coordinator.togglePlayback();
  }
}
