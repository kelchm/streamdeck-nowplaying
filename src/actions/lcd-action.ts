import {
  SingletonAction,
  type DialRotateEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { ACTION_IDS } from "../config.js";
import type { ActionCoordinator } from "./action-coordinator.js";

export class LcdAction extends SingletonAction {
  public override readonly manifestId = ACTION_IDS.lcd;

  public constructor(private readonly coordinator: ActionCoordinator) {
    super();
  }

  public override async onWillAppear(
    ev: WillAppearEvent,
  ): Promise<void> {
    if (!ev.action.isDial()) return;
    await this.coordinator.addLcdAction(ev.action);
  }

  public override async onWillDisappear(
    ev: WillDisappearEvent,
  ): Promise<void> {
    await this.coordinator.removeLcdAction(ev.action.id);
  }

  public override async onDialRotate(
    ev: DialRotateEvent,
  ): Promise<void> {
    await this.coordinator.seekByTicks(ev.payload.ticks);
  }
}
