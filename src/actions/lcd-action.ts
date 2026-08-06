import {
  SingletonAction,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { ACTION_IDS } from "../config.js";
import type { LcdPosition, LcdSettings } from "../types.js";
import type { ActionCoordinator } from "./action-coordinator.js";

function parsePosition(value: unknown): LcdPosition {
  return value === "right" ? "right" : "left";
}

export class LcdAction extends SingletonAction<LcdSettings> {
  public override readonly manifestId = ACTION_IDS.lcd;

  public constructor(private readonly coordinator: ActionCoordinator) {
    super();
  }

  public override async onWillAppear(
    ev: WillAppearEvent<LcdSettings>,
  ): Promise<void> {
    if (!ev.action.isDial()) return;
    await this.coordinator.addLcdAction(
      ev.action,
      parsePosition(ev.payload.settings?.position),
    );
  }

  public override async onWillDisappear(
    ev: WillDisappearEvent<LcdSettings>,
  ): Promise<void> {
    await this.coordinator.removeLcdAction(ev.action.id);
  }

  public override async onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<LcdSettings>,
  ): Promise<void> {
    if (!ev.action.isDial()) return;
    await this.coordinator.updateLcdPosition(
      ev.action,
      parsePosition(ev.payload.settings?.position),
    );
  }

  public override async onDialRotate(
    ev: DialRotateEvent<LcdSettings>,
  ): Promise<void> {
    await this.coordinator.seekByTicks(ev.payload.ticks);
  }
}
