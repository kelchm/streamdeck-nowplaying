export type LcdPane = "left" | "right";

export interface LcdPlacement {
  actionId: string;
  deviceId: string;
  column: number;
}

/**
 * Assigns each visible encoder action to a pane of the two-dial LCD image.
 * Assignments are scoped to a device and derived from physical column order,
 * so they do not depend on the order in which Stream Deck reports actions.
 */
export function resolveLcdPaneAssignments(
  placements: Iterable<LcdPlacement>,
): ReadonlyMap<string, LcdPane> {
  const placementsByDevice = new Map<string, LcdPlacement[]>();

  for (const placement of placements) {
    const devicePlacements = placementsByDevice.get(placement.deviceId);
    if (devicePlacements) {
      devicePlacements.push(placement);
    } else {
      placementsByDevice.set(placement.deviceId, [placement]);
    }
  }

  const assignments = new Map<string, LcdPane>();
  for (const devicePlacements of placementsByDevice.values()) {
    devicePlacements.sort(
      (left, right) =>
        left.column - right.column ||
        left.actionId.localeCompare(right.actionId),
    );

    devicePlacements.forEach((placement, index) => {
      assignments.set(
        placement.actionId,
        index % 2 === 0 ? "left" : "right",
      );
    });
  }

  return assignments;
}
