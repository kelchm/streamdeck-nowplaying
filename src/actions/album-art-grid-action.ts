import {
  SingletonAction,
  type KeyDownEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import type { AlbumArtGridDimension } from "../types.js";
import type { ActionCoordinator } from "./action-coordinator.js";

export class AlbumArtGridAction extends SingletonAction {
  public constructor(
    private readonly coordinator: ActionCoordinator,
    public override readonly manifestId: string,
    private readonly dimension: AlbumArtGridDimension,
  ) {
    super();
  }

  public override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    await this.coordinator.addAlbumArtGridAction(
      ev.action,
      this.dimension,
    );
  }

  public override async onWillDisappear(
    ev: WillDisappearEvent,
  ): Promise<void> {
    await this.coordinator.removeAlbumArtGridAction(ev.action.id);
  }

  public override async onKeyDown(_ev: KeyDownEvent): Promise<void> {
    await this.coordinator.togglePlayback();
  }
}
